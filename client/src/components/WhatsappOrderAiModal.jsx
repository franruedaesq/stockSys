import React, { useEffect, useState } from 'react';
import { Clock, ShoppingBag, Sparkles, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtMoney, todayISO } from '../lib/format.js';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from './ui.jsx';

export default function WhatsappOrderAiModal({
  open,
  onClose,
  mode = 'pos', // 'pos' | 'scheduled'
  products = [],
  scheduledEnabled = false,
  onApplyToCart,
  onScheduledCreated
}) {
  const { showToast } = useToast();
  const [rawText, setRawText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState(null);

  useEffect(() => {
    if (!open) return;
    setRawText('');
    setDraft(null);
  }, [open]);

  async function handleParse() {
    if (!rawText.trim()) return;
    setParsing(true);
    try {
      const res = await apiFetch('/api/ai/parse-whatsapp-order', {
        method: 'POST',
        body: { text: rawText }
      });
      setDraft({
        customerName: res.customerName || '',
        customerPhone: res.customerPhone || '',
        cooking: res.cooking || 'Horneadas',
        note: res.note || '',
        pickupDate: res.pickupDate || todayISO(),
        pickupTime: res.pickupTime || (mode === 'scheduled' ? '21:00' : ''),
        items: (res.items || []).map((it, idx) => ({ ...it, uid: idx + 1 })),
        unmatched: res.unmatched || []
      });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setParsing(false);
    }
  }

  function handleLoadToCart() {
    if (!draft) return;
    const valid = draft.items.filter((i) => Number(i.productId) > 0 && Number(i.qty) > 0);
    if (valid.length === 0) {
      showToast('No hay productos válidos para cargar.', { type: 'warning' });
      return;
    }
    onApplyToCart?.({
      items: valid.map((i) => ({ productId: Number(i.productId), qty: Number(i.qty) })),
      customerName: draft.customerName,
      note: draft.note,
      cooking: draft.cooking,
      pickupTime: draft.pickupTime
    });
    onClose?.();
  }

  async function handleSaveScheduled() {
    if (!draft) return;
    const valid = draft.items.filter((i) => Number(i.productId) > 0 && Number(i.qty) > 0);
    if (valid.length === 0) {
      showToast('Agregá al menos un producto válido.', { type: 'warning' });
      return;
    }
    if (!draft.pickupDate || !draft.pickupTime) {
      showToast('Indicá fecha y hora de retiro para guardar el encargo.', { type: 'warning' });
      return;
    }
    setSaving(true);
    try {
      await apiFetch('/api/scheduled-orders', {
        method: 'POST',
        body: {
          customerName: draft.customerName,
          customerPhone: draft.customerPhone,
          pickupDate: draft.pickupDate,
          pickupTime: draft.pickupTime,
          cooking: draft.cooking,
          note: draft.note,
          paymentStatus: 'pending',
          paymentMethod: 'Efectivo',
          items: valid.map((i) => ({ productId: Number(i.productId), qty: Number(i.qty) }))
        }
      });
      showToast('Encargo creado desde WhatsApp', { type: 'success' });
      onScheduledCreated?.();
      onClose?.();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Pegar pedido de WhatsApp (IA)"
      subtitle="Interpretá mensajes de clientes y revisalos antes de cargar"
      maxWidth="max-w-xl"
    >
      <div className="space-y-3 text-xs">
        <div className="space-y-2">
          <textarea
            rows={4}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={'Pegá el mensaje del cliente, ej:\n"Hola! Soy Marcos, quiero 6 criollas, 4 de pollo y 2 de humita horneadas para retirar a las 21:30. Separar las picantes porfa"'}
            className="w-full p-2.5 rounded-xl border border-[#D6CFC5] bg-white focus:outline-none focus:border-[#D95D39]"
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={parsing || !rawText.trim()}
              onClick={handleParse}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#292524] text-white font-semibold cursor-pointer disabled:opacity-45"
            >
              <Sparkles className="w-3.5 h-3.5" /> {parsing ? 'Interpretando...' : 'Interpretar mensaje'}
            </button>
          </div>
        </div>

        {draft && (
          <div className="space-y-3 pt-2 border-t border-[#EFEAE2]">
            {draft.unmatched.length > 0 && (
              <div className="p-2.5 rounded-lg bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E]">
                No se reconocieron: {draft.unmatched.map((u) => `${u.qty}× "${u.rawQuery}"`).join(', ')}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                placeholder="Cliente"
                value={draft.customerName}
                onChange={(e) => setDraft((d) => ({ ...d, customerName: e.target.value }))}
                className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]"
              />
              <select
                value={draft.cooking}
                onChange={(e) => setDraft((d) => ({ ...d, cooking: e.target.value }))}
                className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5]"
              >
                <option value="Horneadas">Horneadas</option>
                <option value="Crudas">Crudas</option>
              </select>
              <input
                type="text"
                placeholder="Nota (ej: sin picante)"
                value={draft.note}
                onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
                className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]"
              />
            </div>

            {(mode === 'scheduled' || scheduledEnabled || Boolean(draft.pickupTime)) && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[#57534E] font-medium block mb-0.5">Fecha retiro</label>
                  <input
                    type="date"
                    value={draft.pickupDate}
                    onChange={(e) => setDraft((d) => ({ ...d, pickupDate: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]"
                  />
                </div>
                <div>
                  <label className="text-[#57534E] font-medium block mb-0.5">Hora retiro</label>
                  <input
                    type="time"
                    value={draft.pickupTime}
                    onChange={(e) => setDraft((d) => ({ ...d, pickupTime: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]"
                  />
                </div>
              </div>
            )}

            <div className="border border-[#E4DDD3] rounded-xl overflow-hidden">
              <div className="px-3 py-1.5 bg-[#FAF8F5] border-b border-[#EFEAE2] font-semibold text-[#1C1917]">
                Ítems detectados ({draft.items.reduce((a, i) => a + Number(i.qty || 0), 0)} u.)
              </div>
              {draft.items.length === 0 ? (
                <div className="py-5 text-center text-[#A8A29E]">No se detectaron productos del catálogo.</div>
              ) : (
                <div className="max-h-48 overflow-y-auto divide-y divide-[#F0EBE3]">
                  {draft.items.map((it) => (
                    <div key={it.uid} className="px-3 py-1.5 flex items-center justify-between gap-2 bg-white">
                      <select
                        value={it.productId}
                        onChange={(e) => {
                          const p = products.find((x) => x.id === Number(e.target.value));
                          setDraft((d) => ({
                            ...d,
                            items: d.items.map((x) => (x.uid === it.uid && p ? { ...x, productId: p.id, code: p.code, name: p.name, unitPrice: p.price } : x))
                          }));
                        }}
                        className="flex-1 min-w-0 px-2 py-1 rounded border border-[#E4DDD3] font-medium"
                      >
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>{p.code} · {p.name} ({fmtMoney(p.price)})</option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min="1"
                        value={it.qty}
                        onChange={(e) => setDraft((d) => ({
                          ...d,
                          items: d.items.map((x) => (x.uid === it.uid ? { ...x, qty: Number(e.target.value) } : x))
                        }))}
                        className="w-16 text-center px-1.5 py-1 rounded border border-[#D6CFC5] font-semibold tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => setDraft((d) => ({ ...d, items: d.items.filter((x) => x.uid !== it.uid) }))}
                        className="text-[#A8A29E] hover:text-[#B91C1C] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
                Cancelar
              </button>
              {(mode === 'scheduled' || scheduledEnabled) && (
                <button
                  type="button"
                  disabled={saving || draft.items.length === 0}
                  onClick={handleSaveScheduled}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#292524] bg-white hover:bg-[#FAF8F5] text-[#1C1917] font-semibold cursor-pointer disabled:opacity-45"
                >
                  <Clock className="w-3.5 h-3.5" /> {saving ? 'Guardando...' : 'Guardar como encargo'}
                </button>
              )}
              {mode === 'pos' && (
                <button
                  type="button"
                  disabled={draft.items.length === 0}
                  onClick={handleLoadToCart}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-45"
                >
                  <ShoppingBag className="w-3.5 h-3.5" /> Cargar al carrito
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
