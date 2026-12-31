import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, Camera, CheckCircle2, ChevronDown, Copy, FileText, Package, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { roundQty, todayISO } from '../lib/format.js';
import { compressImageFiles } from '../lib/imageCompress.js';
import { getCmdMatches, normalizeStr } from '../lib/smartMatch.js';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from './ui.jsx';

const UNIT_MAP = { c: 'box', caja: 'box', cajas: 'box', d: 'dozen', doc: 'dozen', u: 'unit', un: 'unit' };

function parseQuickIntake(raw, defaultUnitMode = 'box') {
  const txt = normalizeStr(raw).replace(',', '.');
  if (!txt) return null;
  // "2c cri", "1c po", "3d hu", "10u ar", "2.5u he", "2 cajas criolla"
  let m = txt.match(/^(\d+(?:\.\d+)?)\s*(cajas?|doc|c|d|u)\s+(.+)$/);
  if (m) {
    return { qty: roundQty(m[1]), unitMode: UNIT_MAP[m[2]] || defaultUnitMode, query: m[3].trim() };
  }
  // "10 cri" / "2.5 he" -> uses selected defaultUnitMode
  m = txt.match(/^(\d+(?:\.\d+)?)\s+([a-z].*)$/);
  if (m) {
    return { qty: roundQty(m[1]), unitMode: defaultUnitMode, query: m[2].trim() };
  }
  return null;
}

function calcUnits(row) {
  const q = Math.max(0, roundQty(row.qty));
  if (row.unitMode === 'box') return roundQty(Math.floor(q) * Math.max(1, Math.floor(Number(row.unitsPerBox) || 48)));
  if (row.unitMode === 'dozen') return roundQty(Math.floor(q) * 12);
  return q;
}

function fmtRemitoPass(p) {
  if (!p) return '';
  const unit = p.unitMode === 'box' ? 'cj' : p.unitMode === 'dozen' ? 'doc' : 'u.';
  return `${p.qty} ${unit}`;
}

export default function StockIntakeModal({ open, onClose, products = [], boxTemplates = [], preselectProduct = null, onSaved }) {
  const { settings } = useSettings();
  const barcodeEnabled = Boolean(settings?.pos?.enableBarcodeScanner);
  const supplierLedgerEnabled = Boolean(settings?.pos?.enableSupplierLedger);
  const aiEnabled = Boolean(settings?.ai?.enabled);
  const { showToast } = useToast();
  const [sourceTab, setSourceTab] = useState('quick'); // 'quick' | 'templates' | 'import' | 'ai'
  const [aiPhotos, setAiPhotos] = useState([]);
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const [showManualAiPaste, setShowManualAiPaste] = useState(false);
  const photoRef = useRef(null);
  const [barcodeMode, setBarcodeMode] = useState(false);
  const [scanUnitMode, setScanUnitMode] = useState('box'); // 'box' | 'unit'
  const [quickText, setQuickText] = useState('');
  const [defaultUnitMode, setDefaultUnitMode] = useState('box');
  const [draft, setDraft] = useState([]);
  const [pasteText, setPasteText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [remitoNumber, setRemitoNumber] = useState('');
  const [supplier, setSupplier] = useState('');
  const [remitoDate, setRemitoDate] = useState(todayISO());
  const [receiptTotal, setReceiptTotal] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('paid');
  const [reason, setReason] = useState('Remito / Ingreso');
  const [note, setNote] = useState('');
  const [showRemitoMeta, setShowRemitoMeta] = useState(false);
  const quickRef = useRef(null);
  const fileRef = useRef(null);
  const uidRef = useRef(1);

  const trackableProducts = useMemo(() => products.filter((p) => p.trackStock), [products]);
  const prodById = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products]);

  useEffect(() => {
    if (!open) return;
    setDraft(
      preselectProduct
        ? [{
            uid: uidRef.current++,
            productId: preselectProduct.id,
            qty: 1,
            unitMode: 'box',
            unitsPerBox: preselectProduct.effectiveUnitsPerBox || 48,
            confidence: 'high',
            rawLine: ''
          }]
        : []
    );
    setQuickText('');
    setPasteText('');
    setAiPhotos([]);
    setBarcodeMode(false);
    setRemitoNumber('');
    setSupplier('');
    setRemitoDate(todayISO());
    setReceiptTotal('');
    setPaymentStatus('paid');
    setReason('Remito / Ingreso');
    setNote('');
    setShowRemitoMeta(false);
    setShowManualAiPaste(false);
    if (aiEnabled && !preselectProduct) {
      setSourceTab('ai');
    } else {
      setSourceTab('quick');
      setTimeout(() => quickRef.current?.focus(), 60);
    }
  }, [open, preselectProduct, aiEnabled]);

  const addOrBumpDraft = (product, qty, unitMode, unitsPerBox, meta = {}) => {
    const upb = Math.max(1, Number(unitsPerBox || product?.effectiveUnitsPerBox) || 48);
    setDraft((prev) => {
      if (meta.mergeIfSame && product) {
        const idx = prev.findIndex((r) => r.productId === product.id && r.unitMode === unitMode && r.unitsPerBox === upb);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = { ...copy[idx], qty: Number(copy[idx].qty) + Number(qty) };
          return copy;
        }
      }
      return [
        ...prev,
        {
          uid: uidRef.current++,
          productId: product ? product.id : null,
          qty: Math.max(0, roundQty(qty)),
          unitMode: unitMode || 'box',
          unitsPerBox: upb,
          confidence: meta.confidence || (product ? 'high' : 'unmatched'),
          rawLine: meta.rawLine || '',
          query: meta.query || ''
        }
      ];
    });
  };

  function handleQuickKeyDown(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const raw = quickText.trim();
    if (!raw) return;

    // Barcode mode: match exact barcode first (only when module enabled)
    if (barcodeEnabled && barcodeMode) {
      const found = products.find((p) => p.barcode && p.barcode.trim() === raw);
      if (found) {
        addOrBumpDraft(found, 1, scanUnitMode, found.effectiveUnitsPerBox, { mergeIfSame: true });
        setQuickText('');
        showToast(`+1 ${scanUnitMode === 'box' ? 'caja' : 'u.'} ${found.name}`, { type: 'success', duration: 1500 });
        return;
      }
      showToast(`Código de barras no encontrado: ${raw}`, { type: 'warning' });
      setQuickText('');
      return;
    }

    // Quick keyboard syntax: "2c cri", "1c po", "3d hu", or "10 cri" (uses defaultUnitMode)
    const parsed = parseQuickIntake(raw, defaultUnitMode);
    if (!parsed) {
      if (barcodeEnabled) {
        const byBc = products.find((p) => p.barcode && p.barcode.trim() === raw);
        if (byBc) {
          addOrBumpDraft(byBc, 1, scanUnitMode, byBc.effectiveUnitsPerBox, { mergeIfSame: true });
          setQuickText('');
          return;
        }
      }
      showToast('Usá ej: 2c cri · 3d hu · 10u po', { type: 'warning' });
      return;
    }

    const { items } = getCmdMatches(parsed.query, products);
    if (items.length === 0) {
      showToast(`Sin coincidencias para "${parsed.query}"`, { type: 'warning' });
      return;
    }
    const target = items[0].p;
    addOrBumpDraft(target, parsed.qty, parsed.unitMode, target.effectiveUnitsPerBox, { mergeIfSame: true });
    setQuickText('');
  }

  function applyTemplate(tpl) {
    if (!tpl?.items?.length) return;
    for (const it of tpl.items) {
      const prod = prodById[it.productId];
      if (!prod) continue;
      addOrBumpDraft(prod, it.qty, 'unit', prod.effectiveUnitsPerBox, { mergeIfSame: true });
    }
    showToast(`Agregada "${tpl.name}"`, { type: 'success', duration: 1800 });
  }

  async function runParse({ text = '', pdfBase64 = '', format = 'auto' }) {
    setParsing(true);
    try {
      const res = await apiFetch('/api/stock/parse-remito', {
        method: 'POST',
        body: { text, pdfBase64, format, defaultUnitMode }
      });
      if (!res.lines || res.lines.length === 0) {
        showToast('No se detectaron líneas de productos.', { type: 'warning' });
        return;
      }
      const nextRows = res.lines.map((l) => ({
        uid: uidRef.current++,
        productId: l.productId,
        qty: l.qty || 1,
        unitMode: l.unitMode || defaultUnitMode,
        unitsPerBox: l.unitsPerBox || 48,
        confidence: l.confidence || (l.productId ? 'review' : 'unmatched'),
        rawLine: l.rawLine || '',
        query: l.query || ''
      }));
      setDraft((prev) => [...prev, ...nextRows]);
      showToast(`${nextRows.length} líneas cargadas al borrador`, { type: 'success' });
      setPasteText('');
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setParsing(false);
    }
  }

  function handleFileChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const isPdf = file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf';
    if (isPdf) {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        runParse({ pdfBase64: b64, format: 'text' });
      };
      reader.readAsDataURL(file);
    } else {
      const reader = new FileReader();
      reader.onload = () => runParse({ text: String(reader.result || ''), format: 'auto' });
      reader.readAsText(file, 'utf-8');
    }
  }

  async function handleCopyAiPrompt() {
    try {
      const res = await apiFetch('/api/stock/ai-prompt?mode=intake');
      await navigator.clipboard.writeText(res.prompt);
      showToast('Prompt copiado · Pegalo en Gemini, ChatGPT o Claude', { type: 'success' });
    } catch (err) {
      showToast(err.message || 'No se pudo copiar el prompt', { type: 'error' });
    }
  }

  async function handleAiPhotosSelect(e) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    e.target.value = '';
    const remaining = Math.max(0, 10 - aiPhotos.length);
    if (remaining === 0) {
      showToast('Máximo 10 fotos por remito', { type: 'warning' });
      return;
    }
    try {
      const compressed = await compressImageFiles(files, { maxFiles: remaining });
      setAiPhotos((prev) => [...prev, ...compressed].slice(0, 10));
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleAnalyzePhotosWithAi() {
    if (aiPhotos.length === 0) return;
    setAiAnalyzing(true);
    try {
      const res = await apiFetch('/api/ai/parse-remito', {
        method: 'POST',
        body: {
          images: aiPhotos.map((p) => ({ mimeType: p.mimeType, base64: p.base64 })),
          defaultUnitMode
        }
      });
      const nextRows = (res.lines || []).map((l) => ({
        uid: uidRef.current++,
        productId: l.productId,
        qty: l.qty || 1,
        unitMode: l.unitMode || defaultUnitMode,
        unitsPerBox: l.unitsPerBox || 48,
        confidence: l.confidence || (l.productId ? 'review' : 'unmatched'),
        verifyStatus: l.verifyStatus || '',
        mismatchDetail: l.mismatchDetail || '',
        pass1: l.pass1 || null,
        pass2: l.pass2 || null,
        rawLine: '',
        query: l.query || ''
      }));
      setDraft((prev) => [...prev, ...nextRows]);
      if (res.meta) {
        if (res.meta.remitoNumber) setRemitoNumber(res.meta.remitoNumber);
        if (res.meta.supplier) setSupplier(res.meta.supplier);
        if (res.meta.remitoDate && /^\d{4}-\d{2}-\d{2}$/.test(res.meta.remitoDate)) setRemitoDate(res.meta.remitoDate);
        if (res.meta.receiptTotal > 0) setReceiptTotal(String(res.meta.receiptTotal));
        if (res.meta.remitoNumber || res.meta.supplier || res.meta.receiptTotal > 0) setShowRemitoMeta(true);
      }
      setAiPhotos([]);
      const verTxt = res.doubleVerified
        ? ` · ${res.summary?.verified || 0} verificadas, ${res.summary?.mismatch || 0} a revisar`
        : '';
      showToast(`${nextRows.length} líneas leídas${verTxt}`, { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setAiAnalyzing(false);
    }
  }

  function updateRow(uid, patch) {
    setDraft((prev) => prev.map((r) => {
      if (r.uid !== uid) return r;
      const next = { ...r, ...patch };
      if (patch.productId !== undefined) {
        const p = prodById[Number(patch.productId)];
        if (p) {
          next.productId = p.id;
          next.unitsPerBox = p.effectiveUnitsPerBox || 48;
          next.confidence = 'high';
        }
      }
      return next;
    }));
  }

  const totalUnits = useMemo(() => roundQty(draft.reduce((acc, r) => acc + (r.productId ? calcUnits(r) : 0), 0)), [draft]);
  const reviewCount = useMemo(() => draft.filter((r) => r.confidence !== 'high' || !r.productId).length, [draft]);
  const validRows = useMemo(() => draft.filter((r) => Number(r.productId) > 0 && Number(r.qty) > 0), [draft]);

  async function handleConfirm() {
    if (validRows.length === 0) {
      showToast('Agregá al menos un producto con cantidad > 0.', { type: 'warning' });
      return;
    }
    setSaving(true);
    try {
      await apiFetch('/api/stock/in', {
        method: 'POST',
        body: {
          remitoNumber: remitoNumber.trim(),
          supplier: supplier.trim(),
          remitoDate,
          receiptTotal: supplierLedgerEnabled ? (Number(receiptTotal) || 0) : 0,
          paymentStatus: supplierLedgerEnabled ? paymentStatus : 'paid',
          reason,
          note,
          items: validRows.map((r) => {
            const p = prodById[Number(r.productId)];
            const isKgUnit = p?.unitType === 'kg' && r.unitMode === 'unit';
            return {
              productId: Number(r.productId),
              qty: isKgUnit ? roundQty(r.qty) : Math.floor(Number(r.qty)),
              unitMode: r.unitMode,
              unitsPerBox: r.unitMode === 'box' ? Math.max(1, Math.floor(Number(r.unitsPerBox) || 48)) : undefined
            };
          })
        }
      });
      showToast(`Ingreso confirmado (+${totalUnits} u.)`, { type: 'success' });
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
      title="Ingreso de stock / Remitos"
      subtitle="Todo pasa por borrador editable antes de confirmar"
      maxWidth="max-w-3xl"
    >
      <div className="space-y-3.5 text-xs">
        {/* Source Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1 bg-[#F5F2EC] p-0.5 rounded-xl">
            {(aiEnabled
              ? [
                  { id: 'ai', label: 'Foto con IA', icon: Sparkles },
                  { id: 'quick', label: barcodeEnabled ? 'Teclado / Escáner' : 'Teclado rápido', icon: Barcode },
                  { id: 'templates', label: `Cajas surtidas (${boxTemplates.length})`, icon: Package },
                  { id: 'import', label: 'PDF / CSV', icon: Upload }
                ]
              : [
                  { id: 'quick', label: barcodeEnabled ? 'Teclado / Escáner' : 'Teclado rápido', icon: Barcode },
                  { id: 'templates', label: `Cajas surtidas (${boxTemplates.length})`, icon: Package },
                  { id: 'import', label: 'PDF / CSV', icon: Upload },
                  { id: 'ai', label: 'Cargar con foto / IA', icon: Sparkles }
                ]
            ).map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSourceTab(t.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium cursor-pointer transition ${
                    sourceTab === t.id ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C] hover:text-[#1C1917]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {t.label}
                </button>
              );
            })}
          </div>

          <select
            value={defaultUnitMode}
            onChange={(e) => setDefaultUnitMode(e.target.value)}
            className="px-2 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5]"
            title="Unidad por defecto al importar o escanear"
          >
            <option value="box">Por defecto: Cajas</option>
            <option value="dozen">Por defecto: Docenas</option>
            <option value="unit">Por defecto: Unidades</option>
          </select>
        </div>

        {/* Tab body */}
        {sourceTab === 'quick' && (
          <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
            <input
              ref={quickRef}
              type="text"
              value={quickText}
              onChange={(e) => setQuickText(e.target.value)}
              onKeyDown={handleQuickKeyDown}
              placeholder={barcodeMode ? 'Escaneá código de barras + Enter...' : 'Ej: 2c cri · 1c po · 3d hu · Enter'}
              className="flex-1 min-w-[200px] h-9 px-3 rounded-lg border border-[#D6CFC5] bg-white font-medium focus:outline-none focus:border-[#D95D39]"
            />
            {barcodeEnabled && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setBarcodeMode((v) => !v);
                    quickRef.current?.focus();
                  }}
                  className={`h-9 px-3 rounded-lg border inline-flex items-center gap-1.5 font-medium cursor-pointer ${
                    barcodeMode ? 'bg-[#292524] text-white border-[#292524]' : 'bg-white border-[#E4DDD3] text-[#57534E]'
                  }`}
                >
                  <Barcode className="w-3.5 h-3.5" /> Lector USB
                </button>
                {barcodeMode && (
                  <div className="inline-flex bg-white border border-[#E4DDD3] rounded-lg p-0.5 h-9 items-center">
                    <button
                      type="button"
                      onClick={() => setScanUnitMode('box')}
                      className={`px-2 py-1 rounded-md font-medium cursor-pointer ${scanUnitMode === 'box' ? 'bg-[#292524] text-white' : 'text-[#57534E]'}`}
                    >
                      +1 caja
                    </button>
                    <button
                      type="button"
                      onClick={() => setScanUnitMode('unit')}
                      className={`px-2 py-1 rounded-md font-medium cursor-pointer ${scanUnitMode === 'unit' ? 'bg-[#292524] text-white' : 'text-[#57534E]'}`}
                    >
                      +1 u.
                    </button>
                  </div>
                )}
              </>
            )}
            <button
              type="button"
              onClick={() => {
                const first = trackableProducts[0] || products[0];
                if (first) addOrBumpDraft(first, 1, defaultUnitMode, first.effectiveUnitsPerBox);
              }}
              className="h-9 px-3 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#C9C1B6] inline-flex items-center gap-1 font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Fila
            </button>
          </div>
        )}

        {sourceTab === 'templates' && (
          <div className="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
            {boxTemplates.length === 0 ? (
              <p className="text-[#78716C] py-2 text-center">Creá plantillas de Caja Surtida en Catálogo → Cajas Surtidas.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {boxTemplates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className="px-3 py-2 rounded-xl bg-white border border-[#E4DDD3] hover:border-[#D95D39] text-left cursor-pointer transition"
                  >
                    <div className="font-semibold text-[#1C1917]">{tpl.name}</div>
                    <div className="text-[#78716C] mt-0.5">{tpl.items.map((i) => `${i.qty}×${i.code}`).join(' · ')}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {sourceTab === 'import' && (
          <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[#57534E]">
              <FileText className="w-4 h-4 shrink-0" />
              <span>Importá un remito PDF digital o archivo CSV / TXT (100% offline).</span>
            </div>
            <input ref={fileRef} type="file" accept=".pdf,.csv,.txt,.json" onChange={handleFileChange} className="hidden" />
            <button
              type="button"
              disabled={parsing}
              onClick={() => fileRef.current?.click()}
              className="px-3 py-1.5 rounded-lg bg-[#292524] text-white font-medium cursor-pointer disabled:opacity-50"
            >
              {parsing ? 'Leyendo...' : 'Elegir archivo'}
            </button>
          </div>
        )}

        {sourceTab === 'ai' && (
          <div className="space-y-2.5">
            {aiEnabled && (
              <div className="p-3.5 rounded-xl bg-[#FFF7F2] border border-[#F3D7CA] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-[#1C1917]">
                    Subí fotos del remito (hasta 10) para leerlo automáticamente:
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input ref={photoRef} type="file" accept="image/*" multiple onChange={handleAiPhotosSelect} className="hidden" />
                    <button
                      type="button"
                      onClick={() => photoRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5" /> {aiPhotos.length > 0 ? `Fotos (${aiPhotos.length}/10)` : 'Subir fotos del remito'}
                    </button>
                    {aiPhotos.length > 0 && (
                      <button
                        type="button"
                        disabled={aiAnalyzing}
                        onClick={handleAnalyzePhotosWithAi}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#292524] hover:bg-[#1C1917] text-white font-semibold cursor-pointer disabled:opacity-45"
                      >
                        <Sparkles className="w-3.5 h-3.5" /> {aiAnalyzing ? 'Analizando...' : 'Analizar con IA'}
                      </button>
                    )}
                  </div>
                </div>
                {aiPhotos.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {aiPhotos.map((ph, idx) => (
                      <div key={idx} className="relative w-12 h-12 rounded-lg overflow-hidden border border-[#E4DDD3] bg-white">
                        <img src={ph.previewUrl} alt={ph.name} className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => setAiPhotos((prev) => prev.filter((_, i) => i !== idx))}
                          className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 text-white inline-flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setShowManualAiPaste((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] text-[#78716C] hover:text-[#1C1917] cursor-pointer"
                >
                  <ChevronDown className={`w-3 h-3 transition-transform ${showManualAiPaste ? 'rotate-180' : ''}`} />
                  Usar sin API (copiar y pegar prompt)
                </button>
              </div>
            )}

            {(!aiEnabled || showManualAiPaste) && (
              <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[#57534E]">
                    {aiEnabled ? 'Modo manual gratuito (ChatGPT / Gemini / Claude):' : 'Sacale foto al remito o dictalo en ChatGPT, Gemini o Claude:'}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyAiPrompt}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#292524] font-medium cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" /> 1. Copiar instrucciones
                  </button>
                </div>
                <textarea
                  rows={3}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="2. Pegá acá la respuesta que te devolvió la IA..."
                  className="w-full p-2 rounded-lg border border-[#D6CFC5] bg-white text-xs focus:outline-none focus:border-[#D95D39]"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={parsing || !pasteText.trim()}
                    onClick={() => runParse({ text: pasteText, format: 'auto' })}
                    className="px-3 py-1.5 rounded-lg bg-[#292524] text-white font-medium cursor-pointer disabled:opacity-45"
                  >
                    {parsing ? 'Leyendo...' : 'Cargar al borrador'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Editable Draft Table */}
        <div className="border border-[#E4DDD3] rounded-xl overflow-hidden">
          <div className="px-3 py-2 bg-[#FAF8F5] border-b border-[#EFEAE2] flex items-center justify-between gap-2">
            <span className="font-semibold text-[#1C1917]">
              Borrador ({draft.length})
              {reviewCount > 0 && <span className="ml-2 text-[#B45309] font-medium">{reviewCount} a revisar</span>}
            </span>
            <span className="font-semibold text-[#15803D] tabular-nums">+{totalUnits} u.</span>
          </div>

          {draft.length === 0 ? (
            <div className="py-8 text-center text-[#A8A29E]">
              Sin líneas todavía. Usá el teclado rápido, una caja surtida o importá un PDF/CSV/IA.
            </div>
          ) : (
            <div className="max-h-[260px] overflow-y-auto divide-y divide-[#F0EBE3]">
              {draft.map((row) => {
                const isOk = row.confidence === 'high' && row.productId;
                const isVerified = row.verifyStatus === 'verified';
                const isMismatch = row.verifyStatus === 'mismatch';
                const prod = prodById[Number(row.productId)];
                const isKgUnit = prod?.unitType === 'kg' && row.unitMode === 'unit';
                return (
                  <div
                    key={row.uid}
                    className={`px-3 py-2 space-y-1 ${
                      !row.productId ? 'bg-[#FEF2F2]' : isMismatch || !isOk ? 'bg-[#FFFBEB]' : isVerified ? 'bg-[#F0FDF4]' : 'bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={row.productId || ''}
                      onChange={(e) => updateRow(row.uid, { productId: e.target.value, verifyStatus: '' })}
                      className="flex-1 min-w-[160px] px-2 py-1 rounded-lg border border-[#E4DDD3] bg-white font-medium"
                    >
                      <option value="">— Elegir variedad —</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.code} · {p.name} ({p.stock})
                        </option>
                      ))}
                    </select>

                    <input
                      type="number"
                      min={isKgUnit ? '0.05' : '1'}
                      step={isKgUnit ? '0.05' : '1'}
                      value={row.qty}
                      onChange={(e) => updateRow(row.uid, { qty: e.target.value })}
                      className="w-16 text-center px-1.5 py-1 rounded-lg border border-[#D6CFC5] font-semibold tabular-nums"
                    />

                    <select
                      value={row.unitMode}
                      onChange={(e) => updateRow(row.uid, { unitMode: e.target.value })}
                      className="px-2 py-1 rounded-lg border border-[#E4DDD3] bg-white"
                    >
                      <option value="box">Cajas</option>
                      <option value="dozen">Docenas</option>
                      <option value="unit">Unid.</option>
                    </select>

                    {row.unitMode === 'box' && (
                      <div className="inline-flex items-center gap-1 text-[#78716C]">
                        <span>×</span>
                        <input
                          type="number"
                          min="1"
                          value={row.unitsPerBox}
                          onChange={(e) => updateRow(row.uid, { unitsPerBox: e.target.value })}
                          title="Unidades por caja para este remito"
                          className="w-14 text-center px-1 py-1 rounded-lg border border-[#E4DDD3] bg-white tabular-nums"
                        />
                      </div>
                    )}

                    <span className="w-16 text-right font-semibold text-[#15803D] tabular-nums">
                      +{calcUnits(row)} u.
                    </span>

                    <button
                      type="button"
                      onClick={() => setDraft((prev) => prev.filter((x) => x.uid !== row.uid))}
                      className="p-1 text-[#A8A29E] hover:text-[#B91C1C] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                    </div>
                    {(isVerified || isMismatch) && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {isVerified ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#DCFCE7] text-[#15803D] font-medium">
                            <CheckCircle2 className="w-3 h-3" /> Verificado ✓
                          </span>
                        ) : (
                          <>
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] font-medium">
                              Revisar: {row.mismatchDetail || 'P1 vs P2'}
                            </span>
                            {row.pass1 && (
                              <button
                                type="button"
                                onClick={() => updateRow(row.uid, {
                                  qty: row.pass1.qty,
                                  unitMode: row.pass1.unitMode,
                                  unitsPerBox: row.pass1.unitsPerBox || row.unitsPerBox,
                                  verifyStatus: 'verified',
                                  confidence: 'high',
                                  mismatchDetail: ''
                                })}
                                className="px-2 py-0.5 rounded-md border border-[#F59E0B] bg-white hover:bg-[#FFFBEB] text-[#92400E] font-semibold cursor-pointer tabular-nums"
                              >
                                Usar {fmtRemitoPass(row.pass1)}
                              </button>
                            )}
                            {row.pass2 && (!row.pass1 || fmtRemitoPass(row.pass2) !== fmtRemitoPass(row.pass1)) && (
                              <button
                                type="button"
                                onClick={() => updateRow(row.uid, {
                                  qty: row.pass2.qty,
                                  unitMode: row.pass2.unitMode,
                                  unitsPerBox: row.pass2.unitsPerBox || row.unitsPerBox,
                                  verifyStatus: 'verified',
                                  confidence: 'high',
                                  mismatchDetail: ''
                                })}
                                className="px-2 py-0.5 rounded-md border border-[#F59E0B] bg-white hover:bg-[#FFFBEB] text-[#92400E] font-semibold cursor-pointer tabular-nums"
                              >
                                Usar {fmtRemitoPass(row.pass2)}
                              </button>
                            )}
                            {(!row.pass1 || !row.pass2) && (
                              <button
                                type="button"
                                onClick={() => setDraft((prev) => prev.filter((x) => x.uid !== row.uid))}
                                className="px-2 py-0.5 rounded-md border border-[#E4DDD3] bg-white hover:border-[#B91C1C] text-[#57534E] hover:text-[#B91C1C] font-medium cursor-pointer"
                              >
                                Quitar
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Collapsible Remito metadata + Reason & Note */}
        <div>
          <button
            type="button"
            onClick={() => setShowRemitoMeta((v) => !v)}
            className="flex items-center gap-1 text-[#78716C] hover:text-[#1C1917] font-medium cursor-pointer"
          >
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showRemitoMeta ? 'rotate-180' : ''}`} />
            {showRemitoMeta ? 'Datos del remito (opcional)' : '+ Datos del remito (opcional)'}
          </button>
          {showRemitoMeta && (
            <div className="mt-2 space-y-2 p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  placeholder="N° remito (ej: R-0042)"
                  value={remitoNumber}
                  onChange={(e) => setRemitoNumber(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
                />
                <input
                  type="text"
                  placeholder="Proveedor / origen"
                  value={supplier}
                  onChange={(e) => setSupplier(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
                />
                <input
                  type="date"
                  value={remitoDate}
                  onChange={(e) => setRemitoDate(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
                />
              </div>
              {supplierLedgerEnabled && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="number"
                    min="0"
                    placeholder="Total del remito $"
                    value={receiptTotal}
                    onChange={(e) => setReceiptTotal(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white tabular-nums"
                  />
                  <select
                    value={paymentStatus}
                    onChange={(e) => setPaymentStatus(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
                  >
                    <option value="paid">Pagado</option>
                    <option value="pending">Pendiente de pago</option>
                  </select>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  placeholder="Motivo (ej: Remito / Ingreso)"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
                />
                <input
                  type="text"
                  placeholder="Nota"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#EFEAE2]">
          <button
            type="button"
            disabled={draft.length === 0}
            onClick={() => setDraft([])}
            className="text-[#78716C] hover:text-[#B91C1C] disabled:opacity-35 cursor-pointer"
          >
            Limpiar borrador
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
              Cancelar
            </button>
            <button
              type="button"
              disabled={saving || validRows.length === 0}
              onClick={handleConfirm}
              className="px-4 py-2 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-45"
            >
              {saving ? 'Guardando...' : `Confirmar ingreso (+${totalUnits} u.)`}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
