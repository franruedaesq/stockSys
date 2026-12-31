import path from 'node:path';
import { Router } from 'express';
import { createBackupSnapshot, getSetting, localDateString, runInTransaction } from '../db/database.js';
import { DEFAULT_POS_SETTINGS } from '../db/seed.js';
import { requireAuth } from '../middleware/auth.js';

function getTodayOrphanStats(db) {
  const today = localDateString();
  const row = db.prepare(`
    SELECT COUNT(*) AS cnt, COALESCE(SUM(total), 0) AS sum_total
    FROM orders
    WHERE session_id IS NULL AND status != 'cancelled' AND created_at BETWEEN ? AND ?
  `).get(`${today} 00:00:00`, `${today} 23:59:59`);
  return {
    count: Number(row?.cnt) || 0,
    total: Math.round(Number(row?.sum_total) || 0)
  };
}

function isBlindForUser(db, user) {
  if (user && user.role === 'owner') return false;
  const pos = { ...DEFAULT_POS_SETTINGS, ...(getSetting(db, 'pos', {}) || {}) };
  return Boolean(pos.blindCashClose);
}

export function computeSessionSummary(db, session) {
  if (!session) return null;

  const orders = db.prepare(`
    SELECT id, total, discount, promo_discount, manual_discount, payment_method, payment_breakdown_json, status
    FROM orders WHERE session_id = ?
  `).all(session.id);

  const expenses = db.prepare(`
    SELECT e.*, u.name AS user_name
    FROM cash_expenses e
    LEFT JOIN users u ON u.id = e.user_id
    WHERE e.session_id = ?
    ORDER BY e.id DESC
  `).all(session.id);

  const byMethod = {
    Efectivo: 0,
    'Transferencia / QR': 0,
    Tarjeta: 0
  };
  let totalSales = 0;
  let validOrdersCount = 0;
  let cancelledCount = 0;
  let promoDiscountTotal = 0;
  let manualDiscountTotal = 0;

  for (const o of orders) {
    if (o.status === 'cancelled') {
      cancelledCount += 1;
      continue;
    }
    validOrdersCount += 1;
    totalSales += o.total;
    promoDiscountTotal += Number(o.promo_discount) || 0;
    manualDiscountTotal += Number(o.manual_discount) || 0;
    try {
      const bd = JSON.parse(o.payment_breakdown_json || '{}');
      for (const [m, amt] of Object.entries(bd)) {
        if (byMethod[m] !== undefined) byMethod[m] += Number(amt) || 0;
      }
    } catch {
      if (byMethod[o.payment_method] !== undefined) byMethod[o.payment_method] += o.total;
    }
  }

  const totalExpenses = expenses.reduce((acc, e) => acc + e.amount, 0);
  const computedExpected = session.opening_cash + byMethod.Efectivo - totalExpenses;
  const isClosed = session.status === 'closed';
  const expectedCash = isClosed && session.expected_cash !== null && session.expected_cash !== undefined
    ? session.expected_cash
    : computedExpected;
  const opener = db.prepare('SELECT name FROM users WHERE id = ?').get(session.opened_by);
  const closer = session.closed_by ? db.prepare('SELECT name FROM users WHERE id = ?').get(session.closed_by) : null;

  return {
    id: session.id,
    status: session.status,
    openedAt: session.opened_at,
    closedAt: session.closed_at,
    openedByName: opener ? opener.name : 'Usuario',
    closedByName: closer ? closer.name : null,
    openingCash: session.opening_cash,
    salesByMethod: byMethod,
    totalSales,
    validOrdersCount,
    cancelledCount,
    promoDiscountTotal,
    manualDiscountTotal,
    totalExpenses,
    expectedCash,
    countedCash: session.counted_cash,
    difference: session.difference,
    notes: session.notes,
    blindMode: false,
    expenses: expenses.map((e) => ({
      id: e.id,
      amount: e.amount,
      category: e.category,
      description: e.description,
      userName: e.user_name || 'Usuario',
      createdAt: e.created_at
    }))
  };
}

function maskForBlindClose(db, user, summary) {
  if (!summary) return null;
  if (user && user.role === 'owner') return summary;
  const pos = getSetting(db, 'pos', DEFAULT_POS_SETTINGS);
  if (!pos.blindCashClose) return summary;
  return {
    ...summary,
    salesByMethod: null,
    totalSales: null,
    promoDiscountTotal: null,
    manualDiscountTotal: null,
    expectedCash: null,
    difference: null,
    blindMode: true
  };
}

export function createCashRouter(db, runtime = {}) {
  const router = Router();
  const auth = requireAuth(db);

  router.get('/cash/current', auth, (req, res) => {
    const session = db.prepare("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1").get();
    if (session) {
      return res.json({
        session: maskForBlindClose(db, req.user, computeSessionSummary(db, session)),
        orphanTodayOrdersCount: 0,
        orphanTodayTotal: 0,
        blindMode: isBlindForUser(db, req.user)
      });
    }
    const blindMode = isBlindForUser(db, req.user);
    const orphans = getTodayOrphanStats(db);
    return res.json({
      session: null,
      orphanTodayOrdersCount: orphans.count,
      orphanTodayTotal: blindMode ? null : orphans.total,
      blindMode
    });
  });

  router.post('/cash/open', auth, (req, res) => {
    const existing = db.prepare("SELECT id FROM cash_sessions WHERE status = 'open' LIMIT 1").get();
    if (existing) {
      return res.status(409).json({ error: 'Ya hay una caja abierta. Cerrala antes de abrir una nueva.' });
    }
    const openingCash = Math.max(0, Math.round(Number((req.body && req.body.openingCash) || 0)));
    const notes = String((req.body && req.body.notes) || '').trim();
    const attachTodayOrphans = Boolean(req.body && req.body.attachTodayOrphans);

    const { session, attachedOrphansCount } = runInTransaction(db, () => {
      const result = db.prepare(`
        INSERT INTO cash_sessions (opened_by, opening_cash, status, notes)
        VALUES (?, ?, 'open', ?)
      `).run(req.user.id, openingCash, notes);
      const newSessionId = Number(result.lastInsertRowid);

      let attached = 0;
      if (attachTodayOrphans) {
        const today = localDateString();
        const upd = db.prepare(`
          UPDATE orders
          SET session_id = ?
          WHERE session_id IS NULL AND status != 'cancelled' AND created_at BETWEEN ? AND ?
        `).run(newSessionId, `${today} 00:00:00`, `${today} 23:59:59`);
        attached = Number(upd?.changes) || 0;
      }

      return {
        session: db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(newSessionId),
        attachedOrphansCount: attached
      };
    });

    res.status(201).json({
      session: maskForBlindClose(db, req.user, computeSessionSummary(db, session)),
      attachedOrphansCount
    });
  });

  router.post('/cash/expenses', auth, (req, res) => {
    const open = db.prepare("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1").get();
    if (!open) {
      return res.status(400).json({ error: 'No hay ninguna caja abierta para registrar gastos.' });
    }
    const { amount, category = 'insumos', description = '' } = req.body || {};
    const numAmount = Math.round(Number(amount));
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
      return res.status(400).json({ error: 'El monto debe ser mayor a 0.' });
    }
    const validCats = ['proveedor', 'insumos', 'retiro', 'delivery', 'otro'];
    const cleanCat = validCats.includes(category) ? category : 'otro';

    db.prepare(`
      INSERT INTO cash_expenses (session_id, user_id, amount, category, description)
      VALUES (?, ?, ?, ?, ?)
    `).run(open.id, req.user.id, numAmount, cleanCat, String(description || '').trim());

    res.status(201).json({ session: maskForBlindClose(db, req.user, computeSessionSummary(db, open)) });
  });

  router.delete('/cash/expenses/:id', auth, (req, res) => {
    const open = db.prepare("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1").get();
    if (!open) return res.status(400).json({ error: 'No hay caja abierta.' });
    const id = Number(req.params.id);
    const exp = db.prepare('SELECT * FROM cash_expenses WHERE id = ? AND session_id = ?').get(id, open.id);
    if (!exp) return res.status(404).json({ error: 'Gasto no encontrado.' });
    if (req.user.role !== 'owner' && exp.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Solo el Dueño o quien cargó el gasto puede borrarlo.' });
    }
    db.prepare('DELETE FROM cash_expenses WHERE id = ?').run(id);
    res.json({ session: maskForBlindClose(db, req.user, computeSessionSummary(db, open)) });
  });

  router.post('/cash/close', auth, (req, res) => {
    const { countedCash, notes = '' } = req.body || {};
    const counted = Math.round(Number(countedCash));
    if (!Number.isFinite(counted) || counted < 0) {
      return res.status(400).json({ error: 'Ingresá el efectivo contado en caja.' });
    }

    const closedSummary = runInTransaction(db, () => {
      const open = db.prepare("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1").get();
      if (!open) {
        throw Object.assign(new Error('No hay ninguna caja abierta.'), { status: 400 });
      }
      const summary = computeSessionSummary(db, open);
      const difference = counted - summary.expectedCash;

      db.prepare(`
        UPDATE cash_sessions
        SET status = 'closed',
            closed_by = ?,
            closed_at = datetime('now', 'localtime'),
            expected_cash = ?,
            counted_cash = ?,
            difference = ?,
            notes = ?
        WHERE id = ?
      `).run(req.user.id, summary.expectedCash, counted, difference, String(notes || open.notes || '').trim(), open.id);

      const updated = db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(open.id);
      return computeSessionSummary(db, updated);
    });

    // Safe automatic backup on cash close (never blocks/fails the close)
    try {
      let targetBackupsDir = runtime.backupsDir || '';
      if (!targetBackupsDir) {
        const dbListRow = db.prepare('PRAGMA database_list;').get();
        const dbFile = dbListRow?.file || '';
        if (dbFile && dbFile !== ':memory:') {
          targetBackupsDir = path.join(path.dirname(dbFile), 'backups');
        }
      }
      if (targetBackupsDir) {
        const mirrorDir = getSetting(db, 'system', {})?.mirrorBackupDir || '';
        createBackupSnapshot(db, targetBackupsDir, 'cash-close', 14, mirrorDir);
      }
    } catch (err) {
      runtime.logger?.warn('cash', `No se pudo crear backup automático al cerrar caja #${closedSummary.id}: ${err.message}`, {
        user: req.user,
        stack: err.stack
      });
      console.error('[CashClose Backup Error]', err);
    }

    runtime.logger?.info('cash', `Caja #${closedSummary.id} cerrada (dif: ${closedSummary.difference})`, {
      user: req.user,
      screen: 'Caja',
      meta: { sessionId: closedSummary.id, expectedCash: closedSummary.expectedCash, countedCash: closedSummary.countedCash, difference: closedSummary.difference }
    });

    if (typeof runtime.onCashClosed === 'function') {
      Promise.resolve().then(() => runtime.onCashClosed(closedSummary)).catch(() => {});
    }

    res.json({ session: maskForBlindClose(db, req.user, closedSummary) });
  });

  router.get('/cash/history', auth, (req, res) => {
    const rows = db.prepare("SELECT * FROM cash_sessions WHERE status = 'closed' ORDER BY id DESC LIMIT 30").all();
    res.json(rows.map((r) => maskForBlindClose(db, req.user, computeSessionSummary(db, r))));
  });

  router.get('/cash/sessions/:id/whatsapp-summary', auth, (req, res) => {
    if (isBlindForUser(db, req.user)) {
      return res.status(403).json({ error: 'No disponible en modo Arqueo ciego para empleados.' });
    }
    const id = Number(req.params.id);
    const session = db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(id);
    if (!session) return res.status(404).json({ error: 'Caja no encontrada.' });
    const s = computeSessionSummary(db, session);
    const shop = getSetting(db, 'shop', { name: 'StockSys' });
    const topItems = db.prepare(`
      SELECT oi.product_name, SUM(oi.qty) AS qty_total
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.session_id = ? AND o.status != 'cancelled'
      GROUP BY oi.product_name
      ORDER BY qty_total DESC
      LIMIT 5
    `).all(id);
    const money = (n) => '$' + Number(n || 0).toLocaleString('es-AR');
    const diff = s.difference === null || s.difference === undefined ? null : Number(s.difference);
    const diffStr = diff === null
      ? '—'
      : diff === 0
        ? '$0 (Exacta)'
        : diff > 0
          ? `+${money(diff)} (Sobra)`
          : `-${money(Math.abs(diff))} (Falta)`;

    const lines = [
      `*Cierre de Caja #${s.id} — ${shop?.name || 'StockSys'}*`,
      `Fecha: ${String(s.closedAt || s.openedAt || '').slice(0, 16)}`,
      `Pedidos: ${s.validOrdersCount}${s.cancelledCount > 0 ? ` (${s.cancelledCount} anul.)` : ''}`,
      '',
      `*Ventas totales: ${money(s.totalSales)}*`,
      `• Efectivo: ${money(s.salesByMethod.Efectivo)}`,
      `• Transf./QR: ${money(s.salesByMethod['Transferencia / QR'])}`,
      `• Tarjeta: ${money(s.salesByMethod.Tarjeta)}`,
      `• Gastos/retiros: -${money(s.totalExpenses)}`,
      '',
      `Esperado en cajón: ${money(s.expectedCash)}`,
      ...(s.countedCash !== null && s.countedCash !== undefined ? [`Contado: ${money(s.countedCash)}`, `Diferencia: ${diffStr}`] : []),
      ...(topItems.length > 0 ? ['', '*Top variedades:*', ...topItems.map((it, idx) => `${idx + 1}. ${it.product_name}: ${Math.round(Number(it.qty_total) * 1000) / 1000}`)] : [])
    ];
    return res.json({ text: lines.join('\n') });
  });

  return router;
}
