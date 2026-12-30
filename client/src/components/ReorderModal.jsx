import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, MessageCircle } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from './ui.jsx';

export default function ReorderModal({ open, onClose }) {
  const { settings } = useSettings();
  const { showToast } = useToast();
  const [items, setItems] = useState([]);
  const [boxesDraft, setBoxesDraft] = useState({});
  const [coverDays, setCoverDays] = useState(7);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    try {
      const res = await apiFetch(`/api/stock/reorder-suggestion?days=14&coverDays=${coverDays}`);
      setItems(res.items || []);
      const nextDraft = {};
      for (const it of res.items || []) {
        nextDraft[it.productId] = it.suggestedBoxes;
      }
      setBoxesDraft(nextDraft);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [open, coverDays, showToast]);

  useEffect(() => {
    load();
  }, [load]);

  const whatsappText = useMemo(() => {
    const shopName = settings?.shop?.name || 'el local';
    const lines = items
      .filter((i) => Number(boxesDraft[i.productId]) > 0)
      .map((i) => {
        const b = Math.floor(Number(boxesDraft[i.productId]));
        return `- ${b} ${b === 1 ? 'caja' : 'cajas'} de ${i.name} (${b * i.unitsPerBox} u.)`;
      });
    if (lines.length === 0) return `Hola! Por el momento ${shopName} está cubierto de stock.`;
    return `Hola! Te paso pedido para ${shopName}:\n${lines.join('\n')}\nGracias!`;
  }, [items, boxesDraft, settings?.shop?.name]);

  const totalBoxes = useMemo(
    () => Object.values(boxesDraft).reduce((acc, v) => acc + (Math.max(0, Math.floor(Number(v) || 0))), 0),
    [boxesDraft]
  );

  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(whatsappText);
      showToast('Pedido copiado para WhatsApp', { type: 'success' });
    } catch {
      showToast('No se pudo copiar automáticamente', { type: 'error' });
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Pedido a franquicia (WhatsApp)"
      subtitle="Basado en stock objetivo o promedio de ventas de los últimos 14 días"
      maxWidth="max-w-2xl"
    >
      <div className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[#78716C]">Cubrir:</span>
            {[7, 10, 14].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setCoverDays(d)}
                className={`px-2.5 py-1 rounded-lg border font-medium cursor-pointer ${
                  coverDays === d ? 'bg-[#292524] text-white border-[#292524]' : 'bg-white border-[#E4DDD3] text-[#57534E]'
                }`}
              >
                {d} días
              </button>
            ))}
          </div>
          <span className="font-semibold text-[#1C1917] tabular-nums">Total: {totalBoxes} cajas</span>
        </div>

        {loading ? (
          <div className="py-8 text-center text-[#78716C]">Calculando...</div>
        ) : (
          <div className="border border-[#E4DDD3] rounded-xl overflow-x-auto max-h-[250px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left sticky top-0">
                <tr>
                  <th className="px-3 py-2">Variedad</th>
                  <th className="px-2 py-2 text-right">Actual</th>
                  <th className="px-2 py-2 text-right">Objetivo</th>
                  <th className="px-2 py-2 text-right">Por caja</th>
                  <th className="px-3 py-2 text-center">Pedir cajas</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EBE3]">
                {items.map((it) => {
                  const val = boxesDraft[it.productId] ?? 0;
                  return (
                    <tr key={it.productId} className={val > 0 ? 'bg-[#FFF7F2]' : 'bg-white'}>
                      <td className="px-3 py-1.5 font-medium text-[#1C1917]">
                        {it.name}
                        <span className="ml-1.5 text-[#A8A29E] font-normal">
                          {it.targetSource === 'manual' ? '(obj)' : '(ventas)'}
                        </span>
                      </td>
                      <td className={`px-2 py-1.5 text-right tabular-nums ${it.currentStock <= 0 ? 'text-[#B91C1C] font-semibold' : ''}`}>
                        {it.currentStock}
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums text-[#78716C]">{it.targetStock}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums text-[#78716C]">{it.unitsPerBox}</td>
                      <td className="px-3 py-1.5 text-center">
                        <input
                          type="number"
                          min="0"
                          value={val}
                          onChange={(e) => setBoxesDraft((p) => ({ ...p, [it.productId]: Math.max(0, Math.floor(Number(e.target.value) || 0)) }))}
                          className="w-16 text-center px-1.5 py-1 rounded-lg border border-[#D6CFC5] bg-white font-semibold tabular-nums"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div>
          <label className="font-medium text-[#57534E] block mb-1 flex items-center gap-1">
            <MessageCircle className="w-3.5 h-3.5 text-[#15803D]" /> Vista previa del mensaje
          </label>
          <textarea
            readOnly
            rows={5}
            value={whatsappText}
            className="w-full p-2.5 rounded-xl border border-[#E4DDD3] bg-[#FAF8F5] font-mono text-xs"
          />
        </div>

        <div className="flex justify-end gap-2 pt-1 border-t border-[#EFEAE2]">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
            Cerrar
          </button>
          <button
            type="button"
            onClick={copyMessage}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#15803D] hover:bg-[#166534] text-white font-semibold cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" /> Copiar para WhatsApp
          </button>
        </div>
      </div>
    </Modal>
  );
}
