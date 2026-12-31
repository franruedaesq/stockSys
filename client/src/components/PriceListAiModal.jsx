import React, { useEffect, useRef, useState } from 'react';
import { Camera, Sparkles, X } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtMoney } from '../lib/format.js';
import { compressImageFiles } from '../lib/imageCompress.js';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from './ui.jsx';

export default function PriceListAiModal({ open, onClose, categories = [], onApplied }) {
  const { showToast } = useToast();
  const fileRef = useRef(null);

  const [photos, setPhotos] = useState([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [matched, setMatched] = useState([]);
  const [newProducts, setNewProducts] = useState([]);
  const [analyzed, setAnalyzed] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPhotos([]);
    setMatched([]);
    setNewProducts([]);
    setAnalyzed(false);
  }, [open]);

  async function handleFiles(e) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    e.target.value = '';
    const remaining = Math.max(0, 10 - photos.length);
    if (remaining === 0) {
      showToast('Máximo 10 fotos por lectura', { type: 'warning' });
      return;
    }
    try {
      const compressed = await compressImageFiles(files, { maxFiles: remaining });
      setPhotos((prev) => [...prev, ...compressed].slice(0, 10));
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleAnalyze() {
    if (photos.length === 0) return;
    setAnalyzing(true);
    try {
      const res = await apiFetch('/api/ai/parse-price-list', {
        method: 'POST',
        body: {
          images: photos.map((p) => ({ mimeType: p.mimeType, base64: p.base64 }))
        }
      });
      setMatched((res.matched || []).map((m) => ({ ...m, selected: Boolean(m.changed) })));
      setNewProducts((res.newProducts || []).map((np, idx) => ({
        ...np,
        uid: idx + 1,
        selected: false,
        categoryId: np.categoryId || categories[0]?.id || ''
      })));
      setAnalyzed(true);
      showToast(`Carta analizada: ${res.summary?.matchedCount || 0} coincidencias, ${res.summary?.newCount || 0} nuevos`, { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleApply() {
    const toUpdate = matched.filter((m) => m.selected);
    const toCreate = newProducts.filter((np) => np.selected && np.name.trim() && np.suggestedCode.trim());
    if (toUpdate.length === 0 && toCreate.length === 0) {
      showToast('Seleccioná al menos un cambio para aplicar.', { type: 'warning' });
      return;
    }
    setApplying(true);
    try {
      let updatedCount = 0;
      let createdCount = 0;
      for (const m of toUpdate) {
        await apiFetch(`/api/products/${m.productId}`, {
          method: 'PATCH',
          body: { price: Math.max(0, Math.round(Number(m.newPrice) || 0)) }
        });
        updatedCount += 1;
      }
      for (const np of toCreate) {
        await apiFetch('/api/products', {
          method: 'POST',
          body: {
            categoryId: Number(np.categoryId || categories[0]?.id),
            code: np.suggestedCode.trim().toUpperCase().slice(0, 6),
            name: np.name.trim(),
            price: Math.max(0, Math.round(Number(np.price) || 0)),
            stock: 0
          }
        });
        createdCount += 1;
      }
      showToast(`Aplicado: ${updatedCount} precios actualizados${createdCount > 0 ? `, ${createdCount} productos creados` : ''}`, { type: 'success' });
      onApplied?.();
      onClose?.();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setApplying(false);
    }
  }

  const selectedCount = matched.filter((m) => m.selected).length + newProducts.filter((n) => n.selected).length;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Leer lista de precios / carta con IA"
      subtitle="Revisá cada precio antes de aplicar los cambios"
      maxWidth="max-w-3xl"
    >
      <div className="space-y-3.5 text-xs">
        <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#57534E]">Subí hasta 10 fotos de tu carta o lista de precios actualizada:</span>
            <div className="flex items-center gap-1.5">
              <input ref={fileRef} type="file" accept="image/*" multiple onChange={handleFiles} className="hidden" />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D6CFC5] bg-white hover:border-[#292524] font-medium cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" /> Elegir fotos ({photos.length}/10)
              </button>
              <button
                type="button"
                disabled={analyzing || photos.length === 0}
                onClick={handleAnalyze}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-45"
              >
                <Sparkles className="w-3.5 h-3.5" /> {analyzing ? 'Analizando...' : 'Analizar con IA'}
              </button>
            </div>
          </div>

          {photos.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {photos.map((ph, idx) => (
                <div key={idx} className="relative w-14 h-14 rounded-lg overflow-hidden border border-[#E4DDD3] bg-white">
                  <img src={ph.previewUrl} alt={ph.name} className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setPhotos((prev) => prev.filter((_, i) => i !== idx))}
                    className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 text-white inline-flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {analyzed && (
          <div className="space-y-3">
            {/* Existing matched products */}
            <div className="border border-[#E4DDD3] rounded-xl overflow-hidden">
              <div className="px-3 py-2 bg-[#FAF8F5] border-b border-[#EFEAE2] flex items-center justify-between">
                <span className="font-semibold text-[#1C1917]">Precios detectados ({matched.length})</span>
                <span className="text-[#78716C]">{matched.filter((m) => m.selected).length} seleccionados</span>
              </div>
              {matched.length === 0 ? (
                <div className="py-5 text-center text-[#A8A29E]">No coincidieron productos existentes.</div>
              ) : (
                <div className="max-h-60 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] text-left">
                      <tr>
                        <th className="px-3 py-1.5 w-8"></th>
                        <th className="px-2 py-1.5">Producto</th>
                        <th className="px-2 py-1.5 text-right">Precio actual</th>
                        <th className="px-2 py-1.5 text-right">Precio nuevo</th>
                        <th className="px-3 py-1.5 text-right">Dif.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F0EBE3]">
                      {matched.map((m) => {
                        const diff = (Number(m.newPrice) || 0) - m.currentPrice;
                        return (
                          <tr key={m.productId} className={m.selected ? 'bg-[#FFF7F2]' : 'bg-white'}>
                            <td className="px-3 py-1.5">
                              <input
                                type="checkbox"
                                checked={m.selected}
                                onChange={(e) => setMatched((prev) => prev.map((x) => (x.productId === m.productId ? { ...x, selected: e.target.checked } : x)))}
                                className="accent-[#D95D39]"
                              />
                            </td>
                            <td className="px-2 py-1.5 font-medium text-[#1C1917]">
                              <span className="font-mono text-[#A8A29E] mr-1.5">{m.code}</span>
                              {m.name}
                            </td>
                            <td className="px-2 py-1.5 text-right tabular-nums text-[#78716C]">{fmtMoney(m.currentPrice)}</td>
                            <td className="px-2 py-1.5 text-right">
                              <input
                                type="number"
                                min="0"
                                value={m.newPrice}
                                onChange={(e) => setMatched((prev) => prev.map((x) => (x.productId === m.productId ? { ...x, newPrice: Number(e.target.value), selected: true } : x)))}
                                className="w-24 text-right px-2 py-0.5 rounded border border-[#D6CFC5] bg-white font-semibold tabular-nums"
                              />
                            </td>
                            <td className={`px-3 py-1.5 text-right tabular-nums font-medium ${diff > 0 ? 'text-[#15803D]' : diff < 0 ? 'text-[#B91C1C]' : 'text-[#A8A29E]'}`}>
                              {diff === 0 ? 'Igual' : diff > 0 ? `+${fmtMoney(diff)}` : fmtMoney(diff)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Newly detected products */}
            {newProducts.length > 0 && (
              <div className="border border-[#E4DDD3] rounded-xl overflow-hidden">
                <div className="px-3 py-2 bg-[#FAF8F5] border-b border-[#EFEAE2] flex items-center justify-between">
                  <span className="font-semibold text-[#1C1917]">Productos nuevos detectados ({newProducts.length})</span>
                  <span className="text-[#78716C]">Tildá los que quieras crear</span>
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-[#F0EBE3]">
                  {newProducts.map((np) => (
                    <div key={np.uid} className={`px-3 py-2 flex flex-wrap items-center gap-2 ${np.selected ? 'bg-[#F0FDF4]' : 'bg-white'}`}>
                      <input
                        type="checkbox"
                        checked={np.selected}
                        onChange={(e) => setNewProducts((prev) => prev.map((x) => (x.uid === np.uid ? { ...x, selected: e.target.checked } : x)))}
                        className="accent-[#15803D]"
                      />
                      <input
                        type="text"
                        maxLength={6}
                        value={np.suggestedCode}
                        onChange={(e) => setNewProducts((prev) => prev.map((x) => (x.uid === np.uid ? { ...x, suggestedCode: e.target.value.toUpperCase() } : x)))}
                        className="w-16 px-1.5 py-1 rounded border border-[#D6CFC5] font-mono uppercase text-center"
                      />
                      <input
                        type="text"
                        value={np.name}
                        onChange={(e) => setNewProducts((prev) => prev.map((x) => (x.uid === np.uid ? { ...x, name: e.target.value } : x)))}
                        className="flex-1 min-w-[140px] px-2 py-1 rounded border border-[#D6CFC5]"
                      />
                      <select
                        value={np.categoryId}
                        onChange={(e) => setNewProducts((prev) => prev.map((x) => (x.uid === np.uid ? { ...x, categoryId: Number(e.target.value) } : x)))}
                        className="px-2 py-1 rounded border border-[#E4DDD3] bg-[#FAF8F5]"
                      >
                        {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                      <input
                        type="number"
                        min="0"
                        value={np.price}
                        onChange={(e) => setNewProducts((prev) => prev.map((x) => (x.uid === np.uid ? { ...x, price: Number(e.target.value) } : x)))}
                        className="w-24 text-right px-2 py-1 rounded border border-[#D6CFC5] font-semibold tabular-nums"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1 border-t border-[#EFEAE2]">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
            Cancelar
          </button>
          {analyzed && (
            <button
              type="button"
              disabled={applying || selectedCount === 0}
              onClick={handleApply}
              className="px-4 py-2 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-45"
            >
              {applying ? 'Aplicando...' : `Aplicar cambios (${selectedCount})`}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
