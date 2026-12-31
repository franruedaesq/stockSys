import React, { useCallback, useEffect, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api.js';
import { daysAgoISO, fmtMoney, monthStartISO, todayISO } from '../lib/format.js';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import IntelligenceTab from '../components/IntelligenceTab.jsx';
import { InfoTip } from '../components/ui.jsx';

const TIER_META = {
  high: { label: 'Alta rotación', cls: 'bg-[#DCFCE7] text-[#15803D]' },
  medium: { label: 'Media', cls: 'bg-[#E0F2FE] text-[#0369A1]' },
  low: { label: 'Baja rotación', cls: 'bg-[#FEF3C7] text-[#B45309]' },
  none: { label: 'Sin ventas', cls: 'bg-[#FEE2E2] text-[#B91C1C]' }
};

export default function ReportsPage() {
  const { settings } = useSettings();
  const { showToast } = useToast();
  const consignmentEnabled = settings?.pos?.consignmentMode !== false;
  const channelsEnabled = Boolean(settings?.pos?.enableSalesChannels);
  const intelligenceEnabled = Boolean(settings?.pos?.enableIntelligence);

  const [tab, setTab] = useState('overview'); // 'overview' | 'consignment' | 'freezer' | 'intelligence'
  const [from, setFrom] = useState(monthStartISO());
  const [to, setTo] = useState(todayISO());
  const [preset, setPreset] = useState('month');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!consignmentEnabled && tab === 'consignment') setTab('overview');
    if (!intelligenceEnabled && tab === 'intelligence') setTab('overview');
  }, [consignmentEnabled, intelligenceEnabled, tab]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/reports/overview?from=${from}&to=${to}`);
      setData(res);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [from, to, showToast]);

  useEffect(() => {
    load();
  }, [load]);

  function applyPreset(p) {
    const today = todayISO();
    setPreset(p);
    if (p === 'today') { setFrom(today); setTo(today); }
    if (p === 'week') { setFrom(daysAgoISO(6)); setTo(today); }
    if (p === 'month') { setFrom(monthStartISO()); setTo(today); }
  }

  const tabs = [
    { id: 'overview', label: 'Resumen' },
    ...(consignmentEnabled ? [{ id: 'consignment', label: 'Rendición a Franquicia' }] : []),
    { id: 'freezer', label: 'Rotación y Freezer' },
    ...(intelligenceEnabled ? [{ id: 'intelligence', label: 'Inteligencia' }] : [])
  ];

  return (
    <div className="space-y-3.5">
      {/* Bare header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <h1 className="font-semibold text-xl text-[#1C1917]">Reportes</h1>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {[
            { id: 'today', label: 'Hoy' },
            { id: 'week', label: '7 días' },
            { id: 'month', label: 'Este mes' }
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className={`px-2.5 py-1.5 rounded-lg border font-medium cursor-pointer ${
                preset === p.id
                  ? 'bg-[#292524] text-white border-[#292524]'
                  : 'bg-white text-[#57534E] border-[#E4DDD3] hover:border-[#C9C1B6]'
              }`}
            >
              {p.label}
            </button>
          ))}
          <input
            type="date"
            value={from}
            onChange={(e) => { setPreset('custom'); setFrom(e.target.value); }}
            className="px-2 py-1 rounded-lg border border-[#E4DDD3] bg-white"
          />
          <span className="text-[#A8A29E]">–</span>
          <input
            type="date"
            value={to}
            onChange={(e) => { setPreset('custom'); setTo(e.target.value); }}
            className="px-2 py-1 rounded-lg border border-[#E4DDD3] bg-white"
          />
        </div>
      </div>

      {/* Report Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3 py-1.5 rounded-lg font-medium border cursor-pointer ${
              tab === t.id ? 'bg-[#292524] text-white border-[#292524]' : 'bg-white text-[#57534E] border-[#E4DDD3]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'intelligence' ? (
        <IntelligenceTab from={from} to={to} />
      ) : loading || !data ? (
        <div className="py-12 text-center text-sm text-[#78716C]">Cargando...</div>
      ) : tab === 'overview' ? (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            {[
              {
                label: 'Ventas',
                val: fmtMoney(data.kpis.totalRevenue),
                sub: (data.kpis.promoDiscounts > 0 || data.kpis.manualDiscounts > 0)
                  ? `${data.kpis.totalOrders} ped. · Promos −${fmtMoney(data.kpis.promoDiscounts || 0)} · Manual −${fmtMoney(data.kpis.manualDiscounts || 0)}`
                  : `${data.kpis.totalOrders} pedidos`
              },
              { label: 'Unidades', val: `${data.kpis.totalUnitsSold}`, sub: `Prom. ${fmtMoney(data.kpis.avgTicket)}` },
              { label: 'Gastos', val: fmtMoney(data.kpis.totalExpenses), sub: `${data.kpis.cancelledOrders} anulados` },
              { label: 'Neto', val: fmtMoney(data.kpis.netCashResult), sub: `Efectivo ${fmtMoney(data.byPayment.Efectivo)}`, highlight: true, tip: 'Ventas totales menos gastos registrados. No descuenta lo que rendís a la franquicia.' }
            ].map((k) => (
              <div
                key={k.label}
                className={`rounded-2xl p-3.5 border ${
                  k.highlight
                    ? 'bg-[#292524] border-[#292524] text-white'
                    : 'bg-white border-[#E4DDD3] text-[#1C1917]'
                }`}
              >
                <div className={`text-xs inline-flex items-center gap-1 ${k.highlight ? 'text-white/70' : 'text-[#78716C]'}`}>
                  {k.label}
                  {k.tip && <InfoTip text={k.tip} />}
                </div>
                <div className="text-2xl font-semibold tabular-nums mt-0.5">{k.val}</div>
                <div className={`text-xs mt-0.5 ${k.highlight ? 'text-white/70' : 'text-[#A8A29E]'}`}>{k.sub}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-4 items-start">
            <div className="space-y-3">
              <div className="bg-white border border-[#E4DDD3] rounded-2xl p-3.5 shadow-xs space-y-1.5 text-xs">
                <h2 className="font-semibold text-sm text-[#1C1917] mb-1">Medios de pago</h2>
                {Object.entries(data.byPayment).map(([method, amount]) => (
                  <div key={method} className="flex justify-between py-1 border-b border-[#F0EBE3] last:border-0">
                    <span className="text-[#57534E]">{method}</span>
                    <span className="font-semibold tabular-nums">{fmtMoney(amount)}</span>
                  </div>
                ))}
              </div>

              {(channelsEnabled || (data.byChannel || []).some((c) => c.channelName !== 'Mostrador')) && (
                <div className="bg-white border border-[#E4DDD3] rounded-2xl p-3.5 shadow-xs space-y-1.5 text-xs">
                  <h2 className="font-semibold text-sm text-[#1C1917] mb-1">Ventas por canal</h2>
                  {(data.byChannel || []).length === 0 ? (
                    <p className="text-[#A8A29E] py-1">Sin ventas</p>
                  ) : (
                    data.byChannel.map((c) => (
                      <div key={c.channelName} className="flex justify-between items-center py-1 border-b border-[#F0EBE3] last:border-0 gap-2">
                        <span className="text-[#57534E] truncate">
                          {c.channelName} <span className="text-[#A8A29E]">({c.orders})</span>
                        </span>
                        <span className="font-semibold tabular-nums shrink-0">{fmtMoney(c.revenue)}</span>
                      </div>
                    ))
                  )}
                </div>
              )}

              {data.outflows && data.outflows.totalUnits > 0 && (
                <div className="bg-white border border-[#E4DDD3] rounded-2xl p-3.5 shadow-xs space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <h2 className="font-semibold text-sm text-[#1C1917]">Salidas sin venta</h2>
                    <span className="font-semibold text-[#B91C1C] tabular-nums">{data.outflows.totalUnits} u.</span>
                  </div>
                  {(data.outflows.byReason || []).map((r) => (
                    <div key={r.reason} className="flex justify-between items-center py-1 border-b border-[#F0EBE3] last:border-0 gap-2">
                      <span className="text-[#57534E] truncate">{r.reason}</span>
                      <span className="tabular-nums shrink-0">
                        <strong>{r.units} u.</strong>
                        {r.estimatedValue > 0 && <span className="text-[#A8A29E] ml-1">({fmtMoney(r.estimatedValue)})</span>}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="bg-white border border-[#E4DDD3] rounded-2xl p-3.5 shadow-xs space-y-2 text-xs">
                <h2 className="font-semibold text-sm text-[#1C1917]">Ranking</h2>
                {data.ranking.length === 0 ? (
                  <p className="text-[#A8A29E] py-2">Sin ventas</p>
                ) : (
                  <div className="space-y-2 max-h-[320px] overflow-y-auto pr-0.5">
                    {data.ranking.map((r, i) => {
                      const maxU = data.ranking[0].unitsSold || 1;
                      return (
                        <div key={r.productId} className="space-y-1">
                          <div className="flex justify-between gap-2">
                            <span className="font-medium truncate">{i + 1}. {r.name}</span>
                            <span className="tabular-nums text-[#57534E] shrink-0">{r.unitsSold} u.</span>
                          </div>
                          <div className="h-1.5 rounded-full bg-[#EFEAE2] overflow-hidden">
                            <div className="h-full bg-[#D95D39] rounded-full" style={{ width: `${(r.unitsSold / maxU) * 100}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-xs overflow-x-auto">
              <div className="px-3.5 py-2.5 border-b border-[#EFEAE2] flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold text-sm text-[#1C1917]">Balance de stock</h2>
                <div className="flex gap-1.5 text-xs">
                  <button type="button" onClick={() => downloadWithAuth(`/api/reports/export/stock.csv?from=${from}&to=${to}`)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:bg-white font-medium cursor-pointer">
                    <Download className="w-3.5 h-3.5" /> Stock CSV
                  </button>
                  <button type="button" onClick={() => downloadWithAuth(`/api/reports/export/sales.csv?from=${from}&to=${to}`)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:bg-white font-medium cursor-pointer">
                    <Download className="w-3.5 h-3.5" /> Ventas CSV
                  </button>
                </div>
              </div>
              <table className="w-full text-xs">
                <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left">
                  <tr>
                    <th className="px-3.5 py-2">Variedad</th>
                    <th className="px-2 py-2 text-right">Inicial</th>
                    <th className="px-2 py-2 text-right">Entradas</th>
                    <th className="px-2 py-2 text-right">Ventas</th>
                    <th className="px-2 py-2 text-right">Mermas</th>
                    <th className="px-2 py-2 text-right">Ajustes</th>
                    <th className="px-2 py-2 text-right">Anul.</th>
                    <th className="px-3.5 py-2 text-right">Final</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EBE3]">
                  {data.stockBalance.map((r) => (
                    <tr key={r.productId} className="hover:bg-[#FAF8F5]">
                      <td className="px-3.5 py-2 font-medium text-[#1C1917]">{r.name}</td>
                      <td className={`px-2 py-2 text-right tabular-nums ${r.opening === 0 ? 'text-[#C7BFB4]' : 'text-[#57534E]'}`}>{r.opening}</td>
                      <td className={`px-2 py-2 text-right tabular-nums ${r.entries > 0 ? 'text-[#15803D] font-medium' : 'text-[#C7BFB4]'}`}>{r.entries > 0 ? `+${r.entries}` : '0'}</td>
                      <td className={`px-2 py-2 text-right tabular-nums ${r.sales > 0 ? 'text-[#44403C] font-medium' : 'text-[#C7BFB4]'}`}>{r.sales > 0 ? `−${r.sales}` : '0'}</td>
                      <td className={`px-2 py-2 text-right tabular-nums ${r.waste > 0 ? 'text-[#B91C1C] font-medium' : 'text-[#C7BFB4]'}`}>{r.waste > 0 ? `−${r.waste}` : '0'}</td>
                      <td className={`px-2 py-2 text-right tabular-nums ${r.adjustments !== 0 ? 'text-[#B45309] font-medium' : 'text-[#C7BFB4]'}`}>{r.adjustments}</td>
                      <td className={`px-2 py-2 text-right tabular-nums ${r.returns > 0 ? 'text-[#6D28D9] font-medium' : 'text-[#C7BFB4]'}`}>{r.returns > 0 ? `+${r.returns}` : '0'}</td>
                      <td className="px-3.5 py-2 text-right tabular-nums font-semibold text-[#1C1917]">{r.closing}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : tab === 'consignment' && data.consignment ? (
        <div id="printable-report" className="space-y-3">
          <div className="hidden print:block pb-2 border-b border-neutral-400">
            <div className="text-lg font-bold">Rendición a Franquicia (Consignación)</div>
            <div className="text-xs">Período: {from} al {to} · {settings?.shop?.name || 'StockSys'}</div>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            {[
              { label: 'Ventas netas (u.)', val: `${data.consignment.totals.netSoldUnits}`, sub: `${data.consignment.totals.wasteUnits} mermas · ${data.consignment.totals.adjustmentUnits} dif.` },
              { label: 'Venta bruta', val: fmtMoney(data.consignment.totals.grossRevenue), sub: 'Solo consignación' },
              { label: 'A rendir a franquicia', val: fmtMoney(data.consignment.totals.franchiseDue), sub: 'Según costo histórico', highlight: true, tip: 'Calculado solo sobre ventas netas usando el costo histórico del día de cada venta. Mermas y conteo son informativos.' },
              { label: 'Ganancia limpia local', val: fmtMoney(data.consignment.totals.localProfit), sub: 'Venta − rendición', tip: 'Margen bruto (venta bruta menos rendición), antes de promos y gastos del local.' }
            ].map((k) => (
              <div
                key={k.label}
                className={`rounded-2xl p-3.5 border ${
                  k.highlight ? 'bg-[#292524] border-[#292524] text-white' : 'bg-white border-[#E4DDD3] text-[#1C1917]'
                }`}
              >
                <div className={`text-xs inline-flex items-center gap-1 ${k.highlight ? 'text-white/70' : 'text-[#78716C]'}`}>
                  {k.label}
                  {k.tip && <InfoTip text={k.tip} />}
                </div>
                <div className="text-2xl font-semibold tabular-nums mt-0.5">{k.val}</div>
                <div className={`text-xs mt-0.5 ${k.highlight ? 'text-white/70' : 'text-[#A8A29E]'}`}>{k.sub}</div>
              </div>
            ))}
          </div>

          <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-xs overflow-x-auto">
            <div className="px-3.5 py-2.5 border-b border-[#EFEAE2] flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-sm text-[#1C1917]">Detalle de rendición (excluye bebidas propias)</h2>
              <div className="flex items-center gap-1.5 print:hidden">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:bg-white font-medium text-xs cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" /> Imprimir
                </button>
                <button
                  type="button"
                  onClick={() => downloadWithAuth(`/api/reports/export/consignment.csv?from=${from}&to=${to}`)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:bg-white font-medium text-xs cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Rendición CSV
                </button>
              </div>
            </div>
            <table className="w-full text-xs">
              <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left">
                <tr>
                  <th className="px-3.5 py-2">Variedad</th>
                  <th className="px-2 py-2 text-right">Ventas</th>
                  <th className="px-2 py-2 text-right">Mermas</th>
                  <th className="px-2 py-2 text-right">Dif. conteo</th>
                  <th className="px-2 py-2 text-right">Venta bruta</th>
                  <th className="px-2 py-2 text-right">A rendir</th>
                  <th className="px-3.5 py-2 text-right">Ganancia local</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EBE3]">
                {data.consignment.items.map((r) => (
                  <tr key={r.productId} className="hover:bg-[#FAF8F5]">
                    <td className="px-3.5 py-2 font-medium text-[#1C1917]">{r.name}</td>
                    <td className={`px-2 py-2 text-right tabular-nums ${r.netSoldUnits > 0 ? 'font-medium' : 'text-[#C7BFB4]'}`}>{r.netSoldUnits}</td>
                    <td className={`px-2 py-2 text-right tabular-nums ${r.wasteUnits > 0 ? 'text-[#B91C1C]' : 'text-[#C7BFB4]'}`}>{r.wasteUnits}</td>
                    <td className={`px-2 py-2 text-right tabular-nums ${r.adjustmentUnits !== 0 ? 'text-[#B45309]' : 'text-[#C7BFB4]'}`}>{r.adjustmentUnits}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{fmtMoney(r.grossRevenue)}</td>
                    <td className="px-2 py-2 text-right tabular-nums font-medium text-[#44403C]">{fmtMoney(r.franchiseDue)}</td>
                    <td className="px-3.5 py-2 text-right tabular-nums font-semibold text-[#15803D]">{fmtMoney(r.localProfit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : data.freezerRotation ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5">
            <div className="rounded-2xl p-3.5 bg-white border border-[#E4DDD3]">
              <div className="text-xs text-[#78716C]">Stock total en freezer</div>
              <div className="text-2xl font-semibold tabular-nums mt-0.5">{data.freezerRotation.totalCurrentUnits} u.</div>
              <div className="text-xs text-[#A8A29E]">{data.freezerRotation.totalCurrentBoxes} cajas aprox.</div>
            </div>
            <div className="rounded-2xl p-3.5 bg-white border border-[#E4DDD3]">
              <div className="text-xs text-[#78716C]">Vendidas en el período</div>
              <div className="text-2xl font-semibold tabular-nums mt-0.5">{data.freezerRotation.totalUnitsSold} u.</div>
              <div className="text-xs text-[#A8A29E]">{data.periodDays} días analizados</div>
            </div>
            <div className="rounded-2xl p-3.5 bg-[#292524] border border-[#292524] text-white">
              <div className="text-xs text-white/70">Baja rotación / sin ventas</div>
              <div className="text-2xl font-semibold tabular-nums mt-0.5">
                {data.freezerRotation.items.filter((i) => i.tier === 'low' || i.tier === 'none').length}
              </div>
              <div className="text-xs text-white/70">Candidatas a reducir espacio</div>
            </div>
          </div>

          <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-xs overflow-x-auto">
            <div className="px-3.5 py-2.5 border-b border-[#EFEAE2]">
              <h2 className="font-semibold text-sm text-[#1C1917]">Rotación y cobertura (excluye bebidas)</h2>
            </div>
            <table className="w-full text-xs">
              <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left">
                <tr>
                  <th className="px-3.5 py-2">Variedad</th>
                  <th className="px-2 py-2 text-right">Stock</th>
                  <th className="px-2 py-2 text-right">Objetivo</th>
                  <th className="px-2 py-2 text-right">Prom./sem</th>
                  <th className="px-2 py-2 text-right">Cobertura</th>
                  <th className="px-2 py-2 text-right">% Venta</th>
                  <th className="px-3.5 py-2 text-center">
                    <span className="inline-flex items-center gap-1 justify-center">
                      Rotación <InfoTip text="Alta: ≥8% de las unidades vendidas · Media: 3–8% · Baja: <3%." />
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EBE3]">
                {data.freezerRotation.items.map((r) => {
                  const meta = TIER_META[r.tier] || TIER_META.none;
                  return (
                    <tr key={r.productId} className="hover:bg-[#FAF8F5]">
                      <td className="px-3.5 py-2 font-medium text-[#1C1917]">{r.name}</td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {r.currentStock} u. <span className="text-[#A8A29E]">({r.currentBoxes} cj)</span>
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {r.targetStock > 0 ? (
                          <span>
                            {r.targetStock}{' '}
                            <span className={r.targetDiff < 0 ? 'text-[#B91C1C] font-medium' : 'text-[#15803D]'}>
                              ({r.targetDiff >= 0 ? `+${r.targetDiff}` : r.targetDiff})
                            </span>
                          </span>
                        ) : (
                          <span className="text-[#C7BFB4]">—</span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {r.weeklyAvgUnits} u. <span className="text-[#A8A29E]">({r.weeklyAvgBoxes} cj)</span>
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {r.coverageDays === null ? '—' : `${r.coverageDays} d (${r.coverageWeeks} sem)`}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums font-medium">{r.sharePercent}%</td>
                      <td className="px-3.5 py-2 text-center">
                        <span className={`px-2 py-0.5 rounded-full font-medium ${meta.cls}`}>{meta.label}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
