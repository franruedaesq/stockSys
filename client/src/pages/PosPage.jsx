import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Clock, Flame, MessageSquareText, Percent, Plus, RotateCcw, Trash2, Wallet } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtMoney, fmtQty, fmtShortMoney, minutesSince, roundQty, todayISO } from '../lib/format.js';
import { calculatePromos } from '../lib/promoEngine.js';
import {
  getCmdMatches,
  needsHighQtyConfirm,
  parseCommand
} from '../lib/smartMatch.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import HighQtyConfirmModal from '../components/HighQtyConfirmModal.jsx';
import ReceiptPreviewModal from '../components/ReceiptPreviewModal.jsx';
import StockOutflowModal from '../components/StockOutflowModal.jsx';
import WhatsappOrderAiModal from '../components/WhatsappOrderAiModal.jsx';
import { InfoTip, Modal } from '../components/ui.jsx';

const PAYMENTS = ['Efectivo', 'Transferencia / QR', 'Tarjeta', 'Mixto'];

function getDynamicBills(total) {
  if (total <= 0) return [];
  const denoms = [5000, 10000, 15000, 20000, 30000, 40000, 50000, 100000];
  const bills = denoms.filter((d) => d > total).slice(0, 3);
  if (bills.length < 3) {
    const step = 10000;
    let next = Math.ceil((total + 1) / step) * step;
    while (bills.length < 3) {
      if (!bills.includes(next)) bills.push(next);
      next += step;
    }
  }
  return bills;
}

export default function PosPage({ onRefreshOven, onNavigate, ovenOrders = [], onDeliverOven }) {
  const { user } = useAuth();
  const { settings, refreshSettings } = useSettings();
  const { showToast } = useToast();
  const posCfg = settings.pos || {};

  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [cashSession, setCashSession] = useState(null);
  const [promos, setPromos] = useState([]);
  const [paymentAccounts, setPaymentAccounts] = useState([]);
  const [selectedAccountId, setSelectedAccountId] = useState(null);
  const [salesChannels, setSalesChannels] = useState([]);
  const [selectedChannelId, setSelectedChannelId] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState(null);
  const [combos, setCombos] = useState([]);
  const [appliedCombos, setAppliedCombos] = useState([]);
  const [scheduledModalOpen, setScheduledModalOpen] = useState(false);
  const [schForm, setSchForm] = useState({ pickupDate: todayISO(), pickupTime: '21:00', phone: '', paymentStatus: 'pending' });
  const [loading, setLoading] = useState(true);

  const [cart, setCart] = useState({});
  const [rightTab, setRightTab] = useState('auto'); // 'auto' | 'cart' | 'oven'
  const [lastChangedId, setLastChangedId] = useState(null);
  const [cooking, setCooking] = useState('Horneadas');
  const [showCartOptions, setShowCartOptions] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [note, setNote] = useState('');
  const [manualDiscountType, setManualDiscountType] = useState('percent'); // 'percent' | 'fixed'
  const [manualDiscountValue, setManualDiscountValue] = useState('');
  const [manualDiscountReason, setManualDiscountReason] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('Efectivo');
  const [cashPaid, setCashPaid] = useState('');
  const [mixedPay, setMixedPay] = useState({ Efectivo: '', 'Transferencia / QR': '', Tarjeta: '' });
  const [submitting, setSubmitting] = useState(false);
  const [outflowOpen, setOutflowOpen] = useState(false);
  const [waAiOpen, setWaAiOpen] = useState(false);

  // Command input (Block 1)
  const [cmdText, setCmdText] = useState('');
  const [cmdSelectedIdx, setCmdSelectedIdx] = useState(0);
  const [cmdFocused, setCmdFocused] = useState(false);
  const [cmdHistory, setCmdHistory] = useState([]); // [{ uid, id, name, delta }]
  const [guideOpen, setGuideOpen] = useState(false);
  const cmdInputRef = useRef(null);
  const guideRef = useRef(null);
  const cmdUidRef = useRef(1);

  // Cards state (Block 2)
  const [cardFilter, setCardFilter] = useState('Todas');
  const [editingQtyId, setEditingQtyId] = useState(null);
  const [editingQtyVal, setEditingQtyVal] = useState('');
  const cardInputRefs = useRef({});

  // Modals
  const [pendingHighQty, setPendingHighQty] = useState(null);
  const [receiptData, setReceiptData] = useState(null);
  const [catalogOutdated, setCatalogOutdated] = useState(false);
  const lastCatalogVersionRef = useRef(null);
  const cartLenRef = useRef(0);
  const flashTimer = useRef(null);

  const multiAccountsEnabled = Boolean(posCfg.enableMultiAccounts);
  const barcodeEnabled = Boolean(posCfg.enableBarcodeScanner);
  const channelsEnabled = Boolean(posCfg.enableSalesChannels);
  const decimalEnabled = Boolean(posCfg.enableDecimalQty);
  const quickNotesEnabled = Boolean(posCfg.enableQuickNotes);
  const quickNoteChips = Array.isArray(posCfg.quickNoteChips) ? posCfg.quickNoteChips : [];
  const customersEnabled = Boolean(posCfg.enableCustomers);
  const combosEnabled = Boolean(posCfg.enableCombos);
  const scheduledEnabled = Boolean(posCfg.enableScheduledOrders);
  const canApplyDiscounts = user?.role === 'owner' || Boolean(user?.canApplyDiscounts);
  const aiEnabled = Boolean(settings?.ai?.enabled);

  const loadPosData = useCallback(async () => {
    try {
      const reqs = [
        apiFetch('/api/products'),
        apiFetch('/api/categories'),
        apiFetch('/api/cash/current'),
        apiFetch('/api/promos')
      ];
      if (multiAccountsEnabled) reqs.push(apiFetch('/api/payment-accounts'));
      if (channelsEnabled) reqs.push(apiFetch('/api/sales-channels'));
      if (customersEnabled) reqs.push(apiFetch('/api/customers'));
      if (combosEnabled) reqs.push(apiFetch('/api/combos'));
      const results = await Promise.all(reqs);
      const [prods, cats, cash, promoList] = results;
      let idx = 4;
      setProducts(prods);
      setCategories(cats);
      setCashSession(cash.session);
      setPromos(promoList.filter((p) => p.active));
      if (multiAccountsEnabled) setPaymentAccounts(results[idx++] || []);
      else setPaymentAccounts([]);
      if (channelsEnabled) setSalesChannels(results[idx++] || []);
      else setSalesChannels([]);
      if (customersEnabled) setCustomers(results[idx++] || []);
      else setCustomers([]);
      if (combosEnabled) setCombos(results[idx++] || []);
      else setCombos([]);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [showToast, multiAccountsEnabled, channelsEnabled, customersEnabled, combosEnabled]);

  useEffect(() => {
    loadPosData();
  }, [loadPosData]);

  useEffect(() => {
    cartLenRef.current = Object.keys(cart).length;
  }, [cart]);

  // Auto-refresh prices/promos when modified remotely or in another tab
  useEffect(() => {
    let cancelled = false;
    const pollMeta = async () => {
      try {
        const meta = await apiFetch('/api/pos/meta');
        if (cancelled) return;
        const ver = Number(meta?.catalogVersion) || 1;
        if (lastCatalogVersionRef.current === null) {
          lastCatalogVersionRef.current = ver;
          return;
        }
        if (ver > lastCatalogVersionRef.current) {
          lastCatalogVersionRef.current = ver;
          if (cartLenRef.current === 0) {
            await Promise.all([loadPosData(), refreshSettings?.()]);
            setCatalogOutdated(false);
            showToast('Catálogo y precios actualizados', { type: 'info', duration: 2500 });
          } else {
            setCatalogOutdated(true);
          }
        }
      } catch {
        // Ignore transient offline polls
      }
    };
    pollMeta();
    const timer = setInterval(pollMeta, 15000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [loadPosData, refreshSettings, showToast]);

  useEffect(() => {
    if (catalogOutdated && Object.keys(cart).length === 0) {
      Promise.all([loadPosData(), refreshSettings?.()])
        .then(() => {
          setCatalogOutdated(false);
          showToast('Catálogo y precios actualizados', { type: 'info', duration: 2500 });
        })
        .catch(() => {});
    }
  }, [catalogOutdated, cart, loadPosData, refreshSettings, showToast]);

  useEffect(() => {
    if (!loading && posCfg.showKeyboardBlock !== false) {
      const t = setTimeout(() => cmdInputRef.current?.focus(), 60);
      return () => clearTimeout(t);
    }
  }, [loading, posCfg.showKeyboardBlock]);

  useEffect(() => {
    if (!guideOpen) return;
    const onOutside = (e) => {
      if (guideRef.current && !guideRef.current.contains(e.target)) {
        setGuideOpen(false);
      }
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') setGuideOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [guideOpen]);

  const productMap = useMemo(
    () => Object.fromEntries(products.map((p) => [p.id, p])),
    [products]
  );

  // Resolve default payment account (auto-select first not reaching monthly cap)
  const resolvedAccountId = useMemo(() => {
    if (!multiAccountsEnabled || paymentAccounts.length === 0) return null;
    if (selectedAccountId && paymentAccounts.some((a) => a.id === selectedAccountId)) {
      return selectedAccountId;
    }
    const available = paymentAccounts.find((a) => !a.limitReached) || paymentAccounts[0];
    return available ? available.id : null;
  }, [multiAccountsEnabled, paymentAccounts, selectedAccountId]);

  // Resolve active sales channel
  const activeChannel = useMemo(() => {
    if (!channelsEnabled || salesChannels.length === 0) return null;
    if (selectedChannelId) {
      const found = salesChannels.find((c) => c.id === selectedChannelId);
      if (found) return found;
    }
    return salesChannels.find((c) => c.name.toLowerCase() === 'mostrador') || salesChannels[0];
  }, [channelsEnabled, salesChannels, selectedChannelId]);

  const cartItems = useMemo(() => {
    return Object.entries(cart)
      .map(([idStr, qty]) => {
        const p = productMap[Number(idStr)];
        const q = roundQty(qty);
        if (!p || !q || q <= 0) return null;
        return { product: p, qty: q, subtotal: Math.round(p.price * q) };
      })
      .filter(Boolean);
  }, [cart, productMap]);

  const {
    units,
    varieties,
    subtotal,
    promoDiscount,
    promoLabel,
    manualDiscountAmount,
    discount,
    channelAdj,
    total,
    effectiveComboDiscount
  } = useMemo(() => {
    const u = roundQty(cartItems.reduce((a, i) => a + i.qty, 0));
    const sub = cartItems.reduce((a, i) => a + i.subtotal, 0);
    const promoRes = calculatePromos({
      items: cartItems,
      rules: promos,
      paymentMethod
    });

    const remaining = {};
    for (const [idStr, qty] of Object.entries(cart)) {
      remaining[idStr] = roundQty(qty);
    }
    let comboDisc = 0;
    for (const ac of appliedCombos) {
      const canCover = (ac.items || []).every((it) => (remaining[String(it.productId)] || 0) >= roundQty(it.qty));
      if (!canCover) continue;
      for (const it of ac.items || []) {
        const k = String(it.productId);
        remaining[k] = roundQty((remaining[k] || 0) - roundQty(it.qty));
      }
      comboDisc += Number(ac.discountAmount) || 0;
    }

    const totalAutoPromo = Math.min(sub, promoRes.promoDiscount + comboDisc);
    const autoLabel = [promoRes.promoLabel, comboDisc > 0 ? 'Promo Combo' : ''].filter(Boolean).join(' + ');
    const afterPromo = Math.max(0, sub - totalAutoPromo);

    let manDisc = 0;
    const rawManVal = Number(manualDiscountValue) || 0;
    if (canApplyDiscounts && rawManVal > 0 && afterPromo > 0) {
      if (manualDiscountType === 'percent') {
        const pct = Math.min(100, Math.max(0, rawManVal));
        manDisc = Math.min(afterPromo, Math.round((afterPromo * pct) / 100));
      } else {
        manDisc = Math.min(afterPromo, Math.round(rawManVal));
      }
    }

    const disc = Math.min(sub, totalAutoPromo + manDisc);
    const base = Math.max(0, sub - disc);
    const adjPct = activeChannel ? Number(activeChannel.adjustmentPercent || 0) : 0;
    const cAdj = channelsEnabled ? Math.round(base * (adjPct / 100)) : 0;
    return {
      units: u,
      varieties: cartItems.length,
      subtotal: sub,
      promoDiscount: totalAutoPromo,
      promoLabel: autoLabel,
      manualDiscountAmount: manDisc,
      discount: disc,
      channelAdj: cAdj,
      total: Math.max(0, base + cAdj),
      effectiveComboDiscount: comboDisc
    };
  }, [cartItems, cart, promos, paymentMethod, appliedCombos, canApplyDiscounts, manualDiscountType, manualDiscountValue, activeChannel, channelsEnabled]);

  const triggerFlash = useCallback((id) => {
    setLastChangedId(id);
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setLastChangedId(null), 500);
  }, []);

  const allowNeg = Boolean(posCfg.allowNegativeStock);
  const showCooking = posCfg.showCookingToggle !== false;
  const visiblePayments = useMemo(() => {
    const cfg = posCfg.visiblePaymentMethods;
    if (!Array.isArray(cfg) || cfg.length === 0) return PAYMENTS;
    const valid = PAYMENTS.filter((p) => cfg.includes(p));
    return valid.length > 0 ? valid : PAYMENTS;
  }, [posCfg.visiblePaymentMethods]);

  useEffect(() => {
    if (!visiblePayments.includes(paymentMethod)) {
      setPaymentMethod(visiblePayments[0]);
    }
  }, [visiblePayments, paymentMethod]);

  const applyQtyChange = useCallback((id, qty, { forceDelta = false, source = 'cards', refocusCmd = false } = {}) => {
    const p = productMap[id];
    if (!p) return { ok: false, applied: 0 };
    if (p.trackStock && !allowNeg && p.stock <= 0) {
      showToast(`${p.name} está sin stock`, { type: 'warning' });
      return { ok: false, applied: 0 };
    }

    const isKg = decimalEnabled && p.unitType === 'kg';
    const cleanQty = isKg ? roundQty(qty) : Math.floor(Number(qty));
    if (!isKg && !Number.isInteger(roundQty(qty))) {
      showToast(`${p.name} se vende por unidad entera`, { type: 'warning' });
      return { ok: false, applied: 0 };
    }

    const current = roundQty(cart[id] || 0);
    let next = roundQty(forceDelta ? current + cleanQty : cleanQty);
    if (next <= 0) next = 0;
    if (p.trackStock && !allowNeg && next > p.stock) {
      next = roundQty(p.stock);
      showToast(`Solo hay ${fmtQty(p.stock, p.unitType, { withUnit: true })} de ${p.name}`, { type: 'warning' });
    } else if (p.trackStock && allowNeg && next > p.stock) {
      showToast(`${p.name} quedará con stock negativo (${fmtQty(roundQty(p.stock - next))})`, { type: 'warning', duration: 2400 });
    }
    const delta = roundQty(next - current);

    setCart((prev) => {
      const copy = { ...prev };
      if (next <= 0) delete copy[id];
      else copy[id] = next;
      return copy;
    });

    if (delta !== 0) {
      triggerFlash(id);
      setRightTab('cart');
      if (source === 'keyboard') {
        setCmdHistory((prev) => [{ uid: cmdUidRef.current++, id: p.id, name: p.name, delta }, ...prev].slice(0, 5));
      }
    }

    if (source === 'keyboard') {
      setCmdText('');
      setCmdSelectedIdx(0);
      if (refocusCmd) setTimeout(() => cmdInputRef.current?.focus(), 20);
    }

    return { ok: true, applied: delta };
  }, [productMap, cart, allowNeg, decimalEnabled, showToast, triggerFlash]);

  const requestOrApplyQty = useCallback((req) => {
    const p = productMap[req.id];
    if (!p) return;
    const isKg = decimalEnabled && p.unitType === 'kg';
    if (!isKg && !Number.isInteger(roundQty(req.qty))) {
      showToast(`${p.name} se vende por unidad entera`, { type: 'warning' });
      return;
    }
    if (p.trackStock && !allowNeg && p.stock <= 0) {
      showToast(`${p.name} está sin stock`, { type: 'warning' });
      return;
    }
    if (req.qty > 0 && needsHighQtyConfirm(req.qty, posCfg)) {
      setPendingHighQty(req);
      return;
    }
    applyQtyChange(req.id, req.qty, req);
  }, [productMap, posCfg, allowNeg, decimalEnabled, applyQtyChange, showToast]);

  const undoLastCmd = useCallback(() => {
    if (cmdHistory.length === 0) return false;
    const latest = cmdHistory[0];
    setCart((prev) => {
      const next = roundQty((prev[latest.id] || 0) - latest.delta);
      const copy = { ...prev };
      if (next <= 0) delete copy[latest.id];
      else copy[latest.id] = next;
      return copy;
    });
    setCmdHistory((prev) => prev.slice(1));
    showToast(`Deshecho: ${latest.delta > 0 ? '+' : ''}${fmtQty(latest.delta)}× ${latest.name}`);
    return true;
  }, [cmdHistory, showToast]);

  // Parsed keyboard command + matches
  const parsedCmd = useMemo(() => parseCommand(cmdText, { allowDecimals: decimalEnabled }), [cmdText, decimalEnabled]);
  const cmdMatches = useMemo(() => getCmdMatches(parsedCmd.query, products), [parsedCmd.query, products]);
  const showDropdown = cmdFocused && (parsedCmd.pendingQty || Boolean(parsedCmd.valid && parsedCmd.query));

  function handleCmdKeydown(e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !cmdText.trim()) {
      if (undoLastCmd()) e.preventDefault();
      return;
    }
    if (e.key === 'Backspace' && !cmdText && cmdHistory.length > 0) {
      e.preventDefault();
      undoLastCmd();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (cmdMatches.items.length > 0) {
        setCmdSelectedIdx((prev) => (prev + 1) % cmdMatches.items.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (cmdMatches.items.length > 0) {
        setCmdSelectedIdx((prev) => (prev - 1 + cmdMatches.items.length) % cmdMatches.items.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const rawTrim = cmdText.trim();
      // Barcode scanner USB exact match (only when module enabled; zero extra UI)
      if (barcodeEnabled && rawTrim) {
        const byBarcode = products.find((p) => p.barcode && p.barcode.trim() === rawTrim);
        if (byBarcode) {
          requestOrApplyQty({ id: byBarcode.id, qty: 1, forceDelta: true, source: 'keyboard', refocusCmd: true });
          return;
        }
      }
      if (parsedCmd.pendingQty) {
        return;
      }
      if (!parsedCmd.valid || !parsedCmd.query) return;
      if (cmdMatches.items.length === 0) {
        showToast(`Sin coincidencias para "${parsedCmd.query}"`, { type: 'warning' });
        return;
      }
      const target = (cmdMatches.items[cmdSelectedIdx] || cmdMatches.items[0]).p;
      requestOrApplyQty({ id: target.id, qty: parsedCmd.qty, forceDelta: true, source: 'keyboard', refocusCmd: true });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setCmdText('');
      setCmdSelectedIdx(0);
    }
  }

  function submitCardInput(productId) {
    const el = cardInputRefs.current[productId];
    if (!el) return;
    const raw = el.value.trim().replace(',', '.');
    if (!raw) return;
    const p = productMap[productId];
    const isKg = decimalEnabled && p?.unitType === 'kg';
    const parsed = isKg ? roundQty(raw) : Math.floor(Number(raw));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      el.value = '';
      return;
    }
    requestOrApplyQty({
      id: productId,
      qty: parsed,
      forceDelta: posCfg.qtyRepeatMode === 'sum',
      source: 'cards'
    });
    el.value = '';
  }

  function commitInlineQty(productId) {
    const raw = editingQtyVal.trim().replace(',', '.');
    setEditingQtyId(null);
    setEditingQtyVal('');
    if (raw === '') return;
    const p = productMap[productId];
    const isKg = decimalEnabled && p?.unitType === 'kg';
    const parsed = isKg ? roundQty(raw) : Math.floor(Number(raw));
    if (!Number.isFinite(parsed) || parsed < 0) return;
    requestOrApplyQty({ id: productId, qty: parsed, forceDelta: false, source: 'cards' });
  }

  const clearCart = useCallback(() => {
    setCart({});
    setCooking('Horneadas');
    setCustomerName('');
    setSelectedCustomerId(null);
    setNote('');
    setShowCartOptions(false);
    setManualDiscountType('percent');
    setManualDiscountValue('');
    setManualDiscountReason('');
    setPaymentMethod(visiblePayments[0] || 'Efectivo');
    setCashPaid('');
    setMixedPay({ Efectivo: '', 'Transferencia / QR': '', Tarjeta: '' });
    setSelectedAccountId(null);
    setSelectedChannelId(null);
    setAppliedCombos([]);
    setRightTab('auto');
    setCmdHistory([]);
    if (cardFilter === 'Seleccionados') setCardFilter('Todas');
  }, [cardFilter, visiblePayments]);

  const handleClearCartWithUndo = useCallback(() => {
    const snapshot = {
      cart: { ...cart },
      cooking,
      customerName,
      selectedCustomerId,
      note,
      manualDiscountType,
      manualDiscountValue,
      manualDiscountReason,
      paymentMethod,
      selectedChannelId,
      selectedAccountId,
      appliedCombos: appliedCombos.map((c) => ({ ...c }))
    };
    const hadItems = Object.values(snapshot.cart).some((q) => Number(q) > 0);
    clearCart();
    if (!hadItems) return;
    showToast('Pedido vaciado', {
      type: 'info',
      duration: 5000,
      action: {
        label: 'Deshacer',
        onClick: () => {
          setCart(snapshot.cart);
          setCooking(snapshot.cooking);
          setCustomerName(snapshot.customerName);
          setSelectedCustomerId(snapshot.selectedCustomerId);
          setNote(snapshot.note);
          setManualDiscountType(snapshot.manualDiscountType);
          setManualDiscountValue(snapshot.manualDiscountValue);
          setManualDiscountReason(snapshot.manualDiscountReason);
          setPaymentMethod(visiblePayments.includes(snapshot.paymentMethod) ? snapshot.paymentMethod : (visiblePayments[0] || 'Efectivo'));
          setSelectedChannelId(snapshot.selectedChannelId);
          setSelectedAccountId(snapshot.selectedAccountId);
          setAppliedCombos(snapshot.appliedCombos);
        }
      }
    });
  }, [
    cart,
    cooking,
    customerName,
    selectedCustomerId,
    note,
    manualDiscountType,
    manualDiscountValue,
    manualDiscountReason,
    paymentMethod,
    selectedChannelId,
    selectedAccountId,
    appliedCombos,
    clearCart,
    showToast,
    visiblePayments
  ]);

  function applyCombo(combo) {
    if (!combo?.items?.length) return;
    let willGoNegative = null;
    for (const it of combo.items) {
      const p = productMap[it.productId];
      if (!p) {
        showToast('Un producto del combo no está disponible', { type: 'warning' });
        return;
      }
      const isKg = decimalEnabled && p.unitType === 'kg';
      const addQty = roundQty(it.qty);
      if (!isKg && !Number.isInteger(addQty)) {
        showToast(`${p.name} se vende por unidad entera`, { type: 'warning' });
        return;
      }
      const nextQty = roundQty((cart[p.id] || 0) + addQty);
      if (p.trackStock && !allowNeg && nextQty > p.stock) {
        showToast(`Stock insuficiente de ${p.name} (${fmtQty(p.stock)} disp.)`, { type: 'warning' });
        return;
      }
      if (p.trackStock && allowNeg && nextQty > p.stock) {
        willGoNegative = `${p.name} (${fmtQty(roundQty(p.stock - nextQty))})`;
      }
    }
    setCart((prev) => {
      const next = { ...prev };
      for (const it of combo.items) {
        if (!it.productId) continue;
        next[it.productId] = roundQty((next[it.productId] || 0) + Number(it.qty));
      }
      return next;
    });
    if (Number(combo.discountAmount) > 0) {
      setAppliedCombos((prev) => [
        ...prev,
        {
          items: combo.items.map((it) => ({ productId: it.productId, qty: roundQty(it.qty) })),
          discountAmount: Number(combo.discountAmount) || 0
        }
      ]);
    }
    setRightTab('cart');
    if (willGoNegative) {
      showToast(`Combo "${combo.name}" agregado · Stock negativo: ${willGoNegative}`, { type: 'warning', duration: 2600 });
    } else {
      showToast(`Combo "${combo.name}" agregado`, { type: 'success', duration: 1600 });
    }
  }

  async function loadCustomerLastOrder(cust) {
    if (!cust) return;
    try {
      const res = await apiFetch(`/api/customers/${cust.id}/last-order`);
      if (!res.items || res.items.length === 0) {
        showToast(`${cust.name} todavía no tiene pedidos previos`, { type: 'warning' });
        return;
      }
      const nextCart = {};
      for (const it of res.items) {
        if (productMap[it.productId]) nextCart[it.productId] = roundQty(it.qty);
      }
      setCart(nextCart);
      setAppliedCombos([]);
      setCustomerName(cust.name);
      setSelectedCustomerId(cust.id);
      setRightTab('cart');
      showToast(`"Lo de siempre" de ${cust.name} cargado`, { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleSaveScheduled(e) {
    e.preventDefault();
    if (units === 0) return;
    try {
      await apiFetch('/api/scheduled-orders', {
        method: 'POST',
        body: {
          customerName,
          customerPhone: schForm.phone,
          pickupDate: schForm.pickupDate,
          pickupTime: schForm.pickupTime,
          cooking: showCooking ? cooking : 'Horneadas',
          note,
          paymentStatus: schForm.paymentStatus,
          paymentMethod: paymentMethod === 'Mixto' ? 'Efectivo' : paymentMethod,
          items: cartItems.map((i) => ({ productId: i.product.id, qty: i.qty }))
        }
      });
      setScheduledModalOpen(false);
      clearCart();
      showToast('Encargo programado guardado', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  const cashNum = Number(cashPaid) || 0;
  const hasCashShortfall = paymentMethod === 'Efectivo' && cashPaid !== '' && cashNum > 0 && cashNum < total;
  const change = cashNum - total;
  const mixedSum = (Number(mixedPay.Efectivo) || 0) + (Number(mixedPay['Transferencia / QR']) || 0) + (Number(mixedPay.Tarjeta) || 0);
  const mixedInvalid = paymentMethod === 'Mixto' && mixedSum !== total;

  const handleConfirmOrder = useCallback(async () => {
    if (units === 0 || submitting || pendingHighQty || receiptData) return;
    if (hasCashShortfall) {
      showToast(`Faltan ${fmtMoney(total - cashNum)} para cubrir el total`, { type: 'warning' });
      return;
    }
    if (mixedInvalid) {
      showToast(`El pago mixto (${fmtMoney(mixedSum)}) debe sumar ${fmtMoney(total)}`, { type: 'warning' });
      return;
    }

    const payloadItems = cartItems.map((i) => ({ productId: i.product.id, qty: i.qty }));
    const effectiveCooking = showCooking ? cooking : 'Horneadas';
    const breakdown = {
      Efectivo: Number(mixedPay.Efectivo) || 0,
      'Transferencia / QR': Number(mixedPay['Transferencia / QR']) || 0,
      Tarjeta: Number(mixedPay.Tarjeta) || 0
    };

    setSubmitting(true);
    try {
      const res = await apiFetch('/api/orders', {
        method: 'POST',
        body: {
          items: payloadItems,
          cooking: effectiveCooking,
          customerName,
          customerId: customersEnabled ? selectedCustomerId : null,
          note,
          comboDiscount: effectiveComboDiscount,
          ...(canApplyDiscounts && manualDiscountAmount > 0 ? {
            manualDiscountType,
            manualDiscountValue: Number(manualDiscountValue) || 0,
            manualDiscountReason: manualDiscountReason.trim()
          } : {}),
          paymentMethod,
          paymentBreakdown: paymentMethod === 'Mixto' ? breakdown : {},
          paymentAccountId: multiAccountsEnabled ? resolvedAccountId : null,
          channelId: channelsEnabled && activeChannel ? activeChannel.id : null,
          cashPaid: paymentMethod === 'Efectivo' ? (cashNum || total) : 0
        }
      });

      const warnings = res.printResult?.warnings || [];
      const printedPhysically = settings.printer?.mode && settings.printer.mode !== 'preview' && warnings.length === 0;
      const savedOrder = res.order;

      clearCart();
      await Promise.all([loadPosData(), onRefreshOven()]);

      if (printedPhysically) {
        const vueltoTxt = savedOrder.payment_method === 'Efectivo' && savedOrder.change_amount > 0
          ? ` · Vuelto ${fmtMoney(savedOrder.change_amount)}`
          : '';
        const needsComandaBtn = !settings.printer?.autoPrintKitchen;
        showToast(`Pedido #${savedOrder.order_number} impreso${vueltoTxt}`, {
          type: 'success',
          duration: 6000,
          action: needsComandaBtn
            ? {
                label: 'Imprimir Comanda',
                onClick: async () => {
                  try {
                    await apiFetch('/api/printer/print', {
                      method: 'POST',
                      body: { orderId: savedOrder.id, type: 'kitchen' }
                    });
                    showToast(`Comanda #${savedOrder.order_number} enviada`, { type: 'success', duration: 2500 });
                  } catch (err) {
                    showToast(`Error comanda: ${err.message}`, { type: 'error' });
                  }
                }
              }
            : {
                label: 'Ver ticket',
                onClick: () => setReceiptData({ order: savedOrder, warnings: [] })
              }
        });
        if (posCfg.showKeyboardBlock !== false) {
          setTimeout(() => cmdInputRef.current?.focus(), 40);
        }
      } else {
        setReceiptData({ order: savedOrder, warnings });
      }
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setSubmitting(false);
    }
  }, [units, submitting, pendingHighQty, receiptData, hasCashShortfall, mixedInvalid, mixedSum, total, cashNum, cartItems, mixedPay, cooking, showCooking, customerName, customersEnabled, selectedCustomerId, effectiveComboDiscount, canApplyDiscounts, manualDiscountAmount, manualDiscountType, manualDiscountValue, manualDiscountReason, note, paymentMethod, multiAccountsEnabled, resolvedAccountId, channelsEnabled, activeChannel, settings.printer, clearCart, loadPosData, onRefreshOven, showToast, posCfg.showKeyboardBlock]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e) => {
      if (pendingHighQty || receiptData) return;
      if (e.key === 'F2') {
        e.preventDefault();
        if (posCfg.showKeyboardBlock !== false) cmdInputRef.current?.focus();
      } else if (e.key === 'F12') {
        e.preventDefault();
        handleConfirmOrder();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && posCfg.showKeyboardBlock !== false) {
        const isOtherInput = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName) && document.activeElement !== cmdInputRef.current;
        if (!isOtherInput && !cmdText.trim() && undoLastCmd()) {
          e.preventDefault();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingHighQty, receiptData, posCfg.showKeyboardBlock, handleConfirmOrder, cmdText, undoLastCmd]);

  // Filter chips for cards block (hide Seleccionados when cart empty)
  const cardFilterOptions = useMemo(() => {
    const catNames = categories
      .filter((c) => products.some((p) => p.categoryId === c.id))
      .map((c) => c.name);
    const base = ['Todas'];
    if (varieties > 0) base.push('Seleccionados');
    base.push('★ Destacadas');
    return [...base, ...catNames];
  }, [categories, products, varieties]);

  const filteredCards = useMemo(() => {
    return products.filter((p) => {
      if (cardFilter === 'Seleccionados' && !(cart[p.id] > 0)) return false;
      if (cardFilter === '★ Destacadas' && !p.isBestSeller) return false;
      if (
        cardFilter !== 'Todas' &&
        cardFilter !== 'Seleccionados' &&
        cardFilter !== '★ Destacadas' &&
        p.categoryName !== cardFilter
      ) return false;
      return true;
    });
  }, [products, cardFilter, cart]);

  const groupedCategories = useMemo(() => {
    return categories
      .map((cat) => ({
        cat,
        items: filteredCards.filter((p) => p.categoryId === cat.id)
      }))
      .filter((g) => g.items.length > 0);
  }, [categories, filteredCards]);

  useEffect(() => {
    if (ovenOrders.length === 0 && rightTab === 'oven') {
      setRightTab('auto');
    }
  }, [ovenOrders.length, rightTab]);

  if (loading) {
    return <div className="py-16 text-center text-sm text-[#78716C]">Cargando...</div>;
  }

  const showKeyboard = posCfg.showKeyboardBlock !== false;
  const showCards = posCfg.showCardsBlock !== false;
  const cardMode = posCfg.cardInputMode === 'input' ? 'input' : 'click';
  const isCompact = (posCfg.cardDensity || 'compact') === 'compact';
  const ovenEnabled = posCfg.showOvenPanel !== false;
  const showOvenStrip = ovenEnabled && posCfg.showOvenStrip !== false && ovenOrders.length > 0;
  const showOvenEmpty = ovenEnabled && Boolean(posCfg.showOvenInEmptyCart) && ovenOrders.length > 0;
  const showingOvenInAside = ovenEnabled && ovenOrders.length > 0 && (rightTab === 'oven' || (rightTab === 'auto' && cartItems.length === 0 && showOvenEmpty));
  const showInlineGuide = Boolean(posCfg.showCodeGuideBlock) || (!showCards && !showKeyboard);
  const dynamicBills = getDynamicBills(total);
  const hasMeta = Boolean(customerName.trim() || note.trim());

  return (
    <div className="grid grid-cols-1 min-[740px]:grid-cols-[minmax(0,1fr)_310px] xl:grid-cols-[minmax(0,1fr)_340px] gap-4 items-start">
      {/* LEFT COLUMN */}
      <section className="min-w-0 space-y-3">
        {catalogOutdated && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] text-xs font-medium">
            <span>Se actualizaron los precios o promos del catálogo.</span>
            <button
              type="button"
              onClick={async () => {
                await Promise.all([loadPosData(), refreshSettings?.()]);
                setCatalogOutdated(false);
                showToast('Catálogo actualizado', { type: 'success' });
              }}
              className="px-2.5 py-1 rounded-lg bg-[#92400E] text-white font-semibold cursor-pointer hover:opacity-90 whitespace-nowrap"
            >
              Actualizar ahora
            </button>
          </div>
        )}
        {/* BLOCK 1: Single-line Keyboard Bar + Floating Dropdown */}
        {showKeyboard && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <input
                  ref={cmdInputRef}
                  type="text"
                  value={cmdText}
                  autoComplete="off"
                  onFocus={() => setCmdFocused(true)}
                  onBlur={() => setTimeout(() => setCmdFocused(false), 150)}
                  onChange={(e) => {
                    setCmdText(e.target.value);
                    setCmdSelectedIdx(0);
                  }}
                  onKeyDown={handleCmdKeydown}
                  placeholder="Cant. y gusto (ej: 4 criolla) + Enter"
                  className="w-full h-11 pl-3.5 pr-12 text-sm font-medium rounded-xl border border-[#D6CFC5] bg-white text-[#1C1917] placeholder:text-[#A8A29E] shadow-xs focus:outline-none focus:border-[#D95D39] focus:ring-2 focus:ring-[#D95D39]/20"
                />
                <kbd className="hidden sm:inline-flex items-center absolute right-2.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded bg-[#F5F2EC] border border-[#E4DDD3] text-xs font-mono text-[#78716C] pointer-events-none">
                  F2
                </kbd>

                {/* Floating Dropdown (never shifts grid below!) */}
                {showDropdown && (
                  <div className="absolute left-0 right-0 top-full mt-1.5 z-30 bg-white border border-[#E4DDD3] rounded-xl shadow-lg overflow-hidden">
                    {parsedCmd.pendingQty ? (
                      <div className="px-3.5 py-2.5 text-xs text-[#78716C]">
                        <span className="font-semibold text-[#1C1917] tabular-nums">{parsedCmd.qty}×</span> — escribí el gusto
                      </div>
                    ) : cmdMatches.items.length === 0 ? (
                      <div className="px-3.5 py-2.5 text-xs text-[#B91C1C]">
                        Sin coincidencias para "{parsedCmd.query}"
                      </div>
                    ) : (
                      <div className="divide-y divide-[#F0EBE3]">
                        {cmdMatches.ambiguous && (
                          <div className="px-3 py-1.5 bg-[#FEF3C7] text-[#92400E] text-xs font-medium">
                            ¿{cmdMatches.items.filter((m) => m.tier === cmdMatches.items[0].tier).slice(0, 2).map((m) => m.p.name).join(' o ')}? Usá ↓ y Enter
                          </div>
                        )}
                        {cmdMatches.items.map((m, idx) => {
                          const p = m.p;
                          const isSel = idx === cmdSelectedIdx;
                          const isTied = cmdMatches.ambiguous && m.tier === cmdMatches.items[0].tier;
                          const isZero = p.trackStock && p.stock <= 0;
                          const isOut = isZero && !allowNeg;
                          const qty = parsedCmd.qty;
                          const isHigh = !isOut && needsHighQtyConfirm(qty, posCfg);

                          return (
                            <button
                              key={p.id}
                              type="button"
                              disabled={isOut}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                requestOrApplyQty({ id: p.id, qty, forceDelta: true, source: 'keyboard', refocusCmd: true });
                              }}
                              className={`w-full flex items-center justify-between gap-2 px-3.5 py-2 text-left text-xs transition ${
                                isOut
                                  ? 'opacity-45 cursor-not-allowed bg-[#FAF8F5]'
                                  : isSel && isTied
                                    ? 'bg-[#FEF3C7] cursor-pointer'
                                    : isSel
                                      ? 'bg-[#FFF3EC] cursor-pointer'
                                      : 'hover:bg-[#FAF8F5] cursor-pointer'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className="px-1.5 py-0.5 rounded font-mono font-semibold text-xs shrink-0"
                                  style={{ backgroundColor: p.categoryBg, color: p.categoryColor }}
                                >
                                  {p.code}
                                </span>
                                <span className="font-medium text-sm text-[#1C1917] truncate">{p.name}</span>
                                {isZero && allowNeg && (
                                  <span className="text-xs font-medium px-1.5 py-0.5 rounded bg-[#FEE2E2] text-[#B91C1C] shrink-0">
                                    Stock {p.stock}
                                  </span>
                                )}
                                {isHigh && (
                                  <span className="text-xs font-medium px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] shrink-0">
                                    &gt;{posCfg.confirmHighQtyThreshold} u.
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 shrink-0 tabular-nums">
                                <span className={`font-semibold ${isOut ? 'text-[#B91C1C]' : isSel ? 'text-[#B84323]' : 'text-[#44403C]'}`}>
                                  {isOut ? 'Agotada' : `${qty >= 0 ? '+' : ''}${qty} · ${fmtMoney(Math.abs(qty) * p.price)}`}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <InfoTip text="Atajos: 4 cri · -1 cri · Ctrl+Z deshacer · Click der. = −1 · F2 enfocar · F12 cobrar" />

              {/* Popover Codes button */}
              <div className="relative shrink-0" ref={guideRef}>
                <button
                  type="button"
                  onClick={() => setGuideOpen((v) => !v)}
                  title="Ver códigos rápidos"
                  className={`h-11 px-3 rounded-xl border text-xs font-medium flex items-center justify-center transition cursor-pointer whitespace-nowrap ${
                    guideOpen
                      ? 'bg-[#292524] text-white border-[#292524]'
                      : 'bg-white border-[#D6CFC5] text-[#57534E] hover:border-[#A8A29E] hover:text-[#1C1917]'
                  }`}
                >
                  Códigos
                </button>
                {guideOpen && (
                  <div className="absolute right-0 mt-1.5 w-80 max-w-[90vw] bg-white border border-[#E4DDD3] rounded-xl shadow-xl z-40 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#1C1917]">Códigos rápidos</span>
                      <span className="text-[#78716C]">Click suma +1</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1 max-h-72 overflow-y-auto">
                      {products.map((p) => {
                        const isOut = p.trackStock && !allowNeg && p.stock <= 0;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            disabled={isOut}
                            onClick={() => {
                              requestOrApplyQty({ id: p.id, qty: 1, forceDelta: true, source: 'cards' });
                              setGuideOpen(false);
                            }}
                            className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[#FAF8F5] text-left text-xs disabled:opacity-40 cursor-pointer"
                          >
                            <span className="font-mono font-semibold w-6 shrink-0" style={{ color: p.categoryColor }}>{p.code}</span>
                            <span className="truncate text-[#1C1917]">{p.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Optional AI Paste WhatsApp button (HIDDEN when AI is OFF) */}
              {aiEnabled && (
                <button
                  type="button"
                  onClick={() => setWaAiOpen(true)}
                  title="Pegar pedido de WhatsApp y cargar con IA"
                  className="h-11 px-3 rounded-xl border border-[#F3D7CA] bg-[#FFF7F2] hover:border-[#D95D39] text-[#B84323] text-xs font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap"
                >
                  <MessageSquareText className="w-3.5 h-3.5" /> Pegar WA
                </button>
              )}

              {!cashSession && (
                <button
                  type="button"
                  onClick={() => onNavigate('cash')}
                  className="hidden sm:inline-flex items-center gap-1.5 h-11 px-3 rounded-xl border border-[#FCD34D] bg-[#FEF3C7] text-[#92400E] hover:bg-[#FDE68A] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Wallet className="w-3.5 h-3.5" /> Caja cerrada · Abrir
                </button>
              )}
            </div>

            {/* Subtle 1-line last command undo */}
            {cmdHistory.length > 0 && (
              <div className="flex items-center gap-1.5 px-1 text-xs text-[#78716C]">
                <span>
                  Último: <span className="font-medium text-[#44403C]">{cmdHistory[0].delta > 0 ? '+' : ''}{cmdHistory[0].delta} {cmdHistory[0].name}</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    undoLastCmd();
                    cmdInputRef.current?.focus();
                  }}
                  title="Deshacer (Ctrl+Z)"
                  className="inline-flex items-center gap-0.5 text-[#57534E] hover:text-[#B91C1C] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /> Deshacer
                </button>
              </div>
            )}
          </div>
        )}

        {/* Mobile/narrow closed cash chip + fallback Pegar WA when keyboard block is hidden */}
        {(!cashSession || (aiEnabled && !showKeyboard)) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {!cashSession && (
              <button
                type="button"
                onClick={() => onNavigate('cash')}
                className={`${showKeyboard ? 'sm:hidden ' : ''}inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#FCD34D] bg-[#FEF3C7] text-[#92400E] text-xs font-medium cursor-pointer`}
              >
                <Wallet className="w-3.5 h-3.5" /> Caja cerrada · Abrir
              </button>
            )}
            {aiEnabled && !showKeyboard && (
              <button
                type="button"
                onClick={() => setWaAiOpen(true)}
                title="Pegar pedido de WhatsApp y cargar con IA"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#F3D7CA] bg-[#FFF7F2] hover:border-[#D95D39] text-[#B84323] text-xs font-medium cursor-pointer"
              >
                <MessageSquareText className="w-3.5 h-3.5" /> Pegar WA
              </button>
            )}
          </div>
        )}

        {/* Optional Combos strip (HIDDEN when OFF or no active combos) */}
        {combosEnabled && combos.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {combos.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => applyCombo(c)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border border-[#F3D7CA] bg-[#FFF7F2] hover:border-[#D95D39] text-xs font-medium text-[#1C1917] cursor-pointer"
              >
                <span className="font-mono text-[#D95D39] font-semibold">{c.code}</span>
                <span>{c.name}</span>
                <span className="tabular-nums text-[#78716C]">{fmtMoney(c.price)}</span>
              </button>
            ))}
          </div>
        )}

        {/* 1-Line Oven Strip (only visible when there are orders in oven) */}
        {showOvenStrip && (
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] overflow-x-auto text-xs">
            <span className="inline-flex items-center gap-1 font-semibold text-[#92400E] shrink-0 pr-1">
              <Flame className="w-3.5 h-3.5" /> Horno ({ovenOrders.length})
            </span>
            {ovenOrders.map((o) => {
              const mins = minutesSince(o.created_at);
              const totalU = (o.items || []).reduce((a, i) => a + i.qty, 0);
              const tooltip = `${(o.items || []).map((i) => `${i.qty}× ${i.product_name}`).join(', ')}${o.note ? ` · NOTA: ${o.note}` : ''}`;
              return (
                <div
                  key={o.id}
                  title={tooltip}
                  className="inline-flex items-center gap-1.5 pl-2 pr-1 py-0.5 rounded-lg bg-white border border-[#FCD34D] shrink-0"
                >
                  <button
                    type="button"
                    onClick={() => setRightTab('oven')}
                    className="inline-flex items-center gap-1 text-[#1C1917] cursor-pointer"
                  >
                    <span className="font-semibold tabular-nums">#{o.order_number}</span>
                    {o.customer_name && <span className="text-[#57534E] max-w-[70px] truncate">{o.customer_name}</span>}
                    <span className="text-[#78716C] tabular-nums">{totalU}u</span>
                    <span className={`tabular-nums font-medium ${mins >= 15 ? 'text-[#B91C1C]' : 'text-[#92400E]'}`}>{mins}m</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeliverOven?.(o.id)}
                    title="Marcar como Listo"
                    className="w-5 h-5 rounded-md bg-[#292524] hover:bg-[#15803D] text-white inline-flex items-center justify-center cursor-pointer transition"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* BLOCK 2: CALM UI CARDS (Compact 5-col fixed-height or Comfortable 4-col) */}
        {showCards && (
          <div className={isCompact ? 'space-y-2' : 'space-y-3'}>
            {/* Minimal filter pills */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {cardFilterOptions.map((f) => {
                const active = cardFilter === f;
                const label = f === 'Seleccionados' ? `Seleccionados (${varieties})` : f;
                return (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setCardFilter(f)}
                    className={`px-2.5 py-1 rounded-full text-xs whitespace-nowrap transition cursor-pointer ${
                      active
                        ? 'bg-[#292524] text-white font-medium'
                        : 'bg-white/70 text-[#57534E] border border-[#E8E2D9] hover:bg-white hover:text-[#1C1917]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {groupedCategories.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#78716C]">Sin productos</div>
            ) : (
              groupedCategories.map(({ cat, items }) => (
                <div key={cat.id} className={isCompact ? 'space-y-1' : 'space-y-1.5'}>
                  {/* Borderless category label */}
                  <div className={`flex items-center gap-1.5 px-0.5 ${isCompact ? 'pt-0' : 'pt-0.5'}`}>
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: cat.color_hex }} />
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#57534E]">
                      {cat.name}
                    </span>
                  </div>

                  <div className={
                    isCompact
                      ? 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-1.5'
                      : 'grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2'
                  }>
                    {items.map((p) => {
                      const qty = cart[p.id] || 0;
                      const isKg = decimalEnabled && p.unitType === 'kg';
                      const stepVal = isKg ? 0.5 : 1;
                      const isZero = p.trackStock && p.stock <= 0;
                      const isOut = isZero && !allowNeg;
                      const isLow = p.trackStock && !isZero && p.stock <= p.lowStockThreshold;
                      const isEditing = editingQtyId === p.id;
                      const stockLabel = p.stock < 0
                        ? `Stock ${fmtQty(p.stock)}`
                        : isZero
                          ? (allowNeg ? 'Stock 0' : 'Sin stock')
                          : `${fmtQty(p.stock)}${isKg ? ' kg' : ' u.'}`;

                      return (
                        <div
                          key={p.id}
                          onClick={() => {
                            if (isOut || cardMode !== 'click' || isEditing) return;
                            requestOrApplyQty({ id: p.id, qty: stepVal, forceDelta: true, source: 'cards' });
                          }}
                          onContextMenu={(e) => {
                            if (cardMode !== 'click' || qty <= 0) return;
                            e.preventDefault();
                            applyQtyChange(p.id, -stepVal, { forceDelta: true, source: 'cards' });
                          }}
                          className={`relative rounded-xl bg-white overflow-hidden flex flex-col justify-between transition select-none ${
                            isCompact ? 'pl-2.5 pr-2 py-1.5 gap-1' : 'pl-3 pr-2.5 py-2.5 gap-2'
                          } ${
                            isOut
                              ? 'opacity-50 border border-[#EAE5DD] cursor-not-allowed'
                              : qty > 0
                                ? 'bg-[#FFF7F2] border-[1.5px] border-[#D95D39] shadow-xs cursor-pointer'
                                : 'border border-[#EAE5DD] hover:border-[#C9C1B6] hover:shadow-xs cursor-pointer'
                          }`}
                          style={{
                            borderLeftWidth: '4px',
                            borderLeftColor: isOut ? '#D6CFC5' : p.categoryColor
                          }}
                        >
                          {isCompact ? (
                            /* COMPACT FIXED-HEIGHT LAYOUT (no jump when qty > 0!) */
                            <>
                              <div className="flex items-center justify-between gap-1 min-w-0">
                                <div className="font-medium text-[13px] text-[#1C1917] leading-tight truncate">
                                  {p.name}
                                  {decimalEnabled && p.unitType === 'kg' && <span className="ml-1 text-[10px] font-semibold text-[#0369A1]">kg</span>}
                                  {p.isBestSeller && <span className="text-[#D97706] text-[10px] ml-1">★</span>}
                                </div>
                                {qty > 0 && cardMode === 'input' && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#D95D39] text-white text-[11px] font-semibold tabular-nums shrink-0 leading-none">
                                    {qty}
                                  </span>
                                )}
                                {qty === 0 && cardMode === 'click' && (
                                  <span className="text-[11px] font-mono text-[#C7BFB4] shrink-0">{p.code}</span>
                                )}
                              </div>

                              <div className="flex items-center justify-between gap-1 min-h-[22px]">
                                <div className="flex items-center gap-1 text-[11px] tabular-nums min-w-0 truncate">
                                  <span className="text-[#57534E]">{fmtMoney(p.price)}</span>
                                  {p.trackStock && (
                                    <span className={
                                      isZero
                                        ? 'text-[#B91C1C] font-medium'
                                        : isLow
                                          ? 'text-[#B45309] font-medium'
                                          : 'text-[#78716C]'
                                    }>
                                      · {stockLabel}
                                    </span>
                                  )}
                                </div>

                                {cardMode === 'click' && qty > 0 && (
                                  <div
                                    className="inline-flex items-center rounded-md bg-white border border-[#F3D7CA] shrink-0"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => applyQtyChange(p.id, -stepVal, { forceDelta: true, source: 'cards' })}
                                      className="w-5 h-[20px] rounded-l-md hover:bg-[#FAF8F5] text-[#44403C] font-medium text-xs leading-none cursor-pointer"
                                    >
                                      −
                                    </button>
                                    {isEditing ? (
                                      <input
                                        type="number"
                                        min="0"
                                        step={isKg ? '0.05' : '1'}
                                        inputMode={isKg ? 'decimal' : 'numeric'}
                                        autoFocus
                                        value={editingQtyVal}
                                        onChange={(e) => setEditingQtyVal(e.target.value)}
                                        onBlur={() => commitInlineQty(p.id)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            commitInlineQty(p.id);
                                          } else if (e.key === 'Escape') {
                                            setEditingQtyId(null);
                                          }
                                        }}
                                        className="w-8 h-[20px] text-center text-[11px] font-semibold tabular-nums border-x border-[#D95D39] focus:outline-none"
                                      />
                                    ) : (
                                      <button
                                        type="button"
                                        title="Click para editar cantidad"
                                        onClick={() => {
                                          setEditingQtyId(p.id);
                                          setEditingQtyVal(String(qty));
                                        }}
                                        className="min-w-[20px] px-1 h-[20px] text-[11px] font-semibold text-[#B84323] tabular-nums cursor-text"
                                      >
                                        {qty}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => requestOrApplyQty({ id: p.id, qty: stepVal, forceDelta: true, source: 'cards' })}
                                      className="w-5 h-[20px] rounded-r-md hover:bg-[#FAF8F5] text-[#44403C] font-medium text-xs leading-none cursor-pointer"
                                    >
                                      +
                                    </button>
                                  </div>
                                )}
                              </div>
                            </>
                          ) : (
                            /* COMFORTABLE LAYOUT (previous 4-col design) */
                            <>
                              <div className="flex items-start justify-between gap-1.5">
                                <div className="min-w-0">
                                  <div className="font-medium text-sm text-[#1C1917] leading-snug truncate">
                                    {p.name}
                                    {decimalEnabled && p.unitType === 'kg' && <span className="ml-1 text-xs font-semibold text-[#0369A1]">kg</span>}
                                    {p.isBestSeller && <span className="text-[#D97706] text-xs ml-1">★</span>}
                                  </div>
                                  <div className="flex items-center gap-1 mt-0.5 text-xs tabular-nums">
                                    <span className="text-[#57534E]">{fmtMoney(p.price)}</span>
                                    {p.trackStock && (
                                      <span className={
                                        isZero
                                          ? 'text-[#B91C1C] font-medium'
                                          : isLow
                                            ? 'text-[#B45309] font-medium'
                                            : 'text-[#78716C]'
                                      }>
                                        · {stockLabel}
                                      </span>
                                    )}
                                  </div>
                                </div>

                                {qty > 0 && cardMode === 'input' && (
                                  <span className="px-1.5 py-0.5 rounded-md bg-[#D95D39] text-white text-xs font-semibold tabular-nums shrink-0">
                                    {qty}
                                  </span>
                                )}
                                {qty === 0 && cardMode === 'click' && (
                                  <span className="text-xs font-mono text-[#C7BFB4] shrink-0">{p.code}</span>
                                )}
                              </div>

                              {cardMode === 'click' && qty > 0 && (
                                <div
                                  className="flex items-center justify-between gap-1 rounded-lg bg-white border border-[#F3D7CA] p-0.5"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    onClick={() => applyQtyChange(p.id, -stepVal, { forceDelta: true, source: 'cards' })}
                                    className="w-7 h-6 rounded-md hover:bg-[#FAF8F5] text-[#44403C] font-medium text-sm leading-none cursor-pointer"
                                  >
                                    −
                                  </button>
                                  {isEditing ? (
                                    <input
                                      type="number"
                                      min="0"
                                      step={isKg ? '0.05' : '1'}
                                      inputMode={isKg ? 'decimal' : 'numeric'}
                                      autoFocus
                                      value={editingQtyVal}
                                      onChange={(e) => setEditingQtyVal(e.target.value)}
                                      onBlur={() => commitInlineQty(p.id)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          commitInlineQty(p.id);
                                        } else if (e.key === 'Escape') {
                                          setEditingQtyId(null);
                                        }
                                      }}
                                      className="w-12 h-6 text-center text-xs font-semibold tabular-nums rounded border border-[#D95D39] focus:outline-none"
                                    />
                                  ) : (
                                    <button
                                      type="button"
                                      title="Click para escribir cantidad"
                                      onClick={() => {
                                        setEditingQtyId(p.id);
                                        setEditingQtyVal(String(qty));
                                      }}
                                      className="flex-1 h-6 text-xs font-semibold text-[#B84323] tabular-nums cursor-text"
                                    >
                                      {qty}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => requestOrApplyQty({ id: p.id, qty: stepVal, forceDelta: true, source: 'cards' })}
                                    className="w-7 h-6 rounded-md hover:bg-[#FAF8F5] text-[#44403C] font-medium text-sm leading-none cursor-pointer"
                                  >
                                    +
                                  </button>
                                </div>
                              )}
                            </>
                          )}

                          {/* Card Mode B: Direct Input (optional from Config) */}
                          {cardMode === 'input' && (
                            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                              <input
                                ref={(el) => { cardInputRefs.current[p.id] = el; }}
                                type="number"
                                min={decimalEnabled && p.unitType === 'kg' ? '0.05' : '1'}
                                step={decimalEnabled && p.unitType === 'kg' ? '0.05' : '1'}
                                inputMode={decimalEnabled && p.unitType === 'kg' ? 'decimal' : 'numeric'}
                                disabled={isOut}
                                placeholder={isOut ? '—' : decimalEnabled && p.unitType === 'kg' ? 'Kg' : 'Cant.'}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    submitCardInput(p.id);
                                  }
                                }}
                                className={`w-full px-2 text-xs font-medium tabular-nums rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] focus:bg-white focus:outline-none focus:border-[#D95D39] ${
                                  isCompact ? 'h-6' : 'h-7'
                                }`}
                              />
                              <button
                                type="button"
                                disabled={isOut}
                                onClick={() => submitCardInput(p.id)}
                                className={`px-2 rounded-lg bg-[#292524] hover:bg-[#1C1917] text-white text-xs font-medium shrink-0 cursor-pointer disabled:opacity-35 ${
                                  isCompact ? 'h-6' : 'h-7'
                                }`}
                              >
                                ↵
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* BLOCK 3: Compact Guide (no focus hijack!) */}
        {showInlineGuide && (
          <div className="pt-2 border-t border-[#E8E2D9] flex flex-wrap gap-1 min-w-0 max-w-full">
            {products.map((p) => {
              const qty = cart[p.id] || 0;
              const isOut = p.trackStock && !allowNeg && p.stock <= 0;
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={isOut}
                  onClick={() => requestOrApplyQty({ id: p.id, qty: 1, forceDelta: true, source: 'cards' })}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-xs shrink-0 transition ${
                    isOut
                      ? 'opacity-40 bg-transparent border-[#E8E2D9] cursor-not-allowed'
                      : qty > 0
                        ? 'bg-[#FFF3EC] border-[#D95D39] font-medium cursor-pointer'
                        : 'bg-white border-[#EAE5DD] hover:border-[#C9C1B6] cursor-pointer'
                  }`}
                >
                  <span className="font-mono font-semibold" style={{ color: p.categoryColor }}>{p.code}</span>
                  <span className="text-[#44403C] max-w-[92px] truncate">{p.name}</span>
                  {qty > 0 && <span className="text-[#B84323] font-semibold tabular-nums">{qty}</span>}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* RIGHT COLUMN: Fixed-height ticket so Cobrar never clips */}
      <aside className="bg-white border border-[#E4DDD3] rounded-2xl shadow-sm overflow-hidden flex flex-col min-[740px]:sticky min-[740px]:top-[66px] min-[740px]:h-[calc(100vh-80px)]">
        {/* Header */}
        <div className="bg-[#292524] text-white px-3.5 py-2.5 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="font-semibold text-sm truncate">
              {showingOvenInAside ? 'En horno' : 'Pedido'}
            </h2>
            {!showingOvenInAside && units > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-[#D95D39] text-white text-xs font-semibold tabular-nums">
                {units} u.
              </span>
            )}
            {showingOvenInAside && (
              <span className="px-2 py-0.5 rounded-full bg-[#F59E0B] text-[#1C1917] text-xs font-semibold tabular-nums">
                {ovenOrders.length}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {ovenEnabled && ovenOrders.length > 0 && (
              <button
                type="button"
                onClick={() => setRightTab(showingOvenInAside ? 'cart' : 'oven')}
                title={showingOvenInAside ? 'Ver pedido actual' : 'Ver pedidos en horno'}
                className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md cursor-pointer transition tabular-nums ${
                  showingOvenInAside
                    ? 'bg-white/15 text-white font-medium'
                    : 'bg-[#F59E0B]/20 text-[#FCD34D] hover:bg-[#F59E0B]/30 font-medium'
                }`}
              >
                {showingOvenInAside ? 'Pedido' : <><Flame className="w-3 h-3" /> {ovenOrders.length}</>}
              </button>
            )}
            {!showingOvenInAside && units > 0 && (
              <button
                type="button"
                onClick={handleClearCartWithUndo}
                className="flex items-center gap-1 text-xs px-2 py-1 rounded-md text-white/80 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" /> Vaciar
              </button>
            )}
          </div>
        </div>

        {/* Scrollable items OR En Horno queue */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-[120px]">
          {showingOvenInAside ? (
            ovenOrders.map((o) => {
              const mins = minutesSince(o.created_at);
              const totalU = (o.items || []).reduce((a, i) => a + i.qty, 0);
              return (
                <div
                  key={o.id}
                  className="p-2.5 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-[#1C1917] flex items-center gap-1.5 min-w-0">
                      <span className="tabular-nums">#{o.order_number}</span>
                      <span className="font-normal text-[#78716C]">{o.cooking}</span>
                      {o.customer_name && <span className="text-[#44403C] truncate">· {o.customer_name}</span>}
                    </div>
                    <span className={`tabular-nums font-medium shrink-0 ${mins >= 15 ? 'text-[#B91C1C]' : 'text-[#92400E]'}`}>
                      {mins}m
                    </span>
                  </div>
                  <div className="text-[#44403C] space-y-0.5">
                    {(o.items || []).map((i, idx) => (
                      <div key={idx} className="tabular-nums">
                        <strong>{i.qty}×</strong> {i.product_name}
                      </div>
                    ))}
                  </div>
                  {o.note && (
                    <div className="px-2 py-1 rounded-md bg-[#292524] text-white font-medium text-[11px]">
                      {o.note}
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[#78716C] tabular-nums">{totalU} u.</span>
                    <button
                      type="button"
                      onClick={() => onDeliverOven?.(o.id)}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[#292524] hover:bg-[#15803D] text-white font-semibold cursor-pointer transition"
                    >
                      <Check className="w-3.5 h-3.5" /> Listo
                    </button>
                  </div>
                </div>
              );
            })
          ) : cartItems.length === 0 ? (
            <div className="h-full min-h-[110px] flex items-center justify-center text-xs text-[#A8A29E]">
              Pedido vacío
            </div>
          ) : (
            cartItems.map(({ product: p, qty, subtotal: sub }) => (
              <div
                key={p.id}
                className={`flex items-center justify-between gap-2 text-xs px-2.5 py-2 rounded-lg bg-[#FAF8F5] border border-[#EFEAE2] ${
                  lastChangedId === p.id ? 'flash-item' : ''
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-1.5 h-5 rounded-full shrink-0" style={{ backgroundColor: p.categoryColor }} />
                  <div className="min-w-0">
                    <div className="font-medium text-[#1C1917] truncate">{p.name}</div>
                    <div className="text-[#78716C] tabular-nums">{fmtMoney(sub)}</div>
                  </div>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => applyQtyChange(p.id, decimalEnabled && p.unitType === 'kg' ? -0.5 : -1, { forceDelta: true, source: 'cards' })}
                    className="w-6 h-6 rounded border border-[#E4DDD3] bg-white hover:border-[#D95D39] text-xs leading-none cursor-pointer"
                  >
                    −
                  </button>
                  <span className="min-w-6 px-1 text-center font-semibold tabular-nums">
                    {fmtQty(qty, p.unitType, { withUnit: decimalEnabled && p.unitType === 'kg' })}
                  </span>
                  <button
                    type="button"
                    onClick={() => requestOrApplyQty({ id: p.id, qty: decimalEnabled && p.unitType === 'kg' ? 0.5 : 1, forceDelta: true, source: 'cards' })}
                    className="w-6 h-6 rounded border border-[#E4DDD3] bg-white hover:border-[#D95D39] text-xs leading-none cursor-pointer"
                  >
                    +
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Pinned checkout footer (or compact return bar when viewing oven with items in cart) */}
        {showingOvenInAside ? (
          units > 0 ? (
            <div className="p-3 border-t border-[#EFEAE2] bg-white shrink-0">
              <button
                type="button"
                onClick={() => setRightTab('cart')}
                className="w-full py-2.5 px-3 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold text-xs flex items-center justify-between gap-2 cursor-pointer"
              >
                <span>Volver al pedido ({units} u.)</span>
                <span className="tabular-nums">{fmtMoney(total)}</span>
              </button>
            </div>
          ) : null
        ) : (
        <div className="p-3 border-t border-[#EFEAE2] bg-white space-y-2 shrink-0">
          {/* Cooking (optional from Config > Mostrador) */}
          {showCooking && (
            <div className="grid grid-cols-2 gap-1 bg-[#F5F2EC] rounded-lg p-0.5 text-xs">
              {['Horneadas', 'Crudas'].map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCooking(c)}
                  className={`py-1 rounded-md transition cursor-pointer ${
                    cooking === c ? 'bg-white text-[#1C1917] font-semibold shadow-xs' : 'text-[#78716C] hover:text-[#1C1917]'
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>
          )}

          {/* Unified collapsible + Más opciones (Cliente, Nota, Descuento y Salida sin venta) */}
          {!showCartOptions ? (
            <button
              type="button"
              onClick={() => setShowCartOptions(true)}
              title={canApplyDiscounts ? 'Cliente, nota, descuento o salida sin venta' : 'Cliente o nota para el horno'}
              className={`w-full py-1 px-2 rounded-lg border border-dashed text-xs flex items-center justify-center gap-1 cursor-pointer truncate ${
                hasMeta || manualDiscountAmount > 0
                  ? 'border-[#15803D] bg-[#F0FDF4] text-[#15803D] font-medium'
                  : 'border-[#D6CFC5] text-[#78716C] hover:text-[#1C1917] hover:border-[#A8A29E]'
              }`}
            >
              <Plus className="w-3 h-3 shrink-0" />
              <span className="truncate">
                {hasMeta || manualDiscountAmount > 0
                  ? [
                      customerName.trim(),
                      note.trim(),
                      manualDiscountAmount > 0 ? `Desc. −${fmtMoney(manualDiscountAmount)}` : ''
                    ].filter(Boolean).join(' · ')
                  : 'Más opciones'}
              </span>
            </button>
          ) : (
            <div className="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#E4DDD3] space-y-2.5 text-xs">
              <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                <span className="font-medium text-[#44403C]">Opciones del pedido</span>
                <button type="button" onClick={() => setShowCartOptions(false)} className="hover:text-[#1C1917] cursor-pointer">
                  Ocultar
                </button>
              </div>

              <div className="space-y-1.5">
                <input
                  type="text"
                  list={customersEnabled ? 'stocksys-customers-list' : undefined}
                  value={customerName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomerName(val);
                    if (customersEnabled) {
                      const match = customers.find((c) => c.name.toLowerCase() === val.trim().toLowerCase());
                      setSelectedCustomerId(match ? match.id : null);
                    }
                  }}
                  placeholder="Cliente (opcional)"
                  className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-[#E4DDD3] bg-white focus:outline-none focus:border-[#D95D39]"
                />
                {customersEnabled && customers.length > 0 && (
                  <datalist id="stocksys-customers-list">
                    {customers.map((c) => <option key={c.id} value={c.name} />)}
                  </datalist>
                )}
                {customersEnabled && selectedCustomerId && (() => {
                  const cust = customers.find((c) => c.id === selectedCustomerId);
                  if (!cust) return null;
                  return (
                    <div className="flex items-center justify-between gap-1 text-[11px] px-1">
                      <span className="text-[#78716C]">{cust.stampsCount} sellos</span>
                      <button
                        type="button"
                        onClick={() => loadCustomerLastOrder(cust)}
                        className="text-[#D95D39] font-semibold hover:underline cursor-pointer"
                      >
                        Lo de siempre
                      </button>
                    </div>
                  );
                })()}
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Nota horno (ej: picantes aparte)"
                  className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-[#E4DDD3] bg-white focus:outline-none focus:border-[#D95D39]"
                />
                {quickNotesEnabled && quickNoteChips.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {quickNoteChips.map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => {
                          setNote((prev) => {
                            const trimmed = prev.trim();
                            if (!trimmed) return chip;
                            if (trimmed.includes(chip)) return trimmed;
                            return `${trimmed} · ${chip}`;
                          });
                        }}
                        className="px-2 py-0.5 rounded-full border border-[#E4DDD3] bg-white hover:border-[#D95D39] text-[10px] text-[#57534E] cursor-pointer"
                      >
                        + {chip}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {canApplyDiscounts && (
                <div className="space-y-1.5 pt-2 border-t border-[#EFEAE2]">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#44403C] inline-flex items-center gap-1">
                      <Percent className="w-3 h-3" /> Descuento manual / Cupón
                    </span>
                    {manualDiscountValue !== '' && (
                      <button
                        type="button"
                        onClick={() => {
                          setManualDiscountValue('');
                          setManualDiscountReason('');
                        }}
                        className="text-[11px] text-[#B91C1C] hover:underline cursor-pointer"
                      >
                        Quitar
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {[10, 15, 20].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => {
                          setManualDiscountType('percent');
                          setManualDiscountValue(String(pct));
                        }}
                        className={`px-2 py-1 rounded-md border font-medium tabular-nums cursor-pointer ${
                          manualDiscountType === 'percent' && Number(manualDiscountValue) === pct
                            ? 'bg-[#292524] text-white border-[#292524]'
                            : 'bg-white border-[#E4DDD3] text-[#44403C] hover:border-[#292524]'
                        }`}
                      >
                        {pct}%
                      </button>
                    ))}
                    <div className="inline-flex bg-white border border-[#E4DDD3] rounded-md p-0.5 ml-auto">
                      <button
                        type="button"
                        onClick={() => setManualDiscountType('percent')}
                        className={`px-1.5 py-0.5 rounded font-semibold cursor-pointer ${manualDiscountType === 'percent' ? 'bg-[#292524] text-white' : 'text-[#57534E]'}`}
                      >
                        %
                      </button>
                      <button
                        type="button"
                        onClick={() => setManualDiscountType('fixed')}
                        className={`px-1.5 py-0.5 rounded font-semibold cursor-pointer ${manualDiscountType === 'fixed' ? 'bg-[#292524] text-white' : 'text-[#57534E]'}`}
                      >
                        $
                      </button>
                    </div>
                    <input
                      type="number"
                      min="0"
                      max={manualDiscountType === 'percent' ? 100 : undefined}
                      placeholder={manualDiscountType === 'percent' ? '%' : '$'}
                      value={manualDiscountValue}
                      onChange={(e) => setManualDiscountValue(e.target.value)}
                      className="w-16 text-right px-1.5 py-1 rounded-md border border-[#D6CFC5] bg-white font-semibold tabular-nums focus:outline-none focus:border-[#D95D39]"
                    />
                  </div>
                  <input
                    type="text"
                    maxLength={80}
                    placeholder="Motivo (ej: Cupón IG, 1 de yapa)"
                    value={manualDiscountReason}
                    onChange={(e) => setManualDiscountReason(e.target.value)}
                    className="w-full px-2 py-1 rounded-md border border-[#E4DDD3] bg-white focus:outline-none focus:border-[#D95D39]"
                  />
                </div>
              )}

              {canApplyDiscounts && units > 0 && (
                <button
                  type="button"
                  onClick={() => setOutflowOpen(true)}
                  className="w-full py-1.5 px-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-xs font-medium text-[#B91C1C] inline-flex items-center justify-center gap-1 cursor-pointer"
                >
                  Salida sin venta ($0)
                </button>
              )}
            </div>
          )}

          {/* Optional Sales Channels selector (HIDDEN when OFF or < 2 active channels) */}
          {channelsEnabled && salesChannels.length >= 2 && (
            <div className="flex flex-wrap gap-1 text-[11px]">
              {salesChannels.map((ch) => {
                const isSel = activeChannel?.id === ch.id;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setSelectedChannelId(ch.id)}
                    className={`flex-1 min-w-[70px] py-1 px-1.5 rounded-lg border transition cursor-pointer truncate ${
                      isSel
                        ? 'bg-[#292524] text-white border-[#292524] font-semibold'
                        : 'bg-[#FAF8F5] text-[#57534E] border-[#E8E2D9] hover:border-[#C9C1B6]'
                    }`}
                  >
                    {ch.name}
                    {ch.adjustmentPercent !== 0 && ` (${ch.adjustmentPercent > 0 ? '+' : ''}${ch.adjustmentPercent}%)`}
                  </button>
                );
              })}
            </div>
          )}

          {/* Promo / Manual discount / Channel adjustment lines only if applicable */}
          {(promoDiscount > 0 || manualDiscountAmount > 0 || channelAdj !== 0) && (
            <div className="space-y-0.5 text-xs px-0.5 tabular-nums">
              {promoDiscount > 0 && (
                <div className="flex justify-between gap-2 text-[#15803D]">
                  <span className="truncate font-medium">{promoLabel || 'Promo'}</span>
                  <span className="font-semibold shrink-0">−{fmtMoney(promoDiscount)}</span>
                </div>
              )}
              {manualDiscountAmount > 0 && (
                <div className="flex justify-between gap-2 text-[#15803D]">
                  <span className="truncate">
                    Descuento{manualDiscountReason.trim() ? ` (${manualDiscountReason.trim()})` : ''}
                  </span>
                  <span className="font-semibold shrink-0">−{fmtMoney(manualDiscountAmount)}</span>
                </div>
              )}
              {channelAdj !== 0 && (
                <div className={`flex justify-between ${channelAdj > 0 ? 'text-[#B45309]' : 'text-[#15803D]'}`}>
                  <span>{activeChannel?.name} ({activeChannel?.adjustmentPercent > 0 ? '+' : ''}{activeChannel?.adjustmentPercent}%)</span>
                  <span className="font-medium">{channelAdj > 0 ? `+${fmtMoney(channelAdj)}` : `−${fmtMoney(Math.abs(channelAdj))}`}</span>
                </div>
              )}
            </div>
          )}

          {/* Payment selector (filtered by Config > Mostrador > Medios de pago visibles) */}
          <div className={`grid gap-1 text-xs ${
            visiblePayments.length === 1
              ? 'grid-cols-1'
              : visiblePayments.length === 3
                ? 'grid-cols-3'
                : 'grid-cols-2'
          }`}>
            {visiblePayments.map((pm) => (
              <button
                key={pm}
                type="button"
                onClick={() => setPaymentMethod(pm)}
                className={`py-1.5 px-2 rounded-lg border transition cursor-pointer ${
                  paymentMethod === pm
                    ? 'bg-[#292524] text-white border-[#292524] font-medium'
                    : 'bg-[#FAF8F5] text-[#57534E] border-[#E8E2D9] hover:border-[#C9C1B6]'
                }`}
              >
                {pm === 'Transferencia / QR' ? 'Transf. / QR' : pm}
              </button>
            ))}
          </div>

          {/* Dynamic Cash Calculator — ONLY when total > 0 */}
          {paymentMethod === 'Efectivo' && total > 0 && (
            <div className="space-y-1.5 p-2 rounded-lg bg-[#FAF8F5] border border-[#EFEAE2]">
              <div className="grid grid-cols-4 gap-1 text-xs">
                {dynamicBills.map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setCashPaid(String(v))}
                    className="py-1 rounded border border-[#E4DDD3] bg-white hover:border-[#D95D39] font-medium tabular-nums cursor-pointer"
                  >
                    ${v / 1000}k
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setCashPaid(String(total))}
                  className="py-1 rounded border border-[#E4DDD3] bg-white hover:border-[#D95D39] font-medium cursor-pointer"
                >
                  Exacto
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 text-xs">
                <input
                  type="number"
                  min="0"
                  step="100"
                  value={cashPaid}
                  onChange={(e) => setCashPaid(e.target.value)}
                  placeholder={`Paga ${fmtMoney(total)}`}
                  className="w-28 px-2 py-1 rounded border border-[#E4DDD3] bg-white font-medium tabular-nums focus:outline-none focus:border-[#D95D39]"
                />
                <span className={`font-semibold tabular-nums ${
                  !cashPaid ? 'text-[#A8A29E]' : change < 0 ? 'text-[#B91C1C]' : 'text-[#15803D]'
                }`}>
                  {!cashPaid ? 'Vuelto $0' : change < 0 ? `Faltan ${fmtMoney(Math.abs(change))}` : `Vuelto ${fmtMoney(change)}`}
                </span>
              </div>
            </div>
          )}

          {/* Mixed Payment */}
          {paymentMethod === 'Mixto' && total > 0 && (
            <div className="space-y-1 p-2 rounded-lg bg-[#FAF8F5] border border-[#EFEAE2] text-xs">
              {['Efectivo', 'Transferencia / QR', 'Tarjeta'].map((m) => (
                <div key={m} className="flex items-center justify-between gap-2">
                  <span className="text-[#57534E]">{m === 'Transferencia / QR' ? 'Transf./QR' : m}</span>
                  <input
                    type="number"
                    min="0"
                    value={mixedPay[m]}
                    onChange={(e) => setMixedPay((prev) => ({ ...prev, [m]: e.target.value }))}
                    placeholder="0"
                    className="w-24 text-right px-2 py-0.5 rounded border border-[#E4DDD3] bg-white font-medium tabular-nums focus:outline-none focus:border-[#D95D39]"
                  />
                </div>
              ))}
              <div className={`flex justify-between pt-1 border-t border-[#E4DDD3] font-medium tabular-nums ${mixedInvalid ? 'text-[#B91C1C]' : 'text-[#15803D]'}`}>
                <span>Suma</span>
                <span>{fmtMoney(mixedSum)} / {fmtMoney(total)}</span>
              </div>
            </div>
          )}

          {/* Optional multi-account selector (ONLY when module ON, >=2 accounts, and Transferencia/Mixto > 0) */}
          {multiAccountsEnabled && paymentAccounts.length >= 2 && (
            paymentMethod === 'Transferencia / QR' ||
            (paymentMethod === 'Mixto' && Number(mixedPay['Transferencia / QR']) > 0)
          ) && (
            <div className="flex flex-wrap gap-1 text-[11px]">
              {paymentAccounts.map((acc) => {
                const isSel = resolvedAccountId === acc.id;
                const progress = acc.monthlyLimit > 0
                  ? `${fmtShortMoney(acc.monthTotal)} / ${fmtShortMoney(acc.monthlyLimit)}`
                  : fmtShortMoney(acc.monthTotal);
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => setSelectedAccountId(acc.id)}
                    className={`flex-1 min-w-[115px] text-left px-2 py-1 rounded-lg border transition cursor-pointer ${
                      isSel
                        ? 'bg-[#FFF3EC] border-[#D95D39] text-[#1C1917]'
                        : acc.limitReached
                          ? 'bg-[#F5F2EC] border-[#E8E2D9] text-[#A8A29E]'
                          : 'bg-[#FAF8F5] border-[#E8E2D9] text-[#44403C] hover:border-[#C9C1B6]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold truncate">{acc.name}</span>
                      {acc.limitReached && <span className="text-[10px] px-1 rounded bg-[#FEF3C7] text-[#92400E] shrink-0">Tope</span>}
                    </div>
                    <div className="tabular-nums text-[10px] opacity-80">{progress}</div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Optional Save as Scheduled Order */}
          {units > 0 && scheduledEnabled && (
            <button
              type="button"
              onClick={() => {
                setSchForm((f) => ({ ...f, pickupDate: todayISO() }));
                setScheduledModalOpen(true);
              }}
              className="w-full py-1.5 px-2 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:border-[#292524] text-xs font-medium text-[#44403C] inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5 shrink-0" /> Encargo
            </button>
          )}

          {/* Unified CTA with total */}
          <button
            type="button"
            onClick={handleConfirmOrder}
            disabled={units === 0 || submitting || hasCashShortfall || mixedInvalid}
            className="w-full py-2.5 px-3 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold text-sm flex items-center justify-between gap-2 cursor-pointer transition shadow-xs"
          >
            <span>{submitting ? 'Guardando...' : units > 0 ? `Cobrar ${fmtMoney(total)}` : 'Cobrar'}</span>
            <kbd className="px-1.5 py-0.5 rounded bg-white/20 text-xs font-mono font-normal">F12</kbd>
          </button>
        </div>
        )}
      </aside>

      {/* High quantity confirmation modal */}
      <HighQtyConfirmModal
        pending={pendingHighQty}
        product={pendingHighQty ? productMap[pendingHighQty.id] : null}
        threshold={posCfg.confirmHighQtyThreshold || 12}
        allowNegativeStock={allowNeg}
        onCancel={() => {
          setPendingHighQty(null);
          if (posCfg.showKeyboardBlock !== false) {
            setTimeout(() => {
              cmdInputRef.current?.focus();
              cmdInputRef.current?.select();
            }, 20);
          }
        }}
        onConfirm={() => {
          const req = pendingHighQty;
          setPendingHighQty(null);
          if (req) applyQtyChange(req.id, req.qty, { ...req, refocusCmd: req.source === 'keyboard' });
        }}
        onApplyFix={(fixedQty) => {
          const req = pendingHighQty;
          setPendingHighQty(null);
          if (req) applyQtyChange(req.id, fixedQty, { ...req, refocusCmd: req.source === 'keyboard' });
        }}
      />

      {/* Scheduled Order Modal */}
      <Modal open={scheduledModalOpen} onClose={() => setScheduledModalOpen(false)} title="Guardar como encargo" subtitle={`${units} ítems · ${fmtMoney(total)}`} maxWidth="max-w-sm">
        <form onSubmit={handleSaveScheduled} className="space-y-2.5 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[#57534E] font-medium block mb-1">Fecha retiro</label>
              <input type="date" required value={schForm.pickupDate} onChange={(e) => setSchForm((f) => ({ ...f, pickupDate: e.target.value }))} className="w-full px-2 py-1.5 rounded-lg border border-[#D6CFC5]" />
            </div>
            <div>
              <label className="text-[#57534E] font-medium block mb-1">Hora retiro</label>
              <input type="time" required value={schForm.pickupTime} onChange={(e) => setSchForm((f) => ({ ...f, pickupTime: e.target.value }))} className="w-full px-2 py-1.5 rounded-lg border border-[#D6CFC5]" />
            </div>
          </div>
          <input type="text" placeholder="Nombre cliente" value={customerName} onChange={(e) => setCustomerName(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5]" />
          <input type="text" placeholder="Teléfono (opc.)" value={schForm.phone} onChange={(e) => setSchForm((f) => ({ ...f, phone: e.target.value }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5]" />
          <select value={schForm.paymentStatus} onChange={(e) => setSchForm((f) => ({ ...f, paymentStatus: e.target.value }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] bg-[#FAF8F5]">
            <option value="pending">Paga al retirar</option>
            <option value="paid">Ya pagado</option>
          </select>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setScheduledModalOpen(false)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] cursor-pointer">Cancelar</button>
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Guardar encargo</button>
          </div>
        </form>
      </Modal>

      {/* Salida sin venta ($0) Modal */}
      {canApplyDiscounts && (
        <StockOutflowModal
          open={outflowOpen}
          onClose={() => setOutflowOpen(false)}
          mode="pos"
          products={products}
          initialItems={cartItems.map((i) => ({ productId: i.product.id, qty: i.qty }))}
          cooking={showCooking ? cooking : 'Horneadas'}
          customerName={customerName}
          onSuccess={async (res, opts) => {
            clearCart();
            await loadPosData();
            const warnings = res.printResult?.warnings || [];
            const isPreview = !settings.printer?.mode || settings.printer.mode === 'preview';
            if ((opts?.printTicket || opts?.printKitchen) && (isPreview || warnings.length > 0)) {
              setReceiptData({
                order: res.ticketOrder,
                warnings,
                title: 'Salida sin venta ($0)',
                initialTab: !opts?.printTicket && opts?.printKitchen ? 'kitchen' : 'customer'
              });
            }
          }}
        />
      )}

      {/* AI WhatsApp Order Modal (only when AI is enabled) */}
      {aiEnabled && (
        <WhatsappOrderAiModal
          open={waAiOpen}
          onClose={() => setWaAiOpen(false)}
          mode="pos"
          products={products}
          scheduledEnabled={scheduledEnabled}
          onApplyToCart={({ items, customerName: cName, note: cNote, cooking: cCook, pickupTime: cTime }) => {
            const next = {};
            for (const it of items) {
              next[it.productId] = roundQty((next[it.productId] || 0) + Number(it.qty));
            }
            setCart(next);
            const cleanNote = String(cNote || '').trim();
            const cleanTime = String(cTime || '').trim();
            const combinedNote = cleanTime && !cleanNote.includes(cleanTime)
              ? [cleanNote, `Retira ${cleanTime}`].filter(Boolean).join(' · ')
              : cleanNote;
            if (cName) {
              setCustomerName(cName);
              setShowMeta(true);
            }
            if (combinedNote) {
              setNote(combinedNote);
              setShowMeta(true);
            }
            if (cCook === 'Crudas' || cCook === 'Horneadas') setCooking(cCook);
            setRightTab('cart');
            showToast('Pedido de WhatsApp cargado al carrito', { type: 'success' });
          }}
        />
      )}

      {/* Receipt preview */}
      {receiptData && (
        <ReceiptPreviewModal
          order={receiptData.order}
          title={receiptData.title || 'Pedido confirmado'}
          initialTab={receiptData.initialTab || null}
          printWarnings={receiptData.warnings}
          shopConfig={settings.shop}
          printerConfig={settings.printer}
          onClose={() => {
            setReceiptData(null);
            if (posCfg.showKeyboardBlock !== false) {
              setTimeout(() => cmdInputRef.current?.focus(), 40);
            }
          }}
        />
      )}
    </div>
  );
}
