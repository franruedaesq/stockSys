import { Router } from 'express';
import { localDateString, roundQty } from '../db/database.js';
import { requireAuth, requireOwner } from '../middleware/auth.js';

function getReportData(db, from, to) {
  const fromTs = `${from} 00:00:00`;
  const toTs = `${to} 23:59:59`;

  const dFrom = new Date(`${from}T00:00:00`);
  const dTo = new Date(`${to}T00:00:00`);
  const periodDays = Math.max(1, Math.round((dTo - dFrom) / 86400000) + 1);
  const periodWeeks = periodDays / 7;

  const products = db.prepare(`
    SELECT p.id, p.code, p.name, p.stock, p.track_stock, p.price,
           p.franchise_cost, p.target_stock, p.units_per_box, p.is_consignment, p.uses_freezer, p.unit_type,
           c.name AS category_name, c.default_units_per_box
    FROM products p
    JOIN categories c ON c.id = p.category_id
    ORDER BY p.sort_order ASC, p.id ASC
  `).all();

  const beforeRows = db.prepare(`
    SELECT product_id, COALESCE(SUM(qty_delta), 0) AS net_before
    FROM stock_movements
    WHERE created_at < ?
    GROUP BY product_id
  `).all(fromTs);
  const beforeMap = Object.fromEntries(beforeRows.map((r) => [r.product_id, r.net_before]));

  const periodRows = db.prepare(`
    SELECT
      product_id,
      COALESCE(SUM(CASE WHEN type = 'in' THEN qty_delta ELSE 0 END), 0) AS entries,
      COALESCE(SUM(CASE WHEN type = 'sale' THEN ABS(qty_delta) ELSE 0 END), 0) AS sales,
      COALESCE(SUM(CASE WHEN type = 'waste' THEN ABS(qty_delta) ELSE 0 END), 0) AS waste,
      COALESCE(SUM(CASE WHEN type = 'adjustment' THEN qty_delta ELSE 0 END), 0) AS adjustments,
      COALESCE(SUM(CASE WHEN type = 'cancel_return' THEN qty_delta ELSE 0 END), 0) AS returns
    FROM stock_movements
    WHERE created_at BETWEEN ? AND ?
    GROUP BY product_id
  `).all(fromTs, toTs);
  const periodMap = Object.fromEntries(periodRows.map((r) => [r.product_id, r]));

  const stockBalance = products.map((p) => {
    const opening = roundQty(beforeMap[p.id] || 0);
    const m = periodMap[p.id] || { entries: 0, sales: 0, waste: 0, adjustments: 0, returns: 0 };
    const entries = roundQty(m.entries);
    const sales = roundQty(m.sales);
    const waste = roundQty(m.waste);
    const adjustments = roundQty(m.adjustments);
    const returns = roundQty(m.returns);
    const closing = roundQty(opening + entries - sales - waste + adjustments + returns);
    return {
      productId: p.id,
      code: p.code,
      name: p.name,
      categoryName: p.category_name,
      unitType: p.unit_type === 'kg' ? 'kg' : 'unit',
      trackStock: Boolean(p.track_stock),
      opening,
      entries,
      sales,
      waste,
      adjustments,
      returns,
      closing,
      currentStock: roundQty(p.stock)
    };
  });

  // Ranking & revenue by product (excluding cancelled orders)
  const ranking = db.prepare(`
    SELECT
      oi.product_id AS productId,
      oi.product_code AS code,
      oi.product_name AS name,
      SUM(oi.qty) AS unitsSold,
      SUM(oi.subtotal) AS revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.status != 'cancelled' AND o.created_at BETWEEN ? AND ?
    GROUP BY oi.product_id, oi.product_code, oi.product_name
    ORDER BY unitsSold DESC, revenue DESC
  `).all(fromTs, toTs);

  // Orders & payment breakdown + sales channel breakdown
  const orders = db.prepare(`
    SELECT id, order_number, total, discount, promo_discount, manual_discount, status, payment_method, payment_breakdown_json,
           channel_name, channel_adjustment_amount, created_at
    FROM orders
    WHERE created_at BETWEEN ? AND ?
    ORDER BY created_at ASC
  `).all(fromTs, toTs);

  const byPayment = { Efectivo: 0, 'Transferencia / QR': 0, Tarjeta: 0 };
  const channelMap = new Map();
  const dailyMap = new Map();
  let totalRevenue = 0;
  let totalOrders = 0;
  let cancelledOrders = 0;
  let totalDiscounts = 0;
  let promoDiscounts = 0;
  let manualDiscounts = 0;

  for (const o of orders) {
    if (o.status === 'cancelled') {
      cancelledOrders += 1;
      continue;
    }
    totalOrders += 1;
    totalRevenue += o.total;
    totalDiscounts += o.discount || 0;
    promoDiscounts += Number(o.promo_discount) || 0;
    manualDiscounts += Number(o.manual_discount) || 0;

    const chName = o.channel_name || 'Mostrador';
    const prevCh = channelMap.get(chName) || { channelName: chName, orders: 0, revenue: 0, adjustmentTotal: 0 };
    prevCh.orders += 1;
    prevCh.revenue += o.total;
    prevCh.adjustmentTotal += Number(o.channel_adjustment_amount) || 0;
    channelMap.set(chName, prevCh);

    const day = String(o.created_at).slice(0, 10);
    const prev = dailyMap.get(day) || { date: day, orders: 0, revenue: 0 };
    prev.orders += 1;
    prev.revenue += o.total;
    dailyMap.set(day, prev);

    try {
      const bd = JSON.parse(o.payment_breakdown_json || '{}');
      for (const [m, amt] of Object.entries(bd)) {
        if (byPayment[m] !== undefined) byPayment[m] += Number(amt) || 0;
      }
    } catch {
      if (byPayment[o.payment_method] !== undefined) byPayment[o.payment_method] += o.total;
    }
  }

  const totalUnitsSold = roundQty(ranking.reduce((acc, r) => acc + r.unitsSold, 0));
  const totalExpenses = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS s FROM cash_expenses WHERE created_at BETWEEN ? AND ?
  `).get(fromTs, toTs).s;

  // Historical unit_cost snapshot per product for consignment settlement
  const oiStatsRows = db.prepare(`
    SELECT
      oi.product_id,
      SUM(oi.qty) AS net_sold_units,
      SUM(oi.subtotal) AS gross_revenue,
      SUM(oi.qty * oi.unit_cost) AS franchise_due
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.status != 'cancelled' AND o.created_at BETWEEN ? AND ?
    GROUP BY oi.product_id
  `).all(fromTs, toTs);
  const oiStatsMap = Object.fromEntries(oiStatsRows.map((r) => [r.product_id, r]));

  const consignmentItems = products
    .filter((p) => Boolean(p.is_consignment))
    .map((p) => {
      const m = periodMap[p.id] || { entries: 0, sales: 0, waste: 0, adjustments: 0, returns: 0 };
      const st = oiStatsMap[p.id] || { net_sold_units: 0, gross_revenue: 0, franchise_due: 0 };
      const netSoldUnits = Number(st.net_sold_units) || 0;
      const grossRevenue = Number(st.gross_revenue) || 0;
      const franchiseDue = Number(st.franchise_due) || 0;
      const localProfit = grossRevenue - franchiseDue;
      return {
        productId: p.id,
        code: p.code,
        name: p.name,
        categoryName: p.category_name,
        currentCost: Number(p.franchise_cost) || 0,
        entries: m.entries,
        netSoldUnits,
        wasteUnits: m.waste,
        adjustmentUnits: m.adjustments,
        grossRevenue,
        franchiseDue,
        localProfit
      };
    });

  const consignmentTotals = consignmentItems.reduce(
    (acc, r) => ({
      entries: acc.entries + r.entries,
      netSoldUnits: acc.netSoldUnits + r.netSoldUnits,
      wasteUnits: acc.wasteUnits + r.wasteUnits,
      adjustmentUnits: acc.adjustmentUnits + r.adjustmentUnits,
      grossRevenue: acc.grossRevenue + r.grossRevenue,
      franchiseDue: acc.franchiseDue + r.franchiseDue,
      localProfit: acc.localProfit + r.localProfit
    }),
    { entries: 0, netSoldUnits: 0, wasteUnits: 0, adjustmentUnits: 0, grossRevenue: 0, franchiseDue: 0, localProfit: 0 }
  );

  // Freezer rotation & space analysis (uses_freezer = 1 only)
  const freezerProducts = products.filter((p) => Boolean(p.uses_freezer));
  const freezerTotalSold = freezerProducts.reduce(
    (acc, p) => acc + (Number(oiStatsMap[p.id]?.net_sold_units) || 0),
    0
  );

  const freezerItems = freezerProducts
    .map((p) => {
      const upb = Math.max(1, Number(p.units_per_box || p.default_units_per_box) || 48);
      const unitsSold = roundQty(oiStatsMap[p.id]?.net_sold_units || 0);
      const curStock = roundQty(p.stock);
      const targetStock = roundQty(p.target_stock || 0);
      const targetDiff = targetStock > 0 ? roundQty(curStock - targetStock) : null;
      const dailyAvg = unitsSold / periodDays;
      const weeklyAvgUnits = Number((unitsSold / periodWeeks).toFixed(1));
      const weeklyAvgBoxes = Number((weeklyAvgUnits / upb).toFixed(2));
      const currentBoxes = Number((curStock / upb).toFixed(2));
      const sharePercent = freezerTotalSold > 0 ? Number(((unitsSold / freezerTotalSold) * 100).toFixed(1)) : 0;
      const coverageDays = dailyAvg > 0 ? Math.max(0, Math.round(curStock / dailyAvg)) : null;
      const coverageWeeks = coverageDays !== null ? Number((coverageDays / 7).toFixed(1)) : null;

      let tier = 'none';
      if (unitsSold === 0) tier = 'none';
      else if (sharePercent >= 8) tier = 'high';
      else if (sharePercent >= 3) tier = 'medium';
      else tier = 'low';

      return {
        productId: p.id,
        code: p.code,
        name: p.name,
        categoryName: p.category_name,
        unitsPerBox: upb,
        currentStock: curStock,
        targetStock,
        targetDiff,
        currentBoxes,
        unitsSold,
        weeklyAvgUnits,
        weeklyAvgBoxes,
        coverageDays,
        coverageWeeks,
        sharePercent,
        tier
      };
    })
    .sort((a, b) => b.unitsSold - a.unitsSold || b.currentStock - a.currentStock);

  // Non-sale outflows (waste / cortesía / rota de fábrica / consumo interno) breakdown by reason
  const outflowRows = db.prepare(`
    SELECT sm.id, sm.product_id, sm.qty_delta, sm.reason, sm.note, sm.created_at,
           p.name AS product_name, p.code AS product_code, p.price AS unit_price,
           u.name AS user_name
    FROM stock_movements sm
    JOIN products p ON p.id = sm.product_id
    LEFT JOIN users u ON u.id = sm.user_id
    WHERE sm.type = 'waste' AND sm.created_at BETWEEN ? AND ?
    ORDER BY sm.id DESC
  `).all(fromTs, toTs);

  const outflowReasonMap = new Map();
  let outflowTotalUnits = 0;
  let outflowTotalValue = 0;
  for (const row of outflowRows) {
    const qty = roundQty(Math.abs(Number(row.qty_delta) || 0));
    const val = Math.round(qty * (Number(row.unit_price) || 0));
    const reasonKey = String(row.reason || '').trim() || 'Sin motivo';
    const prev = outflowReasonMap.get(reasonKey) || { reason: reasonKey, units: 0, estimatedValue: 0, count: 0 };
    prev.units = roundQty(prev.units + qty);
    prev.estimatedValue += val;
    prev.count += 1;
    outflowReasonMap.set(reasonKey, prev);
    outflowTotalUnits = roundQty(outflowTotalUnits + qty);
    outflowTotalValue += val;
  }

  return {
    from,
    to,
    periodDays,
    kpis: {
      totalRevenue,
      totalOrders,
      cancelledOrders,
      totalUnitsSold,
      avgTicket: totalOrders > 0 ? Math.round(totalRevenue / totalOrders) : 0,
      totalDiscounts,
      promoDiscounts,
      manualDiscounts,
      totalExpenses,
      netCashResult: totalRevenue - totalExpenses
    },
    outflows: {
      totalUnits: outflowTotalUnits,
      totalEstimatedValue: outflowTotalValue,
      totalCount: outflowRows.length,
      byReason: Array.from(outflowReasonMap.values()).sort((a, b) => b.units - a.units),
      recent: outflowRows.slice(0, 30).map((r) => ({
        id: r.id,
        productName: r.product_name,
        productCode: r.product_code,
        qty: roundQty(Math.abs(Number(r.qty_delta) || 0)),
        estimatedValue: Math.round(Math.abs(Number(r.qty_delta) || 0) * (Number(r.unit_price) || 0)),
        reason: r.reason || 'Sin motivo',
        note: r.note || '',
        userName: r.user_name || 'Sistema',
        createdAt: r.created_at
      }))
    },
    byPayment,
    byChannel: Array.from(channelMap.values()).sort((a, b) => b.revenue - a.revenue),
    dailySales: Array.from(dailyMap.values()),
    ranking,
    stockBalance,
    consignment: {
      items: consignmentItems,
      totals: consignmentTotals
    },
    freezerRotation: {
      totalUnitsSold: freezerTotalSold,
      totalCurrentUnits: freezerItems.reduce((acc, i) => acc + i.currentStock, 0),
      totalCurrentBoxes: Number(freezerItems.reduce((acc, i) => acc + i.currentBoxes, 0).toFixed(1)),
      items: freezerItems
    }
  };
}

function csvCell(val) {
  const s = String(val ?? '');
  if (s.includes(';') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function createReportsRouter(db) {
  const router = Router();
  const auth = requireAuth(db);

  function parseRange(query) {
    const today = localDateString();
    const defaultFrom = `${today.slice(0, 7)}-01`;
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(query.from || '')) ? String(query.from) : defaultFrom;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(query.to || '')) ? String(query.to) : today;
    return { from, to };
  }

  router.get('/reports/overview', auth, requireOwner, (req, res) => {
    const { from, to } = parseRange(req.query);
    res.json(getReportData(db, from, to));
  });

  // Day events (tags for weather, football match, holidays, Easter, etc.)
  router.get('/day-events', auth, (req, res) => {
    const rows = db.prepare('SELECT * FROM day_events ORDER BY event_date DESC, id DESC LIMIT 200').all();
    res.json(rows.map((r) => ({
      id: r.id,
      eventDate: r.event_date,
      tag: r.tag,
      note: r.note || '',
      createdAt: r.created_at
    })));
  });

  router.post('/day-events', auth, (req, res) => {
    const { eventDate, tag, note = '' } = req.body || {};
    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(eventDate || '')) ? String(eventDate) : localDateString();
    const cleanTag = String(tag || '').trim().slice(0, 60);
    if (!cleanTag) {
      return res.status(400).json({ error: 'Indicá una etiqueta de evento.' });
    }
    db.prepare(`
      INSERT INTO day_events (event_date, tag, note, user_id)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(event_date, tag) DO UPDATE SET note = excluded.note
    `).run(cleanDate, cleanTag, String(note || '').trim(), req.user.id);
    const saved = db.prepare('SELECT * FROM day_events WHERE event_date = ? AND tag = ?').get(cleanDate, cleanTag);
    res.status(201).json({
      id: saved.id,
      eventDate: saved.event_date,
      tag: saved.tag,
      note: saved.note || ''
    });
  });

  router.delete('/day-events/:id', auth, requireOwner, (req, res) => {
    db.prepare('DELETE FROM day_events WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  // Local Business Intelligence panel (100% offline, $0)
  router.get('/reports/intelligence', auth, requireOwner, (req, res) => {
    const today = localDateString();
    const d90 = new Date(Date.now() - 89 * 86400000);
    const defaultFrom = localDateString(d90);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? String(req.query.from) : defaultFrom;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? String(req.query.to) : today;
    const fromTs = `${from} 00:00:00`;
    const toTs = `${to} 23:59:59`;

    const orders = db.prepare(`
      SELECT id, total, customer_name, customer_id, created_at
      FROM orders
      WHERE status != 'cancelled' AND created_at BETWEEN ? AND ?
      ORDER BY created_at ASC
    `).all(fromTs, toTs);

    // 1. Heatmap: 7 days (Lun=0 .. Dom=6) x 4 slots
    const DAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
    const SLOTS = [
      { id: 'morning', label: 'Mañana (<12h)' },
      { id: 'lunch', label: 'Mediodía (12–15h)' },
      { id: 'afternoon', label: 'Tarde (15–19h)' },
      { id: 'night', label: 'Noche (19h+)' }
    ];
    const heatmap = DAYS.map((day) => ({
      day,
      slots: SLOTS.map((s) => ({ slot: s.id, label: s.label, orders: 0, revenue: 0 }))
    }));

    const dailyRevenue = new Map();
    const custMap = new Map();
    for (const o of orders) {
      const str = String(o.created_at || '');
      const datePart = str.slice(0, 10);
      const hour = Number(str.slice(11, 13)) || 0;
      const dt = new Date(`${datePart}T12:00:00`);
      const jsDay = dt.getDay(); // 0=Dom..6=Sab
      const monIdx = (jsDay + 6) % 7;
      const slotIdx = hour < 12 ? 0 : hour < 15 ? 1 : hour < 19 ? 2 : 3;
      heatmap[monIdx].slots[slotIdx].orders += 1;
      heatmap[monIdx].slots[slotIdx].revenue += Number(o.total) || 0;

      const prevD = dailyRevenue.get(datePart) || { date: datePart, orders: 0, revenue: 0 };
      prevD.orders += 1;
      prevD.revenue += Number(o.total) || 0;
      dailyRevenue.set(datePart, prevD);

      const cName = String(o.customer_name || '').trim();
      if (cName) {
        const key = cName.toLowerCase();
        const prevC = custMap.get(key) || { name: cName, orders: 0, totalSpent: 0 };
        prevC.orders += 1;
        prevC.totalSpent += Number(o.total) || 0;
        custMap.set(key, prevC);
      }
    }

    // 2. Monthly trend (last 6 months + current vs previous)
    const monthlyRows = db.prepare(`
      SELECT substr(created_at, 1, 7) AS ym, COUNT(*) AS orders, COALESCE(SUM(total), 0) AS revenue
      FROM orders
      WHERE status != 'cancelled'
      GROUP BY ym
      ORDER BY ym DESC
      LIMIT 6
    `).all().reverse();

    const curYm = today.slice(0, 7);
    const prevDate = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1);
    const prevYm = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;
    const curMonth = monthlyRows.find((m) => m.ym === curYm) || { ym: curYm, orders: 0, revenue: 0 };
    const prevMonth = monthlyRows.find((m) => m.ym === prevYm) || { ym: prevYm, orders: 0, revenue: 0 };
    const deltaPercent = prevMonth.revenue > 0
      ? Number((((curMonth.revenue - prevMonth.revenue) / prevMonth.revenue) * 100).toFixed(1))
      : null;

    // 3. Freezer recommendations
    const repData = getReportData(db, from, to);
    const freezerRecommendations = [];
    for (const item of repData.freezerRotation.items) {
      if (item.tier === 'none') {
        freezerRecommendations.push({
          type: 'sin_ventas',
          productName: item.name,
          code: item.code,
          currentStock: item.currentStock,
          targetStock: item.targetStock,
          message: `Sin ventas en el período (${item.currentStock} u. ocupando freezer). Evaluar discontinuar o reducir.`
        });
      } else if (item.tier === 'high' && item.coverageDays !== null && item.coverageDays < 7) {
        freezerRecommendations.push({
          type: 'subir_objetivo',
          productName: item.name,
          code: item.code,
          currentStock: item.currentStock,
          targetStock: item.targetStock,
          message: `Alta rotación (${item.sharePercent}%). Solo ${item.coverageDays} d de cobertura: conviene subir el stock objetivo.`
        });
      } else if (item.tier === 'low' && item.currentStock > 0) {
        freezerRecommendations.push({
          type: 'reducir_espacio',
          productName: item.name,
          code: item.code,
          currentStock: item.currentStock,
          targetStock: item.targetStock,
          message: `Baja rotación (${item.sharePercent}% de la venta). Candidata a ceder lugar en el freezer.`
        });
      }
    }

    // 4. Day events impact vs normal days
    const events = db.prepare('SELECT * FROM day_events ORDER BY event_date DESC, id DESC LIMIT 100').all();
    const taggedDates = new Set(events.map((e) => e.event_date));
    const normalDays = Array.from(dailyRevenue.values()).filter((d) => !taggedDates.has(d.date));
    const normalAvgRevenue = normalDays.length > 0
      ? Math.round(normalDays.reduce((a, d) => a + d.revenue, 0) / normalDays.length)
      : 0;

    const tagMap = new Map();
    for (const e of events) {
      const dayStat = dailyRevenue.get(e.event_date);
      if (!dayStat) continue;
      const prev = tagMap.get(e.tag) || { tag: e.tag, days: 0, totalRevenue: 0, totalOrders: 0 };
      prev.days += 1;
      prev.totalRevenue += dayStat.revenue;
      prev.totalOrders += dayStat.orders;
      tagMap.set(e.tag, prev);
    }
    const eventImpact = Array.from(tagMap.values()).map((t) => {
      const avgRevenue = Math.round(t.totalRevenue / t.days);
      const diffPct = normalAvgRevenue > 0 ? Number((((avgRevenue - normalAvgRevenue) / normalAvgRevenue) * 100).toFixed(1)) : null;
      return { ...t, avgRevenue, diffPct };
    }).sort((a, b) => b.avgRevenue - a.avgRevenue);

    // 5. Top customers
    const topCustomers = Array.from(custMap.values())
      .sort((a, b) => b.totalSpent - a.totalSpent)
      .slice(0, 10);

    // 6. BYO-AI analysis prompt ($0)
    const aiAnalysisPrompt = [
      `Analizá el rendimiento de mi local de empanadas entre ${from} y ${to} y sugerime decisiones prácticas de compras, stock de freezer y promociones:`,
      '',
      `- Ventas mes actual (${curYm}): $${curMonth.revenue.toLocaleString('es-AR')} (${curMonth.orders} pedidos)`,
      `- Mes anterior (${prevYm}): $${prevMonth.revenue.toLocaleString('es-AR')} (${prevMonth.orders} pedidos)${deltaPercent !== null ? ` [var: ${deltaPercent > 0 ? '+' : ''}${deltaPercent}%]` : ''}`,
      `- Promedio diario en días normales: $${normalAvgRevenue.toLocaleString('es-AR')}`,
      '',
      'Top variedades:',
      ...repData.ranking.slice(0, 8).map((r, i) => `${i + 1}. ${r.name}: ${r.unitsSold} u. ($${r.revenue.toLocaleString('es-AR')})`),
      '',
      ...(freezerRecommendations.length > 0 ? ['Alertas de freezer:', ...freezerRecommendations.slice(0, 8).map((r) => `- ${r.productName}: ${r.message}`), ''] : []),
      ...(eventImpact.length > 0 ? ['Impacto de eventos:', ...eventImpact.map((e) => `- ${e.tag}: prom. $${e.avgRevenue.toLocaleString('es-AR')}/día (${e.days} día/s)`), ''] : []),
      'Respondé en español rioplatense con 5 recomendaciones accionables y directas.'
    ].join('\n');

    res.json({
      from,
      to,
      slots: SLOTS,
      heatmap,
      monthlyTrend: {
        current: curMonth,
        previous: prevMonth,
        deltaPercent,
        series: monthlyRows
      },
      freezerRecommendations,
      normalAvgRevenue,
      dayEvents: events.map((e) => ({ id: e.id, eventDate: e.event_date, tag: e.tag, note: e.note || '' })),
      eventImpact,
      topCustomers,
      aiAnalysisPrompt
    });
  });

  router.get('/reports/export/stock.csv', auth, requireOwner, (req, res) => {
    const { from, to } = parseRange(req.query);
    const data = getReportData(db, from, to);
    const header = ['Codigo', 'Variedad', 'Categoria', 'Inicial', 'Entradas', 'Ventas', 'Mermas', 'Ajustes', 'Devoluciones', 'Final_Periodo', 'Stock_Actual'];
    const lines = [header.join(';')];
    for (const r of data.stockBalance) {
      lines.push([r.code, r.name, r.categoryName, r.opening, r.entries, r.sales, r.waste, r.adjustments, r.returns, r.closing, r.currentStock].map(csvCell).join(';'));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="balance-stock-${from}-a-${to}.csv"`);
    res.send('\ufeff' + lines.join('\r\n'));
  });

  router.get('/reports/export/sales.csv', auth, requireOwner, (req, res) => {
    const { from, to } = parseRange(req.query);
    const fromTs = `${from} 00:00:00`;
    const toTs = `${to} 23:59:59`;
    const rows = db.prepare(`
      SELECT o.order_number, o.created_at, o.status, o.cooking, o.customer_name,
             o.payment_method, o.subtotal, o.promo_discount, o.manual_discount, o.manual_discount_reason,
             o.discount, o.total, u.name AS user_name
      FROM orders o
      LEFT JOIN users u ON u.id = o.user_id
      WHERE o.created_at BETWEEN ? AND ?
      ORDER BY o.id ASC
    `).all(fromTs, toTs);

    const header = ['Pedido', 'Fecha_Hora', 'Estado', 'Coccion', 'Cliente', 'Medio_Pago', 'Subtotal', 'Promo', 'Descuento_Manual', 'Motivo_Descuento', 'Descuento_Total', 'Total', 'Usuario'];
    const lines = [header.join(';')];
    for (const r of rows) {
      lines.push([r.order_number, r.created_at, r.status, r.cooking, r.customer_name, r.payment_method, r.subtotal, r.promo_discount || 0, r.manual_discount || 0, r.manual_discount_reason || '', r.discount, r.total, r.user_name].map(csvCell).join(';'));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ventas-${from}-a-${to}.csv"`);
    res.send('\ufeff' + lines.join('\r\n'));
  });

  router.get('/reports/export/consignment.csv', auth, requireOwner, (req, res) => {
    const { from, to } = parseRange(req.query);
    const data = getReportData(db, from, to);
    const header = ['Codigo', 'Variedad', 'Categoria', 'Entradas', 'Ventas_Netas', 'Mermas', 'Dif_Conteo', 'Venta_Bruta', 'A_Rendir_Franquicia', 'Ganancia_Local'];
    const lines = [header.join(';')];
    for (const r of data.consignment.items) {
      lines.push([
        r.code, r.name, r.categoryName, r.entries, r.netSoldUnits,
        r.wasteUnits, r.adjustmentUnits, r.grossRevenue, r.franchiseDue, r.localProfit
      ].map(csvCell).join(';'));
    }
    const t = data.consignment.totals;
    lines.push([
      'TOTAL', '', '', t.entries, t.netSoldUnits,
      t.wasteUnits, t.adjustmentUnits, t.grossRevenue, t.franchiseDue, t.localProfit
    ].map(csvCell).join(';'));

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="rendicion-franquicia-${from}-a-${to}.csv"`);
    res.send('\ufeff' + lines.join('\r\n'));
  });

  return router;
}
