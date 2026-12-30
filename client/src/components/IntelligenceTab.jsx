import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Sparkles, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtDate, fmtMoney, todayISO } from '../lib/format.js';
import { useToast } from '../context/ToastContext.jsx';

const EVENT_PRESETS = ['Partido en el club', 'Lluvia', 'Feriado', 'Semana Santa / Pascua'];

export default function IntelligenceTab({ from, to }) {
  const { showToast } = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [evDate, setEvDate] = useState(todayISO());
  const [evTag, setEvTag] = useState('');
  const [evNote, setEvNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/reports/intelligence?from=${from}&to=${to}`);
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

  async function addEvent(tagValue = evTag) {
    const clean = String(tagValue || '').trim();
    if (!clean) return;
    try {
      await apiFetch('/api/day-events', { method: 'POST', body: { eventDate: evDate, tag: clean, note: evNote } });
      setEvTag('');
      setEvNote('');
      showToast(`Evento "${clean}" guardado`, { type: 'success' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function deleteEvent(id) {
    try {
      await apiFetch(`/api/day-events/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function copyAiPrompt() {
    if (!data?.aiAnalysisPrompt) return;
    try {
      await navigator.clipboard.writeText(data.aiAnalysisPrompt);
      showToast('Análisis copiado · Pegalo en ChatGPT, Gemini o Claude', { type: 'success' });
    } catch {
      showToast('No se pudo copiar al portapapeles', { type: 'error' });
    }
  }

  if (loading || !data) {
    return <div className="py-12 text-center text-sm text-[#78716C]">Calculando indicadores locales...</div>;
  }

  const maxHeat = Math.max(1, ...data.heatmap.flatMap((d) => d.slots.map((s) => s.revenue)));
  const maxMonth = Math.max(1, ...data.monthlyTrend.series.map((m) => m.revenue));

  return (
    <div className="space-y-4 text-xs">
      {/* Header action */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#292524] text-white rounded-2xl p-4">
        <div>
          <div className="font-semibold text-sm flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-[#FCD34D]" /> Inteligencia del Local (100% local · $0)
          </div>
          <div className="text-white/70 mt-0.5">
            Promedio diario en días normales: <strong className="text-white">{fmtMoney(data.normalAvgRevenue)}</strong>
          </div>
        </div>
        <button
          type="button"
          onClick={copyAiPrompt}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer"
        >
          <Copy className="w-3.5 h-3.5" /> Copiar análisis para tu IA
        </button>
      </div>

      {/* Monthly Trend */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="bg-white border border-[#E4DDD3] rounded-2xl p-4 space-y-1">
          <div className="text-[#78716C]">Mes actual ({data.monthlyTrend.current.ym})</div>
          <div className="text-2xl font-semibold tabular-nums">{fmtMoney(data.monthlyTrend.current.revenue)}</div>
          <div className="text-[#78716C]">{data.monthlyTrend.current.orders} pedidos</div>
        </div>
        <div className="bg-white border border-[#E4DDD3] rounded-2xl p-4 space-y-1">
          <div className="text-[#78716C]">Mes anterior ({data.monthlyTrend.previous.ym})</div>
          <div className="text-2xl font-semibold tabular-nums">{fmtMoney(data.monthlyTrend.previous.revenue)}</div>
          <div className="text-[#78716C]">
            {data.monthlyTrend.deltaPercent !== null
              ? `Variación: ${data.monthlyTrend.deltaPercent > 0 ? '+' : ''}${data.monthlyTrend.deltaPercent}%`
              : `${data.monthlyTrend.previous.orders} pedidos`}
          </div>
        </div>
        <div className="bg-white border border-[#E4DDD3] rounded-2xl p-4 space-y-2">
          <div className="font-semibold text-[#1C1917]">Últimos meses</div>
          {data.monthlyTrend.series.length === 0 ? (
            <div className="text-[#A8A29E]">Sin historial suficiente</div>
          ) : (
            <div className="space-y-1.5">
              {data.monthlyTrend.series.map((m) => (
                <div key={m.ym} className="flex items-center gap-2">
                  <span className="w-14 font-mono text-[#78716C]">{m.ym}</span>
                  <div className="flex-1 h-2 bg-[#EFEAE2] rounded-full overflow-hidden">
                    <div className="h-full bg-[#D95D39] rounded-full" style={{ width: `${(m.revenue / maxMonth) * 100}%` }} />
                  </div>
                  <span className="w-20 text-right tabular-nums font-medium">{fmtMoney(m.revenue)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Heatmap Day x Slot */}
      <div className="bg-white border border-[#E4DDD3] rounded-2xl p-4 shadow-xs overflow-x-auto space-y-2.5">
        <h2 className="font-semibold text-sm text-[#1C1917]">Mapa de calor (Día × Franja horaria)</h2>
        <table className="w-full text-xs border-separate border-spacing-1">
          <thead>
            <tr className="text-[#78716C]">
              <th className="text-left px-2 py-1">Día</th>
              {data.slots.map((s) => (
                <th key={s.id} className="text-center px-2 py-1">{s.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.heatmap.map((row) => (
              <tr key={row.day}>
                <td className="font-semibold text-[#1C1917] px-2 py-1">{row.day}</td>
                {row.slots.map((cell) => {
                  const ratio = cell.revenue > 0 ? cell.revenue / maxHeat : 0;
                  const bg = ratio === 0
                    ? '#FAF8F5'
                    : ratio < 0.33
                      ? '#FDE8DF'
                      : ratio < 0.66
                        ? '#F5B59B'
                        : '#D95D39';
                  const textCls = ratio >= 0.66 ? 'text-white' : 'text-[#44403C]';
                  return (
                    <td
                      key={cell.slot}
                      className={`rounded-lg px-2 py-2 text-center tabular-nums ${textCls}`}
                      style={{ backgroundColor: bg }}
                    >
                      <div className="font-semibold">{cell.revenue > 0 ? fmtMoney(cell.revenue) : '—'}</div>
                      {cell.orders > 0 && <div className="text-[10px] opacity-85">{cell.orders} ped.</div>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Recommendations + Events */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        <div className="bg-white border border-[#E4DDD3] rounded-2xl p-4 shadow-xs space-y-2.5">
          <h2 className="font-semibold text-sm text-[#1C1917]">Recomendaciones de freezer</h2>
          {data.freezerRecommendations.length === 0 ? (
            <p className="text-[#78716C]">El freezer está bien equilibrado en este período.</p>
          ) : (
            <div className="space-y-1.5 max-h-72 overflow-y-auto">
              {data.freezerRecommendations.map((r) => (
                <div
                  key={`${r.type}-${r.code}`}
                  className={`p-2.5 rounded-xl border ${
                    r.type === 'subir_objetivo' ? 'bg-[#DCFCE7] border-[#BBF7D0] text-[#14532D]'
                      : r.type === 'sin_ventas' ? 'bg-[#FEE2E2] border-[#FECACA] text-[#7F1D1D]'
                        : 'bg-[#FEF3C7] border-[#FDE68A] text-[#78350F]'
                  }`}
                >
                  <div className="font-semibold">{r.productName}</div>
                  <div>{r.message}</div>
                </div>
              ))}
            </div>
          )}

          {data.topCustomers.length > 0 && (
            <div className="pt-3 border-t border-[#EFEAE2] space-y-1.5">
              <h3 className="font-semibold text-[#1C1917]">Clientes más frecuentes</h3>
              {data.topCustomers.map((c, idx) => (
                <div key={c.name} className="flex justify-between py-1 border-b border-[#F0EBE3] last:border-0">
                  <span>{idx + 1}. <strong>{c.name}</strong> ({c.orders} ped.)</span>
                  <span className="tabular-nums font-semibold">{fmtMoney(c.totalSpent)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Day Events */}
        <div className="bg-white border border-[#E4DDD3] rounded-2xl p-4 shadow-xs space-y-3">
          <h2 className="font-semibold text-sm text-[#1C1917]">Eventos del día</h2>
          <div className="flex flex-wrap gap-1.5">
            {EVENT_PRESETS.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => addEvent(tag)}
                className="px-2.5 py-1 rounded-full border border-[#E4DDD3] bg-[#FAF8F5] hover:border-[#D95D39] font-medium cursor-pointer"
              >
                + {tag}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-[125px_1fr_auto] gap-1.5">
            <input type="date" value={evDate} onChange={(e) => setEvDate(e.target.value)} className="px-2 py-1.5 rounded-lg border border-[#D6CFC5]" />
            <input type="text" value={evTag} onChange={(e) => setEvTag(e.target.value)} placeholder="Otro evento (ej: Corte luz)" className="px-2.5 py-1.5 rounded-lg border border-[#D6CFC5]" />
            <button type="button" onClick={() => addEvent()} className="px-3 py-1.5 rounded-lg bg-[#292524] text-white font-medium cursor-pointer">Sumar</button>
          </div>

          {data.eventImpact.length > 0 && (
            <div className="pt-2 border-t border-[#EFEAE2] space-y-1">
              <div className="font-semibold text-[#57534E]">Impacto vs días normales ({fmtMoney(data.normalAvgRevenue)}/día)</div>
              {data.eventImpact.map((ei) => (
                <div key={ei.tag} className="flex justify-between py-1 border-b border-[#F0EBE3] last:border-0">
                  <span><strong>{ei.tag}</strong> ({ei.days}d)</span>
                  <span className="tabular-nums">
                    {fmtMoney(ei.avgRevenue)}/día
                    {ei.diffPct !== null && (
                      <strong className={ei.diffPct >= 0 ? ' text-[#15803D]' : ' text-[#B91C1C]'}>
                        {' '}({ei.diffPct > 0 ? '+' : ''}{ei.diffPct}%)
                      </strong>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}

          {data.dayEvents.length > 0 && (
            <div className="pt-2 border-t border-[#EFEAE2] max-h-40 overflow-y-auto space-y-1">
              {data.dayEvents.map((ev) => (
                <div key={ev.id} className="flex items-center justify-between gap-2 text-[#57534E]">
                  <span>{fmtDate(ev.eventDate)} · <strong>{ev.tag}</strong></span>
                  <button type="button" onClick={() => deleteEvent(ev.id)} className="text-[#A8A29E] hover:text-[#B91C1C] p-1 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
