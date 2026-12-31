import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, ChevronDown, Copy, Sparkles } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { roundQty } from '../lib/format.js';
import { compressImageFiles } from '../lib/imageCompress.js';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from './ui.jsx';

function fmtAuditPass(p) {
  if (!p) return '';
  const b = Number(p.boxes) || 0;
  const l = Number(p.loose) || 0;
  if (b > 0 && l > 0) return `${b} cj + ${l} u.`;
  if (b > 0) return `${b} cj`;
  return `${l} u.`;
}

export default function FreezerAuditModal({ open, onClose, items = [], onSaved }) {
  const { settings } = useSettings();
  const aiEnabled = Boolean(settings?.ai?.enabled);
  const { showToast } = useToast();
  const [counts, setCounts] = useState({}); // { [productId]: { boxes: '', loose: '' } }
  const [aiStatusByProd, setAiStatusByProd] = useState({}); // { [productId]: { verifyStatus, mismatchDetail } }
  const [aiLoading, setAiLoading] = useState(false);
  const [showManualAiTools, setShowManualAiTools] = useState(false);
  const photoRef = useRef(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');
  const [locationFilter, setLocationFilter] = useState('all'); // 'all' | 'freezer' | 'drinks'
  const [catFilter, setCatFilter] = useState('');

  const freezerItems = useMemo(() => items.filter((i) => i.trackStock), [items]);
  const categories = useMemo(() => Array.from(new Set(freezerItems.map((i) => i.categoryName).filter(Boolean))), [freezerItems]);

  useEffect(() => {
    if (!open) return;
    setCounts({});
    setAiStatusByProd({});
    setPasteOpen(false);
    setShowManualAiTools(false);
    setPasteText('');
    setNote('');
    setLocationFilter('all');
    setCatFilter('');
  }, [open]);

  const rows = useMemo(() => {
    return freezerItems.map((it) => {
      const upb = Math.max(1, Number(it.effectiveUnitsPerBox) || 48);
      const entry = counts[it.id];
      const hasInput = entry && (entry.boxes !== '' || entry.loose !== '');
      const boxes = hasInput ? Math.max(0, Math.floor(Number(entry.boxes) || 0)) : 0;
      const loose = hasInput ? Math.max(0, it.unitType === 'kg' ? roundQty(entry.loose) : Math.floor(Number(entry.loose) || 0)) : 0;
      const countedTotal = hasInput ? roundQty(boxes * upb + loose) : null;
      const diff = countedTotal !== null ? roundQty(countedTotal - it.stock) : 0;
      return { ...it, upb, hasInput, boxes: entry?.boxes ?? '', loose: entry?.loose ?? '', countedTotal, diff };
    });
  }, [freezerItems, counts]);

  const editedRows = useMemo(() => rows.filter((r) => r.hasInput), [rows]);
  const diffRows = useMemo(() => editedRows.filter((r) => r.diff !== 0), [editedRows]);
  const visibleRows = useMemo(() => {
    return rows.filter((r) => {
      if (locationFilter === 'freezer' && !r.usesFreezer) return false;
      if (locationFilter === 'drinks' && r.usesFreezer) return false;
      if (catFilter && r.categoryName !== catFilter) return false;
      return true;
    });
  }, [rows, locationFilter, catFilter]);

  async function handleCopyAiPrompt() {
    try {
      const res = await apiFetch('/api/stock/ai-prompt?mode=audit');
      await navigator.clipboard.writeText(res.prompt);
      showToast('Prompt de conteo copiado', { type: 'success' });
    } catch (err) {
      showToast(err.message || 'No se pudo copiar', { type: 'error' });
    }
  }

  async function handleAuditPhotoUpload(e) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    e.target.value = '';
    setAiLoading(true);
    try {
      const compressed = await compressImageFiles(files, { maxFiles: 10 });
      const res = await apiFetch('/api/ai/parse-freezer-audit', {
        method: 'POST',
        body: { images: compressed.map((p) => ({ mimeType: p.mimeType, base64: p.base64 })) }
      });
      const nextCounts = { ...counts };
      const nextStatus = { ...aiStatusByProd };
      let applied = 0;
      for (const it of res.items || []) {
        if (!it.productId) continue;
        nextCounts[it.productId] = { boxes: String(it.boxes ?? 0), loose: String(it.loose ?? 0) };
        nextStatus[it.productId] = {
          verifyStatus: it.verifyStatus || '',
          mismatchDetail: it.mismatchDetail || '',
          pass1: it.pass1 || null,
          pass2: it.pass2 || null
        };
        applied += 1;
      }
      setCounts(nextCounts);
      setAiStatusByProd(nextStatus);
      const verTxt = res.doubleVerified
        ? ` · ${res.summary?.verified || 0} verificadas, ${res.summary?.mismatch || 0} a revisar`
        : '';
      showToast(`${applied} variedades leídas de la foto${verTxt}`, { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setAiLoading(false);
    }
  }

  async function handleApplyAiPaste() {
    if (!pasteText.trim()) return;
    setParsing(true);
    try {
      const res = await apiFetch('/api/stock/parse-remito', {
        method: 'POST',
        body: { text: pasteText, format: 'auto', defaultUnitMode: 'box' }
      });
      const next = { ...counts };
      let applied = 0;
      for (const l of res.lines || []) {
        if (!l.productId) continue;
        if (l.boxes !== undefined || l.loose !== undefined) {
          next[l.productId] = { boxes: String(l.boxes || 0), loose: String(l.loose || 0) };
        } else if (l.unitMode === 'box') {
          next[l.productId] = { boxes: String(l.qty || 0), loose: '0' };
        } else {
          next[l.productId] = { boxes: '0', loose: String(l.totalUnits || l.qty || 0) };
        }
        applied += 1;
      }
      setCounts(next);
      setPasteText('');
      setPasteOpen(false);
      showToast(`${applied} variedades cargadas desde borrador`, { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setParsing(false);
    }
  }

  async function handleSave() {
    if (editedRows.length === 0) {
      showToast('Ingresá al menos un conteo en cajas o sueltas.', { type: 'warning' });
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch('/api/stock/audit', {
        method: 'POST',
        body: {
          reason: 'Conteo físico freezer',
          note,
          items: editedRows.map((r) => ({
            productId: r.id,
            boxes: Math.max(0, Math.floor(Number(r.boxes) || 0)),
            loose: Math.max(0, r.unitType === 'kg' ? roundQty(r.loose) : Math.floor(Number(r.loose) || 0)),
            unitsPerBox: r.upb
          }))
        }
      });
      showToast(`Conteo guardado · ${res.changedCount} ajustes aplicados`, { type: 'success' });
      onSaved?.();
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
      title="Conteo físico de freezer"
      subtitle="Cargá Cajas + Sueltas y revisá las diferencias antes de guardar"
      maxWidth="max-w-3xl"
    >
      <div className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'all', label: 'Todos' },
              { id: 'freezer', label: 'Freezer' },
              { id: 'drinks', label: 'Bebidas / Heladera' }
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setLocationFilter(f.id)}
                className={`px-2.5 py-1 rounded-lg border font-medium cursor-pointer ${
                  locationFilter === f.id ? 'bg-[#292524] text-white border-[#292524]' : 'bg-white border-[#E4DDD3] text-[#57534E]'
                }`}
              >
                {f.label}
              </button>
            ))}
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="px-2 py-1 rounded-lg border border-[#E4DDD3] bg-white text-[#44403C]"
            >
              <option value="">Todas las categorías</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <span className="text-[#78716C] tabular-nums">
            {editedRows.length} contadas · <strong className={diffRows.length > 0 ? 'text-[#B45309]' : ''}>{diffRows.length} con diferencia</strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {aiEnabled && (
            <>
              <input ref={photoRef} type="file" accept="image/*" multiple onChange={handleAuditPhotoUpload} className="hidden" />
              <button
                type="button"
                disabled={aiLoading}
                onClick={() => photoRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                <Camera className="w-3.5 h-3.5" /> {aiLoading ? 'Leyendo foto...' : 'Subir foto de la hoja (IA)'}
              </button>
              <button
                type="button"
                onClick={() => setShowManualAiTools((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] text-[#78716C] hover:text-[#1C1917] cursor-pointer"
              >
                <ChevronDown className={`w-3 h-3 transition-transform ${showManualAiTools ? 'rotate-180' : ''}`} />
                Sin API: copiar/pegar prompt
              </button>
            </>
          )}
          {(!aiEnabled || showManualAiTools) && (
            <>
              <button
                type="button"
                onClick={handleCopyAiPrompt}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:bg-white font-medium cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" /> 1. Copiar instrucciones
              </button>
              <button
                type="button"
                onClick={() => setPasteOpen((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:bg-white font-medium cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" /> 2. Pegar respuesta IA
              </button>
            </>
          )}
        </div>

        {pasteOpen && (
          <div className="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-2">
            <textarea
              rows={3}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="Pegá acá la respuesta que te devolvió la IA..."
              className="w-full p-2 rounded-lg border border-[#D6CFC5] bg-white text-xs"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={parsing || !pasteText.trim()}
                onClick={handleApplyAiPaste}
                className="px-3 py-1.5 rounded-lg bg-[#292524] text-white font-medium cursor-pointer disabled:opacity-45"
              >
                {parsing ? 'Leyendo...' : 'Aplicar al conteo'}
              </button>
            </div>
          </div>
        )}

        <div className="border border-[#E4DDD3] rounded-xl overflow-x-auto max-h-[340px] overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left sticky top-0">
              <tr>
                <th className="px-3 py-2">Variedad</th>
                <th className="px-2 py-2 text-right">Por caja</th>
                <th className="px-2 py-2 text-right">Sistema</th>
                <th className="px-2 py-2 text-center">Cajas</th>
                <th className="px-2 py-2 text-center">Sueltas</th>
                <th className="px-2 py-2 text-right">Total</th>
                <th className="px-3 py-2 text-right">Diferencia</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EBE3]">
              {visibleRows.map((r) => {
                const aiSt = aiStatusByProd[r.id];
                const isVerified = aiSt?.verifyStatus === 'verified';
                const isMismatch = aiSt?.verifyStatus === 'mismatch';
                return (
                <tr key={r.id} className={isMismatch ? 'bg-[#FEF3C7]/70' : isVerified ? 'bg-[#F0FDF4]' : r.diff !== 0 ? 'bg-[#FFFBEB]' : 'bg-white'}>
                  <td className="px-3 py-1.5 font-medium text-[#1C1917] whitespace-nowrap">
                    <div>
                      <span className="font-mono text-[#A8A29E] mr-1.5">{r.code}</span>
                      {r.name}
                      {isVerified && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[#DCFCE7] text-[#15803D] text-[10px] font-medium">Verificado ✓</span>}
                    </div>
                    {isMismatch && (
                      <div className="flex flex-wrap items-center gap-1 mt-0.5 text-[10px]">
                        <span className="text-[#92400E] font-medium">Revisar: {aiSt.mismatchDetail || 'P1 vs P2'}</span>
                        {aiSt.pass1 && (
                          <button
                            type="button"
                            onClick={() => {
                              setCounts((p) => ({ ...p, [r.id]: { boxes: String(aiSt.pass1.boxes ?? 0), loose: String(aiSt.pass1.loose ?? 0) } }));
                              setAiStatusByProd((s) => ({ ...s, [r.id]: { verifyStatus: 'verified', mismatchDetail: '' } }));
                            }}
                            className="px-1.5 py-0.5 rounded border border-[#F59E0B] bg-white hover:bg-[#FFFBEB] text-[#92400E] font-semibold cursor-pointer tabular-nums"
                          >
                            Usar {fmtAuditPass(aiSt.pass1)}
                          </button>
                        )}
                        {aiSt.pass2 && (!aiSt.pass1 || fmtAuditPass(aiSt.pass2) !== fmtAuditPass(aiSt.pass1)) && (
                          <button
                            type="button"
                            onClick={() => {
                              setCounts((p) => ({ ...p, [r.id]: { boxes: String(aiSt.pass2.boxes ?? 0), loose: String(aiSt.pass2.loose ?? 0) } }));
                              setAiStatusByProd((s) => ({ ...s, [r.id]: { verifyStatus: 'verified', mismatchDetail: '' } }));
                            }}
                            className="px-1.5 py-0.5 rounded border border-[#F59E0B] bg-white hover:bg-[#FFFBEB] text-[#92400E] font-semibold cursor-pointer tabular-nums"
                          >
                            Usar {fmtAuditPass(aiSt.pass2)}
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-[#78716C]">{r.upb}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums font-medium">{r.stock}</td>
                  <td className="px-2 py-1.5 text-center">
                    <input
                      type="number"
                      min="0"
                      placeholder="—"
                      value={r.boxes}
                      onChange={(e) => setCounts((p) => ({
                        ...p,
                        [r.id]: { boxes: e.target.value, loose: p[r.id]?.loose ?? '' }
                      }))}
                      className="w-16 text-center px-1.5 py-1 rounded-lg border border-[#E4DDD3] bg-white tabular-nums"
                    />
                  </td>
                  <td className="px-2 py-1.5 text-center">
                    <input
                      type="number"
                      min="0"
                      step={r.unitType === 'kg' ? '0.05' : '1'}
                      placeholder="—"
                      value={r.loose}
                      onChange={(e) => setCounts((p) => ({
                        ...p,
                        [r.id]: { boxes: p[r.id]?.boxes ?? '', loose: e.target.value }
                      }))}
                      className="w-16 text-center px-1.5 py-1 rounded-lg border border-[#E4DDD3] bg-white tabular-nums"
                    />
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums font-semibold">
                    {r.countedTotal !== null ? r.countedTotal : '—'}
                  </td>
                  <td className={`px-3 py-1.5 text-right tabular-nums font-semibold ${
                    !r.hasInput ? 'text-[#C7BFB4]' :
                    r.diff === 0 ? 'text-[#15803D]' :
                    r.diff < 0 ? 'text-[#B91C1C]' : 'text-[#0369A1]'
                  }`}>
                    {!r.hasInput ? '—' : r.diff === 0 ? '0' : r.diff > 0 ? `+${r.diff}` : r.diff}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <input
          type="text"
          placeholder="Nota de auditoría (opcional, ej: Día 0 / cierre de mes)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="w-full px-3 py-1.5 rounded-lg border border-[#E4DDD3]"
        />

        <div className="flex justify-end gap-2 pt-1 border-t border-[#EFEAE2]">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
            Cancelar
          </button>
          <button
            type="button"
            disabled={saving || editedRows.length === 0}
            onClick={handleSave}
            className="px-4 py-2 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-45"
          >
            {saving ? 'Aplicando...' : `Guardar conteo (${editedRows.length})`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
