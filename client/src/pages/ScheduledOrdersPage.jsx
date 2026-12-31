import React, { useCallback, useEffect, useState } from 'react';
import { Clock, Flame, MessageSquareText, X } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtDate, fmtMoney } from '../lib/format.js';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from '../components/ui.jsx';
import WhatsappOrderAiModal from '../components/WhatsappOrderAiModal.jsx';

function minutesUntilPickup(pickupDate, pickupTime) {
  if (!pickupDate || !pickupTime) return 9999;
  const target = new Date(`${pickupDate}T${pickupTime}:00`);
  if (Number.isNaN(target.getTime())) return 9999;
  return Math.round((target.getTime() - Date.now()) / 60000);
}

export default function ScheduledOrdersPage({ onRefreshOven }) {
  const { settings } = useSettings();
  const aiEnabled = Boolean(settings?.ai?.enabled);
  const { showToast } = useToast();
  const [orders, setOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [waAiOpen, setWaAiOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sendModal, setSendModal] = useState(null);
  const [payMethod, setPayMethod] = useState('Efectivo');
  const [, setTick] = useState(0);

  const load = useCallback(async () => {
    try {
      const reqs = [apiFetch(`/api/scheduled-orders${showAll ? '?all=true' : ''}`)];
      if (aiEnabled) reqs.push(apiFetch('/api/products'));
      const [list, prods] = await Promise.all(reqs);
      setOrders(list);
      if (aiEnabled && prods) setProducts(prods);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [showAll, showToast, aiEnabled]);

  useEffect(() => {
    load();
    const id = setInterval(() => {
      setTick((t) => t + 1);
      load();
    }, 20000);
    return () => clearInterval(id);
  }, [load]);

  async function sendToOven(sch, method = null) {
    try {
      const res = await apiFetch(`/api/scheduled-orders/${sch.id}/send-to-oven`, {
        method: 'POST',
        body: method ? { paymentMethod: method } : {}
      });
      setSendModal(null);
      showToast(`Encargo enviado a horno como Pedido #${res.orderNumber}`, { type: 'success' });
      await Promise.all([load(), onRefreshOven?.()]);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function cancelScheduled(sch) {
    try {
      await apiFetch(`/api/scheduled-orders/${sch.id}/cancel`, { method: 'POST' });
      showToast('Encargo cancelado', { type: 'success' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  if (loading) return <div className="py-12 text-center text-sm text-[#78716C]">Cargando...</div>;

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div>
          <h1 className="font-semibold text-xl text-[#1C1917]">Encargos programados</h1>
          <p className="text-xs text-[#78716C]">Guardalos desde el Mostrador con "Guardar como encargo".</p>
        </div>
        <div className="flex items-center gap-1.5">
          {aiEnabled && (
            <button
              type="button"
              onClick={() => setWaAiOpen(true)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#F3D7CA] bg-[#FFF7F2] hover:border-[#D95D39] text-[#B84323] text-xs font-medium cursor-pointer"
            >
              <MessageSquareText className="w-3.5 h-3.5" /> Pegar WA
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className={`px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
              showAll ? 'bg-[#292524] text-white border-[#292524]' : 'bg-white border-[#E4DDD3] text-[#57534E]'
            }`}
          >
            {showAll ? 'Ver solo pendientes' : 'Ver historial'}
          </button>
        </div>
      </div>

      {orders.length === 0 ? (
        <div className="bg-white border border-[#E4DDD3] rounded-2xl p-10 text-center text-sm text-[#A8A29E]">
          No hay encargos {showAll ? 'registrados' : 'pendientes'}.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {orders.map((sch) => {
            const mins = minutesUntilPickup(sch.pickupDate, sch.pickupTime);
            const isSoon = sch.status === 'scheduled' && mins <= 20;
            return (
              <div
                key={sch.id}
                className={`rounded-2xl p-4 border shadow-xs space-y-2.5 text-xs ${
                  sch.status !== 'scheduled'
                    ? 'bg-[#FAF8F5] border-[#EFEAE2] opacity-70'
                    : isSoon
                      ? 'bg-[#FFFBEB] border-[#F59E0B]'
                      : 'bg-white border-[#E4DDD3]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-sm text-[#1C1917]">
                      {sch.customerName || 'Cliente sin nombre'}
                    </div>
                    {sch.customerPhone && <div className="text-[#78716C]">{sch.customerPhone}</div>}
                  </div>
                  <div className="text-right shrink-0">
                    <div className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold tabular-nums ${
                      isSoon ? 'bg-[#F59E0B] text-[#1C1917]' : 'bg-[#EFEAE2] text-[#44403C]'
                    }`}>
                      <Clock className="w-3 h-3" /> {sch.pickupTime}
                    </div>
                    <div className="text-[11px] text-[#78716C] mt-0.5">
                      {fmtDate(sch.pickupDate)}
                      {sch.status === 'scheduled' && (
                        mins <= 0 ? ' · ¡Vencido!' : mins <= 180 ? ` · faltan ${mins}m` : ''
                      )}
                    </div>
                  </div>
                </div>

                <div className="p-2.5 rounded-xl bg-white/80 border border-[#EFEAE2] space-y-0.5">
                  {sch.items.map((it, idx) => (
                    <div key={idx} className="flex justify-between">
                      <span><strong>{it.qty}×</strong> {it.productName}</span>
                      <span className="tabular-nums text-[#78716C]">{fmtMoney(it.subtotal)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between pt-1 border-t border-[#EFEAE2] font-semibold">
                    <span>Total ({sch.cooking})</span>
                    <span className="tabular-nums">{fmtMoney(sch.total)}</span>
                  </div>
                </div>

                {sch.note && <div className="text-[#B84323] font-medium">Nota: {sch.note}</div>}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className={`px-2 py-0.5 rounded-full font-medium ${
                    sch.status === 'sent_to_oven' ? 'bg-[#DCFCE7] text-[#15803D]'
                      : sch.status === 'cancelled' ? 'bg-[#FEE2E2] text-[#B91C1C]'
                        : sch.paymentStatus === 'paid' ? 'bg-[#DCFCE7] text-[#15803D]'
                          : 'bg-[#FEF3C7] text-[#92400E]'
                  }`}>
                    {sch.status === 'sent_to_oven' ? `En horno (#${sch.orderId || ''})`
                      : sch.status === 'cancelled' ? 'Cancelado'
                        : sch.paymentStatus === 'paid' ? `Pagado (${sch.paymentMethod})`
                          : 'Paga al retirar'}
                  </span>

                  {sch.status === 'scheduled' && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => cancelScheduled(sch)}
                        title="Cancelar encargo"
                        className="p-1.5 rounded-lg border border-[#FECACA] text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (sch.paymentStatus === 'paid') sendToOven(sch);
                          else {
                            setPayMethod(sch.paymentMethod || 'Efectivo');
                            setSendModal(sch);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer"
                      >
                        <Flame className="w-3.5 h-3.5" /> Pasar a Horno
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(sendModal)}
        onClose={() => setSendModal(null)}
        title="Cobrar y pasar a horno"
        subtitle={sendModal ? `${sendModal.customerName || 'Encargo'} · ${fmtMoney(sendModal.total)}` : ''}
        maxWidth="max-w-sm"
      >
        {sendModal && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-1.5">
              {['Efectivo', 'Transferencia / QR', 'Tarjeta'].map((pm) => (
                <button
                  key={pm}
                  type="button"
                  onClick={() => setPayMethod(pm)}
                  className={`py-2 px-1.5 rounded-lg border font-medium cursor-pointer ${
                    payMethod === pm ? 'bg-[#292524] text-white border-[#292524]' : 'bg-[#FAF8F5] border-[#E4DDD3]'
                  }`}
                >
                  {pm === 'Transferencia / QR' ? 'Transf.' : pm}
                </button>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSendModal(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] cursor-pointer">Cancelar</button>
              <button type="button" onClick={() => sendToOven(sendModal, payMethod)} className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Confirmar</button>
            </div>
          </div>
        )}
      </Modal>

      {aiEnabled && (
        <WhatsappOrderAiModal
          open={waAiOpen}
          onClose={() => setWaAiOpen(false)}
          mode="scheduled"
          products={products}
          scheduledEnabled={true}
          onScheduledCreated={load}
        />
      )}
    </div>
  );
}
