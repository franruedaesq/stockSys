import { Router } from 'express';
import { getSetting, roundQty, runInTransaction } from '../db/database.js';
import { calculatePromos } from '../lib/promoEngine.js';
import { requireAuth } from '../middleware/auth.js';

function mapScheduled(r) {
  let items = [];
  try { items = JSON.parse(r.items_json || '[]'); } catch { items = []; }
  return {
    id: r.id,
    customerName: r.customer_name || '',
    customerPhone: r.customer_phone || '',
    pickupDate: r.pickup_date,
    pickupTime: r.pickup_time,
    cooking: r.cooking || 'Horneadas',
    note: r.note || '',
    items,
    total: Number(r.total) || 0,
    paymentStatus: r.payment_status || 'pending',
    paymentMethod: r.payment_method || 'Efectivo',
    status: r.status,
    orderId: r.order_id,
    createdAt: r.created_at
  };
}

export function createScheduledOrdersRouter(db) {
  const router = Router();
  const auth = requireAuth(db);

  router.get('/scheduled-orders', auth, (req, res) => {
    const includeAll = req.query.all === 'true';
    const rows = db.prepare(
      includeAll
        ? 'SELECT * FROM scheduled_orders ORDER BY pickup_date DESC, pickup_time DESC, id DESC LIMIT 100'
        : "SELECT * FROM scheduled_orders WHERE status = 'scheduled' ORDER BY pickup_date ASC, pickup_time ASC, id ASC"
    ).all();
    res.json(rows.map(mapScheduled));
  });

  router.post('/scheduled-orders', auth, (req, res) => {
    const {
      customerName = '',
      customerPhone = '',
      pickupDate,
      pickupTime,
      cooking = 'Horneadas',
      note = '',
      items = [],
      paymentStatus = 'pending',
      paymentMethod = 'Efectivo'
    } = req.body || {};

    if (!pickupDate || !pickupTime) {
      return res.status(400).json({ error: 'Indicá fecha y hora de retiro.' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'El encargo no tiene productos.' });
    }

    const resolvedItems = [];
    let subtotal = 0;
    for (const it of items) {
      const p = db.prepare('SELECT id, category_id, code, name, price, unit_type FROM products WHERE id = ? AND active = 1').get(Number(it.productId));
      if (!p) continue;
      const qty = p.unit_type === 'kg' ? roundQty(it.qty) : Math.floor(Number(it.qty));
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const sub = Math.round(p.price * qty);
      subtotal += sub;
      resolvedItems.push({
        productId: p.id,
        categoryId: p.category_id,
        productCode: p.code,
        productName: p.name,
        unitPrice: p.price,
        unitType: p.unit_type || 'unit',
        qty,
        subtotal: sub
      });
    }
    if (resolvedItems.length === 0) {
      return res.status(400).json({ error: 'El encargo no tiene productos válidos.' });
    }

    const cleanCooking = cooking === 'Crudas' ? 'Crudas' : 'Horneadas';
    const cleanPayStatus = paymentStatus === 'paid' ? 'paid' : 'pending';
    const cleanPayMethod = ['Efectivo', 'Transferencia / QR', 'Tarjeta'].includes(paymentMethod) ? paymentMethod : 'Efectivo';

    const activeRules = db.prepare('SELECT * FROM promo_rules WHERE active = 1 ORDER BY id ASC').all();
    const promoEval = calculatePromos({ items: resolvedItems, rules: activeRules, paymentMethod: cleanPayMethod });
    const total = Math.max(0, subtotal - promoEval.promoDiscount);

    const result = db.prepare(`
      INSERT INTO scheduled_orders (
        customer_name, customer_phone, pickup_date, pickup_time, cooking, note,
        items_json, total, payment_status, payment_method, status, user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?)
    `).run(
      String(customerName || '').trim(),
      String(customerPhone || '').trim(),
      String(pickupDate).trim(),
      String(pickupTime).trim(),
      cleanCooking,
      String(note || '').trim(),
      JSON.stringify(resolvedItems),
      total,
      cleanPayStatus,
      cleanPayMethod,
      req.user.id
    );

    const created = db.prepare('SELECT * FROM scheduled_orders WHERE id = ?').get(Number(result.lastInsertRowid));
    res.status(201).json(mapScheduled(created));
  });

  router.post('/scheduled-orders/:id/send-to-oven', auth, (req, res) => {
    const id = Number(req.params.id);
    const chosenMethod = req.body?.paymentMethod;

    const result = runInTransaction(db, () => {
      const sch = db.prepare('SELECT * FROM scheduled_orders WHERE id = ?').get(id);
      if (!sch) throw Object.assign(new Error('Encargo no encontrado.'), { status: 404 });
      if (sch.status !== 'scheduled') {
        throw Object.assign(new Error('Este encargo ya fue enviado al horno o cancelado.'), { status: 409 });
      }

      let items = [];
      try { items = JSON.parse(sch.items_json || '[]'); } catch { items = []; }
      if (items.length === 0) {
        throw Object.assign(new Error('El encargo no tiene ítems.'), { status: 400 });
      }

      const posSettings = getSetting(db, 'pos', {});
      const allowNeg = posSettings.allowNegativeStock !== false;
      const openSession = db.prepare("SELECT id FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1").get();
      const lastNum = db.prepare('SELECT COALESCE(MAX(order_number), 100) AS m FROM orders').get().m;
      const orderNumber = lastNum + 1;

      const payMethod = ['Efectivo', 'Transferencia / QR', 'Tarjeta'].includes(chosenMethod)
        ? chosenMethod
        : (['Efectivo', 'Transferencia / QR', 'Tarjeta'].includes(sch.payment_method) ? sch.payment_method : 'Efectivo');

      let subtotal = 0;
      const resolved = [];
      for (const it of items) {
        const prod = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(it.productId));
        if (!prod) continue;
        const qty = roundQty(it.qty);
        if (prod.track_stock && !allowNeg && prod.stock < qty) {
          throw Object.assign(new Error(`Stock insuficiente de ${prod.name}.`), { status: 409 });
        }
        const sub = Math.round(prod.price * qty);
        subtotal += sub;
        resolved.push({ prod, qty, unitPrice: prod.price, unitCost: Number(prod.franchise_cost) || 0, subtotal: sub });
      }
      if (resolved.length === 0) {
        throw Object.assign(new Error('No se encontraron los productos del encargo.'), { status: 400 });
      }

      const activeRules = db.prepare('SELECT * FROM promo_rules WHERE active = 1 ORDER BY id ASC').all();
      const promoEval = calculatePromos({
        items: resolved.map((r) => ({
          productId: r.prod.id,
          categoryId: r.prod.category_id,
          qty: r.qty,
          unitPrice: r.unitPrice,
          subtotal: r.subtotal
        })),
        rules: activeRules,
        paymentMethod: payMethod
      });
      const promoDiscount = Math.min(subtotal, promoEval.promoDiscount);
      const total = Math.max(0, subtotal - promoDiscount);

      const orderNote = [sch.note, `Encargo ${sch.pickup_time}`].filter(Boolean).join(' · ');
      const ordRes = db.prepare(`
        INSERT INTO orders (
          order_number, session_id, user_id, status, cooking, customer_name, note,
          subtotal, discount, promo_discount, promo_label, total, payment_method, payment_breakdown_json,
          cash_paid, change_amount
        ) VALUES (?, ?, ?, 'in_oven', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
      `).run(
        orderNumber,
        openSession ? openSession.id : null,
        req.user.id,
        sch.cooking || 'Horneadas',
        sch.customer_name || '',
        orderNote,
        subtotal,
        promoDiscount,
        promoDiscount,
        promoEval.promoLabel || '',
        total,
        payMethod,
        JSON.stringify({ [payMethod]: total })
      );
      const orderId = Number(ordRes.lastInsertRowid);

      const insItem = db.prepare(`
        INSERT INTO order_items (order_id, product_id, product_name, product_code, unit_price, unit_cost, qty, unit_type, subtotal)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const updStock = db.prepare("UPDATE products SET stock = ?, updated_at = datetime('now', 'localtime') WHERE id = ?");
      const insMov = db.prepare(`
        INSERT INTO stock_movements (
          product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty, units_per_box_used, reason, note, stock_after
        ) VALUES (?, ?, ?, 'sale', ?, 'unit', ?, 1, ?, '', ?)
      `);

      for (const r of resolved) {
        insItem.run(orderId, r.prod.id, r.prod.name, r.prod.code, r.unitPrice, r.unitCost, r.qty, r.prod.unit_type || 'unit', r.subtotal);
        if (r.prod.track_stock) {
          const nextStock = roundQty(r.prod.stock - r.qty);
          updStock.run(nextStock, r.prod.id);
          insMov.run(r.prod.id, req.user.id, orderId, -r.qty, r.qty, `Encargo #${orderNumber}`, nextStock);
        }
      }

      db.prepare("UPDATE scheduled_orders SET status = 'sent_to_oven', order_id = ?, payment_status = 'paid', payment_method = ? WHERE id = ?")
        .run(orderId, payMethod, id);

      return {
        scheduled: mapScheduled(db.prepare('SELECT * FROM scheduled_orders WHERE id = ?').get(id)),
        orderId,
        orderNumber
      };
    });

    res.json({ ok: true, ...result });
  });

  router.post('/scheduled-orders/:id/cancel', auth, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM scheduled_orders WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Encargo no encontrado.' });
    if (existing.status !== 'scheduled') {
      return res.status(409).json({ error: 'Este encargo ya no está pendiente.' });
    }
    db.prepare("UPDATE scheduled_orders SET status = 'cancelled' WHERE id = ?").run(id);
    res.json({ ok: true });
  });

  return router;
}
