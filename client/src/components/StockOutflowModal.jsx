import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtMoney, fmtQty, roundQty } from '../lib/format.js';
import { getCmdMatches, parseCommand } from '../lib/smartMatch.js';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from './ui.jsx';

export const OUTFLOW_REASONS = [
  'Regalo / Cortesía',
  'Rota de fábrica',
  'Quemada / Descarte',
  'Consumo interno',
  'Otro'
];

export default function StockOutflowModal({
  open,
  onClose,
  mode = 'stock', // 'stock' | 'pos'
  products = [],
  initialItems = [], // [{ productId, qty }]
  cooking = 'Horneadas',
  customerName = '',
  onSuccess
}) {
  const { settings } = useSettings();
  const { showToast } = useToast();
  const decimalEnabled = Boolean(settings?.pos?.enableDecimalQty);

  const [rows, setRows] = useState([]); // [{ uid, productId, qty }]
  const [quickText, setQuickText] = useState('');
  const [selProdId, setSelProdId] = useState('');
  const [selQty, setSelQty] = useState('1');
  const [reason, setReason] = useState('Regalo / Cortesía');
  const [customReason, setCustomReason] = useState('');
  const [note, setNote] = useState('');
  const [printTicket, setPrintTicket] = useState(false);
  const [printKitchen, setPrintKitchen] = useState(false);
  const [saving, setSaving] = useState(false);
  const uidRef = useRef(1);
  const quickRef = useRef(null);
  const wasOpenRef = useRef(false);

  const prodById = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products]);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    const init = (initialItems || [])
      .filter((it) => Number(it.productId) > 0 && Number(it.qty) > 0)
      .map((it) => ({
        uid: uidRef.current++,
        productId: Number(it.productId),
        qty: roundQty(it.qty)
      }));
    setRows(init);
    setQuickText('');
    setSelProdId(products[0]?.id ? String(products[0].id) : '');
    setSelQty('1');
    setReason(mode === 'pos' ? 'Regalo / Cortesía' : 'Rota de fábrica');
    setCustomReason('');
    setNote('');
    setPrintTicket(false);
    setPrintKitchen(false);
    if (mode === 'stock') {
      setTimeout(() => quickRef.current?.focus(), 60);
    }
  }, [open, initialItems, mode, products]);

  function addOrBump(productId, qty) {
    const p = prodById[Number(productId)];
    if (!p) return;
    const isKg = decimalEnabled && p.unitType === 'kg';
    const cleanQty = isKg ? roundQty(qty) : Math.floor(Number(qty));
    if (!Number.isFinite(cleanQty) || cleanQty <= 0) return;

    setRows((prev) => {
      const idx = prev.findIndex((r) => r.productId === p.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], qty: roundQty(Number(copy[idx].qty) + cleanQty) };
        return copy;
      }
      return [...prev, { uid: uidRef.current++, productId: p.id, qty: cleanQty }];
    });
  }

  function handleQuickKeyDown(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const raw = quickText.trim();
    if (!raw) return;
    const parsed = parseCommand(raw, { allowDecimals: decimalEnabled });
    if (!parsed.valid || !parsed.query || parsed.qty <= 0) {
      showToast('Usá ej: 2 cri · 1 po + Enter', { type: 'warning' });
      return;
    }
    const { items } = getCmdMatches(parsed.query, products);
    if (items.length === 0) {
      showToast(`Sin coincidencias para "${parsed.query}"`, { type: 'warning' });
      return;
    }
    addOrBump(items[0].p.id, parsed.qty);
    setQuickText('');
  }

  function handleManualAdd() {
    if (!selProdId) return;
    addOrBump(Number(selProdId), Number(selQty) || 1);
    setSelQty('1');
  }

  const totalUnits = useMemo(
    () => roundQty(rows.reduce((acc, r) => acc + (Number(r.qty) || 0), 0)),
    [rows]
  );

  const regularValue = useMemo(
    () => rows.reduce((acc, r) => {
      const p = prodById[r.productId];
      return acc + Math.round((p?.price || 0) * (Number(r.qty) || 0));
    }, 0),
    [rows, prodById]
  );

  async function handleConfirm(e) {
    e.preventDefault();
    const valid = rows.filter((r) => r.productId > 0 && Number(r.qty) > 0);
    if (valid.length === 0) {
      showToast('Agregá al menos un producto.', { type: 'warning' });
      return;
    }
    const finalReason = reason === 'Otro' && customReason.trim() ? customReason.trim() : reason;
    setSaving(true);
    try {
      const res = await apiFetch('/api/stock/outflow', {
        method: 'POST',
        body: {
          items: valid.map((r) => ({ productId: r.productId, qty: Number(r.qty) })),
          reason: finalReason,
          note: note.trim(),
          cooking,
          customerName,
          printTicket: mode === 'pos' ? printTicket : false,
          printKitchen: mode === 'pos' ? printKitchen : false
        }
      });
      showToast(`Salida sin venta registrada (${finalReason} · ${totalUnits} u.)`, { type: 'success' });
      onSuccess?.(res, { printTicket: mode === 'pos' && printTicket, printKitchen: mode === 'pos' && printKitchen });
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
      title="Salida sin venta ($0)"
      subtitle="Descuenta stock sin sumar ingresos a Caja ni afectar rendición"
      maxWidth={mode === 'pos' ? 'max-w-md' : 'max-w-xl'}
      borderCls="border-[#FECACA]"
    >
      <form onSubmit={handleConfirm} className="space-y-3.5 text-xs">
        {/* Quick input + selector in Stock mode */}
        {mode === 'stock' && (
          <div className="space-y-2 p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
            <input
              ref={quickRef}
              type="text"
              value={quickText}
              onChange={(e) => setQuickText(e.target.value)}
              onKeyDown={handleQuickKeyDown}
              placeholder="Teclado rápido: ej. 2 cri, 1 po + Enter"
              className="w-full h-9 px-3 rounded-lg border border-[#D6CFC5] bg-white font-medium focus:outline-none focus:border-[#B91C1C]"
            />
            <div className="flex items-center gap-1.5">
              <select
                value={selProdId}
                onChange={(e) => setSelProdId(e.target.value)}
                className="flex-1 px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.code} · {p.name} ({p.stock})</option>
                ))}
              </select>
              <input
                type="number"
                min="1"
                step={decimalEnabled ? '0.05' : '1'}
                value={selQty}
                onChange={(e) => setSelQty(e.target.value)}
                className="w-16 text-center px-2 py-1.5 rounded-lg border border-[#D6CFC5] bg-white font-semibold tabular-nums"
              />
              <button
                type="button"
                onClick={handleManualAdd}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#292524] text-white font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Sumar
              </button>
            </div>
          </div>
        )}

        {/* Items list */}
        <div className="border border-[#E4DDD3] rounded-xl overflow-hidden">
          <div className="px-3 py-1.5 bg-[#FAF8F5] border-b border-[#EFEAE2] flex items-center justify-between">
            <span className="font-semibold text-[#1C1917]">Productos ({totalUnits} u.)</span>
            <span className="text-[#78716C] tabular-nums">Valor ref. {fmtMoney(regularValue)} → <strong>$0</strong></span>
          </div>
          {rows.length === 0 ? (
            <div className="py-5 text-center text-[#A8A29E]">Agregá uno o más gustos con teclado rápido o el selector.</div>
          ) : (
            <div className="max-h-44 overflow-y-auto divide-y divide-[#F0EBE3]">
              {rows.map((r) => {
                const p = prodById[r.productId];
                if (!p) return null;
                return (
                  <div key={r.uid} className="px-3 py-1.5 flex items-center justify-between gap-2 bg-white">
                    <div className="min-w-0 truncate">
                      <span className="font-mono text-[#A8A29E] mr-1.5">{p.code}</span>
                      <span className="font-medium text-[#1C1917]">{p.name}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {mode === 'stock' ? (
                        <input
                          type="number"
                          min={decimalEnabled && p.unitType === 'kg' ? '0.05' : '1'}
                          step={decimalEnabled && p.unitType === 'kg' ? '0.05' : '1'}
                          value={r.qty}
                          onChange={(e) => setRows((prev) => prev.map((x) => (x.uid === r.uid ? { ...x, qty: e.target.value } : x)))}
                          className="w-16 text-center px-1.5 py-0.5 rounded border border-[#D6CFC5] font-semibold tabular-nums"
                        />
                      ) : (
                        <span className="font-semibold tabular-nums">{fmtQty(r.qty, p.unitType, { withUnit: decimalEnabled && p.unitType === 'kg' })}×</span>
                      )}
                      <span className="text-[#78716C] tabular-nums w-16 text-right">{fmtMoney(Math.round(p.price * Number(r.qty || 0)))}</span>
                      {mode === 'stock' && (
                        <button
                          type="button"
                          onClick={() => setRows((prev) => prev.filter((x) => x.uid !== r.uid))}
                          className="text-[#A8A29E] hover:text-[#B91C1C] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 1-click Reason Chips */}
        <div className="space-y-1.5">
          <div className="font-medium text-[#57534E]">Motivo</div>
          <div className="flex flex-wrap gap-1.5">
            {OUTFLOW_REASONS.map((chip) => {
              const active = reason === chip;
              return (
                <button
                  key={chip}
                  type="button"
                  onClick={() => setReason(chip)}
                  className={`px-2.5 py-1 rounded-full border font-medium cursor-pointer transition ${
                    active
                      ? 'bg-[#B91C1C] text-white border-[#B91C1C]'
                      : 'bg-[#FAF8F5] text-[#44403C] border-[#E4DDD3] hover:border-[#B91C1C]'
                  }`}
                >
                  {chip}
                </button>
              );
            })}
          </div>
          {reason === 'Otro' && (
            <input
              type="text"
              required
              placeholder="Especificá el motivo..."
              value={customReason}
              onChange={(e) => setCustomReason(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5]"
            />
          )}
        </div>

        <input
          type="text"
          placeholder="Nota opcional (ej: cliente, lote, detalle)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]"
        />

        {/* Print options in Mostrador mode */}
        {mode === 'pos' && (
          <div className="space-y-1.5 p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={printTicket}
                onChange={(e) => setPrintTicket(e.target.checked)}
                className="accent-[#B91C1C]"
              />
              <span className="font-medium text-[#1C1917]">Imprimir ticket $0</span>
              <span className="text-[#78716C]">(muestra precios − 100% cortesía = $0)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={printKitchen}
                onChange={(e) => setPrintKitchen(e.target.checked)}
                className="accent-[#B91C1C]"
              />
              <span className="font-medium text-[#1C1917]">Imprimir comanda de horno</span>
            </label>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1 border-t border-[#EFEAE2]">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving || rows.length === 0}
            className="px-4 py-2 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] text-white font-semibold cursor-pointer disabled:opacity-45"
          >
            {saving ? 'Guardando...' : 'Registrar salida ($0)'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
