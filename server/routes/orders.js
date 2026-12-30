import { Router } from 'express';
import { getSetting, runInTransaction } from '../db/database.js';
import { requireAuth } from '../middleware/auth.js';
import { buildCustomerTicket, buildKitchenTicket, buildPrintableHtml } from '../services/escpos.js';
import { printDocument } from '../services/printer.js';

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
  return {
    ...row,
    user_name: user ? user.name : 'Usuario',
    payment_breakdown: paymentBreakdown,
    items,
    total_units: items.reduce((acc, i) => acc + i.qty, 0)
  };
}

function calculatePromoDiscount(db, resolvedItems) {
  const rules = db.prepare('SELECT * FROM promo_rules WHERE active = 1 ORDER BY min_qty DESC').all();
  if (rules.length === 0) return 0;

  let bestDiscount = 0;
  for (const rule of rules) {
    const eligible = rule.category_id
      ? resolvedItems.filter((i) => i.categoryId === rule.category_id)
      : resolvedItems;
    const totalQty = eligible.reduce((acc, i) => acc + i.qty, 0);
    const eligibleSubtotal = eligible.reduce((acc, i) => acc + i.subtotal, 0);
    if (totalQty < rule.min_qty) continue;

    let discount = 0;
    if (rule.discount_type === 'percent') {
      discount = Math.round((eligibleSubtotal * rule.discount_value) / 100);
    } else if (rule.discount_type === 'per_unit') {
      const packs = Math.floor(totalQty / rule.min_qty);
      discount = packs * rule.min_qty * rule.discount_value;
    } else if (rule.discount_type === 'fixed_total') {
      const packs = Math.floor(totalQty / rule.min_qty);
      const avgUnit = eligibleSubtotal / totalQty;
      const regularPack = avgUnit * rule.min_qty;
      discount = Math.max(0, Math.round(packs * (regularPack - rule.discount_value)));
    }
    if (discount > bestDiscount) bestDiscount = discount;
  }
  return bestDiscount;
}

export function createOrdersRouter(db, runtime = {}) {
  const router = Router();
  const auth = requireAuth(db);

  router.post('/orders', auth, async (req, res, next) => {
    try {
      const {
      items = [],
      cooking = 'Horneadas',
      customerName = '',
      note = '',
      paymentMethod = 'Efectivo',
      paymentBreakdown = {},
      cashPaid = 0,
      discountManual = 0,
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

    const order = runInTransaction(db, () => {
      const openSession = db.prepare("SELECT id FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1").get();
      const posSettings = getSetting(db, 'pos', {});
      const allowNegativeStock = Boolean(posSettings.allowNegativeStock);

      const resolvedItems = [];
      for (const reqItem of items) {
        const qty = Math.floor(Number(reqItem.qty));
        if (!Number.isFinite(qty) || qty <= 0) {
          throw Object.assign(new Error('Cantidad inválida en el pedido.'), { status: 400 });
        }
        const product = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(Number(reqItem.productId));
        if (!product) {
          throw Object.assign(new Error('Producto no encontrado o inactivo.'), { status: 404 });
        }
        if (product.track_stock && !allowNegativeStock && product.stock < qty) {
          throw Object.assign(
            new Error(`Stock insuficiente de ${product.name}. Hay ${product.stock} u. en el freezer.`),
            { status: 409 }
          );
        }
        resolvedItems.push({
          product,
          categoryId: product.category_id,
          qty,
          unitPrice: product.price,
          unitCost: Number(product.franchise_cost) || 0,
          subtotal: product.price * qty
        });
      }

      const subtotal = resolvedItems.reduce((acc, i) => acc + i.subtotal, 0);
      const promoDiscount = calculatePromoDiscount(db, resolvedItems);
      const manualDisc = Math.max(0, Math.round(Number(discountManual) || 0));
      const discount = Math.min(subtotal, promoDiscount + manualDisc);
      const total = Math.max(0, subtotal - discount);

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

      const lastNumRow = db.prepare('SELECT COALESCE(MAX(order_number), 100) AS m FROM orders').get();
      const orderNumber = lastNumRow.m + 1;

      const initialStatus = posSettings.showOvenPanel === false ? 'delivered' : 'in_oven';

      const orderRes = db.prepare(`
        INSERT INTO orders (
          order_number, session_id, user_id, status, cooking, customer_name, note,
          subtotal, discount, total, payment_method, payment_breakdown_json,
          cash_paid, change_amount, delivered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        orderNumber,
        openSession ? openSession.id : null,
        req.user.id,
        initialStatus,
        cooking,
        String(customerName || '').trim(),
        String(note || '').trim(),
        subtotal,
        discount,
        total,
        paymentMethod,
        JSON.stringify(normalizedBreakdown),
        finalCashPaid,
        changeAmount,
        initialStatus === 'delivered' ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null
      );

      const orderId = Number(orderRes.lastInsertRowid);

      const insertItem = db.prepare(`
        INSERT INTO order_items (order_id, product_id, product_name, product_code, unit_price, unit_cost, qty, subtotal)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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
          item.subtotal
        );
        if (item.product.track_stock) {
          const nextStock = item.product.stock - item.qty;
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
    res.json(rows.map((r) => hydrateOrder(db, r)));
  });

  router.get('/orders/:id', auth, (req, res) => {
    const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(req.params.id));
    if (!row) return res.status(404).json({ error: 'Pedido no encontrado.' });
    res.json(hydrateOrder(db, row));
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
          const nextStock = prod.stock + item.qty;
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

    res.json({ ok: true, order: cancelled });
  });

  return router;
}
