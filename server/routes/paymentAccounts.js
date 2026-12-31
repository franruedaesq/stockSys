import { Router } from 'express';
import { localDateString, runInTransaction } from '../db/database.js';
import { requireAuth, requireOwner } from '../middleware/auth.js';
import { bumpCatalogVersion, recordAudit } from '../services/audit.js';

function monthBounds() {
  const today = localDateString();
  const ym = today.slice(0, 7);
  return {
    fromTs: `${ym}-01 00:00:00`,
    toTs: `${ym}-31 23:59:59`
  };
}

function hydrateAccounts(db, includeInactive = false) {
  const { fromTs, toTs } = monthBounds();
  const rows = db.prepare(`
    SELECT
      pa.*,
      COALESCE(SUM(CASE WHEN o.status != 'cancelled' AND o.created_at BETWEEN ? AND ? THEN o.payment_account_amount ELSE 0 END), 0) AS month_total
    FROM payment_accounts pa
    LEFT JOIN orders o ON o.payment_account_id = pa.id
    ${includeInactive ? '' : 'WHERE pa.active = 1'}
    GROUP BY pa.id
    ORDER BY pa.sort_order ASC, pa.id ASC
  `).all(fromTs, toTs);

  return rows.map((r) => {
    const monthlyLimit = Math.max(0, Math.round(Number(r.monthly_limit) || 0));
    const monthTotal = Math.max(0, Math.round(Number(r.month_total) || 0));
    const limitReached = monthlyLimit > 0 && monthTotal >= monthlyLimit;
    let config = {};
    try { config = JSON.parse(r.config_json || '{}'); } catch { config = {}; }
    return {
      id: r.id,
      name: r.name,
      alias: r.alias || '',
      cbu: r.cbu || '',
      monthlyLimit,
      staticQr: r.static_qr || '',
      provider: r.provider || 'manual_transfer',
      config,
      sortOrder: Number(r.sort_order) || 0,
      active: Boolean(r.active),
      monthTotal,
      limitReached,
      remainingLimit: monthlyLimit > 0 ? Math.max(0, monthlyLimit - monthTotal) : null
    };
  });
}

export function createPaymentAccountsRouter(db) {
  const router = Router();
  const auth = requireAuth(db);

  router.get('/payment-accounts', auth, (req, res) => {
    const includeInactive = req.query.includeInactive === 'true';
    res.json(hydrateAccounts(db, includeInactive));
  });

  router.post('/payment-accounts', auth, requireOwner, (req, res) => {
    const {
      name,
      alias = '',
      cbu = '',
      monthlyLimit = 0,
      staticQr = '',
      sortOrder,
      active = true
    } = req.body || {};

    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return res.status(400).json({ error: 'El nombre de la cuenta es obligatorio.' });
    }

    const nextOrder = sortOrder !== undefined
      ? Number(sortOrder) || 0
      : db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM payment_accounts').get().m + 1;

    const result = db.prepare(`
      INSERT INTO payment_accounts (
        name, alias, cbu, monthly_limit, static_qr, provider, config_json, sort_order, active
      ) VALUES (?, ?, ?, ?, ?, 'manual_transfer', '{}', ?, ?)
    `).run(
      cleanName,
      String(alias || '').trim(),
      String(cbu || '').trim(),
      Math.max(0, Math.round(Number(monthlyLimit) || 0)),
      String(staticQr || '').trim(),
      nextOrder,
      active ? 1 : 0
    );

    const created = hydrateAccounts(db, true).find((a) => a.id === Number(result.lastInsertRowid));
    bumpCatalogVersion(db);
    recordAudit(db, {
      req,
      entityType: 'payment_account',
      entityId: created.id,
      entityLabel: created.name,
      action: 'create',
      summary: `Cuenta creada (Alias: ${created.alias || '—'})`
    });
    res.status(201).json(created);
  });

  router.patch('/payment-accounts/reorder', auth, requireOwner, (req, res) => {
    const { orderedIds } = req.body || {};
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      return res.status(400).json({ error: 'Se esperaba una lista de IDs.' });
    }
    runInTransaction(db, () => {
      const stmt = db.prepare('UPDATE payment_accounts SET sort_order = ? WHERE id = ?');
      orderedIds.forEach((id, idx) => stmt.run(idx + 1, Number(id)));
    });
    res.json({ ok: true });
  });

  router.patch('/payment-accounts/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM payment_accounts WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Cuenta no encontrada.' });

    const { name, alias, cbu, monthlyLimit, staticQr, sortOrder, active } = req.body || {};
    const cleanName = name !== undefined ? String(name || '').trim() || existing.name : existing.name;

    db.prepare(`
      UPDATE payment_accounts
      SET name = ?, alias = ?, cbu = ?, monthly_limit = ?, static_qr = ?, sort_order = ?, active = ?
      WHERE id = ?
    `).run(
      cleanName,
      alias !== undefined ? String(alias || '').trim() : existing.alias,
      cbu !== undefined ? String(cbu || '').trim() : existing.cbu,
      monthlyLimit !== undefined ? Math.max(0, Math.round(Number(monthlyLimit) || 0)) : existing.monthly_limit,
      staticQr !== undefined ? String(staticQr || '').trim() : existing.static_qr,
      sortOrder !== undefined ? Number(sortOrder) || 0 : existing.sort_order,
      active !== undefined ? (active ? 1 : 0) : existing.active,
      id
    );

    const updated = hydrateAccounts(db, true).find((a) => a.id === id);
    bumpCatalogVersion(db);
    recordAudit(db, {
      req,
      entityType: 'payment_account',
      entityId: id,
      entityLabel: updated.name,
      action: 'update',
      before: { name: existing.name, alias: existing.alias || '', cbu: existing.cbu || '', monthlyLimit: existing.monthly_limit || 0, active: Boolean(existing.active) },
      after: { name: updated.name, alias: updated.alias, cbu: updated.cbu, monthlyLimit: updated.monthlyLimit, active: updated.active },
      fieldLabels: { name: 'Nombre', alias: 'Alias', cbu: 'CBU/CVU', monthlyLimit: 'Tope mensual', active: 'Activa' }
    });
    res.json(updated);
  });

  router.delete('/payment-accounts/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM payment_accounts WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Cuenta no encontrada.' });

    const usedCount = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE payment_account_id = ?').get(id).c;
    if (usedCount > 0) {
      db.prepare('UPDATE payment_accounts SET active = 0 WHERE id = ?').run(id);
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'payment_account',
        entityId: id,
        entityLabel: existing.name,
        action: 'update',
        summary: 'Cuenta desactivada (conserva historial)'
      });
      return res.json({ ok: true, deactivated: true, message: 'Tiene ventas registradas: se desactivó para conservar el historial.' });
    }

    db.prepare('DELETE FROM payment_accounts WHERE id = ?').run(id);
    bumpCatalogVersion(db);
    recordAudit(db, {
      req,
      entityType: 'payment_account',
      entityId: id,
      entityLabel: existing.name,
      action: 'delete',
      summary: 'Cuenta eliminada'
    });
    res.json({ ok: true, deleted: true });
  });

  return router;
}
