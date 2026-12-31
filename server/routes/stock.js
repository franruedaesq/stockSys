import { Router } from 'express';
import { getSetting, localDateString, localTimestamp, roundQty, runInTransaction } from '../db/database.js';
import { DEFAULT_POS_SETTINGS, DEFAULT_SHOP_SETTINGS } from '../db/seed.js';
import { requireAuth, requireDiscountAccess, requireStockAccess } from '../middleware/auth.js';
import { buildCustomerTicket, buildKitchenTicket, buildPrintableHtml } from '../services/escpos.js';
import { printDocument } from '../services/printer.js';
import { buildAiSkillPrompt, extractTextFromPdfBase64, parseRemitoDraft } from '../services/remitoParser.js';

function loadProductsForParser(db) {
  return db.prepare(`
    SELECT p.*, c.name AS category_name, c.default_units_per_box
    FROM products p
    JOIN categories c ON c.id = p.category_id
    WHERE p.active = 1 AND c.active = 1
    ORDER BY p.sort_order ASC, p.id ASC
  `).all().map((r) => {
    let aliases = [];
    try { aliases = JSON.parse(r.aliases_json || '[]'); } catch { aliases = []; }
    const catBox = Math.max(1, Number(r.default_units_per_box) || 48);
    const ownBox = r.units_per_box ? Math.max(1, Number(r.units_per_box)) : null;
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      description: r.description,
      stock: r.stock,
      trackStock: Boolean(r.track_stock),
      isBestSeller: Boolean(r.is_best_seller),
      aliases,
      barcode: r.barcode || '',
      unitType: r.unit_type === 'kg' ? 'kg' : 'unit',
      unitsPerBox: ownBox,
      categoryUnitsPerBox: catBox,
      effectiveUnitsPerBox: ownBox || catBox,
      active: Boolean(r.active)
    };
  });
}

export function createStockRouter(db, runtime = {}) {
  const router = Router();
  const auth = requireAuth(db);
  const canStock = requireStockAccess;
  const canDiscount = requireDiscountAccess;

  // Stock summary with current-month movements
  router.get('/stock/summary', auth, (req, res) => {
    const today = localDateString();
    const defaultFrom = `${today.slice(0, 7)}-01`;
    const from = String(req.query.from || defaultFrom);
    const to = String(req.query.to || today);
    const fromTs = `${from} 00:00:00`;
    const toTs = `${to} 23:59:59`;

    const rows = db.prepare(`
      SELECT
        p.id, p.code, p.name, p.stock, p.low_stock_threshold, p.track_stock, p.price, p.active,
        p.franchise_cost, p.target_stock, p.units_per_box, p.is_consignment, p.uses_freezer, p.barcode, p.unit_type,
        c.name AS category_name, c.color_hex, c.default_units_per_box,
        COALESCE(SUM(CASE WHEN sm.type = 'in' AND sm.created_at BETWEEN ? AND ? THEN sm.qty_delta ELSE 0 END), 0) AS total_in,
        COALESCE(SUM(CASE WHEN sm.type = 'sale' AND sm.created_at BETWEEN ? AND ? THEN ABS(sm.qty_delta) ELSE 0 END), 0) AS total_sold,
        COALESCE(SUM(CASE WHEN sm.type = 'waste' AND sm.created_at BETWEEN ? AND ? THEN ABS(sm.qty_delta) ELSE 0 END), 0) AS total_waste,
        COALESCE(SUM(CASE WHEN sm.type = 'adjustment' AND sm.created_at BETWEEN ? AND ? THEN sm.qty_delta ELSE 0 END), 0) AS total_adj,
        COALESCE(SUM(CASE WHEN sm.type = 'cancel_return' AND sm.created_at BETWEEN ? AND ? THEN sm.qty_delta ELSE 0 END), 0) AS total_return
      FROM products p
      JOIN categories c ON c.id = p.category_id
      LEFT JOIN stock_movements sm ON sm.product_id = p.id
      WHERE p.active = 1
      GROUP BY p.id
      ORDER BY p.sort_order ASC, p.id ASC
    `).all(fromTs, toTs, fromTs, toTs, fromTs, toTs, fromTs, toTs, fromTs, toTs);

    const items = rows.map((r) => {
      let status = 'ok';
      if (!r.track_stock) status = 'untracked';
      else if (r.stock < 0) status = 'negative';
      else if (r.stock === 0) status = 'out';
      else if (r.stock <= r.low_stock_threshold) status = 'low';

      const catBox = Math.max(1, Number(r.default_units_per_box) || 48);
      const ownBox = r.units_per_box ? Math.max(1, Number(r.units_per_box)) : null;

      return {
        id: r.id,
        code: r.code,
        name: r.name,
        categoryName: r.category_name,
        colorHex: r.color_hex,
        price: r.price,
        franchiseCost: Number(r.franchise_cost) || 0,
        targetStock: Number(r.target_stock) || 0,
        unitsPerBox: ownBox,
        effectiveUnitsPerBox: ownBox || catBox,
        isConsignment: Boolean(r.is_consignment),
        usesFreezer: Boolean(r.uses_freezer),
        barcode: r.barcode || '',
        unitType: r.unit_type === 'kg' ? 'kg' : 'unit',
        stock: roundQty(r.stock),
        lowStockThreshold: roundQty(r.low_stock_threshold),
        trackStock: Boolean(r.track_stock),
        status,
        totalIn: roundQty(r.total_in),
        totalSold: roundQty(r.total_sold),
        totalWaste: roundQty(r.total_waste),
        totalAdj: roundQty(r.total_adj),
        totalReturn: roundQty(r.total_return)
      };
    });

    res.json({
      from,
      to,
      totalUnits: items.filter((i) => i.trackStock).reduce((acc, i) => acc + i.stock, 0),
      lowCount: items.filter((i) => i.status === 'low').length,
      outCount: items.filter((i) => i.status === 'out').length,
      negativeCount: items.filter((i) => i.status === 'negative').length,
      items
    });
  });

  // Add stock (single or batch), by unit, dozen or box (with optional u./caja override)
  router.post('/stock/in', auth, canStock, (req, res) => {
    const body = req.body || {};
    const entries = Array.isArray(body.items) && body.items.length > 0
      ? body.items
      : [{
          productId: body.productId,
          qty: body.qty,
          unitMode: body.unitMode || 'unit',
          unitsPerBox: body.unitsPerBox
        }];

    const reason = String(body.reason || 'Ingreso de stock').trim();
    const note = String(body.note || '').trim();
    const remitoNumber = String(body.remitoNumber || '').trim();
    const supplier = String(body.supplier || '').trim();
    const remitoDate = String(body.remitoDate || '').trim();
    const receiptTotal = Math.max(0, Math.round(Number(body.receiptTotal) || 0));
    const paymentStatus = body.paymentStatus === 'pending' ? 'pending' : 'paid';

    const validEntries = entries.filter((e) => Number(e.productId) > 0 && Number(e.qty) > 0);
    if (validEntries.length === 0) {
      return res.status(400).json({ error: 'Ingresá al menos un producto con cantidad mayor a 0.' });
    }

    const results = runInTransaction(db, () => {
      let receiptId = null;
      if (remitoNumber || supplier || receiptTotal > 0 || paymentStatus === 'pending') {
        const recRes = db.prepare(`
          INSERT INTO stock_receipts (remito_number, supplier, remito_date, total_amount, payment_status, paid_at, note, user_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          remitoNumber,
          supplier || 'Sin proveedor',
          remitoDate || localDateString(),
          receiptTotal,
          paymentStatus,
          paymentStatus === 'paid' ? localTimestamp() : null,
          note,
          req.user.id
        );
        receiptId = Number(recRes.lastInsertRowid);
      }

      const out = [];
      for (const entry of validEntries) {
        const product = db.prepare(`
          SELECT p.id, p.name, p.stock, p.units_per_box, p.unit_type, c.default_units_per_box
          FROM products p
          JOIN categories c ON c.id = p.category_id
          WHERE p.id = ?
        `).get(Number(entry.productId));
        if (!product) {
          throw Object.assign(new Error('Producto no encontrado.'), { status: 404 });
        }
        const unitMode = entry.unitMode === 'box' ? 'box' : entry.unitMode === 'dozen' ? 'dozen' : 'unit';
        const isKgUnit = product.unit_type === 'kg' && unitMode === 'unit';
        const rawQty = isKgUnit ? roundQty(entry.qty) : Math.floor(Number(entry.qty));
        const defaultUpb = Math.max(1, Number(product.units_per_box || product.default_units_per_box) || 48);
        const overrideUpb = entry.unitsPerBox && Number(entry.unitsPerBox) > 0
          ? Math.max(1, Math.floor(Number(entry.unitsPerBox)))
          : defaultUpb;

        let unitsPerBoxUsed = 1;
        let delta = rawQty;
        if (unitMode === 'box') {
          unitsPerBoxUsed = overrideUpb;
          delta = roundQty(rawQty * unitsPerBoxUsed);
        } else if (unitMode === 'dozen') {
          unitsPerBoxUsed = 12;
          delta = roundQty(rawQty * 12);
        }

        const newStock = roundQty(product.stock + delta);

        db.prepare("UPDATE products SET stock = ?, updated_at = datetime('now', 'localtime') WHERE id = ?")
          .run(newStock, product.id);
        db.prepare(`
          INSERT INTO stock_movements (
            product_id, user_id, order_id, receipt_id, type, qty_delta, unit_mode, raw_qty, units_per_box_used,
            remito_number, supplier, remito_date, reason, note, stock_after
          ) VALUES (?, ?, NULL, ?, 'in', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(product.id, req.user.id, receiptId, delta, unitMode, rawQty, unitsPerBoxUsed, remitoNumber, supplier, remitoDate, reason, note, newStock);

        out.push({
          productId: product.id,
          name: product.name,
          unitMode,
          rawQty,
          unitsPerBoxUsed,
          added: delta,
          stockAfter: newStock
        });
      }
      return out;
    });

    res.status(201).json({ ok: true, results });
  });

  // Bulk physical freezer count (boxes + loose)
  router.post('/stock/audit', auth, canStock, (req, res) => {
    const body = req.body || {};
    const items = Array.isArray(body.items) ? body.items : [];
    const reason = String(body.reason || 'Conteo físico freezer').trim();
    const note = String(body.note || '').trim();

    if (items.length === 0) {
      return res.status(400).json({ error: 'No hay productos para aplicar el conteo.' });
    }

    const results = runInTransaction(db, () => {
      const out = [];
      for (const entry of items) {
        const productId = Number(entry.productId);
        if (!productId) continue;
        const product = db.prepare(`
          SELECT p.id, p.name, p.stock, p.units_per_box, p.unit_type, c.default_units_per_box
          FROM products p
          JOIN categories c ON c.id = p.category_id
          WHERE p.id = ?
        `).get(productId);
        if (!product) continue;

        const defaultUpb = Math.max(1, Number(product.units_per_box || product.default_units_per_box) || 48);
        const upb = entry.unitsPerBox && Number(entry.unitsPerBox) > 0
          ? Math.max(1, Math.floor(Number(entry.unitsPerBox)))
          : defaultUpb;
        const isKg = product.unit_type === 'kg';

        let countedTotal;
        if (entry.countedTotal !== undefined && entry.countedTotal !== null && entry.countedTotal !== '') {
          countedTotal = Math.max(0, isKg ? roundQty(entry.countedTotal) : Math.floor(Number(entry.countedTotal)));
        } else {
          const boxes = Math.max(0, Math.floor(Number(entry.boxes) || 0));
          const loose = Math.max(0, isKg ? roundQty(entry.loose) : Math.floor(Number(entry.loose) || 0));
          countedTotal = roundQty(boxes * upb + loose);
        }

        const delta = roundQty(countedTotal - product.stock);
        if (delta === 0) {
          out.push({ productId: product.id, name: product.name, previousStock: product.stock, stockAfter: countedTotal, delta: 0 });
          continue;
        }

        db.prepare("UPDATE products SET stock = ?, updated_at = datetime('now', 'localtime') WHERE id = ?")
          .run(countedTotal, product.id);
        db.prepare(`
          INSERT INTO stock_movements (
            product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty, units_per_box_used, reason, note, stock_after
          ) VALUES (?, ?, NULL, 'adjustment', ?, 'unit', ?, ?, ?, ?, ?)
        `).run(product.id, req.user.id, delta, countedTotal, upb, reason, note, countedTotal);

        out.push({ productId: product.id, name: product.name, previousStock: product.stock, stockAfter: countedTotal, delta });
      }
      return out;
    });

    res.status(201).json({
      ok: true,
      changedCount: results.filter((r) => r.delta !== 0).length,
      results
    });
  });

  // Parse remito / CSV / JSON / offline PDF into editable draft (no DB writes)
  router.post('/stock/parse-remito', auth, canStock, async (req, res) => {
    const { text = '', pdfBase64 = '', format = 'auto', defaultUnitMode = 'box' } = req.body || {};
    const products = loadProductsForParser(db);
    let sourceText = String(text || '');
    let usedPdf = false;

    try {
      if (pdfBase64) {
        sourceText = await extractTextFromPdfBase64(pdfBase64);
        usedPdf = true;
      }
      const parsed = parseRemitoDraft({
        text: sourceText,
        format: usedPdf && format === 'auto' ? 'text' : format,
        products,
        defaultUnitMode: ['box', 'dozen', 'unit'].includes(defaultUnitMode) ? defaultUnitMode : 'box'
      });
      res.json({ ok: true, usedPdf, extractedPreview: usedPdf ? sourceText.slice(0, 1200) : undefined, ...parsed });
    } catch (err) {
      res.status(400).json({ error: `No se pudo leer el borrador: ${err.message}` });
    }
  });

  // Ready-to-copy AI prompt/skill with live catalog
  router.get('/stock/ai-prompt', auth, canStock, (req, res) => {
    const mode = req.query.mode === 'audit' ? 'audit' : 'intake';
    const shop = getSetting(db, 'shop', DEFAULT_SHOP_SETTINGS);
    const products = loadProductsForParser(db);
    const prompt = buildAiSkillPrompt(shop.name || 'StockSys', products, mode);
    res.json({ mode, prompt });
  });

  // Reorder suggestion + ready-to-copy WhatsApp message
  router.get('/stock/reorder-suggestion', auth, canStock, (req, res) => {
    const days = Math.max(1, Math.min(90, Number(req.query.days) || 14));
    const coverDays = Math.max(1, Math.min(30, Number(req.query.coverDays) || 7));
    const sinceDate = new Date(Date.now() - days * 86400000);
    const y = sinceDate.getFullYear();
    const m = String(sinceDate.getMonth() + 1).padStart(2, '0');
    const d = String(sinceDate.getDate()).padStart(2, '0');
    const sinceTs = `${y}-${m}-${d} 00:00:00`;

    const shop = getSetting(db, 'shop', DEFAULT_SHOP_SETTINGS);
    const rows = db.prepare(`
      SELECT
        p.id, p.code, p.name, p.stock, p.target_stock, p.low_stock_threshold, p.units_per_box,
        p.is_consignment, p.uses_freezer, c.name AS category_name, c.default_units_per_box,
        COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.qty ELSE 0 END), 0) AS sold_recent
      FROM products p
      JOIN categories c ON c.id = p.category_id
      LEFT JOIN order_items oi ON oi.product_id = p.id
      LEFT JOIN orders o ON o.id = oi.order_id AND o.status != 'cancelled' AND o.created_at >= ?
      WHERE p.active = 1 AND p.track_stock = 1
      GROUP BY p.id
      ORDER BY p.sort_order ASC, p.id ASC
    `).all(sinceTs);

    const items = rows.map((r) => {
      const upb = Math.max(1, Number(r.units_per_box || r.default_units_per_box) || 48);
      const dailyAvg = r.sold_recent / days;
      const autoTarget = Math.ceil(dailyAvg * coverDays);
      const targetUnits = r.target_stock > 0 ? r.target_stock : autoTarget;
      const shortageUnits = Math.max(0, targetUnits - r.stock);
      const suggestedBoxes = shortageUnits > 0 ? Math.ceil(shortageUnits / upb) : 0;

      return {
        productId: r.id,
        code: r.code,
        name: r.name,
        categoryName: r.category_name,
        currentStock: r.stock,
        targetStock: targetUnits,
        targetSource: r.target_stock > 0 ? 'manual' : 'sales',
        soldRecent: r.sold_recent,
        unitsPerBox: upb,
        shortageUnits,
        suggestedBoxes,
        isConsignment: Boolean(r.is_consignment),
        usesFreezer: Boolean(r.uses_freezer)
      };
    });

    const lines = items
      .filter((i) => i.suggestedBoxes > 0)
      .map((i) => `- ${i.suggestedBoxes} ${i.suggestedBoxes === 1 ? 'caja' : 'cajas'} de ${i.name} (${i.suggestedBoxes * i.unitsPerBox} u.)`);

    const whatsappText = lines.length > 0
      ? `Hola! Te paso pedido para ${shop.name || 'el local'}:\n${lines.join('\n')}\nGracias!`
      : `Hola! Por el momento ${shop.name || 'el local'} está cubierto de stock.`;

    res.json({ days, coverDays, items, whatsappText });
  });

  // Register waste / internal consumption (single item, backward-compatible)
  router.post('/stock/waste', auth, canStock, canDiscount, (req, res) => {
    const { productId, qty, reason = 'Rotura / Quemada', note = '' } = req.body || {};
    const numQty = Number(qty);
    if (!Number(productId) || !Number.isFinite(numQty) || numQty <= 0) {
      return res.status(400).json({ error: 'Elegí un producto y una cantidad válida mayor a 0.' });
    }

    const result = runInTransaction(db, () => {
      const product = db.prepare('SELECT id, name, stock, unit_type FROM products WHERE id = ?').get(Number(productId));
      if (!product) {
        throw Object.assign(new Error('Producto no encontrado.'), { status: 404 });
      }
      const rawQty = product.unit_type === 'kg' ? roundQty(numQty) : Math.floor(numQty);
      if (rawQty <= 0) {
        throw Object.assign(new Error('Cantidad inválida.'), { status: 400 });
      }
      const delta = -roundQty(Math.min(rawQty, Math.max(0, product.stock)));
      if (product.stock <= 0) {
        throw Object.assign(new Error(`${product.name} ya tiene stock 0.`), { status: 400 });
      }
      const newStock = roundQty(product.stock + delta);
      db.prepare("UPDATE products SET stock = ?, updated_at = datetime('now', 'localtime') WHERE id = ?")
        .run(newStock, product.id);
      db.prepare(`
        INSERT INTO stock_movements (
          product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty, units_per_box_used, reason, note, stock_after
        ) VALUES (?, ?, NULL, 'waste', ?, 'unit', ?, 1, ?, ?, ?)
      `).run(product.id, req.user.id, delta, Math.abs(delta), String(reason).trim(), String(note).trim(), newStock);
      return { productId: product.id, name: product.name, removed: Math.abs(delta), stockAfter: newStock };
    });

    res.status(201).json({ ok: true, result });
  });

  // Multi-item Salida sin venta ($0) — deducts stock without adding Cash revenue, average ticket, or consignment sales
  router.post('/stock/outflow', auth, canDiscount, async (req, res, next) => {
    try {
      const {
        items = [],
        reason = 'Regalo / Cortesía',
        note = '',
        cooking = 'Horneadas',
        customerName = '',
        printTicket = false,
        printKitchen = false,
        skipPrint = false
      } = req.body || {};

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'Agregá al menos un producto para registrar la salida sin venta.' });
      }
      const cleanReason = String(reason || '').trim() || 'Regalo / Cortesía';
      const cleanNote = String(note || '').trim();
      const cleanCooking = cooking === 'Crudas' ? 'Crudas' : 'Horneadas';
      const cleanCustomer = String(customerName || '').trim();

      const { results, ticketOrder, totalUnits, regularValue } = runInTransaction(db, () => {
        const posSettings = { ...DEFAULT_POS_SETTINGS, ...(getSetting(db, 'pos', {}) || {}) };
        const allowNegativeStock = posSettings.allowNegativeStock !== false;
        const enableDecimalQty = Boolean(posSettings.enableDecimalQty);

        const outResults = [];
        const ticketItems = [];
        let subtotal = 0;
        let unitsSum = 0;

        for (const entry of items) {
          const rawQtyNum = Number(entry?.qty);
          if (!Number(entry?.productId) || !Number.isFinite(rawQtyNum) || rawQtyNum <= 0) {
            throw Object.assign(new Error('Cantidad inválida en la salida sin venta.'), { status: 400 });
          }
          const product = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(entry.productId));
          if (!product) {
            throw Object.assign(new Error('Producto no encontrado.'), { status: 404 });
          }
          const isKg = enableDecimalQty && product.unit_type === 'kg';
          if (!isKg && !Number.isInteger(roundQty(rawQtyNum))) {
            throw Object.assign(new Error(`${product.name} solo admite cantidades enteras.`), { status: 400 });
          }
          const qty = isKg ? roundQty(rawQtyNum) : Math.floor(rawQtyNum);
          if (qty <= 0) {
            throw Object.assign(new Error('Cantidad inválida en la salida sin venta.'), { status: 400 });
          }
          if (product.track_stock && !allowNegativeStock && product.stock < qty) {
            throw Object.assign(
              new Error(`Stock insuficiente de ${product.name}. Hay ${roundQty(product.stock)} en freezer.`),
              { status: 409 }
            );
          }

          let stockAfter = roundQty(product.stock);
          if (product.track_stock) {
            stockAfter = roundQty(product.stock - qty);
            db.prepare("UPDATE products SET stock = ?, updated_at = datetime('now', 'localtime') WHERE id = ?")
              .run(stockAfter, product.id);
          }
          db.prepare(`
            INSERT INTO stock_movements (
              product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty, units_per_box_used, reason, note, stock_after
            ) VALUES (?, ?, NULL, 'waste', ?, 'unit', ?, 1, ?, ?, ?)
          `).run(product.id, req.user.id, -qty, qty, cleanReason, cleanNote, stockAfter);

          const itemSub = Math.round(product.price * qty);
          subtotal += itemSub;
          unitsSum = roundQty(unitsSum + qty);
          outResults.push({
            productId: product.id,
            code: product.code,
            name: product.name,
            removed: qty,
            stockAfter
          });
          ticketItems.push({
            product_id: product.id,
            product_code: product.code,
            product_name: product.name,
            unit_price: product.price,
            qty,
            unit_type: product.unit_type === 'kg' ? 'kg' : 'unit',
            subtotal: itemSub
          });
        }

        const virtualOrder = {
          id: null,
          order_number: 'S/V',
          created_at: localTimestamp(),
          cooking: cleanCooking,
          customer_name: cleanCustomer,
          note: [cleanReason, cleanNote].filter(Boolean).join(' · '),
          subtotal,
          promo_discount: 0,
          promo_label: '',
          manual_discount: subtotal,
          manual_discount_type: 'percent',
          manual_discount_value: 100,
          manual_discount_reason: cleanReason,
          discount: subtotal,
          total: 0,
          payment_method: 'Sin cargo ($0)',
          payment_breakdown: {},
          cash_paid: 0,
          change_amount: 0,
          is_outflow: true,
          outflow_reason: cleanReason,
          items: ticketItems,
          total_units: unitsSum
        };

        return { results: outResults, ticketOrder: virtualOrder, totalUnits: unitsSum, regularValue: subtotal };
      });

      const printResult = { kitchen: null, customer: null, warnings: [] };
      if (!skipPrint && (printTicket || printKitchen)) {
        const printerCfg = getSetting(db, 'printer', {});
        const shopCfg = getSetting(db, 'shop', {});
        if (printerCfg.mode && printerCfg.mode !== 'preview') {
          if (printKitchen) {
            try {
              const buf = buildKitchenTicket(ticketOrder, printerCfg, shopCfg);
              const html = buildPrintableHtml(ticketOrder, shopCfg, printerCfg, 'kitchen');
              printResult.kitchen = await printDocument({ printerConfig: printerCfg, rawBuffer: buf, html, runtime });
            } catch (err) {
              printResult.warnings.push(`Comanda horno: ${err.message}`);
            }
          }
          if (printTicket) {
            try {
              const buf = buildCustomerTicket(ticketOrder, shopCfg, printerCfg);
              const html = buildPrintableHtml(ticketOrder, shopCfg, printerCfg, 'customer');
              printResult.customer = await printDocument({ printerConfig: printerCfg, rawBuffer: buf, html, runtime });
            } catch (err) {
              printResult.warnings.push(`Ticket $0: ${err.message}`);
            }
          }
        }
      }

      runtime.logger?.info('stock', `Salida sin venta (${cleanReason}): ${totalUnits} u. (valor ref. $${regularValue})`, {
        user: req.user,
        meta: { reason: cleanReason, totalUnits, regularValue }
      });

      return res.status(201).json({
        ok: true,
        reason: cleanReason,
        totalUnits,
        regularValue,
        results,
        ticketOrder,
        printResult
      });
    } catch (err) {
      return next(err);
    }
  });

  // Physical inventory adjustment
  router.post('/stock/adjust', auth, canStock, (req, res) => {
    const { productId, countedStock, reason = 'Conteo físico', note = '' } = req.body || {};
    const numCounted = Number(countedStock);
    if (!Number(productId) || !Number.isFinite(numCounted) || numCounted < 0) {
      return res.status(400).json({ error: 'Ingresá un conteo físico válido (0 o más).' });
    }

    const result = runInTransaction(db, () => {
      const product = db.prepare('SELECT id, name, stock, unit_type FROM products WHERE id = ?').get(Number(productId));
      if (!product) {
        throw Object.assign(new Error('Producto no encontrado.'), { status: 404 });
      }
      const counted = product.unit_type === 'kg' ? roundQty(numCounted) : Math.floor(numCounted);
      const delta = roundQty(counted - product.stock);
      if (delta === 0) {
        return { productId: product.id, name: product.name, previousStock: product.stock, stockAfter: counted, delta: 0 };
      }
      db.prepare("UPDATE products SET stock = ?, updated_at = datetime('now', 'localtime') WHERE id = ?")
        .run(counted, product.id);
      db.prepare(`
        INSERT INTO stock_movements (
          product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty, units_per_box_used, reason, note, stock_after
        ) VALUES (?, ?, NULL, 'adjustment', ?, 'unit', ?, 1, ?, ?, ?)
      `).run(product.id, req.user.id, delta, counted, String(reason).trim(), String(note).trim(), counted);
      return { productId: product.id, name: product.name, previousStock: product.stock, stockAfter: counted, delta };
    });

    res.status(201).json({ ok: true, result });
  });

  // Movement history
  router.get('/stock/movements', auth, (req, res) => {
    const { productId, type, from, to, limit = 150 } = req.query;
    const clauses = [];
    const params = [];

    if (productId) {
      clauses.push('sm.product_id = ?');
      params.push(Number(productId));
    }
    if (type) {
      clauses.push('sm.type = ?');
      params.push(String(type));
    }
    if (from) {
      clauses.push('sm.created_at >= ?');
      params.push(`${from} 00:00:00`);
    }
    if (to) {
      clauses.push('sm.created_at <= ?');
      params.push(`${to} 23:59:59`);
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const lim = Math.min(500, Math.max(10, Number(limit) || 150));

    const rows = db.prepare(`
      SELECT sm.*, p.name AS product_name, p.code AS product_code, u.name AS user_name
      FROM stock_movements sm
      JOIN products p ON p.id = sm.product_id
      LEFT JOIN users u ON u.id = sm.user_id
      ${where}
      ORDER BY sm.id DESC
      LIMIT ?
    `).all(...params, lim);

    res.json(rows.map((r) => ({
      id: r.id,
      productId: r.product_id,
      productName: r.product_name,
      productCode: r.product_code,
      userName: r.user_name || 'Sistema',
      orderId: r.order_id,
      type: r.type,
      qtyDelta: roundQty(r.qty_delta),
      unitMode: r.unit_mode,
      rawQty: roundQty(r.raw_qty),
      unitsPerBoxUsed: Number(r.units_per_box_used) || 1,
      remitoNumber: r.remito_number || '',
      supplier: r.supplier || '',
      remitoDate: r.remito_date || '',
      reason: r.reason,
      note: r.note,
      stockAfter: roundQty(r.stock_after),
      createdAt: r.created_at
    })));
  });

  // Supplier receipts ledger (used when enableSupplierLedger is ON)
  router.get('/stock/receipts', auth, (req, res) => {
    const rows = db.prepare(`
      SELECT sr.*, u.name AS user_name
      FROM stock_receipts sr
      LEFT JOIN users u ON u.id = sr.user_id
      ORDER BY sr.id DESC
      LIMIT 150
    `).all();
    const debtMap = new Map();
    for (const r of rows) {
      if (r.payment_status === 'pending') {
        const sup = r.supplier || 'Sin proveedor';
        const prev = debtMap.get(sup) || { supplier: sup, pendingCount: 0, pendingTotal: 0 };
        prev.pendingCount += 1;
        prev.pendingTotal += Number(r.total_amount) || 0;
        debtMap.set(sup, prev);
      }
    }
    res.json({
      receipts: rows.map((r) => ({
        id: r.id,
        remitoNumber: r.remito_number || '',
        supplier: r.supplier || 'Sin proveedor',
        remitoDate: r.remito_date || '',
        totalAmount: Number(r.total_amount) || 0,
        paymentStatus: r.payment_status,
        paidAt: r.paid_at,
        note: r.note || '',
        userName: r.user_name || 'Sistema',
        createdAt: r.created_at
      })),
      debtBySupplier: Array.from(debtMap.values()).sort((a, b) => b.pendingTotal - a.pendingTotal),
      totalPendingDebt: Array.from(debtMap.values()).reduce((acc, d) => acc + d.pendingTotal, 0)
    });
  });

  router.patch('/stock/receipts/:id/pay', auth, canStock, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM stock_receipts WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Remito no encontrado.' });
    const nextStatus = req.body?.paymentStatus === 'pending' ? 'pending' : 'paid';
    db.prepare(`
      UPDATE stock_receipts
      SET payment_status = ?, paid_at = ?
      WHERE id = ?
    `).run(nextStatus, nextStatus === 'paid' ? localTimestamp() : null, id);
    const updated = db.prepare('SELECT * FROM stock_receipts WHERE id = ?').get(id);
    res.json({
      ok: true,
      receipt: {
        id: updated.id,
        paymentStatus: updated.payment_status,
        paidAt: updated.paid_at
      }
    });
  });

  return router;
}
