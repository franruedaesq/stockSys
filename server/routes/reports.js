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
    SELECT id, order_number, total, discount, status, payment_method, payment_breakdown_json,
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

  for (const o of orders) {
    if (o.status === 'cancelled') {
      cancelledOrders += 1;
      continue;
    }
    totalOrders += 1;
    totalRevenue += o.total;
    totalDiscounts += o.discount || 0;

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
      totalExpenses,
      netCashResult: totalRevenue - totalExpenses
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
             o.payment_method, o.subtotal, o.discount, o.total, u.name AS user_name
      FROM orders o
      LEFT JOIN users u ON u.id = o.user_id
      WHERE o.created_at BETWEEN ? AND ?
      ORDER BY o.id ASC
    `).all(fromTs, toTs);

    const header = ['Pedido', 'Fecha_Hora', 'Estado', 'Coccion', 'Cliente', 'Medio_Pago', 'Subtotal', 'Descuento', 'Total', 'Usuario'];
    const lines = [header.join(';')];
    for (const r of rows) {
      lines.push([r.order_number, r.created_at, r.status, r.cooking, r.customer_name, r.payment_method, r.subtotal, r.discount, r.total, r.user_name].map(csvCell).join(';'));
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
