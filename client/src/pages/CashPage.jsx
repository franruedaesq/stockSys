import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Ban, Camera, Copy, Lock, Plus, Printer, Trash2, Unlock } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtDateTime, fmtMoney, fmtShortMoney, todayISO } from '../lib/format.js';
import { compressImageFiles } from '../lib/imageCompress.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import ReceiptPreviewModal from '../components/ReceiptPreviewModal.jsx';
import { InfoTip, Modal } from '../components/ui.jsx';

const EXPENSE_CATS = ['proveedor', 'insumos', 'retiro', 'delivery', 'otro'];
const CANCEL_REASONS = ['Error de carga', 'Cliente canceló', 'Sin stock'];
const DAY_EVENT_CHIPS = ['Partido en el club', 'Lluvia', 'Feriado', 'Semana Santa / Pascua'];

export default function CashPage({ onRefreshOven }) {
  const { user } = useAuth();
  const { settings } = useSettings();
  const { showToast } = useToast();
  const canCancel = user?.role === 'owner' || user?.canCancelOrders;
  const aiEnabled = Boolean(settings?.ai?.enabled);
  const expPhotoRef = useRef(null);
  const [parsingExpPhoto, setParsingExpPhoto] = useState(false);

  const [session, setSession] = useState(null);
  const [orders, setOrders] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);

  const [openingCash, setOpeningCash] = useState('0');
  const [orphanInfo, setOrphanInfo] = useState({ count: 0, total: null, blindMode: false });
  const [attachOrphans, setAttachOrphans] = useState(true);
  const [expAmount, setExpAmount] = useState('');
  const [expCat, setExpCat] = useState('insumos');
  const [expDesc, setExpDesc] = useState('');
  const [countedCash, setCountedCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [closeEventTags, setCloseEventTags] = useState([]);
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [cancelOrder, setCancelOrder] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [payOrder, setPayOrder] = useState(null);
  const [payMethod, setPayMethod] = useState('Efectivo');
  const [payCashPaid, setPayCashPaid] = useState('');
  const [payMixed, setPayMixed] = useState({ Efectivo: '', 'Transferencia / QR': '', Tarjeta: '' });
  const [payAccounts, setPayAccounts] = useState([]);
  const [payAccountId, setPayAccountId] = useState(null);
  const [previewOrder, setPreviewOrder] = useState(null);

  const load = useCallback(async () => {
    try {
      const [cur, hist] = await Promise.all([
        apiFetch('/api/cash/current'),
        apiFetch('/api/cash/history')
      ]);
      setSession(cur.session);
      setOrphanInfo({
        count: Number(cur.orphanTodayOrdersCount) || 0,
        total: cur.orphanTodayTotal,
        blindMode: Boolean(cur.blindMode)
      });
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
      const res = await apiFetch('/api/cash/open', {
        method: 'POST',
        body: { openingCash: Number(openingCash) || 0, attachTodayOrphans: attachOrphans }
      });
      const extra = res.attachedOrphansCount > 0 ? ` · ${res.attachedOrphansCount} pedido(s) previos incluidos` : '';
      showToast(`Caja abierta${extra}`, { type: 'success' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function openChangePayment(order) {
    setPayOrder(order);
    setPayMethod(order.payment_method || 'Efectivo');
    setPayCashPaid(order.cash_paid > 0 ? String(order.cash_paid) : String(order.total || 0));
    const bd = order.payment_breakdown || {};
    setPayMixed({
      Efectivo: bd.Efectivo ? String(bd.Efectivo) : '',
      'Transferencia / QR': bd['Transferencia / QR'] ? String(bd['Transferencia / QR']) : '',
      Tarjeta: bd.Tarjeta ? String(bd.Tarjeta) : ''
    });
    setPayAccountId(order.payment_account_id || null);
    if (settings?.pos?.enableMultiAccounts) {
      try {
        const list = await apiFetch('/api/payment-accounts');
        setPayAccounts(list);
        if (!order.payment_account_id && list.length > 0) {
          const avail = list.find((a) => !a.limitReached) || list[0];
          setPayAccountId(avail.id);
        }
      } catch {
        setPayAccounts([]);
      }
    } else {
      setPayAccounts([]);
    }
  }

  async function handleSavePaymentChange(e) {
    e.preventDefault();
    if (!payOrder) return;
    try {
      const breakdown = {
        Efectivo: Number(payMixed.Efectivo) || 0,
        'Transferencia / QR': Number(payMixed['Transferencia / QR']) || 0,
        Tarjeta: Number(payMixed.Tarjeta) || 0
      };
      await apiFetch(`/api/orders/${payOrder.id}/payment`, {
        method: 'PATCH',
        body: {
          paymentMethod: payMethod,
          paymentBreakdown: payMethod === 'Mixto' ? breakdown : {},
          paymentAccountId: settings?.pos?.enableMultiAccounts ? payAccountId : null,
          cashPaid: payMethod === 'Efectivo' ? (Number(payCashPaid) || payOrder.total) : 0
        }
      });
      setPayOrder(null);
      showToast('Medio de pago actualizado', { type: 'success' });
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

  async function handleExpensePhoto(e) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    e.target.value = '';
    setParsingExpPhoto(true);
    try {
      const compressed = await compressImageFiles(files, { maxFiles: 3 });
      const res = await apiFetch('/api/ai/parse-expense', {
        method: 'POST',
        body: { images: compressed.map((p) => ({ mimeType: p.mimeType, base64: p.base64 })) }
      });
      if (res.amount > 0) setExpAmount(String(res.amount));
      if (res.category) setExpCat(res.category);
      if (res.description) setExpDesc(res.description);
      showToast('Ticket leído · Revisá los datos y tocá Agregar', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setParsingExpPhoto(false);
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

  async function handleCopyWhatsappSummary(sessionId) {
    try {
      const res = await apiFetch(`/api/cash/sessions/${sessionId}/whatsapp-summary`);
      await navigator.clipboard.writeText(res.text);
      showToast('Resumen copiado para WhatsApp', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleCloseCash(e) {
    e.preventDefault();
    try {
      const tagsToSave = [...closeEventTags];
      const res = await apiFetch('/api/cash/close', {
        method: 'POST',
        body: { countedCash: Number(countedCash), notes: closeNotes }
      });
      if (tagsToSave.length > 0) {
        const d = todayISO();
        await Promise.all(
          tagsToSave.map((tag) => apiFetch('/api/day-events', { method: 'POST', body: { eventDate: d, tag } }).catch(() => {}))
        );
      }
      setShowCloseModal(false);
      setCountedCash('');
      setCloseNotes('');
      setCloseEventTags([]);
      if (res.session.blindMode) {
        showToast('Caja cerrada · El Dueño verá la diferencia en el historial', { type: 'success' });
      } else {
        showToast(`Caja cerrada · Diferencia ${fmtMoney(res.session.difference)}`, {
          type: 'success',
          duration: 6500,
          action: settings?.pos?.enableWhatsappSummary
            ? { label: 'Copiar WhatsApp', onClick: () => handleCopyWhatsappSummary(res.session.id) }
            : undefined
        });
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
          {orphanInfo.count > 0 && (
            <label className="flex items-start gap-2 text-left text-xs p-2.5 rounded-xl bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] cursor-pointer">
              <input
                type="checkbox"
                checked={attachOrphans}
                onChange={(e) => setAttachOrphans(e.target.checked)}
                className="mt-0.5 accent-[#D95D39]"
              />
              <span>
                Incluir <strong>{orphanInfo.count}</strong> pedido(s) cobrado(s) hoy antes de abrir caja
                {!orphanInfo.blindMode && orphanInfo.total > 0 ? ` (${fmtMoney(orphanInfo.total)})` : ''}
              </span>
            </label>
          )}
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
                  <Printer className="w-3.5 h-3.5" /> Imprimir parcial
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
                { label: 'Esperado en cajón', val: fmtMoney(session.expectedCash), highlight: true, tip: 'Efectivo inicial + ventas en efectivo − gastos y retiros del turno.' }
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
                  <div className="text-xl font-semibold tabular-nums mt-0.5">{k.val}</div>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)] gap-4 items-start">
            {/* Expenses */}
            <div className="bg-white border border-[#E4DDD3] rounded-2xl p-3.5 shadow-xs space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold text-sm text-[#1C1917]">Gastos</h2>
                <div className="flex items-center gap-2">
                  {aiEnabled && (
                    <>
                      <input ref={expPhotoRef} type="file" accept="image/*" onChange={handleExpensePhoto} className="hidden" />
                      <button
                        type="button"
                        disabled={parsingExpPhoto}
                        onClick={() => expPhotoRef.current?.click()}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#F3D7CA] bg-[#FFF7F2] hover:border-[#D95D39] text-[#B84323] text-[11px] font-medium cursor-pointer disabled:opacity-50"
                      >
                        <Camera className="w-3 h-3" /> {parsingExpPhoto ? 'Leyendo...' : 'Foto ticket'}
                      </button>
                    </>
                  )}
                  <span className="text-xs font-medium text-[#B91C1C] tabular-nums">−{fmtMoney(session.totalExpenses)}</span>
                </div>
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
                  <div className="flex items-center gap-1">
                    <select
                      value={expCat}
                      onChange={(e) => setExpCat(e.target.value)}
                      className="flex-1 px-2 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] capitalize"
                    >
                      {EXPENSE_CATS.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                    <InfoTip text="Usá Retiro para plata que sacás del cajón (ej. dueño o banco); se descuenta del efectivo esperado." />
                  </div>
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
              <div className="px-3.5 py-2.5 border-b border-[#EFEAE2] flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold text-sm text-[#1C1917]">Pedidos</h2>
                {!isBlind && (
                  <div className="flex flex-wrap items-center gap-2.5 text-xs tabular-nums">
                    {(session.promoDiscountTotal > 0 || session.manualDiscountTotal > 0) && (
                      <span className="text-[#15803D]">
                        {session.promoDiscountTotal > 0 && `Promos −${fmtMoney(session.promoDiscountTotal)}`}
                        {session.promoDiscountTotal > 0 && session.manualDiscountTotal > 0 && ' · '}
                        {session.manualDiscountTotal > 0 && `Desc. manual −${fmtMoney(session.manualDiscountTotal)}`}
                      </span>
                    )}
                    <span className="font-medium text-[#57534E]">Total {fmtMoney(session.totalSales)}</span>
                  </div>
                )}
              </div>
              <table className="w-full text-xs">
                <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left">
                  <tr>
                    <th className="px-3.5 py-2">#</th>
                    <th className="px-3 py-2">Detalle</th>
                    {!isBlind && <th className="px-3 py-2">Pago</th>}
                    {!isBlind && <th className="px-3 py-2 text-right">Total</th>}
                    <th className="px-3 py-2 text-center">Estado</th>
                    <th className="px-3.5 py-2 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EBE3]">
                  {orders.length === 0 ? (
                    <tr><td colSpan={isBlind ? 4 : 6} className="py-8 text-center text-[#A8A29E]">Sin pedidos aún</td></tr>
                  ) : orders.map((o) => (
                    <tr key={o.id} className={o.status === 'cancelled' ? 'opacity-45 bg-[#FAF8F5]' : 'hover:bg-[#FAF8F5]'}>
                      <td className="px-3.5 py-2 font-medium tabular-nums">#{o.order_number}</td>
                      <td className="px-3 py-2 text-[#44403C]">
                        <div>{o.items.map((i) => `${i.qty}× ${i.product_name}`).join(', ')}</div>
                        {!isBlind && (o.promo_discount > 0 || o.manual_discount > 0) && (
                          <div className="flex flex-wrap gap-1 mt-0.5 text-[10px]">
                            {o.promo_discount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-[#DCFCE7] text-[#15803D] font-medium">
                                {o.promo_label || 'Promo'} −{fmtMoney(o.promo_discount)}
                              </span>
                            )}
                            {o.manual_discount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] font-medium">
                                Desc.{o.manual_discount_reason ? ` (${o.manual_discount_reason})` : ''} −{fmtMoney(o.manual_discount)}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      {!isBlind && <td className="px-3 py-2 text-[#57534E]">{o.payment_method === 'Transferencia / QR' ? 'Transf./QR' : o.payment_method}</td>}
                      {!isBlind && <td className="px-3 py-2 text-right font-semibold tabular-nums">{fmtMoney(o.total)}</td>}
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
                            title={isBlind ? 'Ver / Reimprimir comanda' : 'Ver / Reimprimir ticket'}
                            className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#292524] text-[#57534E] hover:text-[#1C1917] inline-flex items-center justify-center cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>
                          {canCancel && o.status !== 'cancelled' && !isBlind && (
                            <button
                              type="button"
                              onClick={() => openChangePayment(o)}
                              title="Cambiar medio de pago"
                              className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#D95D39] text-[#57534E] hover:text-[#D95D39] inline-flex items-center justify-center cursor-pointer"
                            >
                              <ArrowLeftRight className="w-3.5 h-3.5" />
                            </button>
                          )}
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
                  <td className="px-3.5 py-2 text-right whitespace-nowrap">
                    {!h.blindMode && (
                      <div className="inline-flex items-center gap-1">
                        {settings?.pos?.enableWhatsappSummary && (
                          <button
                            type="button"
                            onClick={() => handleCopyWhatsappSummary(h.id)}
                            title="Copiar resumen WhatsApp"
                            className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#15803D] text-[#57534E] hover:text-[#15803D] inline-flex items-center justify-center cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handlePrintCashClose(h.id)}
                          title="Imprimir cierre 80mm"
                          className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#292524] text-[#57534E] inline-flex items-center justify-center cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                      </div>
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

            {user?.role === 'owner' && Boolean(settings?.pos?.enableIntelligence) && (
              <div className="space-y-1">
                <div className="text-[11px] text-[#78716C]">Evento del día (opcional, para Inteligencia)</div>
                <div className="flex flex-wrap gap-1">
                  {DAY_EVENT_CHIPS.map((tag) => {
                    const active = closeEventTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setCloseEventTags((prev) => active ? prev.filter((t) => t !== tag) : [...prev, tag])}
                        className={`px-2 py-0.5 rounded-full border text-[11px] cursor-pointer ${
                          active ? 'bg-[#292524] text-white border-[#292524]' : 'bg-[#FAF8F5] border-[#E4DDD3] text-[#57534E]'
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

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

      {/* Change Payment Method Modal */}
      <Modal
        open={Boolean(payOrder)}
        onClose={() => setPayOrder(null)}
        title={payOrder ? `Cambiar pago · Pedido #${payOrder.order_number}` : ''}
        subtitle={payOrder ? `Total ${fmtMoney(payOrder.total)} · No modifica stock` : ''}
        maxWidth="max-w-sm"
      >
        {payOrder && (
          <form onSubmit={handleSavePaymentChange} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-1.5">
              {['Efectivo', 'Transferencia / QR', 'Tarjeta', 'Mixto'].map((pm) => (
                <button
                  key={pm}
                  type="button"
                  onClick={() => setPayMethod(pm)}
                  className={`py-2 px-2 rounded-lg border font-medium cursor-pointer ${
                    payMethod === pm
                      ? 'bg-[#292524] text-white border-[#292524]'
                      : 'bg-[#FAF8F5] text-[#44403C] border-[#E4DDD3]'
                  }`}
                >
                  {pm === 'Transferencia / QR' ? 'Transf. / QR' : pm}
                </button>
              ))}
            </div>

            {payMethod === 'Efectivo' && (
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Paga con ($)</label>
                <input
                  type="number"
                  min={payOrder.total}
                  value={payCashPaid}
                  onChange={(e) => setPayCashPaid(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] font-semibold tabular-nums"
                />
              </div>
            )}

            {payMethod === 'Mixto' && (
              <div className="space-y-1.5 p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
                {['Efectivo', 'Transferencia / QR', 'Tarjeta'].map((m) => (
                  <div key={m} className="flex items-center justify-between gap-2">
                    <span className="text-[#57534E]">{m === 'Transferencia / QR' ? 'Transf./QR' : m}</span>
                    <input
                      type="number"
                      min="0"
                      value={payMixed[m]}
                      onChange={(e) => setPayMixed((p) => ({ ...p, [m]: e.target.value }))}
                      placeholder="0"
                      className="w-28 text-right px-2 py-1 rounded border border-[#E4DDD3] bg-white font-medium tabular-nums"
                    />
                  </div>
                ))}
                <div className="flex justify-between pt-1 border-t border-[#E4DDD3] font-medium tabular-nums">
                  <span>Suma</span>
                  <span>
                    {fmtMoney((Number(payMixed.Efectivo) || 0) + (Number(payMixed['Transferencia / QR']) || 0) + (Number(payMixed.Tarjeta) || 0))} / {fmtMoney(payOrder.total)}
                  </span>
                </div>
              </div>
            )}

            {settings?.pos?.enableMultiAccounts && payAccounts.length >= 2 && (
              payMethod === 'Transferencia / QR' || (payMethod === 'Mixto' && Number(payMixed['Transferencia / QR']) > 0)
            ) && (
              <div className="space-y-1">
                <label className="font-medium text-[#57534E] block">Cuenta de transferencia</label>
                <div className="flex flex-wrap gap-1.5">
                  {payAccounts.map((acc) => (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => setPayAccountId(acc.id)}
                      className={`px-2.5 py-1.5 rounded-lg border text-left cursor-pointer ${
                        payAccountId === acc.id
                          ? 'bg-[#FFF3EC] border-[#D95D39] text-[#1C1917] font-medium'
                          : 'bg-[#FAF8F5] border-[#E4DDD3] text-[#57534E]'
                      }`}
                    >
                      {acc.name} · {fmtShortMoney(acc.monthTotal)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setPayOrder(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
                Cancelar
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">
                Guardar pago
              </button>
            </div>
          </form>
        )}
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
