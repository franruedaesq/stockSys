import React, { useCallback, useEffect, useState } from 'react';
import { Ban, Lock, Plus, Printer, Trash2, Unlock } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtDateTime, fmtMoney } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import ReceiptPreviewModal from '../components/ReceiptPreviewModal.jsx';
import { Modal } from '../components/ui.jsx';

const EXPENSE_CATS = ['proveedor', 'insumos', 'retiro', 'delivery', 'otro'];
const CANCEL_REASONS = ['Error de carga', 'Cliente canceló', 'Sin stock'];

export default function CashPage({ onRefreshOven }) {
  const { user } = useAuth();
  const { settings } = useSettings();
  const { showToast } = useToast();
  const canCancel = user?.role === 'owner' || user?.canCancelOrders;

  const [session, setSession] = useState(null);
  const [orders, setOrders] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);

  const [openingCash, setOpeningCash] = useState('0');
  const [expAmount, setExpAmount] = useState('');
  const [expCat, setExpCat] = useState('insumos');
  const [expDesc, setExpDesc] = useState('');
  const [countedCash, setCountedCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [cancelOrder, setCancelOrder] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [previewOrder, setPreviewOrder] = useState(null);

  const load = useCallback(async () => {
    try {
      const [cur, hist] = await Promise.all([
        apiFetch('/api/cash/current'),
        apiFetch('/api/cash/history')
      ]);
      setSession(cur.session);
      setHistory(hist);
      if (cur.session) {
        const ordList = await apiFetch(`/api/orders?sessionId=${cur.session.id}&limit=150`);
        setOrders(ordList);
      } else {
        setOrders([]);
      }
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleOpenCash(e) {
    e.preventDefault();
    try {
      await apiFetch('/api/cash/open', { method: 'POST', body: { openingCash: Number(openingCash) || 0 } });
      showToast('Caja abierta', { type: 'success' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleAddExpense(e) {
    e.preventDefault();
    try {
      await apiFetch('/api/cash/expenses', {
        method: 'POST',
        body: { amount: Number(expAmount), category: expCat, description: expDesc }
      });
      setExpAmount('');
      setExpDesc('');
      showToast('Gasto registrado', { type: 'success' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleDeleteExpense(id) {
    try {
      await apiFetch(`/api/cash/expenses/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleCloseCash(e) {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/cash/close', {
        method: 'POST',
        body: { countedCash: Number(countedCash), notes: closeNotes }
      });
      setShowCloseModal(false);
      setCountedCash('');
      setCloseNotes('');
      if (res.session.blindMode) {
        showToast('Caja cerrada · El Dueño verá la diferencia en el historial', { type: 'success' });
      } else {
        showToast(`Caja cerrada · Diferencia ${fmtMoney(res.session.difference)}`, { type: 'success' });
      }
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handlePrintCashClose(sessionId) {
    try {
      await apiFetch('/api/printer/print-cash-close', { method: 'POST', body: { sessionId } });
      showToast('Ticket de cierre enviado a impresora 80mm', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleCancelOrder(e) {
    e.preventDefault();
    if (!cancelOrder) return;
    try {
      await apiFetch(`/api/orders/${cancelOrder.id}/cancel`, {
        method: 'POST',
        body: { reason: cancelReason || 'Anulación desde caja' }
      });
      setCancelOrder(null);
      setCancelReason('');
      showToast('Pedido anulado y stock devuelto', { type: 'success' });
      await Promise.all([load(), onRefreshOven()]);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  if (loading) return <div className="py-12 text-center text-sm text-[#78716C]">Cargando...</div>;

  const isBlind = Boolean(session?.blindMode);
  const liveDiff = session && !isBlind && countedCash !== '' ? Number(countedCash) - session.expectedCash : null;

  return (
    <div className="space-y-4">
      {!session ? (
        <form onSubmit={handleOpenCash} className="bg-white border border-[#E4DDD3] rounded-2xl p-6 shadow-xs max-w-xs mx-auto mt-8 space-y-4 text-center">
          <div className="w-11 h-11 rounded-2xl bg-[#FEF3C7] text-[#B45309] flex items-center justify-center mx-auto">
            <Unlock className="w-5 h-5" />
          </div>
          <h1 className="font-semibold text-lg text-[#1C1917]">Abrir caja</h1>
          <div>
            <label className="text-xs text-[#78716C] block mb-1">Efectivo inicial ($)</label>
            <input
              type="number"
              min="0"
              value={openingCash}
              onChange={(e) => setOpeningCash(e.target.value)}
              className="w-full text-center py-2 text-xl font-semibold rounded-xl border border-[#D6CFC5] tabular-nums focus:outline-none focus:border-[#D95D39]"
            />
          </div>
          <button type="submit" className="w-full py-2.5 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold text-sm cursor-pointer">
            Abrir
          </button>
        </form>
      ) : (
        <>
          {/* Bare header */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex items-baseline gap-3">
              <h1 className="font-semibold text-xl text-[#1C1917]">Caja</h1>
              <span className="text-xs text-[#78716C]">
                Turno #{session.id} · {session.openedByName} · {session.validOrdersCount} pedidos
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {!isBlind && (
                <button
                  type="button"
                  onClick={() => handlePrintCashClose(session.id)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#E4DDD3] hover:border-[#292524] text-[#44403C] font-medium text-xs cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" /> Ticket cierre
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setCountedCash(isBlind ? '' : String(session.expectedCash));
                  setShowCloseModal(true);
                }}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#292524] hover:bg-[#1C1917] text-white font-medium text-xs cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" /> Cerrar caja
              </button>
            </div>
          </div>

          {/* Neutral KPIs highlighting only Esperado (hidden in blind mode) */}
          {isBlind ? (
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5">
              <div className="rounded-2xl p-3.5 border bg-white border-[#E4DDD3] text-[#1C1917]">
                <div className="text-xs text-[#78716C]">Inicial</div>
                <div className="text-xl font-semibold tabular-nums mt-0.5">{fmtMoney(session.openingCash)}</div>
              </div>
              <div className="rounded-2xl p-3.5 border bg-white border-[#E4DDD3] text-[#1C1917]">
                <div className="text-xs text-[#78716C]">Gastos</div>
                <div className="text-xl font-semibold tabular-nums mt-0.5">−{fmtMoney(session.totalExpenses)}</div>
              </div>
              <div className="rounded-2xl p-3.5 border bg-[#FEF3C7] border-[#FCD34D] text-[#92400E]">
                <div className="text-xs font-medium">Arqueo ciego activo</div>
                <div className="text-sm font-medium mt-1">Al cerrar, ingresá el efectivo contado.</div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
              {[
                { label: 'Inicial', val: fmtMoney(session.openingCash) },
                { label: 'Efectivo', val: fmtMoney(session.salesByMethod.Efectivo) },
                { label: 'Transf. / QR', val: fmtMoney(session.salesByMethod['Transferencia / QR']) },
                { label: 'Tarjeta', val: fmtMoney(session.salesByMethod.Tarjeta) },
                { label: 'Esperado en cajón', val: fmtMoney(session.expectedCash), highlight: true }
              ].map((k) => (
                <div
                  key={k.label}
                  className={`rounded-2xl p-3.5 border ${
                    k.highlight
                      ? 'bg-[#292524] border-[#292524] text-white'
                      : 'bg-white border-[#E4DDD3] text-[#1C1917]'
                  }`}
                >
                  <div className={`text-xs ${k.highlight ? 'text-white/70' : 'text-[#78716C]'}`}>{k.label}</div>
                  <div className="text-xl font-semibold tabular-nums mt-0.5">{k.val}</div>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)] gap-4 items-start">
            {/* Expenses */}
            <div className="bg-white border border-[#E4DDD3] rounded-2xl p-3.5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-sm text-[#1C1917]">Gastos</h2>
                <span className="text-xs font-medium text-[#B91C1C] tabular-nums">−{fmtMoney(session.totalExpenses)}</span>
              </div>

              <form onSubmit={handleAddExpense} className="space-y-2 text-xs">
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="number"
                    min="1"
                    required
                    placeholder="Monto $"
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] font-medium tabular-nums"
                  />
                  <select
                    value={expCat}
                    onChange={(e) => setExpCat(e.target.value)}
                    className="px-2 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] capitalize"
                  >
                    {EXPENSE_CATS.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    placeholder="Detalle"
                    value={expDesc}
                    onChange={(e) => setExpDesc(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]"
                  />
                  <button type="submit" className="px-3 py-1.5 rounded-lg bg-[#D95D39] text-white font-medium cursor-pointer inline-flex items-center gap-1">
                    <Plus className="w-3.5 h-3.5" /> Agregar
                  </button>
                </div>
              </form>

              <div className="divide-y divide-[#F0EBE3] max-h-[260px] overflow-y-auto text-xs">
                {session.expenses.length === 0 ? (
                  <p className="py-4 text-center text-[#A8A29E]">Sin gastos</p>
                ) : (
                  session.expenses.map((ex) => (
                    <div key={ex.id} className="py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-[#1C1917] capitalize">
                          {ex.category} · <span className="text-[#B91C1C] tabular-nums">−{fmtMoney(ex.amount)}</span>
                        </div>
                        <div className="text-[#78716C] truncate">{ex.description || '—'}</div>
                      </div>
                      <button type="button" onClick={() => handleDeleteExpense(ex.id)} className="text-[#A8A29E] hover:text-[#B91C1C] p-1 cursor-pointer">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Orders */}
            <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-xs overflow-x-auto">
              <div className="px-3.5 py-2.5 border-b border-[#EFEAE2] flex items-center justify-between">
                <h2 className="font-semibold text-sm text-[#1C1917]">Pedidos</h2>
                {!isBlind && <span className="text-xs font-medium text-[#57534E] tabular-nums">Total {fmtMoney(session.totalSales)}</span>}
              </div>
              <table className="w-full text-xs">
                <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left">
                  <tr>
                    <th className="px-3.5 py-2">#</th>
                    <th className="px-3 py-2">Detalle</th>
                    <th className="px-3 py-2">Pago</th>
                    <th className="px-3 py-2 text-right">Total</th>
                    <th className="px-3 py-2 text-center">Estado</th>
                    <th className="px-3.5 py-2 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EBE3]">
                  {orders.length === 0 ? (
                    <tr><td colSpan={6} className="py-8 text-center text-[#A8A29E]">Sin pedidos aún</td></tr>
                  ) : orders.map((o) => (
                    <tr key={o.id} className={o.status === 'cancelled' ? 'opacity-45 bg-[#FAF8F5]' : 'hover:bg-[#FAF8F5]'}>
                      <td className="px-3.5 py-2 font-medium tabular-nums">#{o.order_number}</td>
                      <td className="px-3 py-2 text-[#44403C]">{o.items.map((i) => `${i.qty}× ${i.product_name}`).join(', ')}</td>
                      <td className="px-3 py-2 text-[#57534E]">{o.payment_method === 'Transferencia / QR' ? 'Transf./QR' : o.payment_method}</td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">{fmtMoney(o.total)}</td>
                      <td className="px-3 py-2 text-center">
                        <span className={`px-2 py-0.5 rounded-full font-medium ${
                          o.status === 'cancelled' ? 'bg-[#FEE2E2] text-[#B91C1C]' :
                          o.status === 'in_oven' ? 'bg-[#FEF3C7] text-[#B45309]' :
                          'bg-[#DCFCE7] text-[#15803D]'
                        }`}>
                          {o.status === 'cancelled' ? 'Anulado' : o.status === 'in_oven' ? 'Horno' : 'Listo'}
                        </span>
                      </td>
                      <td className="px-3.5 py-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setPreviewOrder(o)}
                            title="Ver / Reimprimir ticket"
                            className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#292524] text-[#57534E] hover:text-[#1C1917] inline-flex items-center justify-center cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>
                          {canCancel && o.status !== 'cancelled' && (
                            <button
                              type="button"
                              onClick={() => {
                                setCancelReason('');
                                setCancelOrder(o);
                              }}
                              title="Anular pedido"
                              className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#B91C1C] text-[#78716C] hover:text-[#B91C1C] inline-flex items-center justify-center cursor-pointer"
                            >
                              <Ban className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* History */}
      {history.length > 0 && (
        <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-xs overflow-x-auto">
          <div className="px-3.5 py-2.5 border-b border-[#EFEAE2]">
            <h2 className="font-semibold text-sm text-[#1C1917]">Últimos cierres</h2>
          </div>
          <table className="w-full text-xs">
            <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left">
              <tr>
                <th className="px-3.5 py-2">Cierre</th>
                <th className="px-3 py-2 text-right">Ventas</th>
                <th className="px-3 py-2 text-right">Gastos</th>
                <th className="px-3 py-2 text-right">Esperado</th>
                <th className="px-3 py-2 text-right">Contado</th>
                <th className="px-3 py-2 text-right">Diferencia</th>
                <th className="px-3.5 py-2 text-right">Ticket</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EBE3]">
              {history.map((h) => (
                <tr key={h.id}>
                  <td className="px-3.5 py-2 text-[#57534E]">{fmtDateTime(h.closedAt)} · {h.closedByName}</td>
                  <td className="px-3 py-2 text-right font-medium tabular-nums">{h.blindMode ? '—' : fmtMoney(h.totalSales)}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${h.totalExpenses > 0 ? 'text-[#B91C1C]' : 'text-[#C7BFB4]'}`}>
                    {h.totalExpenses > 0 ? `−${fmtMoney(h.totalExpenses)}` : '$0'}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{h.blindMode ? '—' : fmtMoney(h.expectedCash)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(h.countedCash)}</td>
                  <td className={`px-3 py-2 text-right font-semibold tabular-nums ${
                    h.blindMode ? 'text-[#A8A29E]' : h.difference === 0 ? 'text-[#15803D]' : h.difference < 0 ? 'text-[#B91C1C]' : 'text-[#0369A1]'
                  }`}>
                    {h.blindMode ? 'Oculto' : h.difference >= 0 ? `+${fmtMoney(h.difference)}` : fmtMoney(h.difference)}
                  </td>
                  <td className="px-3.5 py-2 text-right">
                    {!h.blindMode && (
                      <button
                        type="button"
                        onClick={() => handlePrintCashClose(h.id)}
                        title="Imprimir cierre 80mm"
                        className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#292524] text-[#57534E] inline-flex items-center justify-center cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Close Modal with LIVE difference */}
      <Modal
        open={Boolean(showCloseModal && session)}
        onClose={() => setShowCloseModal(false)}
        title="Arqueo y cierre"
        maxWidth="max-w-sm"
      >
        {session && (
          <form onSubmit={handleCloseCash} className="space-y-3 text-xs">
            {isBlind ? (
              <div className="p-3 rounded-xl bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E]">
                <strong>Arqueo ciego:</strong> contá el efectivo físico del cajón e ingresalo abajo. El Dueño revisará la diferencia.
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-1">
                <div className="flex justify-between"><span>Inicial</span><span className="tabular-nums">{fmtMoney(session.openingCash)}</span></div>
                <div className="flex justify-between"><span>Ventas efectivo</span><span className="tabular-nums text-[#15803D]">+{fmtMoney(session.salesByMethod.Efectivo)}</span></div>
                <div className="flex justify-between"><span>Gastos</span><span className="tabular-nums text-[#B91C1C]">−{fmtMoney(session.totalExpenses)}</span></div>
                <div className="flex justify-between pt-1.5 border-t border-[#E4DDD3] font-semibold text-sm">
                  <span>Esperado</span><span className="tabular-nums">{fmtMoney(session.expectedCash)}</span>
                </div>
              </div>
            )}

            <div>
              <label className="font-medium text-[#57534E] block mb-1">Efectivo contado ($)</label>
              <input
                type="number"
                min="0"
                required
                value={countedCash}
                onChange={(e) => setCountedCash(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] font-semibold text-base tabular-nums focus:outline-none focus:border-[#D95D39]"
              />
            </div>

            {!isBlind && liveDiff !== null && (
              <div className={`px-3 py-2 rounded-lg flex justify-between font-semibold tabular-nums ${
                liveDiff === 0
                  ? 'bg-[#DCFCE7] text-[#15803D]'
                  : liveDiff < 0
                    ? 'bg-[#FEE2E2] text-[#B91C1C]'
                    : 'bg-[#E0F2FE] text-[#0369A1]'
              }`}>
                <span>Diferencia</span>
                <span>{liveDiff >= 0 ? `+${fmtMoney(liveDiff)}` : fmtMoney(liveDiff)}</span>
              </div>
            )}

            <input
              type="text"
              placeholder="Notas (opcional)"
              value={closeNotes}
              onChange={(e) => setCloseNotes(e.target.value)}
              className="w-full px-3 py-1.5 rounded-lg border border-[#E4DDD3]"
            />

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setShowCloseModal(false)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
                Cancelar
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#292524] text-white font-semibold cursor-pointer">
                Cerrar caja
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Cancel Order Modal with 1-click chips */}
      <Modal
        open={Boolean(cancelOrder)}
        onClose={() => setCancelOrder(null)}
        title={cancelOrder ? `Anular Pedido #${cancelOrder.order_number}` : ''}
        subtitle="El stock vuelve al freezer"
        maxWidth="max-w-sm"
        borderCls="border-[#FECACA]"
      >
        <form onSubmit={handleCancelOrder} className="space-y-3 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {CANCEL_REASONS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setCancelReason(r)}
                className={`px-2.5 py-1 rounded-full border font-medium cursor-pointer ${
                  cancelReason === r ? 'bg-[#B91C1C] text-white border-[#B91C1C]' : 'bg-[#FAF8F5] border-[#E4DDD3] text-[#44403C]'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          <input
            type="text"
            required
            placeholder="Motivo"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCancelOrder(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
              Volver
            </button>
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#B91C1C] text-white font-semibold cursor-pointer">
              Anular
            </button>
          </div>
        </form>
      </Modal>

      {previewOrder && (
        <ReceiptPreviewModal
          order={previewOrder}
          shopConfig={settings.shop}
          printerConfig={settings.printer}
          title={`Pedido #${previewOrder.order_number}`}
          onClose={() => setPreviewOrder(null)}
        />
      )}
    </div>
  );
}
