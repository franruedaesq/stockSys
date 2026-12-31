import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtMoney } from '../lib/format.js';
import { computeOptimalPacks } from '../lib/promoEngine.js';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from './ui.jsx';

const WEEKDAYS = [
  { id: 1, short: 'L', full: 'Lunes' },
  { id: 2, short: 'M', full: 'Martes' },
  { id: 3, short: 'X', full: 'Miércoles' },
  { id: 4, short: 'J', full: 'Jueves' },
  { id: 5, short: 'V', full: 'Viernes' },
  { id: 6, short: 'S', full: 'Sábado' },
  { id: 7, short: 'D', full: 'Domingo' }
];

const PAYMENT_OPTIONS = [
  { value: '', label: 'Cualquiera' },
  { value: 'Efectivo', label: 'Solo Efectivo' },
  { value: 'Transferencia / QR', label: 'Solo Transf.' },
  { value: 'Tarjeta', label: 'Solo Tarjeta' }
];

function createEmptySlot(uid) {
  return { uid, qty: '1', label: '', productIds: [], categoryId: null, expanded: true };
}

export default function PromoEditorModal({ open, onClose, initialPromo = null, products = [], categories = [], onSaved }) {
  const { showToast } = useToast();
  const isEdit = Boolean(initialPromo?.id);

  const [name, setName] = useState('');
  const [promoKind, setPromoKind] = useState('pack'); // 'pack' | 'bundle' | 'product' | 'payment'
  const [tiers, setTiers] = useState([{ qty: 6, price: '' }, { qty: 12, price: '' }]);
  const [bundleSlots, setBundleSlots] = useState([createEmptySlot(1), createEmptySlot(2)]);
  const [minQty, setMinQty] = useState('1');
  const [discountType, setDiscountType] = useState('percent');
  const [discountValue, setDiscountValue] = useState('10');
  const [selectedProductIds, setSelectedProductIds] = useState([]);
  const [daysOfWeek, setDaysOfWeek] = useState([]);
  const [paymentMethod, setPaymentMethod] = useState('');
  const [active, setActive] = useState(true);
  const [showConditions, setShowConditions] = useState(false);
  const [saving, setSaving] = useState(false);
  const wasOpenRef = useRef(false);
  const slotUidRef = useRef(3);

  const activeProducts = useMemo(() => products.filter((p) => p.active), [products]);
  const prodById = useMemo(() => Object.fromEntries(activeProducts.map((p) => [p.id, p])), [activeProducts]);
  const catById = useMemo(() => Object.fromEntries(categories.map((c) => [c.id, c])), [categories]);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    if (initialPromo) {
      setName(initialPromo.name || '');
      const kind = initialPromo.promoKind
        || (initialPromo.bundleItems?.length >= 2 ? 'bundle' : initialPromo.tiers?.length ? 'pack' : 'product');
      setPromoKind(kind);
      setTiers(
        initialPromo.tiers?.length > 0
          ? initialPromo.tiers.map((t) => ({ qty: t.qty, price: String(t.price) }))
          : [{ qty: 6, price: '' }, { qty: 12, price: '' }]
      );
      if (initialPromo.bundleItems?.length >= 2) {
        setBundleSlots(
          initialPromo.bundleItems.map((s, idx) => ({
            uid: idx + 1,
            qty: String(s.qty || 1),
            label: s.label || '',
            productIds: Array.isArray(s.productIds) ? [...s.productIds] : [],
            categoryId: s.categoryId ? Number(s.categoryId) : null,
            expanded: false
          }))
        );
        slotUidRef.current = initialPromo.bundleItems.length + 1;
      } else {
        setBundleSlots([createEmptySlot(1), createEmptySlot(2)]);
        slotUidRef.current = 3;
      }
      setMinQty(String(initialPromo.minQty || (kind === 'payment' || kind === 'product' ? 1 : 6)));
      const rawType = initialPromo.discountType;
      if (kind === 'bundle') {
        setDiscountType(['fixed_total', 'fixed_discount', 'percent'].includes(rawType) ? rawType : 'fixed_total');
      } else if (kind === 'payment') {
        setDiscountType(rawType === 'fixed_total' || rawType === 'fixed_discount' ? 'fixed_discount' : 'percent');
      } else if (kind === 'product') {
        setDiscountType(rawType === 'pack_tiers' ? 'percent' : (rawType || 'percent'));
      } else {
        setDiscountType('pack_tiers');
      }
      setDiscountValue(String(initialPromo.discountValue ?? (kind === 'bundle' ? '' : 10)));
      let initProdIds = Array.isArray(initialPromo.productIds) ? [...initialPromo.productIds] : [];
      if (initProdIds.length === 0 && initialPromo.categoryId) {
        initProdIds = activeProducts.filter((p) => p.categoryId === initialPromo.categoryId).map((p) => p.id);
      } else if (initProdIds.length === 0 && Array.isArray(initialPromo.categoryIds) && initialPromo.categoryIds.length > 0) {
        const set = new Set(initialPromo.categoryIds);
        initProdIds = activeProducts.filter((p) => set.has(p.categoryId)).map((p) => p.id);
      }
      setSelectedProductIds(initProdIds);
      const initDays = Array.isArray(initialPromo.daysOfWeek) ? initialPromo.daysOfWeek : [];
      setDaysOfWeek(initDays);
      setPaymentMethod(initialPromo.paymentMethod || '');
      setActive(Boolean(initialPromo.active));
      setShowConditions(initDays.length > 0 || (kind !== 'payment' && Boolean(initialPromo.paymentMethod)));
    } else {
      setName('');
      setPromoKind('pack');
      setTiers([{ qty: 6, price: '' }, { qty: 12, price: '' }]);
      setBundleSlots([createEmptySlot(1), createEmptySlot(2)]);
      slotUidRef.current = 3;
      setMinQty('1');
      setDiscountType('percent');
      setDiscountValue('10');
      setSelectedProductIds([]);
      setDaysOfWeek([]);
      setPaymentMethod('');
      setActive(true);
      setShowConditions(false);
    }
  }, [open, initialPromo, activeProducts]);

  // Distinct prices among active non-beverage/non-pizza products for 1-click selection ("Todos los de $2.200")
  const priceGroups = useMemo(() => {
    const map = new Map();
    for (const p of activeProducts) {
      const slug = String(p.categorySlug || '').toLowerCase();
      if (slug === 'bebidas' || slug === 'pizzas') continue;
      if (!map.has(p.price)) map.set(p.price, []);
      map.get(p.price).push(p.id);
    }
    return Array.from(map.entries())
      .map(([price, ids]) => ({ price, ids }))
      .sort((a, b) => a.price - b.price);
  }, [activeProducts]);

  const groupedByCat = useMemo(() => {
    return categories
      .filter((c) => c.active)
      .map((cat) => ({
        cat,
        items: activeProducts.filter((p) => p.categoryId === cat.id)
      }))
      .filter((g) => g.items.length > 0);
  }, [categories, activeProducts]);

  const selectedSet = useMemo(() => new Set(selectedProductIds), [selectedProductIds]);

  function toggleProduct(id) {
    setSelectedProductIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function selectByIds(ids, replace = false) {
    setSelectedProductIds((prev) => {
      if (replace) return [...ids];
      const allSelected = ids.every((id) => prev.includes(id));
      if (allSelected) return prev.filter((id) => !ids.includes(id));
      return Array.from(new Set([...prev, ...ids]));
    });
  }

  function toggleDay(dayId) {
    setDaysOfWeek((prev) => (prev.includes(dayId) ? prev.filter((d) => d !== dayId) : [...prev, dayId].sort((a, b) => a - b)));
  }

  function handleKindChange(nextKind) {
    setPromoKind(nextKind);
    if (nextKind === 'pack') {
      setDiscountType('pack_tiers');
    } else if (nextKind === 'bundle') {
      setDiscountType((prev) => (['fixed_total', 'fixed_discount', 'percent'].includes(prev) ? prev : 'fixed_total'));
      if (discountValue === '10' && !isEdit) setDiscountValue('');
    } else if (nextKind === 'product') {
      setDiscountType((prev) => (prev === 'per_unit' ? 'per_unit' : 'percent'));
      if (Number(minQty) < 1) setMinQty('1');
    } else if (nextKind === 'payment') {
      setDiscountType((prev) => (prev === 'fixed_discount' || prev === 'fixed_total' ? 'fixed_discount' : 'percent'));
      if (!paymentMethod) setPaymentMethod('Efectivo');
    }
  }

  function updateSlot(uid, patch) {
    setBundleSlots((prev) => prev.map((s) => (s.uid === uid ? { ...s, ...patch } : s)));
  }

  function toggleSlotProduct(uid, productId) {
    setBundleSlots((prev) => prev.map((s) => {
      if (s.uid !== uid) return s;
      const exists = s.productIds.includes(productId);
      const nextIds = exists ? s.productIds.filter((x) => x !== productId) : [...s.productIds, productId];
      let nextLabel = s.label;
      if (!nextLabel.trim() && nextIds.length === 1) {
        nextLabel = prodById[nextIds[0]]?.name || '';
      }
      return { ...s, categoryId: null, productIds: nextIds, label: nextLabel };
    }));
  }

  function applySlotPriceGroup(uid, priceGroup) {
    setBundleSlots((prev) => prev.map((s) => {
      if (s.uid !== uid) return s;
      return {
        ...s,
        categoryId: null,
        productIds: [...priceGroup.ids],
        label: s.label.trim() ? s.label : `Productos de ${fmtMoney(priceGroup.price)}`
      };
    }));
  }

  function applySlotCategory(uid, cat) {
    setBundleSlots((prev) => prev.map((s) => {
      if (s.uid !== uid) return s;
      const toggled = s.categoryId === cat.id;
      return {
        ...s,
        categoryId: toggled ? null : cat.id,
        productIds: [],
        label: !toggled && !s.label.trim() ? cat.name : s.label
      };
    }));
  }

  function getSlotSummary(slot) {
    if (slot.label.trim()) return slot.label.trim();
    if (slot.categoryId && catById[slot.categoryId]) return catById[slot.categoryId].name;
    if (slot.productIds.length === 1) return prodById[slot.productIds[0]]?.name || '1 producto';
    if (slot.productIds.length > 1) return `${slot.productIds.length} productos`;
    return 'Elegí producto(s) o categoría';
  }

  function getSlotSamplePrice(slot) {
    if (slot.productIds.length > 0) {
      const prices = slot.productIds.map((id) => prodById[id]?.price).filter((p) => Number.isFinite(p) && p > 0);
      if (prices.length > 0) return Math.round(prices.reduce((a, b) => a + b, 0) / prices.length);
    }
    if (slot.categoryId) {
      const prices = activeProducts.filter((p) => p.categoryId === slot.categoryId).map((p) => p.price).filter((p) => p > 0);
      if (prices.length > 0) return Math.round(prices.reduce((a, b) => a + b, 0) / prices.length);
    }
    return 0;
  }

  // Real-time plain-Spanish "Ejemplo en vivo"
  const liveExample = useMemo(() => {
    const sampleUnit = (() => {
      if (selectedProductIds.length > 0) {
        const prices = selectedProductIds.map((id) => prodById[id]?.price).filter((p) => Number.isFinite(p) && p > 0);
        if (prices.length > 0) return Math.round(prices.reduce((a, b) => a + b, 0) / prices.length);
      }
      return activeProducts[0]?.price || 2200;
    })();

    if (promoKind === 'pack') {
      const cleanTiers = tiers
        .filter((t) => String(t.price ?? '').trim() !== '')
        .map((t) => ({ qty: Math.floor(Number(t.qty) || 0), price: Math.round(Number(t.price) || 0) }))
        .filter((t) => t.qty >= 2 && t.price > 0)
        .sort((a, b) => a.qty - b.qty);
      if (cleanTiers.length === 0) return 'Cargá una escala (ej. Cada 6 u. salen $12.000) para ver el ejemplo en vivo.';

      const minT = cleanTiers[0].qty;
      const maxT = cleanTiers[cleanTiers.length - 1].qty;
      const testQtys = Array.from(new Set([
        Math.max(2, minT - 2),
        minT,
        minT + Math.min(3, Math.max(1, Math.floor((maxT - minT) / 2))),
        maxT
      ])).sort((a, b) => a - b);

      const parts = testQtys.map((q) => {
        const res = computeOptimalPacks(q, sampleUnit, cleanTiers);
        const desc = res.tierBreakdown.length > 0
          ? ` (${res.tierBreakdown.map((b) => `${b.count} pack de ${b.qty}`).join(' + ')}${res.looseQty > 0 ? ` + ${res.looseQty} suelta${res.looseQty > 1 ? 's' : ''}` : ''})`
          : '';
        return `${q} u. = ${fmtMoney(res.packTotal)}${desc}`;
      });
      return `Ejemplo (${fmtMoney(sampleUnit)} c/u): ${parts.join(' · ')}.`;
    }

    if (promoKind === 'bundle') {
      const validSlots = bundleSlots.filter((s) => s.productIds.length > 0 || s.categoryId);
      if (validSlots.length < 2) {
        return 'Elegí al menos 2 bloques de productos (ej. 6 Comunes + 1 Coca-Cola) para ver el ejemplo en vivo.';
      }
      const desc = validSlots.map((s) => `${Math.max(1, Math.floor(Number(s.qty) || 1))} ${getSlotSummary(s)}`).join(' + ');
      const regularTotal = validSlots.reduce((acc, s) => acc + Math.max(1, Math.floor(Number(s.qty) || 1)) * getSlotSamplePrice(s), 0);
      const val = Math.max(0, Math.round(Number(discountValue) || 0));
      if (val <= 0 || regularTotal <= 0) {
        return `Ejemplo: ${desc} (precio normal aprox. ${fmtMoney(regularTotal)}). Ingresá el beneficio arriba.`;
      }
      let finalPrice = regularTotal;
      if (discountType === 'fixed_total') finalPrice = Math.min(regularTotal, val);
      else if (discountType === 'fixed_discount') finalPrice = Math.max(0, regularTotal - val);
      else if (discountType === 'percent') finalPrice = Math.max(0, Math.round(regularTotal * (1 - Math.min(100, val) / 100)));
      const saved = Math.max(0, regularTotal - finalPrice);
      return `Ejemplo: ${desc} = ${fmtMoney(finalPrice)} (normal ${fmtMoney(regularTotal)}${saved > 0 ? ` · ahorra ${fmtMoney(saved)}` : ''}).`;
    }

    if (promoKind === 'product') {
      const q = Math.max(1, Math.floor(Number(minQty) || 1));
      const val = Math.max(0, Math.round(Number(discountValue) || 0));
      const regular = q * sampleUnit;
      let disc = 0;
      if (discountType === 'percent') disc = Math.round((regular * Math.min(100, val)) / 100);
      else if (discountType === 'per_unit') disc = Math.min(regular, q * val);
      else if (discountType === 'fixed_total') disc = Math.max(0, regular - val);
      return `Ejemplo: Llevando ${q} u. de ${fmtMoney(sampleUnit)} → ${fmtMoney(Math.max(0, regular - disc))}${disc > 0 ? ` (ahorra ${fmtMoney(disc)})` : ''}.`;
    }

    // payment
    const sampleOrder = 20000;
    const val = Math.max(0, Math.round(Number(discountValue) || 0));
    const disc = discountType === 'percent'
      ? Math.round((sampleOrder * Math.min(100, val)) / 100)
      : Math.min(sampleOrder, val);
    const payLabel = paymentMethod === 'Transferencia / QR' ? 'Transf.' : (paymentMethod || 'Efectivo');
    return `Ejemplo: En un pedido de ${fmtMoney(sampleOrder)} pagando en ${payLabel} → ${fmtMoney(sampleOrder - disc)} (ahorra ${fmtMoney(disc)}).`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promoKind, tiers, bundleSlots, minQty, discountType, discountValue, selectedProductIds, paymentMethod, prodById, catById, activeProducts]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!name.trim()) {
      showToast('Ingresá un nombre para la promo.', { type: 'warning' });
      return;
    }

    const body = {
      name: name.trim(),
      promoKind,
      daysOfWeek,
      paymentMethod: promoKind === 'payment' ? (paymentMethod || 'Efectivo') : paymentMethod,
      active
    };

    if (promoKind === 'pack') {
      const cleanTiers = tiers
        .filter((t) => String(t.price ?? '').trim() !== '')
        .map((t) => ({ qty: Math.floor(Number(t.qty) || 0), price: Math.round(Number(t.price) || 0) }))
        .filter((t) => t.qty >= 2 && t.price > 0);
      if (cleanTiers.length === 0) {
        showToast('Cargá al menos una escala de pack válida (ej: Cada 6 u. salen $12.000).', { type: 'warning' });
        return;
      }
      body.tiers = cleanTiers;
      body.discountType = 'pack_tiers';
      body.productIds = selectedProductIds;
      body.bundleItems = [];
      body.categoryId = null;
      body.categoryIds = [];
    } else if (promoKind === 'bundle') {
      const cleanSlots = bundleSlots
        .map((s) => ({
          label: s.label.trim() || getSlotSummary(s),
          qty: Math.max(1, Math.floor(Number(s.qty) || 1)),
          productIds: s.productIds,
          categoryId: s.categoryId || null
        }))
        .filter((s) => s.productIds.length > 0 || s.categoryId);
      if (cleanSlots.length < 2) {
        showToast('Armá al menos 2 bloques de productos para el combo "Llevando X + Y".', { type: 'warning' });
        return;
      }
      const val = Math.max(0, Math.round(Number(discountValue) || 0));
      if (val <= 0) {
        showToast('Ingresá un precio final o descuento mayor a 0.', { type: 'warning' });
        return;
      }
      body.bundleItems = cleanSlots;
      body.discountType = ['fixed_total', 'fixed_discount', 'percent'].includes(discountType) ? discountType : 'fixed_total';
      body.discountValue = body.discountType === 'percent' ? Math.min(100, val) : val;
      body.minQty = 1;
      body.productIds = [];
      body.categoryId = null;
      body.categoryIds = [];
      body.tiers = [];
    } else if (promoKind === 'product') {
      body.minQty = Math.max(1, Math.floor(Number(minQty) || 1));
      body.discountType = discountType;
      body.discountValue = Math.max(0, Math.round(Number(discountValue) || 0));
      body.productIds = selectedProductIds;
      body.bundleItems = [];
      body.categoryId = null;
      body.categoryIds = [];
      body.tiers = [];
    } else {
      if (!body.paymentMethod) {
        showToast('Elegí el medio de pago.', { type: 'warning' });
        return;
      }
      body.minQty = 1;
      body.discountType = discountType === 'fixed_discount' || discountType === 'fixed_total' ? 'fixed_discount' : 'percent';
      body.discountValue = Math.max(0, Math.round(Number(discountValue) || 0));
      body.productIds = [];
      body.bundleItems = [];
      body.categoryId = null;
      body.categoryIds = [];
      body.tiers = [];
    }

    setSaving(true);
    try {
      if (isEdit) {
        await apiFetch(`/api/promos/${initialPromo.id}`, { method: 'PATCH', body });
        showToast('Promo actualizada', { type: 'success' });
      } else {
        await apiFetch('/api/promos', { method: 'POST', body });
        showToast('Promo creada', { type: 'success' });
      }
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
      title={isEdit ? 'Editar promo' : 'Nueva promo'}
      subtitle="Se aplica sola en el Mostrador y en el ticket"
      maxWidth="max-w-2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
        {/* 4 clear promo kind tabs */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 bg-[#F5F2EC] p-0.5 rounded-xl">
          {[
            { id: 'pack', label: 'Pack por cantidad' },
            { id: 'bundle', label: 'Llevando X + Y' },
            { id: 'product', label: 'Descuento directo' },
            { id: 'payment', label: 'Por medio de pago' }
          ].map((k) => (
            <button
              key={k.id}
              type="button"
              onClick={() => handleKindChange(k.id)}
              className={`py-1.5 px-2 rounded-lg font-medium cursor-pointer transition ${
                promoKind === k.id ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>

        {/* Name */}
        <div>
          <label className="font-medium text-[#57534E] block mb-1">Nombre (se muestra en carrito y ticket)</label>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={
              promoKind === 'pack'
                ? 'Ej: Empanadas Comunes'
                : promoKind === 'bundle'
                  ? 'Ej: 6 Comunes + Coca'
                  : promoKind === 'payment'
                    ? 'Ej: 10% OFF Efectivo'
                    : 'Ej: Martes 20% OFF Verduras'
            }
            className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]"
          />
        </div>

        {/* 1. PACK TIERS */}
        {promoKind === 'pack' && (
          <div className="space-y-2 p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#1C1917]">Escalas del pack (ej. 6 y 12; las que sobran van al precio normal)</span>
              <button
                type="button"
                onClick={() => setTiers((prev) => [...prev, { qty: '', price: '' }])}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#D6CFC5] bg-white font-medium cursor-pointer shrink-0"
              >
                <Plus className="w-3 h-3" /> Agregar escala
              </button>
            </div>
            <div className="space-y-1.5">
              {tiers.map((t, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <span className="text-[#57534E]">Cada</span>
                  <input
                    type="number"
                    min="2"
                    required
                    placeholder="6"
                    value={t.qty}
                    onChange={(e) => setTiers((prev) => prev.map((x, i) => (i === idx ? { ...x, qty: e.target.value } : x)))}
                    className="w-20 text-center px-2 py-1.5 rounded-lg border border-[#D6CFC5] bg-white font-semibold tabular-nums"
                  />
                  <span className="text-[#57534E]">u. salen $</span>
                  <input
                    type="number"
                    min="1"
                    required
                    placeholder="12000"
                    value={t.price}
                    onChange={(e) => setTiers((prev) => prev.map((x, i) => (i === idx ? { ...x, price: e.target.value } : x)))}
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] bg-white font-semibold tabular-nums"
                  />
                  {tiers.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setTiers((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 text-[#A8A29E] hover:text-[#B91C1C] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 2. BUNDLE: LLEVANDO X + Y */}
        {promoKind === 'bundle' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#1C1917]">Qué tiene que llevar el cliente</span>
              <button
                type="button"
                onClick={() => setBundleSlots((prev) => [...prev, createEmptySlot(slotUidRef.current++)])}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#D6CFC5] bg-white font-medium cursor-pointer"
              >
                <Plus className="w-3 h-3" /> Agregar bloque
              </button>
            </div>

            <div className="space-y-2">
              {bundleSlots.map((slot, idx) => (
                <div key={slot.uid} className="border border-[#E4DDD3] rounded-xl bg-[#FAF8F5] overflow-hidden">
                  <div className="p-2.5 flex flex-wrap items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-white border border-[#E4DDD3] font-semibold text-[#57534E]">
                      {idx === 0 ? 'Llevando' : '+'}
                    </span>
                    <input
                      type="number"
                      min="1"
                      value={slot.qty}
                      onChange={(e) => updateSlot(slot.uid, { qty: e.target.value })}
                      className="w-16 text-center px-1.5 py-1 rounded-lg border border-[#D6CFC5] bg-white font-semibold tabular-nums"
                    />
                    <span className="text-[#57534E]">de</span>
                    <input
                      type="text"
                      value={slot.label}
                      onChange={(e) => updateSlot(slot.uid, { label: e.target.value })}
                      placeholder={getSlotSummary(slot)}
                      className="flex-1 min-w-[140px] px-2 py-1 rounded-lg border border-[#D6CFC5] bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => updateSlot(slot.uid, { expanded: !slot.expanded })}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#D6CFC5] bg-white text-[#44403C] font-medium cursor-pointer"
                    >
                      {slot.expanded ? 'Listo' : 'Elegir'}
                      <ChevronDown className={`w-3 h-3 transition-transform ${slot.expanded ? 'rotate-180' : ''}`} />
                    </button>
                    {bundleSlots.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setBundleSlots((prev) => prev.filter((s) => s.uid !== slot.uid))}
                        className="p-1 text-[#A8A29E] hover:text-[#B91C1C] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {slot.expanded && (
                    <div className="p-2.5 bg-white border-t border-[#EFEAE2] space-y-2">
                      {priceGroups.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {priceGroups.map((g) => (
                            <button
                              key={g.price}
                              type="button"
                              onClick={() => applySlotPriceGroup(slot.uid, g)}
                              className="px-2 py-0.5 rounded-full border border-[#F3D7CA] bg-[#FFF7F2] text-[#B84323] font-medium text-[11px] cursor-pointer"
                            >
                              Todos los de {fmtMoney(g.price)} ({g.ids.length})
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1">
                        {groupedByCat.map(({ cat }) => {
                          const isCat = slot.categoryId === cat.id;
                          return (
                            <button
                              key={cat.id}
                              type="button"
                              onClick={() => applySlotCategory(slot.uid, cat)}
                              className={`px-2 py-0.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                                isCat
                                  ? 'bg-[#292524] text-white border-[#292524]'
                                  : 'bg-[#FAF8F5] text-[#57534E] border-[#E4DDD3]'
                              }`}
                            >
                              Categoría: {cat.name}
                            </button>
                          );
                        })}
                      </div>
                      <div className="max-h-32 overflow-y-auto pt-1.5 border-t border-[#F0EBE3] grid grid-cols-2 sm:grid-cols-3 gap-1">
                        {activeProducts.map((p) => {
                          const checked = slot.productIds.includes(p.id);
                          return (
                            <label
                              key={p.id}
                              className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border cursor-pointer truncate ${
                                checked ? 'bg-[#FFF3EC] border-[#D95D39] font-medium' : 'bg-white border-[#EFEAE2]'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleSlotProduct(slot.uid, p.id)}
                                className="accent-[#D95D39] shrink-0"
                              />
                              <span className="truncate">{p.name}</span>
                              <span className="ml-auto text-[10px] text-[#78716C] tabular-nums shrink-0">{fmtMoney(p.price)}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Qué beneficio aplica</label>
                <select
                  value={discountType}
                  onChange={(e) => setDiscountType(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] bg-white"
                >
                  <option value="fixed_total">Precio final del combo ($)</option>
                  <option value="fixed_discount">$ de descuento por combo</option>
                  <option value="percent">% de descuento en el combo</option>
                </select>
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">
                  {discountType === 'fixed_total' ? 'Precio final ($)' : discountType === 'fixed_discount' ? 'Descuento ($)' : 'Descuento (%)'}
                </label>
                <input
                  type="number"
                  min="1"
                  max={discountType === 'percent' ? 100 : undefined}
                  required
                  placeholder={discountType === 'fixed_total' ? 'Ej: 14000' : discountType === 'fixed_discount' ? 'Ej: 1500' : 'Ej: 15'}
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] bg-white font-semibold tabular-nums"
                />
              </div>
            </div>
          </div>
        )}

        {/* 3. DIRECT PRODUCT DISCOUNT (no confusing "$ total pack") */}
        {promoKind === 'product' && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Tipo de descuento</label>
              <select value={discountType} onChange={(e) => setDiscountType(e.target.value)} className="w-full px-2 py-1.5 rounded-lg border border-[#D6CFC5] bg-white">
                <option value="percent">% de descuento</option>
                <option value="per_unit">$ menos por cada unidad</option>
                {isEdit && initialPromo?.discountType === 'fixed_total' && (
                  <option value="fixed_total">Precio fijo pack (anterior)</option>
                )}
              </select>
            </div>
            <div>
              <label className="font-medium text-[#57534E] block mb-1">
                {discountType === 'percent' ? 'Porcentaje (%)' : 'Valor ($)'}
              </label>
              <input type="number" min="0" max={discountType === 'percent' ? 100 : undefined} value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] bg-white font-semibold tabular-nums" />
            </div>
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Aplica desde (1 = siempre)</label>
              <input type="number" min="1" value={minQty} onChange={(e) => setMinQty(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] bg-white tabular-nums" />
            </div>
          </div>
        )}

        {/* 4. PAYMENT METHOD DISCOUNT */}
        {promoKind === 'payment' && (
          <div className="space-y-2.5 p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Pagando con</label>
              <div className="grid grid-cols-3 gap-1.5">
                {PAYMENT_OPTIONS.filter((o) => o.value).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setPaymentMethod(opt.value)}
                    className={`py-1.5 px-2 rounded-lg border font-medium cursor-pointer ${
                      paymentMethod === opt.value
                        ? 'bg-[#292524] text-white border-[#292524]'
                        : 'bg-white border-[#E4DDD3] text-[#44403C]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Tipo</label>
                <select value={discountType === 'fixed_discount' || discountType === 'fixed_total' ? 'fixed_discount' : 'percent'} onChange={(e) => setDiscountType(e.target.value)} className="w-full px-2 py-1.5 rounded-lg border border-[#D6CFC5] bg-white">
                  <option value="percent">% de descuento sobre el total</option>
                  <option value="fixed_discount">$ menos sobre el total</option>
                </select>
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Valor</label>
                <input type="number" min="0" max={discountType === 'percent' ? 100 : undefined} value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] bg-white font-semibold tabular-nums" />
              </div>
            </div>
          </div>
        )}

        {/* FAST PRODUCT GROUP SELECTION (for pack and product kinds) */}
        {(promoKind === 'pack' || promoKind === 'product') && (
          <div className="space-y-2 border border-[#E4DDD3] rounded-xl p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#1C1917]">
                Productos incluidos ({selectedProductIds.length === 0 ? 'Todos' : `${selectedProductIds.length} elegidos`})
              </span>
              {selectedProductIds.length > 0 && (
                <button type="button" onClick={() => setSelectedProductIds([])} className="text-[#78716C] hover:text-[#B91C1C] cursor-pointer">
                  Limpiar selección
                </button>
              )}
            </div>

            {priceGroups.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {priceGroups.map((g) => {
                  const allIn = g.ids.every((id) => selectedSet.has(id));
                  return (
                    <button
                      key={g.price}
                      type="button"
                      onClick={() => selectByIds(g.ids, true)}
                      className={`px-2.5 py-1 rounded-full border font-medium cursor-pointer transition ${
                        allIn && selectedProductIds.length === g.ids.length
                          ? 'bg-[#292524] text-white border-[#292524]'
                          : 'bg-[#FFF7F2] text-[#B84323] border-[#F3D7CA] hover:border-[#D95D39]'
                      }`}
                    >
                      Todos los de {fmtMoney(g.price)} ({g.ids.length})
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap gap-1">
              {groupedByCat.map(({ cat, items }) => {
                const ids = items.map((p) => p.id);
                const allIn = ids.every((id) => selectedSet.has(id));
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => selectByIds(ids, false)}
                    className={`px-2 py-0.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                      allIn
                        ? 'bg-[#292524] text-white border-[#292524]'
                        : 'bg-[#FAF8F5] text-[#57534E] border-[#E4DDD3] hover:border-[#292524]'
                    }`}
                  >
                    + {cat.name}
                  </button>
                );
              })}
            </div>

            <div className="max-h-36 overflow-y-auto pt-1.5 border-t border-[#F0EBE3] space-y-2">
              {groupedByCat.map(({ cat, items }) => (
                <div key={cat.id} className="space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#78716C]">{cat.name}</div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1">
                    {items.map((p) => {
                      const checked = selectedSet.has(p.id);
                      return (
                        <label
                          key={p.id}
                          className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border cursor-pointer truncate ${
                            checked ? 'bg-[#FFF3EC] border-[#D95D39] font-medium' : 'bg-white border-[#EFEAE2]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleProduct(p.id)}
                            className="accent-[#D95D39] shrink-0"
                          />
                          <span className="truncate">{p.name}</span>
                          <span className="ml-auto text-[10px] text-[#78716C] tabular-nums shrink-0">{fmtMoney(p.price)}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Collapsible + Condiciones (closed by default) */}
        <div className="border border-[#EFEAE2] rounded-xl px-3 py-2">
          <button
            type="button"
            onClick={() => setShowConditions((v) => !v)}
            className="w-full flex items-center justify-between font-medium text-[#57534E] hover:text-[#1C1917] cursor-pointer"
          >
            <span>+ Condiciones (días{promoKind !== 'payment' ? ' / medio de pago' : ''})</span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showConditions ? 'rotate-180' : ''}`} />
          </button>

          {showConditions && (
            <div className="pt-2.5 mt-2 border-t border-[#F0EBE3] space-y-2.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[#57534E] font-medium">Días de la semana</span>
                  <span className="text-[11px] text-[#78716C]">
                    {daysOfWeek.length === 0 ? 'Todos los días' : daysOfWeek.map((d) => WEEKDAYS[d - 1]?.short).join(' · ')}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {WEEKDAYS.map((d) => {
                    const sel = daysOfWeek.includes(d.id);
                    return (
                      <button
                        key={d.id}
                        type="button"
                        title={d.full}
                        onClick={() => toggleDay(d.id)}
                        className={`w-8 h-8 rounded-full font-semibold border transition cursor-pointer ${
                          sel
                            ? 'bg-[#D95D39] text-white border-[#D95D39]'
                            : 'bg-[#FAF8F5] text-[#57534E] border-[#E4DDD3] hover:border-[#292524]'
                        }`}
                      >
                        {d.short}
                      </button>
                    );
                  })}
                </div>
              </div>

              {promoKind !== 'payment' && (
                <div className="space-y-1">
                  <span className="text-[#57534E] font-medium block">Medio de pago</span>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1">
                    {PAYMENT_OPTIONS.map((opt) => (
                      <button
                        key={opt.value || 'any'}
                        type="button"
                        onClick={() => setPaymentMethod(opt.value)}
                        className={`py-1.5 px-2 rounded-lg border font-medium cursor-pointer ${
                          paymentMethod === opt.value
                            ? 'bg-[#292524] text-white border-[#292524]'
                            : 'bg-[#FAF8F5] text-[#57534E] border-[#E4DDD3]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Live Example Box */}
        <div className="p-2.5 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] text-[#166534] leading-relaxed">
          <span className="font-semibold">Ejemplo en vivo:</span> {liveExample.replace(/^Ejemplo:\s*/, '')}
        </div>

        <div className="flex items-center justify-between pt-1 border-t border-[#EFEAE2]">
          <label className="inline-flex items-center gap-2 cursor-pointer font-medium text-[#44403C]">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="accent-[#15803D]" />
            Promo activa
          </label>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
              Cancelar
            </button>
            <button type="submit" disabled={saving} className="px-4 py-2 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-45">
              {saving ? 'Guardando...' : isEdit ? 'Guardar cambios' : 'Crear promo'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
