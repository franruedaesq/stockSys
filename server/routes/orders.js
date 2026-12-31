import { Router } from 'express';
import { getSetting, localTimestamp, roundQty, runInTransaction } from '../db/database.js';
import { DEFAULT_POS_SETTINGS } from '../db/seed.js';
import { calculatePromos } from '../lib/promoEngine.js';
import { requireAuth } from '../middleware/auth.js';
import { buildCustomerTicket, buildKitchenTicket, buildPrintableHtml } from '../services/escpos.js';
import { printDocument } from '../services/printer.js';

function maskOrderForBlindClose(db, user, order) {
  if (!order) return null;
  if (user && user.role === 'owner') return order;
  const pos = { ...DEFAULT_POS_SETTINGS, ...(getSetting(db, 'pos', {}) || {}) };
  if (!pos.blindCashClose) return order;
  return {
    ...order,
    subtotal: null,
    discount: null,
    promo_discount: null,
    manual_discount: null,
    total: null,
    cash_paid: null,
    change_amount: null,
    payment_method: null,
    payment_breakdown: null,
    payment_breakdown_json: '{}',
    payment_account_amount: null,
    channel_adjustment_amount: null,
    blindMode: true,
    items: (order.items || []).map((i) => ({ ...i, unit_price: null, subtotal: null }))
  };
}

function hydrateOrder(db, row) {
  if (!row) return null;
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC').all(row.id);
  let paymentBreakdown = {};
  try {
    paymentBreakdown = JSON.parse(row.payment_breakdown_json || '{}');
  } catch {
    paymentBreakdown = {};
  }
  const user = db.prepare('SELECT name FROM users WHERE id = ?').get(row.user_id);
  const fiscalInvoice = db.prepare('SELECT * FROM fiscal_invoices WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(row.id) || null;
  return {
    ...row,
    user_name: user ? user.name : 'Usuario',
    payment_breakdown: paymentBreakdown,
    fiscal_invoice: fiscalInvoice,
    items,
    total_units: roundQty(items.reduce((acc, i) => acc + Number(i.qty || 0), 0))
  };
}

function evaluateOrderPromos(db, resolvedItems, paymentMethod, now = new Date()) {
  const rules = db.prepare('SELECT * FROM promo_rules WHERE active = 1 ORDER BY id ASC').all();
  if (rules.length === 0) {
    return { promoDiscount: 0, promoLabel: '', appliedPromos: [] };
  }
  const items = resolvedItems.map((i) => ({
    productId: i.product.id,
    categoryId: i.categoryId,
    qty: i.qty,
    unitPrice: i.unitPrice,
    subtotal: i.subtotal
  }));
  return calculatePromos({ items, rules, paymentMethod, now });
}

export function createOrdersRouter(db, runtime = {}) {
  const router = Router();
  const auth = requireAuth(db);

  // Public read-only TV / Tablet turnero display (no PIN, no prices)
  router.get('/public/turnero', (req, res) => {
    const posSettings = { ...DEFAULT_POS_SETTINGS, ...(getSetting(db, 'pos', {}) || {}) };
    if (!posSettings.enableCustomerDisplay) {
      return res.json({ enabled: false });
    }
    const shop = getSetting(db, 'shop', {});
    const inOven = db.prepare(`
      SELECT order_number, customer_name, created_at
      FROM orders
      WHERE status = 'in_oven'
      ORDER BY id ASC
    `).all().map((r) => ({
      orderNumber: r.order_number,
      customerName: r.customer_name || '',
      createdAt: r.created_at
    }));
    const ready = db.prepare(`
      SELECT order_number, customer_name, delivered_at
      FROM orders
      WHERE status = 'delivered' AND delivered_at >= datetime('now', 'localtime', '-20 minutes')
      ORDER BY delivered_at DESC, id DESC
      LIMIT 8
    `).all().map((r) => ({
      orderNumber: r.order_number,
      customerName: r.customer_name || '',
      deliveredAt: r.delivered_at
    }));
    return res.json({
      enabled: true,
      shopName: shop?.name || 'StockSys',
      inOven,
      ready
    });
  });

  router.post('/orders', auth, async (req, res, next) => {
    try {
      const {
      items = [],
      cooking = 'Horneadas',
      customerName = '',
      customerId = null,
      note = '',
      paymentMethod = 'Efectivo',
      paymentBreakdown = {},
      paymentAccountId = null,
      channelId = null,
      cashPaid = 0,
      comboDiscount = 0,
      discountManual = 0,
      manualDiscountType = '',
      manualDiscountValue = 0,
      manualDiscountReason = '',
      skipPrint = false
    } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'El pedido no tiene productos.' });
    }
    if (!['Horneadas', 'Crudas'].includes(cooking)) {
      return res.status(400).json({ error: 'Tipo de cocción inválido.' });
    }
    if (!['Efectivo', 'Transferencia / QR', 'Tarjeta', 'Mixto'].includes(paymentMethod)) {
      return res.status(400).json({ error: 'Medio de pago inválido.' });
    }

    const wantsManualDiscount = (
      (manualDiscountType === 'percent' || manualDiscountType === 'fixed') && Number(manualDiscountValue) > 0
    ) || Number(discountManual) > 0;

    if (wantsManualDiscount && req.user.role !== 'owner' && !req.user.canApplyDiscounts) {
      return res.status(403).json({ error: 'No tenés permiso para aplicar descuentos manuales.' });
    }

    const order = runInTransaction(db, () => {
      const openSession = db.prepare("SELECT id FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1").get();
      const posSettings = getSetting(db, 'pos', {});
      const allowNegativeStock = posSettings.allowNegativeStock !== false;
      const enableDecimalQty = Boolean(posSettings.enableDecimalQty);
      const enableSalesChannels = Boolean(posSettings.enableSalesChannels);
      const enableMultiAccounts = Boolean(posSettings.enableMultiAccounts);
      const enableCustomers = Boolean(posSettings.enableCustomers);
      const enableCombos = Boolean(posSettings.enableCombos);

      let resolvedCustomerId = null;
      let finalCustomerName = String(customerName || '').trim();
      if (enableCustomers && customerId) {
        const cust = db.prepare('SELECT id, name FROM customers WHERE id = ? AND active = 1').get(Number(customerId));
        if (cust) {
          resolvedCustomerId = cust.id;
          if (!finalCustomerName) finalCustomerName = cust.name;
        }
      }

      const resolvedItems = [];
      for (const reqItem of items) {
        const rawQtyNum = Number(reqItem.qty);
        if (!Number.isFinite(rawQtyNum) || rawQtyNum <= 0) {
          throw Object.assign(new Error('Cantidad inválida en el pedido.'), { status: 400 });
        }
        const product = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(Number(reqItem.productId));
        if (!product) {
          throw Object.assign(new Error('Producto no encontrado o inactivo.'), { status: 404 });
        }
        const isKg = enableDecimalQty && product.unit_type === 'kg';
        const qty = isKg ? roundQty(rawQtyNum) : Math.floor(rawQtyNum);
        if (!isKg && !Number.isInteger(roundQty(rawQtyNum))) {
          throw Object.assign(
            new Error(`${product.name} solo admite cantidades enteras.`),
            { status: 400 }
          );
        }
        if (qty <= 0) {
          throw Object.assign(new Error('Cantidad inválida en el pedido.'), { status: 400 });
        }
        if (product.track_stock && !allowNegativeStock && product.stock < qty) {
          throw Object.assign(
            new Error(`Stock insuficiente de ${product.name}. Hay ${roundQty(product.stock)} ${product.unit_type === 'kg' ? 'kg' : 'u.'} en el freezer.`),
            { status: 409 }
          );
        }
        resolvedItems.push({
          product,
          categoryId: product.category_id,
          qty,
          unitType: product.unit_type === 'kg' ? 'kg' : 'unit',
          unitPrice: product.price,
          unitCost: Number(product.franchise_cost) || 0,
          subtotal: Math.round(product.price * qty)
        });
      }

      const subtotal = resolvedItems.reduce((acc, i) => acc + i.subtotal, 0);
      const nowDate = typeof runtime.now === 'function' ? runtime.now() : new Date();
      const promoEval = evaluateOrderPromos(db, resolvedItems, paymentMethod, nowDate);
      const comboDisc = enableCombos ? Math.max(0, Math.round(Number(comboDiscount) || 0)) : 0;
      const promoDiscount = Math.min(subtotal, promoEval.promoDiscount + comboDisc);
      const promoLabel = [promoEval.promoLabel, comboDisc > 0 ? 'Combo' : ''].filter(Boolean).join(' + ');

      const afterPromo = Math.max(0, subtotal - promoDiscount);
      let manualDisc = 0;
      let cleanManualType = '';
      let cleanManualVal = 0;
      let cleanManualReason = '';
      if (manualDiscountType === 'percent' && Number(manualDiscountValue) > 0) {
        const pct = Math.min(100, Math.max(0, Number(manualDiscountValue) || 0));
        manualDisc = Math.min(afterPromo, Math.round((afterPromo * pct) / 100));
        cleanManualType = 'percent';
        cleanManualVal = pct;
        cleanManualReason = String(manualDiscountReason || '').trim().slice(0, 80);
      } else if (manualDiscountType === 'fixed' && Number(manualDiscountValue) > 0) {
        const amt = Math.max(0, Math.round(Number(manualDiscountValue) || 0));
        manualDisc = Math.min(afterPromo, amt);
        cleanManualType = 'fixed';
        cleanManualVal = amt;
        cleanManualReason = String(manualDiscountReason || '').trim().slice(0, 80);
      } else if (Number(discountManual) > 0) {
        const amt = Math.max(0, Math.round(Number(discountManual) || 0));
        manualDisc = Math.min(afterPromo, amt);
        cleanManualType = 'fixed';
        cleanManualVal = amt;
        cleanManualReason = String(manualDiscountReason || '').trim().slice(0, 80);
      }

      const discount = Math.min(subtotal, promoDiscount + manualDisc);
      const baseAfterDiscount = Math.max(0, subtotal - discount);

      // Optional sales channel adjustment
      let resolvedChannel = { id: null, name: 'Mostrador', adjustmentPercent: 0 };
      if (enableSalesChannels && channelId) {
        const ch = db.prepare('SELECT id, name, adjustment_percent FROM sales_channels WHERE id = ? AND active = 1').get(Number(channelId));
        if (ch) {
          resolvedChannel = {
            id: ch.id,
            name: ch.name,
            adjustmentPercent: Math.round(Number(ch.adjustment_percent || 0) * 100) / 100
          };
        }
      } else if (enableSalesChannels) {
        const defCh = db.prepare("SELECT id, name, adjustment_percent FROM sales_channels WHERE LOWER(name) = 'mostrador' AND active = 1 LIMIT 1").get();
        if (defCh) {
          resolvedChannel = {
            id: defCh.id,
            name: defCh.name,
            adjustmentPercent: Math.round(Number(defCh.adjustment_percent || 0) * 100) / 100
          };
        }
      }
      const channelAdjustmentAmount = Math.round(baseAfterDiscount * (resolvedChannel.adjustmentPercent / 100));
      const total = Math.max(0, baseAfterDiscount + channelAdjustmentAmount);

      let normalizedBreakdown = {};
      if (paymentMethod === 'Mixto') {
        const ef = Math.max(0, Math.round(Number(paymentBreakdown.Efectivo) || 0));
        const tr = Math.max(0, Math.round(Number(paymentBreakdown['Transferencia / QR']) || 0));
        const tj = Math.max(0, Math.round(Number(paymentBreakdown.Tarjeta) || 0));
        const sum = ef + tr + tj;
        if (sum !== total) {
          throw Object.assign(
            new Error(`El pago mixto ($${sum.toLocaleString('es-AR')}) debe coincidir con el total ($${total.toLocaleString('es-AR')}).`),
            { status: 400 }
          );
        }
        normalizedBreakdown = {
          ...(ef > 0 ? { Efectivo: ef } : {}),
          ...(tr > 0 ? { 'Transferencia / QR': tr } : {}),
          ...(tj > 0 ? { Tarjeta: tj } : {})
        };
      } else {
        normalizedBreakdown = { [paymentMethod]: total };
      }

      const finalCashPaid = paymentMethod === 'Efectivo'
        ? Math.max(0, Math.round(Number(cashPaid) || total))
        : 0;
      const changeAmount = paymentMethod === 'Efectivo'
        ? Math.max(0, finalCashPaid - total)
        : 0;

      const transferAmount = Number(normalizedBreakdown['Transferencia / QR']) || 0;
      let resolvedAccount = { id: null, name: '', alias: '', cbu: '', qr: '', amount: 0 };
      if (enableMultiAccounts && transferAmount > 0) {
        let acc = null;
        if (paymentAccountId) {
          acc = db.prepare('SELECT * FROM payment_accounts WHERE id = ? AND active = 1').get(Number(paymentAccountId));
        }
        if (!acc) {
          acc = db.prepare('SELECT * FROM payment_accounts WHERE active = 1 ORDER BY sort_order ASC, id ASC LIMIT 1').get();
        }
        if (acc) {
          resolvedAccount = {
            id: acc.id,
            name: acc.name || '',
            alias: acc.alias || '',
            cbu: acc.cbu || '',
            qr: acc.static_qr || '',
            amount: transferAmount
          };
        }
      }

      const lastNumRow = db.prepare('SELECT COALESCE(MAX(order_number), 100) AS m FROM orders').get();
      const orderNumber = lastNumRow.m + 1;

      const initialStatus = posSettings.showOvenPanel === false ? 'delivered' : 'in_oven';

      const orderRes = db.prepare(`
        INSERT INTO orders (
          order_number, session_id, user_id, customer_id, status, cooking, customer_name, note,
          subtotal, discount, promo_discount, promo_label, manual_discount, manual_discount_type,
          manual_discount_value, manual_discount_reason, total, payment_method, payment_breakdown_json,
          payment_account_id, payment_account_name, payment_account_alias, payment_account_cbu,
          payment_account_qr, payment_account_amount,
          channel_id, channel_name, channel_adjustment_percent, channel_adjustment_amount,
          cash_paid, change_amount, delivered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        orderNumber,
        openSession ? openSession.id : null,
        req.user.id,
        resolvedCustomerId,
        initialStatus,
        cooking,
        finalCustomerName,
        String(note || '').trim(),
        subtotal,
        discount,
        promoDiscount,
        promoLabel,
        manualDisc,
        cleanManualType,
        cleanManualVal,
        cleanManualReason,
        total,
        paymentMethod,
        JSON.stringify(normalizedBreakdown),
        resolvedAccount.id,
        resolvedAccount.name,
        resolvedAccount.alias,
        resolvedAccount.cbu,
        resolvedAccount.qr,
        resolvedAccount.amount,
        resolvedChannel.id,
        resolvedChannel.name,
        resolvedChannel.adjustmentPercent,
        channelAdjustmentAmount,
        finalCashPaid,
        changeAmount,
        initialStatus === 'delivered' ? localTimestamp() : null
      );

      const orderId = Number(orderRes.lastInsertRowid);

      if (resolvedCustomerId) {
        db.prepare('UPDATE customers SET stamps_count = stamps_count + 1 WHERE id = ?').run(resolvedCustomerId);
      }

      const insertItem = db.prepare(`
        INSERT INTO order_items (order_id, product_id, product_name, product_code, unit_price, unit_cost, qty, unit_type, subtotal)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const updateStock = db.prepare("UPDATE products SET stock = ?, updated_at = datetime('now', 'localtime') WHERE id = ?");
      const insertMov = db.prepare(`
        INSERT INTO stock_movements (
          product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty, units_per_box_used, reason, note, stock_after
        ) VALUES (?, ?, ?, 'sale', ?, 'unit', ?, 1, ?, '', ?)
      `);

      for (const item of resolvedItems) {
        insertItem.run(
          orderId,
          item.product.id,
          item.product.name,
          item.product.code,
          item.unitPrice,
          item.unitCost,
          item.qty,
          item.unitType,
          item.subtotal
        );
        if (item.product.track_stock) {
          const nextStock = roundQty(item.product.stock - item.qty);
          updateStock.run(nextStock, item.product.id);
          insertMov.run(
            item.product.id,
            req.user.id,
            orderId,
            -item.qty,
            item.qty,
            `Pedido #${orderNumber}`,
            nextStock
          );
        }
      }

      return hydrateOrder(db, db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId));
    });

    // Optional non-blocking ESC/POS printing
    let printResult = { kitchen: null, customer: null, warnings: [] };
    if (!skipPrint) {
      const printerCfg = getSetting(db, 'printer', {});
      const shopCfg = getSetting(db, 'shop', {});
      if (printerCfg.mode && printerCfg.mode !== 'preview') {
        if (printerCfg.autoPrintKitchen) {
          try {
            const buf = buildKitchenTicket(order, printerCfg, shopCfg);
            const html = buildPrintableHtml(order, shopCfg, printerCfg, 'kitchen');
            const copies = Math.max(1, Number(printerCfg.kitchenCopies) || 1);
            for (let i = 0; i < copies; i++) {
              printResult.kitchen = await printDocument({ printerConfig: printerCfg, rawBuffer: buf, html, runtime });
            }
          } catch (err) {
            printResult.warnings.push(`Comanda horno: ${err.message}`);
          }
        }
        if (printerCfg.autoPrintCustomer) {
          try {
            const buf = buildCustomerTicket(order, shopCfg, printerCfg);
            const html = buildPrintableHtml(order, shopCfg, printerCfg, 'customer');
            const copies = Math.max(1, Number(printerCfg.customerCopies) || 1);
            for (let i = 0; i < copies; i++) {
              printResult.customer = await printDocument({ printerConfig: printerCfg, rawBuffer: buf, html, runtime });
            }
          } catch (err) {
            printResult.warnings.push(`Ticket cliente: ${err.message}`);
          }
        }
      }
    }

    res.status(201).json({ order, printResult });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/orders/oven', auth, (req, res) => {
    const rows = db.prepare("SELECT * FROM orders WHERE status = 'in_oven' ORDER BY id ASC").all();
    res.json(rows.map((r) => hydrateOrder(db, r)));
  });

  router.get('/orders', auth, (req, res) => {
    const { sessionId, status, from, to, limit = 100 } = req.query;
    const clauses = [];
    const params = [];
    if (sessionId) {
      clauses.push('session_id = ?');
      params.push(Number(sessionId));
    }
    if (status) {
      clauses.push('status = ?');
      params.push(String(status));
    }
    if (from) {
      clauses.push('created_at >= ?');
      params.push(`${from} 00:00:00`);
    }
    if (to) {
      clauses.push('created_at <= ?');
      params.push(`${to} 23:59:59`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const lim = Math.min(300, Math.max(10, Number(limit) || 100));
    const rows = db.prepare(`SELECT * FROM orders ${where} ORDER BY id DESC LIMIT ?`).all(...params, lim);
    res.json(rows.map((r) => maskOrderForBlindClose(db, req.user, hydrateOrder(db, r))));
  });

  router.get('/orders/:id', auth, (req, res) => {
    const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(req.params.id));
    if (!row) return res.status(404).json({ error: 'Pedido no encontrado.' });
    res.json(maskOrderForBlindClose(db, req.user, hydrateOrder(db, row)));
  });

  router.patch('/orders/:id/deliver', auth, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Pedido no encontrado.' });
    if (existing.status === 'cancelled') {
      return res.status(400).json({ error: 'No se puede entregar un pedido anulado.' });
    }
    db.prepare("UPDATE orders SET status = 'delivered', delivered_at = datetime('now', 'localtime') WHERE id = ?").run(id);
    res.json(hydrateOrder(db, db.prepare('SELECT * FROM orders WHERE id = ?').get(id)));
  });

  router.patch('/orders/:id/payment', auth, (req, res) => {
    if (req.user.role !== 'owner' && !req.user.canCancelOrders) {
      return res.status(403).json({ error: 'No tenés permiso para cambiar medios de pago.' });
    }
    const id = Number(req.params.id);
    const {
      paymentMethod,
      paymentBreakdown = {},
      paymentAccountId = null,
      cashPaid = 0
    } = req.body || {};

    if (!['Efectivo', 'Transferencia / QR', 'Tarjeta', 'Mixto'].includes(paymentMethod)) {
      return res.status(400).json({ error: 'Medio de pago inválido.' });
    }

    const updatedOrder = runInTransaction(db, () => {
      const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!existing) {
        throw Object.assign(new Error('Pedido no encontrado.'), { status: 404 });
      }
      if (existing.status === 'cancelled') {
        throw Object.assign(new Error('No se puede cambiar el pago de un pedido anulado.'), { status: 400 });
      }
      if (existing.session_id) {
        const sess = db.prepare('SELECT status FROM cash_sessions WHERE id = ?').get(existing.session_id);
        if (sess && sess.status === 'closed') {
          throw Object.assign(
            new Error('No se puede modificar el pago de un pedido de una caja ya cerrada.'),
            { status: 409 }
          );
        }
      }

      const total = Number(existing.total) || 0;
      let normalizedBreakdown = {};
      if (paymentMethod === 'Mixto') {
        const ef = Math.max(0, Math.round(Number(paymentBreakdown.Efectivo) || 0));
        const tr = Math.max(0, Math.round(Number(paymentBreakdown['Transferencia / QR']) || 0));
        const tj = Math.max(0, Math.round(Number(paymentBreakdown.Tarjeta) || 0));
        const sum = ef + tr + tj;
        if (sum !== total) {
          throw Object.assign(
            new Error(`El pago mixto ($${sum.toLocaleString('es-AR')}) debe coincidir con el total ($${total.toLocaleString('es-AR')}).`),
            { status: 400 }
          );
        }
        normalizedBreakdown = {
          ...(ef > 0 ? { Efectivo: ef } : {}),
          ...(tr > 0 ? { 'Transferencia / QR': tr } : {}),
          ...(tj > 0 ? { Tarjeta: tj } : {})
        };
      } else {
        normalizedBreakdown = { [paymentMethod]: total };
      }

      const finalCashPaid = paymentMethod === 'Efectivo'
        ? Math.max(0, Math.round(Number(cashPaid) || total))
        : 0;
      const changeAmount = paymentMethod === 'Efectivo'
        ? Math.max(0, finalCashPaid - total)
        : 0;

      const posSettings = { ...DEFAULT_POS_SETTINGS, ...(getSetting(db, 'pos', {}) || {}) };
      const transferAmount = Number(normalizedBreakdown['Transferencia / QR']) || 0;
      let resolvedAccount = { id: null, name: '', alias: '', cbu: '', qr: '', amount: 0 };
      if (posSettings.enableMultiAccounts && transferAmount > 0) {
        let acc = null;
        if (paymentAccountId) {
          acc = db.prepare('SELECT * FROM payment_accounts WHERE id = ? AND active = 1').get(Number(paymentAccountId));
        }
        if (!acc) {
          acc = db.prepare('SELECT * FROM payment_accounts WHERE active = 1 ORDER BY sort_order ASC, id ASC LIMIT 1').get();
        }
        if (acc) {
          resolvedAccount = {
            id: acc.id,
            name: acc.name || '',
            alias: acc.alias || '',
            cbu: acc.cbu || '',
            qr: acc.static_qr || '',
            amount: transferAmount
          };
        }
      }

      let nextNote = String(existing.note || '').trim();
      if (existing.payment_method !== paymentMethod) {
        const audit = `[Pago: ${existing.payment_method} → ${paymentMethod}]`;
        nextNote = nextNote ? `${nextNote} ${audit}` : audit;
      }

      db.prepare(`
        UPDATE orders
        SET payment_method = ?,
            payment_breakdown_json = ?,
            payment_account_id = ?,
            payment_account_name = ?,
            payment_account_alias = ?,
            payment_account_cbu = ?,
            payment_account_qr = ?,
            payment_account_amount = ?,
            cash_paid = ?,
            change_amount = ?,
            note = ?
        WHERE id = ?
      `).run(
        paymentMethod,
        JSON.stringify(normalizedBreakdown),
        resolvedAccount.id,
        resolvedAccount.name,
        resolvedAccount.alias,
        resolvedAccount.cbu,
        resolvedAccount.qr,
        resolvedAccount.amount,
        finalCashPaid,
        changeAmount,
        nextNote,
        id
      );

      return hydrateOrder(db, db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
    });

    runtime.logger?.info('orders', `Pago modificado en Pedido #${updatedOrder.order_number} → ${updatedOrder.payment_method}`, {
      user: req.user,
      screen: 'Caja',
      meta: { orderId: updatedOrder.id, orderNumber: updatedOrder.order_number, paymentMethod: updatedOrder.payment_method }
    });

    res.json({ ok: true, order: maskOrderForBlindClose(db, req.user, updatedOrder) });
  });

  router.post('/orders/:id/cancel', auth, (req, res) => {
    if (req.user.role !== 'owner' && !req.user.canCancelOrders) {
      return res.status(403).json({ error: 'No tenés permiso para anular pedidos.' });
    }
    const id = Number(req.params.id);
    const reason = String((req.body && req.body.reason) || 'Anulación de pedido').trim();

    const cancelled = runInTransaction(db, () => {
      const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!existing) {
        throw Object.assign(new Error('Pedido no encontrado.'), { status: 404 });
      }
      if (existing.status === 'cancelled') {
        throw Object.assign(new Error('El pedido ya estaba anulado.'), { status: 400 });
      }
      if (existing.session_id) {
        const sess = db.prepare('SELECT status FROM cash_sessions WHERE id = ?').get(existing.session_id);
        if (sess && sess.status === 'closed') {
          throw Object.assign(
            new Error('No se puede anular un pedido de una caja ya cerrada.'),
            { status: 409 }
          );
        }
      }

      const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(id);
      const updateStock = db.prepare("UPDATE products SET stock = ?, updated_at = datetime('now', 'localtime') WHERE id = ?");
      const insertMov = db.prepare(`
        INSERT INTO stock_movements (
          product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty, units_per_box_used, reason, note, stock_after
        ) VALUES (?, ?, ?, 'cancel_return', ?, 'unit', ?, 1, ?, ?, ?)
      `);

      for (const item of items) {
        const prod = db.prepare('SELECT id, stock, track_stock FROM products WHERE id = ?').get(item.product_id);
        if (prod && prod.track_stock) {
          const nextStock = roundQty(prod.stock + item.qty);
          updateStock.run(nextStock, prod.id);
          insertMov.run(
            prod.id,
            req.user.id,
            id,
            item.qty,
            item.qty,
            `Anulación #${existing.order_number}`,
            reason,
            nextStock
          );
        }
      }

      db.prepare(`
        UPDATE orders
        SET status = 'cancelled',
            cancel_reason = ?,
            cancelled_by = ?,
            cancelled_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(reason, req.user.id, id);

      return hydrateOrder(db, db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
    });

    runtime.logger?.info('orders', `Pedido #${cancelled.order_number} anulado (${reason})`, {
      user: req.user,
      screen: 'Caja',
      meta: { orderId: cancelled.id, orderNumber: cancelled.order_number, reason }
    });

    res.json({ ok: true, order: cancelled });
  });

  return router;
}
