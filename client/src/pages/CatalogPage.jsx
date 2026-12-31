import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, DollarSign, Download, Edit2, Package, Plus, Search, Sparkles, Star, Trash2, Upload } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtMoney } from '../lib/format.js';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Modal, InfoTip, Switch } from '../components/ui.jsx';
import CombosCatalogTab from '../components/CombosCatalogTab.jsx';
import PromoEditorModal from '../components/PromoEditorModal.jsx';
import PriceListAiModal from '../components/PriceListAiModal.jsx';

const COLOR_PRESETS = [
  { label: 'Rojo', color_hex: '#DC2626', bg_hex: '#FEF2F2', border_hex: '#FECACA' },
  { label: 'Ámbar', color_hex: '#D97706', bg_hex: '#FFFBEB', border_hex: '#FDE68A' },
  { label: 'Verde', color_hex: '#16A34A', bg_hex: '#F0FDF4', border_hex: '#BBF7D0' },
  { label: 'Violeta', color_hex: '#7C3AED', bg_hex: '#F5F3FF', border_hex: '#DDD6FE' },
  { label: 'Naranja', color_hex: '#EA580C', bg_hex: '#FFF7ED', border_hex: '#FED7AA' },
  { label: 'Bordó', color_hex: '#BE123C', bg_hex: '#FFF1F2', border_hex: '#FECDD3' },
  { label: 'Azul', color_hex: '#0284C7', bg_hex: '#F0F9FF', border_hex: '#BAE6FD' }
];

const CHIP_IDLE = 'bg-[#FAF8F5] text-[#57534E] border-[#E4DDD3] hover:border-[#292524] hover:text-[#1C1917]';
const CHIP_ACTIVE = 'bg-[#292524] text-white border-[#292524]';

export default function CatalogPage() {
  const { settings } = useSettings();
  const posCfg = settings?.pos || {};
  const showBarcodeField = Boolean(posCfg.enableBarcodeScanner);
  const showUnitTypeField = Boolean(posCfg.enableDecimalQty);
  const combosEnabled = Boolean(posCfg.enableCombos);
  const consignmentEnabled = posCfg.consignmentMode !== false;
  const aiEnabled = Boolean(settings?.ai?.enabled);
  const { showToast } = useToast();
  const [tab, setTab] = useState('products');
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [promos, setPromos] = useState([]);
  const [boxTemplates, setBoxTemplates] = useState([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('');

  const [prodModal, setProdModal] = useState(null);
  const [showStockOpts, setShowStockOpts] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [ioMenuOpen, setIoMenuOpen] = useState(false);
  const ioMenuRef = useRef(null);

  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkForm, setBulkForm] = useState({ targetField: 'price', mode: 'fixed', value: '3000', roundTo: '100' });
  const [bulkSelectedIds, setBulkSelectedIds] = useState([]);
  const [showBulkGrid, setShowBulkGrid] = useState(false);
  const [bulkPreview, setBulkPreview] = useState(null);
  const [bulkExcludedIds, setBulkExcludedIds] = useState([]);

  const [catName, setCatName] = useState('');
  const [catUpb, setCatUpb] = useState('48');
  const [catColorIdx, setCatColorIdx] = useState(6);
  const [editCat, setEditCat] = useState(null);

  const [promoModal, setPromoModal] = useState(null);
  const [priceListAiOpen, setPriceListAiOpen] = useState(false);

  const [editingPriceId, setEditingPriceId] = useState(null);
  const [editingPriceVal, setEditingPriceVal] = useState('');
  const [savingInlinePrice, setSavingInlinePrice] = useState(false);
  const [autoJoinPackIds, setAutoJoinPackIds] = useState([]);

  const [tplModal, setTplModal] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const importRef = useRef(null);
  const importCsvRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const [prods, cats, prs, tpls] = await Promise.all([
        apiFetch('/api/products?includeInactive=true'),
        apiFetch('/api/categories?includeInactive=true'),
        apiFetch('/api/promos'),
        apiFetch('/api/box-templates?includeInactive=true')
      ]);
      setProducts(prods);
      setCategories(cats);
      setPromos(prs);
      setBoxTemplates(tpls);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!ioMenuOpen) return;
    const onOutside = (e) => {
      if (ioMenuRef.current && !ioMenuRef.current.contains(e.target)) setIoMenuOpen(false);
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') setIoMenuOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [ioMenuOpen]);

  const activeProducts = useMemo(() => products.filter((p) => p.active), [products]);
  const bulkValueField = bulkForm.targetField === 'franchise_cost' ? 'franchiseCost' : 'price';
  const bulkSelectedSet = useMemo(() => new Set(bulkSelectedIds), [bulkSelectedIds]);
  const allBulkSelected = activeProducts.length > 0 && activeProducts.every((p) => bulkSelectedSet.has(p.id));

  const bulkPriceGroups = useMemo(() => {
    const map = new Map();
    for (const p of activeProducts) {
      const val = Number(p[bulkValueField]) || 0;
      if (!map.has(val)) map.set(val, []);
      map.get(val).push(p.id);
    }
    return Array.from(map.entries())
      .map(([value, ids]) => ({ value, ids }))
      .sort((a, b) => a.value - b.value);
  }, [activeProducts, bulkValueField]);

  const bulkGroupedByCat = useMemo(() => {
    return categories
      .filter((c) => c.active)
      .map((cat) => ({
        cat,
        items: activeProducts.filter((p) => p.categoryId === cat.id)
      }))
      .filter((g) => g.items.length > 0);
  }, [categories, activeProducts]);

  function toggleBulkProduct(id) {
    setBulkSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setBulkPreview(null);
    setBulkExcludedIds([]);
  }

  function toggleBulkPriceGroup(ids) {
    setBulkSelectedIds((prev) => {
      const exactMatch = prev.length === ids.length && ids.every((id) => prev.includes(id));
      return exactMatch ? [] : [...ids];
    });
    setBulkPreview(null);
    setBulkExcludedIds([]);
  }

  function toggleBulkCategoryIds(ids) {
    setBulkSelectedIds((prev) => {
      const allIn = ids.every((id) => prev.includes(id));
      if (allIn) return prev.filter((id) => !ids.includes(id));
      return Array.from(new Set([...prev, ...ids]));
    });
    setBulkPreview(null);
    setBulkExcludedIds([]);
  }

  const bulkExcludedSet = useMemo(() => new Set(bulkExcludedIds), [bulkExcludedIds]);
  const checkedPreviewIds = useMemo(
    () => (bulkPreview?.items || []).map((i) => i.id).filter((id) => !bulkExcludedSet.has(id)),
    [bulkPreview, bulkExcludedSet]
  );

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (catFilter && String(p.categoryId) !== catFilter) return false;
      if (q && !`${p.name} ${p.code} ${p.categoryName} ${p.barcode || ''} ${(p.aliases || []).join(' ')}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [products, search, catFilter]);

  const matchingPackPromos = useMemo(() => {
    if (prodModal?.mode !== 'create') return [];
    const targetPrice = Math.round(Number(prodModal.data.price) || 0);
    if (targetPrice <= 0) return [];
    const prodById = new Map(products.map((p) => [p.id, p]));
    return promos.filter((pr) => {
      if (!pr.active || pr.promoKind !== 'pack') return false;
      const ids = Array.isArray(pr.productIds) ? pr.productIds : [];
      if (ids.length === 0) return false;
      const members = ids.map((id) => prodById.get(id)).filter(Boolean);
      if (members.length === 0) return false;
      return members.every((m) => Math.round(Number(m.price) || 0) === targetPrice);
    });
  }, [prodModal?.mode, prodModal?.data?.price, promos, products]);

  const matchingPackKey = matchingPackPromos.map((p) => p.id).join(',');
  useEffect(() => {
    if (prodModal?.mode !== 'create') {
      setAutoJoinPackIds([]);
      return;
    }
    setAutoJoinPackIds(matchingPackKey ? matchingPackKey.split(',').map(Number) : []);
  }, [prodModal?.mode, matchingPackKey]);

  async function commitInlinePrice(p) {
    if (editingPriceId !== p.id || savingInlinePrice) return;
    const raw = String(editingPriceVal).trim();
    const nextPrice = Math.round(Number(raw));
    setEditingPriceId(null);
    setEditingPriceVal('');
    if (raw === '' || !Number.isFinite(nextPrice) || nextPrice < 0 || nextPrice === p.price) return;
    setSavingInlinePrice(true);
    try {
      await apiFetch(`/api/products/${p.id}`, { method: 'PATCH', body: { price: nextPrice } });
      showToast(`Precio de ${p.name} actualizado`, { type: 'success' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setSavingInlinePrice(false);
    }
  }

  function openNewProduct() {
    setShowStockOpts(false);
    setShowAdvanced(false);
    setProdModal({
      mode: 'create',
      data: {
        categoryId: categories[0]?.id || '',
        code: '',
        name: '',
        description: '',
        price: 2800,
        franchiseCost: 0,
        targetStock: 0,
        unitsPerBox: '',
        isConsignment: true,
        usesFreezer: true,
        barcode: '',
        unitType: 'unit',
        stock: 0,
        lowStockThreshold: 5,
        trackStock: true,
        isBestSeller: false,
        aliases: ''
      }
    });
  }

  function openEditProduct(p) {
    setShowStockOpts(false);
    setShowAdvanced(false);
    setProdModal({
      mode: 'edit',
      data: {
        ...p,
        unitsPerBox: p.unitsPerBox ?? '',
        aliases: (p.aliases || []).join(', ')
      }
    });
  }

  async function saveProduct(e) {
    e.preventDefault();
    try {
      const d = prodModal.data;
      const body = {
        categoryId: Number(d.categoryId),
        code: d.code,
        name: d.name,
        description: d.description,
        price: Number(d.price),
        franchiseCost: Number(d.franchiseCost) || 0,
        targetStock: Number(d.targetStock) || 0,
        unitsPerBox: d.unitsPerBox === '' || d.unitsPerBox === null ? null : Number(d.unitsPerBox),
        isConsignment: Boolean(d.isConsignment),
        usesFreezer: Boolean(d.usesFreezer),
        barcode: d.barcode || '',
        unitType: d.unitType === 'kg' ? 'kg' : 'unit',
        stock: Number(d.stock || 0),
        lowStockThreshold: Number(d.lowStockThreshold || 5),
        trackStock: Boolean(d.trackStock),
        isBestSeller: Boolean(d.isBestSeller),
        aliases: d.aliases
      };
      if (prodModal.mode === 'create') {
        const created = await apiFetch('/api/products', { method: 'POST', body });
        const joinedNames = [];
        if (created?.id) {
          const toJoin = matchingPackPromos.filter((pr) => autoJoinPackIds.includes(pr.id));
          for (const pr of toJoin) {
            const nextIds = Array.from(new Set([...(pr.productIds || []), created.id]));
            await apiFetch(`/api/promos/${pr.id}`, {
              method: 'PATCH',
              body: { productIds: nextIds }
            });
            joinedNames.push(pr.name);
          }
        }
        showToast(
          joinedNames.length > 0
            ? `"${d.name}" creado e incluido en ${joinedNames.join(', ')}`
            : `"${d.name}" creado`,
          { type: 'success' }
        );
      } else {
        await apiFetch(`/api/products/${d.id}`, { method: 'PATCH', body });
        showToast(`"${d.name}" actualizado`, { type: 'success' });
      }
      setProdModal(null);
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function toggleProductActive(p) {
    try {
      await apiFetch(`/api/products/${p.id}`, { method: 'PATCH', body: { active: !p.active } });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function confirmDeleteProduct() {
    if (!deleteTarget) return;
    try {
      await apiFetch(`/api/products/${deleteTarget.id}`, { method: 'DELETE' });
      showToast(`"${deleteTarget.name}" eliminado`, { type: 'success' });
      setDeleteTarget(null);
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error', duration: 5000 });
      setDeleteTarget(null);
    }
  }

  async function moveProduct(id, delta) {
    const idx = products.findIndex((p) => p.id === id);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= products.length) return;
    const copy = [...products];
    const [moved] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, moved);
    setProducts(copy);
    try {
      await apiFetch('/api/products/reorder', {
        method: 'PATCH',
        body: { orderedIds: copy.map((p) => p.id) }
      });
    } catch (err) {
      showToast(err.message, { type: 'error' });
      await load();
    }
  }

  async function runBulkPreview() {
    if (bulkSelectedIds.length === 0) {
      showToast('Elegí al menos un producto (o tocá "Todos").', { type: 'warning' });
      return;
    }
    try {
      const res = await apiFetch('/api/products/bulk-price', {
        method: 'POST',
        body: {
          targetField: bulkForm.targetField,
          productIds: bulkSelectedIds,
          mode: bulkForm.mode,
          value: Number(bulkForm.value),
          roundTo: Number(bulkForm.roundTo) || 100,
          dryRun: true
        }
      });
      setBulkPreview(res);
      setBulkExcludedIds([]);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function applyBulkPrice() {
    if (checkedPreviewIds.length === 0) return;
    try {
      const res = await apiFetch('/api/products/bulk-price', {
        method: 'POST',
        body: {
          targetField: bulkForm.targetField,
          productIds: checkedPreviewIds,
          mode: bulkForm.mode,
          value: Number(bulkForm.value),
          roundTo: Number(bulkForm.roundTo) || 100,
          dryRun: false
        }
      });
      showToast(`${res.count} ${bulkForm.targetField === 'franchise_cost' ? 'costos' : 'precios'} actualizados`, { type: 'success' });
      setBulkOpen(false);
      setBulkPreview(null);
      setBulkExcludedIds([]);
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleExportCatalog() {
    try {
      const data = await apiFetch('/api/catalog/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `stocksys-catalogo-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Catálogo exportado en JSON', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  function handleImportCatalogFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const payload = JSON.parse(String(reader.result || '{}'));
        const res = await apiFetch('/api/catalog/import', { method: 'POST', body: payload });
        showToast(`Importado: ${res.productsCreated} nuevos, ${res.productsUpdated} actualizados`, { type: 'success' });
        await load();
      } catch (err) {
        showToast(err.message || 'JSON inválido', { type: 'error' });
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  async function handleExportCatalogCsv() {
    try {
      const token = localStorage.getItem('stocksys_token');
      const res = await fetch('/api/catalog/export.csv', {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (!res.ok) throw new Error('No se pudo exportar CSV');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `stocksys-catalogo-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Catálogo exportado en CSV', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  function handleImportCatalogCsvFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const csvText = String(reader.result || '');
        const res = await apiFetch('/api/catalog/import-csv', { method: 'POST', body: { csvText } });
        showToast(`CSV importado: ${res.created} nuevos, ${res.updated} actualizados`, { type: 'success' });
        await load();
      } catch (err) {
        showToast(err.message || 'CSV inválido', { type: 'error' });
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  async function createCategory(e) {
    e.preventDefault();
    if (!catName.trim()) return;
    try {
      const preset = COLOR_PRESETS[catColorIdx] || COLOR_PRESETS[0];
      await apiFetch('/api/categories', {
        method: 'POST',
        body: { name: catName, defaultUnitsPerBox: Number(catUpb) || 48, ...preset }
      });
      setCatName('');
      setCatUpb('48');
      showToast('Categoría creada', { type: 'success' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function saveEditCategory(e) {
    e.preventDefault();
    if (!editCat) return;
    try {
      await apiFetch(`/api/categories/${editCat.id}`, {
        method: 'PATCH',
        body: {
          name: editCat.name,
          defaultUnitsPerBox: Math.max(1, Number(editCat.defaultUnitsPerBox) || 48),
          color_hex: editCat.color_hex,
          bg_hex: editCat.bg_hex,
          border_hex: editCat.border_hex
        }
      });
      setEditCat(null);
      showToast('Categoría actualizada', { type: 'success' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function togglePromo(pr) {
    try {
      await apiFetch(`/api/promos/${pr.id}`, { method: 'PATCH', body: { active: !pr.active } });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function deletePromo(id) {
    try {
      await apiFetch(`/api/promos/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  const activePackPromosCount = useMemo(
    () => promos.filter((pr) => pr.active && (pr.promoKind === 'pack' || pr.discountType === 'fixed_total' || pr.discountType === 'pack_tiers')).length,
    [promos]
  );

  function openNewTemplate() {
    const first = products.find((p) => p.active);
    setTplModal({
      mode: 'create',
      name: '',
      code: '',
      items: first ? [{ productId: first.id, qty: 12 }] : []
    });
  }

  function openEditTemplate(t) {
    setTplModal({
      mode: 'edit',
      id: t.id,
      name: t.name,
      code: t.code,
      active: t.active,
      items: t.items.map((i) => ({ productId: i.productId, qty: i.qty }))
    });
  }

  async function saveTemplate(e) {
    e.preventDefault();
    try {
      const body = {
        name: tplModal.name,
        code: tplModal.code,
        items: tplModal.items.map((i) => ({ productId: Number(i.productId), qty: Number(i.qty) }))
      };
      if (tplModal.mode === 'create') {
        await apiFetch('/api/box-templates', { method: 'POST', body });
        showToast('Caja surtida creada', { type: 'success' });
      } else {
        await apiFetch(`/api/box-templates/${tplModal.id}`, { method: 'PATCH', body });
        showToast('Caja surtida actualizada', { type: 'success' });
      }
      setTplModal(null);
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function deleteTemplate(id) {
    try {
      await apiFetch(`/api/box-templates/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  if (loading) return <div className="py-12 text-center text-sm text-[#78716C]">Cargando...</div>;

  return (
    <div className="space-y-3">
      {/* Bare header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <h1 className="font-semibold text-xl text-[#1C1917]">Catálogo</h1>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <input ref={importRef} type="file" accept=".json" onChange={handleImportCatalogFile} className="hidden" />
          <input ref={importCsvRef} type="file" accept=".csv" onChange={handleImportCatalogCsvFile} className="hidden" />
          <div className="relative" ref={ioMenuRef}>
            <button
              type="button"
              onClick={() => setIoMenuOpen((v) => !v)}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#C9C1B6] font-medium cursor-pointer"
            >
              Importar / Exportar <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {ioMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-64 bg-white border border-[#E4DDD3] rounded-xl shadow-xl z-30 py-1 text-xs">
                <button
                  type="button"
                  onClick={() => { setIoMenuOpen(false); handleExportCatalogCsv(); }}
                  className="w-full px-3 py-2 text-left hover:bg-[#FAF8F5] flex items-center gap-2 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[#57534E]" /> Descargar planilla Excel (CSV)
                </button>
                <button
                  type="button"
                  onClick={() => { setIoMenuOpen(false); importCsvRef.current?.click(); }}
                  className="w-full px-3 py-2 text-left hover:bg-[#FAF8F5] flex items-center gap-2 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-[#57534E]" /> Importar planilla Excel (CSV)
                </button>
                <div className="my-1 border-t border-[#F0EBE3]" />
                <button
                  type="button"
                  onClick={() => { setIoMenuOpen(false); handleExportCatalog(); }}
                  className="w-full px-3 py-2 text-left hover:bg-[#FAF8F5] flex items-center gap-2 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[#57534E]" /> Descargar respaldo de catálogo (JSON)
                </button>
                <button
                  type="button"
                  onClick={() => { setIoMenuOpen(false); importRef.current?.click(); }}
                  className="w-full px-3 py-2 text-left hover:bg-[#FAF8F5] flex items-center gap-2 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-[#57534E]" /> Importar respaldo de catálogo (JSON)
                </button>
              </div>
            )}
          </div>
          {aiEnabled && (
            <button
              type="button"
              onClick={() => setPriceListAiOpen(true)}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#F3D7CA] bg-[#FFF7F2] hover:border-[#D95D39] text-[#B84323] font-medium cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" /> Leer carta (IA)
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setBulkForm((f) => ({ ...f, targetField: 'price' }));
              setBulkSelectedIds([]);
              setShowBulkGrid(false);
              setBulkPreview(null);
              setBulkExcludedIds([]);
              setBulkOpen(true);
            }}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#C9C1B6] font-medium cursor-pointer"
          >
            <DollarSign className="w-3.5 h-3.5" /> {consignmentEnabled ? 'Precios / Costos' : 'Precios'}
          </button>
          <button
            type="button"
            onClick={tab === 'boxes' ? openNewTemplate : tab === 'promos' ? () => setPromoModal({ mode: 'create', promo: null }) : openNewProduct}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> {tab === 'boxes' ? 'Caja surtida' : tab === 'promos' ? 'Nueva promo' : 'Producto'}
          </button>
        </div>
      </div>

      {/* Tabs + search */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'products', label: `Productos (${products.length})` },
            { id: 'categories', label: `Categorías (${categories.length})` },
            { id: 'boxes', label: `Cajas Surtidas (${boxTemplates.length})` },
            { id: 'promos', label: `Promos (${promos.length})` },
            ...(combosEnabled ? [{ id: 'combos', label: 'Combos' }] : [])
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 rounded-lg font-medium border cursor-pointer ${
                tab === t.id ? 'bg-[#292524] text-white border-[#292524]' : 'bg-white text-[#57534E] border-[#E4DDD3]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'products' && (
          <div className="flex items-center gap-2">
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white text-[#44403C]"
            >
              <option value="">Todas las categorías</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#A8A29E] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar..."
                className="w-40 pl-8 pr-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white focus:outline-none focus:border-[#D95D39]"
              />
            </div>
          </div>
        )}
      </div>

      {tab === 'products' && (
        <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-xs overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left">
              <tr>
                <th className="px-3.5 py-2.5">Orden</th>
                <th className="px-3 py-2.5">Código</th>
                <th className="px-3 py-2.5">Nombre</th>
                <th className="px-3 py-2.5">Categoría</th>
                <th className="px-3 py-2.5 text-right">Por caja</th>
                {consignmentEnabled && <th className="px-3 py-2.5 text-right">Costo</th>}
                <th className="px-3 py-2.5 text-right">Precio</th>
                <th className="px-3 py-2.5 text-center">Estado</th>
                <th className="px-3.5 py-2.5 text-right">Editar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EBE3]">
              {filteredProducts.map((p) => {
                const fullIdx = products.findIndex((x) => x.id === p.id);
                return (
                  <tr key={p.id} className={!p.active ? 'opacity-45 bg-[#FAF8F5]' : 'hover:bg-[#FAF8F5]'}>
                    <td className="px-3.5 py-2 whitespace-nowrap">
                      <div className="inline-flex items-center gap-0.5">
                        <button type="button" onClick={() => moveProduct(p.id, -1)} disabled={fullIdx === 0 || Boolean(search || catFilter)} className="p-1 rounded border border-[#E4DDD3] bg-white disabled:opacity-25 cursor-pointer"><ArrowUp className="w-3 h-3" /></button>
                        <button type="button" onClick={() => moveProduct(p.id, 1)} disabled={fullIdx === products.length - 1 || Boolean(search || catFilter)} className="p-1 rounded border border-[#E4DDD3] bg-white disabled:opacity-25 cursor-pointer"><ArrowDown className="w-3 h-3" /></button>
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <span className="px-1.5 py-0.5 rounded font-mono font-semibold" style={{ backgroundColor: p.categoryBg, color: p.categoryColor }}>{p.code}</span>
                    </td>
                    <td className="px-3 py-2 font-medium text-[#1C1917]">
                      {p.name} {p.isBestSeller && <Star className="w-3 h-3 inline text-[#D97706] fill-[#D97706]" />}
                      {consignmentEnabled && !p.isConsignment && <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-[#E0F2FE] text-[#0369A1]">Propio</span>}
                    </td>
                    <td className="px-3 py-2 text-[#57534E]">{p.categoryName}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-[#78716C]">{p.effectiveUnitsPerBox}</td>
                    {consignmentEnabled && (
                      <td className={`px-3 py-2 text-right tabular-nums ${p.franchiseCost > 0 ? 'text-[#57534E]' : 'text-[#C7BFB4]'}`}>
                        {p.franchiseCost > 0 ? fmtMoney(p.franchiseCost) : '—'}
                      </td>
                    )}
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">
                      {editingPriceId === p.id ? (
                        <input
                          type="number"
                          min="0"
                          autoFocus
                          value={editingPriceVal}
                          onChange={(e) => setEditingPriceVal(e.target.value)}
                          onBlur={() => commitInlinePrice(p)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitInlinePrice(p);
                            } else if (e.key === 'Escape') {
                              setEditingPriceId(null);
                              setEditingPriceVal('');
                            }
                          }}
                          className="w-24 text-right px-2 py-0.5 rounded-md border border-[#D95D39] bg-white font-semibold tabular-nums focus:outline-none"
                        />
                      ) : (
                        <button
                          type="button"
                          title="Click para editar precio"
                          onClick={() => {
                            setEditingPriceId(p.id);
                            setEditingPriceVal(String(p.price));
                          }}
                          className="px-1.5 py-0.5 rounded-md hover:bg-[#FFF3EC] hover:text-[#B84323] cursor-text transition tabular-nums"
                        >
                          {fmtMoney(p.price)}
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-2 text-center">
                      <button type="button" onClick={() => toggleProductActive(p)} className={`px-2 py-0.5 rounded-full font-medium cursor-pointer ${p.active ? 'bg-[#DCFCE7] text-[#15803D]' : 'bg-[#EFEAE2] text-[#57534E]'}`}>
                        {p.active ? 'Activo' : 'Oculto'}
                      </button>
                    </td>
                    <td className="px-3.5 py-2 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button type="button" onClick={() => openEditProduct(p)} title="Editar" className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#292524] inline-flex items-center justify-center text-[#57534E] hover:text-[#1C1917] cursor-pointer">
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button type="button" onClick={() => setDeleteTarget(p)} title="Eliminar (solo sin ventas)" className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#B91C1C] inline-flex items-center justify-center text-[#78716C] hover:text-[#B91C1C] cursor-pointer">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'categories' && (
        <div className="grid grid-cols-1 lg:grid-cols-[320px_minmax(0,1fr)] gap-4 items-start">
          <form onSubmit={createCategory} className="bg-white border border-[#E4DDD3] rounded-2xl p-4 shadow-xs space-y-3 text-xs">
            <h2 className="font-semibold text-sm text-[#1C1917]">Nueva categoría</h2>
            <div className="grid grid-cols-3 gap-2">
              <input type="text" required placeholder="Nombre" value={catName} onChange={(e) => setCatName(e.target.value)} className="col-span-2 px-3 py-2 rounded-lg border border-[#E4DDD3]" />
              <input type="number" min="1" title="Por caja (unidades por defecto)" placeholder="Por caja" value={catUpb} onChange={(e) => setCatUpb(e.target.value)} className="px-2 py-2 rounded-lg border border-[#E4DDD3] text-center tabular-nums" />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {COLOR_PRESETS.map((c, i) => (
                <button
                  key={c.label}
                  type="button"
                  onClick={() => setCatColorIdx(i)}
                  className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border cursor-pointer ${catColorIdx === i ? 'border-[#292524] font-semibold' : 'border-[#E8E2D9]'}`}
                  style={{ backgroundColor: c.bg_hex }}
                >
                  <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: c.color_hex }} />
                  <span style={{ color: c.color_hex }}>{c.label}</span>
                </button>
              ))}
            </div>
            <button type="submit" className="w-full py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Crear</button>
          </form>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {categories.map((c) => (
              <div key={c.id} className="rounded-2xl p-3 bg-white border border-[#E4DDD3] flex items-center justify-between gap-2" style={{ borderLeftWidth: '4px', borderLeftColor: c.color_hex }}>
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: c.color_hex }} />
                  <div className="min-w-0">
                    <div className="font-medium text-sm text-[#1C1917] truncate">{c.name}</div>
                    <div className="text-xs text-[#78716C] tabular-nums">{c.defaultUnitsPerBox || 48} por caja por defecto</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEditCat({ ...c, defaultUnitsPerBox: c.defaultUnitsPerBox || 48 })}
                  className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:border-[#292524] inline-flex items-center justify-center text-[#57534E] cursor-pointer"
                  title="Editar categoría"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'boxes' && (
        <div className="bg-white border border-[#E4DDD3] rounded-2xl divide-y divide-[#F0EBE3] text-xs">
          {boxTemplates.length === 0 ? (
            <div className="py-10 text-center text-[#A8A29E] space-y-2">
              <Package className="w-6 h-6 mx-auto opacity-50" />
              <p>Sin plantillas de caja surtida</p>
            </div>
          ) : boxTemplates.map((t) => (
            <div key={t.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="px-1.5 py-0.5 rounded bg-[#F5F2EC] font-mono font-semibold text-[#44403C]">{t.code}</span>
                  <span className="font-semibold text-sm text-[#1C1917]">{t.name}</span>
                  <span className="text-[#78716C] tabular-nums">({t.totalUnits} u.)</span>
                </div>
                <div className="text-[#78716C] mt-1">{t.items.map((i) => `${i.qty}× ${i.name}`).join(' · ')}</div>
              </div>
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => openEditTemplate(t)} className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:border-[#292524] inline-flex items-center justify-center text-[#57534E] cursor-pointer">
                  <Edit2 className="w-3.5 h-3.5" />
                </button>
                <button type="button" onClick={() => deleteTemplate(t.id)} className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:border-[#B91C1C] inline-flex items-center justify-center text-[#78716C] hover:text-[#B91C1C] cursor-pointer">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'combos' && combosEnabled && (
        <CombosCatalogTab products={products} />
      )}

      {tab === 'promos' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <p className="text-[#78716C]">
              Packs por cantidad (ej. 6 y 12 comunes aparte de especiales), combos automáticos "Llevando X + Y", descuentos directos y por medio de pago.
            </p>
            <button
              type="button"
              onClick={() => setPromoModal({ mode: 'create', promo: null })}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Nueva promo
            </button>
          </div>

          <div className="bg-white border border-[#E4DDD3] rounded-2xl divide-y divide-[#F0EBE3] text-xs">
            {promos.length === 0 ? (
              <div className="py-8 text-center text-[#A8A29E]">Sin promos configuradas</div>
            ) : promos.map((pr) => {
              const dayLabels = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
              const daysTxt = pr.daysOfWeek?.length > 0 ? pr.daysOfWeek.map((d) => dayLabels[d - 1]).join('·') : '';
              const payTxt = pr.paymentMethod ? `Solo ${pr.paymentMethod === 'Transferencia / QR' ? 'Transf.' : pr.paymentMethod}` : '';
              const scopeTxt = pr.promoKind === 'payment'
                ? 'Sobre el total'
                : pr.promoKind === 'bundle'
                  ? ''
                  : pr.productIds?.length > 0
                    ? `${pr.productIds.length} productos`
                    : pr.categoryId
                      ? pr.categoryName
                      : 'Todos los productos';
              const detailTxt = pr.promoKind === 'pack' && pr.tiers?.length > 0
                ? pr.tiers.map((t) => `Cada ${t.qty} u. = ${fmtMoney(t.price)}`).join(' · ')
                : pr.promoKind === 'bundle' && pr.bundleItems?.length >= 2
                  ? `${pr.bundleItems.map((s) => `${s.qty} ${s.label || 'ítems'}`).join(' + ')} → ${
                    pr.discountType === 'fixed_total'
                      ? fmtMoney(pr.discountValue)
                      : pr.discountType === 'fixed_discount'
                        ? `−${fmtMoney(pr.discountValue)}`
                        : `${pr.discountValue}% OFF`
                  }`
                  : pr.discountType === 'percent'
                    ? `${pr.discountValue}% OFF${pr.promoKind !== 'payment' && pr.minQty > 1 ? ` desde ${pr.minQty} u.` : ''}`
                    : pr.promoKind === 'payment'
                      ? `−${fmtMoney(pr.discountValue)} OFF`
                      : pr.discountType === 'per_unit'
                        ? `−${fmtMoney(pr.discountValue)} c/u${pr.minQty > 1 ? ` desde ${pr.minQty} u.` : ''}`
                        : `${fmtMoney(pr.discountValue)} (${pr.minQty} u.)`;
              const badgeCls = pr.promoKind === 'pack'
                ? 'bg-[#DCFCE7] text-[#15803D]'
                : pr.promoKind === 'bundle'
                  ? 'bg-[#FFF3EC] text-[#B84323]'
                  : pr.promoKind === 'payment'
                    ? 'bg-[#E0F2FE] text-[#0369A1]'
                    : 'bg-[#F5F2EC] text-[#57534E]';
              const badgeLabel = pr.promoKind === 'pack'
                ? 'Pack'
                : pr.promoKind === 'bundle'
                  ? 'Llevando X+Y'
                  : pr.promoKind === 'payment'
                    ? 'Pago'
                    : 'Descuento';
              return (
                <div key={pr.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-semibold text-sm text-[#1C1917]">{pr.name}</span>
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${badgeCls}`}>
                        {badgeLabel}
                      </span>
                      {daysTxt && <span className="px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] text-[10px] font-medium">{daysTxt}</span>}
                      {payTxt && <span className="px-1.5 py-0.5 rounded bg-[#EDE9FE] text-[#6D28D9] text-[10px] font-medium">{payTxt}</span>}
                    </div>
                    <div className="text-[#78716C]">
                      {detailTxt}{scopeTxt ? <> · <span className="text-[#57534E]">{scopeTxt}</span></> : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPromoModal({ mode: 'edit', promo: pr })}
                      title="Editar promo"
                      className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:border-[#292524] inline-flex items-center justify-center text-[#57534E] cursor-pointer"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <Switch checked={pr.active} onChange={() => togglePromo(pr)} label={`Activar ${pr.name}`} />
                    <button type="button" onClick={() => deletePromo(pr.id)} className="text-[#A8A29E] hover:text-[#B91C1C] p-1 cursor-pointer">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Product Modal */}
      <Modal
        open={Boolean(prodModal)}
        onClose={() => setProdModal(null)}
        title={prodModal?.mode === 'create' ? 'Nuevo producto' : 'Editar producto'}
        maxWidth="max-w-lg"
      >
        {prodModal && (
          <form onSubmit={saveProduct} className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className="font-medium text-[#57534E] block mb-1">Nombre</label>
                <input type="text" required value={prodModal.data.name} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, name: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]" />
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Código</label>
                <input type="text" required maxLength={6} placeholder="MZ" value={prodModal.data.code} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, code: e.target.value.toUpperCase() } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] font-mono uppercase" />
              </div>
            </div>
            <div className={`grid gap-2 ${prodModal.mode === 'create' ? 'grid-cols-3' : 'grid-cols-2'}`}>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Categoría</label>
                <select value={prodModal.data.categoryId} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, categoryId: e.target.value } }))} className="w-full px-2 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5]">
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Precio venta ($)</label>
                <input type="number" min="0" required value={prodModal.data.price} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, price: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] font-semibold tabular-nums" />
              </div>
              {prodModal.mode === 'create' && (
                <div>
                  <label className="font-medium text-[#57534E] block mb-1">Stock inicial</label>
                  <input type="number" min="0" value={prodModal.data.stock} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, stock: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] tabular-nums" />
                </div>
              )}
            </div>

            {prodModal.mode === 'create' && matchingPackPromos.length > 0 && (
              <div className="p-2.5 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] space-y-1.5">
                {matchingPackPromos.map((pr) => {
                  const checked = autoJoinPackIds.includes(pr.id);
                  const tierTxt = Array.isArray(pr.tiers) && pr.tiers.length > 0
                    ? pr.tiers.map((t) => `${t.qty} = ${fmtMoney(t.price)}`).join(' · ')
                    : '';
                  return (
                    <label key={pr.id} className="flex items-start gap-2 cursor-pointer text-xs text-[#166534]">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setAutoJoinPackIds((prev) => (
                            e.target.checked
                              ? Array.from(new Set([...prev, pr.id]))
                              : prev.filter((id) => id !== pr.id)
                          ));
                        }}
                        className="mt-0.5 rounded border-[#86EFAC] accent-[#15803D]"
                      />
                      <span className="min-w-0">
                        <span className="font-semibold">Incluir automáticamente en "{pr.name}"</span>
                        {tierTxt && <span className="block text-[11px] text-[#15803D]/80 tabular-nums">{tierTxt}</span>}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}

            {showUnitTypeField && (
              <div className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
                <span className="font-medium text-[#57534E]">Unidad de venta</span>
                <div className="inline-flex bg-white border border-[#E4DDD3] rounded-lg p-0.5">
                  <button
                    type="button"
                    onClick={() => setProdModal((m) => ({ ...m, data: { ...m.data, unitType: 'unit' } }))}
                    className={`px-3 py-1 rounded-md font-medium cursor-pointer ${(prodModal.data.unitType || 'unit') === 'unit' ? 'bg-[#292524] text-white' : 'text-[#57534E]'}`}
                  >
                    Unidad
                  </button>
                  <button
                    type="button"
                    onClick={() => setProdModal((m) => ({ ...m, data: { ...m.data, unitType: 'kg' } }))}
                    className={`px-3 py-1 rounded-md font-medium cursor-pointer ${prodModal.data.unitType === 'kg' ? 'bg-[#292524] text-white' : 'text-[#57534E]'}`}
                  >
                    Kg (decimales)
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowStockOpts((v) => !v)}
              className="flex items-center gap-1 text-[#78716C] hover:text-[#1C1917] font-medium cursor-pointer"
            >
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showStockOpts ? 'rotate-180' : ''}`} />
              {consignmentEnabled ? 'Stock y franquicia' : 'Stock y opciones'}
            </button>

            {showStockOpts && (
              <div className="space-y-2.5 p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
                <div className={`grid gap-2 ${consignmentEnabled ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
                  {consignmentEnabled && (
                    <div>
                      <label className="font-medium text-[#57534E] block mb-1">Costo ($)</label>
                      <input type="number" min="0" value={prodModal.data.franchiseCost} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, franchiseCost: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white tabular-nums" />
                    </div>
                  )}
                  <div>
                    <label className="font-medium text-[#57534E] inline-flex items-center gap-1 mb-1">
                      Por caja <InfoTip text="Cuántas unidades trae cada caja cerrada de este producto. Si lo dejás vacío, usa el valor de la categoría." />
                    </label>
                    <input type="number" min="1" placeholder="Por cat." value={prodModal.data.unitsPerBox} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, unitsPerBox: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white tabular-nums" />
                  </div>
                  <div>
                    <label className="font-medium text-[#57534E] inline-flex items-center gap-1 mb-1">
                      Stock objetivo <InfoTip text="Stock ideal que querés tener en freezer. Se usa para calcular el pedido sugerido por WhatsApp." />
                    </label>
                    <input type="number" min="0" value={prodModal.data.targetStock} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, targetStock: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white tabular-nums" />
                  </div>
                  <div>
                    <label className="font-medium text-[#57534E] inline-flex items-center gap-1 mb-1">
                      Alerta bajo <InfoTip text="Marca el producto en ámbar cuando el stock es igual o menor a este número." />
                    </label>
                    <input type="number" min="0" value={prodModal.data.lowStockThreshold} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, lowStockThreshold: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white tabular-nums" />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  {consignmentEnabled && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1">
                        Consignación <InfoTip text="Activalo para mercadería de la franquicia. Apagalo en bebidas o productos propios." />
                      </span>
                      <Switch checked={Boolean(prodModal.data.isConsignment)} onChange={(v) => setProdModal((m) => ({ ...m, data: { ...m.data, isConsignment: v } }))} label="Consignación" />
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1">
                      Ocupa freezer <InfoTip text="Incluye el producto en el reporte de rotación y espacio de freezer (apagalo para bebidas)." />
                    </span>
                    <Switch checked={Boolean(prodModal.data.usesFreezer)} onChange={(v) => setProdModal((m) => ({ ...m, data: { ...m.data, usesFreezer: v } }))} label="Ocupa freezer" />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>Controla stock</span>
                    <Switch checked={Boolean(prodModal.data.trackStock)} onChange={(v) => setProdModal((m) => ({ ...m, data: { ...m.data, trackStock: v } }))} label="Controla stock" />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>Destacada ★</span>
                    <Switch checked={Boolean(prodModal.data.isBestSeller)} onChange={(v) => setProdModal((m) => ({ ...m, data: { ...m.data, isBestSeller: v } }))} label="Destacada" />
                  </div>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex items-center gap-1 text-[#78716C] hover:text-[#1C1917] font-medium cursor-pointer"
            >
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
              {showBarcodeField ? 'Avanzado (código de barras, alias, descripción)' : 'Avanzado (alias, descripción)'}
            </button>

            {showAdvanced && (
              <div className="space-y-2 p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
                {showBarcodeField && (
                  <div>
                    <label className="font-medium text-[#57534E] block mb-1">Código de barras (USB)</label>
                    <input type="text" placeholder="Ej: 7791234567890" value={prodModal.data.barcode || ''} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, barcode: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white font-mono" />
                  </div>
                )}
                <div>
                  <label className="font-medium text-[#57534E] block mb-1">Alias (coma)</label>
                  <input type="text" placeholder="Ej: muzza, pizza" value={prodModal.data.aliases} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, aliases: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white" />
                </div>
                <div>
                  <label className="font-medium text-[#57534E] block mb-1">Descripción</label>
                  <input type="text" value={prodModal.data.description} onChange={(e) => setProdModal((m) => ({ ...m, data: { ...m.data, description: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white" />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setProdModal(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">Cancelar</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Guardar</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Edit Category Modal */}
      <Modal open={Boolean(editCat)} onClose={() => setEditCat(null)} title="Editar categoría" maxWidth="max-w-sm">
        {editCat && (
          <form onSubmit={saveEditCategory} className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2">
              <input type="text" required value={editCat.name} onChange={(e) => setEditCat((c) => ({ ...c, name: e.target.value }))} className="col-span-2 px-3 py-2 rounded-lg border border-[#E4DDD3]" />
              <input type="number" min="1" title="Unidades por caja por defecto" value={editCat.defaultUnitsPerBox} onChange={(e) => setEditCat((c) => ({ ...c, defaultUnitsPerBox: e.target.value }))} className="px-2 py-2 rounded-lg border border-[#E4DDD3] text-center tabular-nums" />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {COLOR_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setEditCat((c) => ({ ...c, color_hex: preset.color_hex, bg_hex: preset.bg_hex, border_hex: preset.border_hex }))}
                  className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border cursor-pointer ${editCat.color_hex === preset.color_hex ? 'border-[#292524] font-semibold' : 'border-[#E8E2D9]'}`}
                  style={{ backgroundColor: preset.bg_hex }}
                >
                  <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: preset.color_hex }} />
                  <span style={{ color: preset.color_hex }}>{preset.label}</span>
                </button>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditCat(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">Cancelar</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Guardar</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Box Template Modal */}
      <Modal open={Boolean(tplModal)} onClose={() => setTplModal(null)} title={tplModal?.mode === 'create' ? 'Nueva caja surtida' : 'Editar caja surtida'} maxWidth="max-w-lg">
        {tplModal && (
          <form onSubmit={saveTemplate} className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className="font-medium text-[#57534E] block mb-1">Nombre</label>
                <input type="text" required placeholder="Ej: Caja Surtida Clásica" value={tplModal.name} onChange={(e) => setTplModal((t) => ({ ...t, name: e.target.value }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]" />
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Código</label>
                <input type="text" required placeholder="SURTIDA" value={tplModal.code} onChange={(e) => setTplModal((t) => ({ ...t, code: e.target.value.toUpperCase() }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] font-mono uppercase" />
              </div>
            </div>
            <div className="space-y-1.5 max-h-[240px] overflow-y-auto">
              {tplModal.items.map((it, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <select
                    value={it.productId}
                    onChange={(e) => setTplModal((t) => ({
                      ...t,
                      items: t.items.map((x, i) => (i === idx ? { ...x, productId: Number(e.target.value) } : x))
                    }))}
                    className="flex-1 px-2 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5]"
                  >
                    {products.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
                  </select>
                  <input
                    type="number"
                    min="1"
                    value={it.qty}
                    onChange={(e) => setTplModal((t) => ({
                      ...t,
                      items: t.items.map((x, i) => (i === idx ? { ...x, qty: Number(e.target.value) } : x))
                    }))}
                    className="w-20 text-center px-2 py-1.5 rounded-lg border border-[#E4DDD3] tabular-nums"
                  />
                  <button type="button" onClick={() => setTplModal((t) => ({ ...t, items: t.items.filter((_, i) => i !== idx) }))} className="p-1 text-[#A8A29E] hover:text-[#B91C1C] cursor-pointer">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                const first = products[0];
                if (first) setTplModal((t) => ({ ...t, items: [...t.items, { productId: first.id, qty: 12 }] }));
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Agregar variedad
            </button>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setTplModal(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">Cancelar</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Guardar</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Bulk Price / Cost Modal */}
      <Modal open={bulkOpen} onClose={() => setBulkOpen(false)} title={consignmentEnabled ? 'Actualizar precios o costos' : 'Actualizar precios'} maxWidth="max-w-xl">
        <div className="space-y-3.5 text-xs">
          {bulkForm.targetField === 'price' && activePackPromosCount > 0 && (
            <div className="p-2.5 rounded-xl bg-[#FFFBEB] border border-[#FCD34D] text-[#92400E]">
              Recordatorio: tenés <strong>{activePackPromosCount}</strong> {activePackPromosCount === 1 ? 'promo de pack activa' : 'promos de pack activas'} con precio fijo. Revisalas en <strong>Catálogo → Promos</strong> después de actualizar precios.
            </div>
          )}
          {consignmentEnabled && (
            <div className="grid grid-cols-2 gap-1 bg-[#F5F2EC] p-0.5 rounded-xl">
              <button
                type="button"
                onClick={() => { setBulkForm((f) => ({ ...f, targetField: 'price' })); setBulkPreview(null); setBulkExcludedIds([]); }}
                className={`py-1.5 rounded-lg font-medium cursor-pointer ${bulkForm.targetField === 'price' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'}`}
              >
                Precio de venta
              </button>
              <button
                type="button"
                onClick={() => { setBulkForm((f) => ({ ...f, targetField: 'franchise_cost' })); setBulkPreview(null); setBulkExcludedIds([]); }}
                className={`py-1.5 rounded-lg font-medium cursor-pointer ${bulkForm.targetField === 'franchise_cost' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'}`}
              >
                Costo
              </button>
            </div>
          )}

          {/* 1. Productos a actualizar */}
          <div className="space-y-2 border border-[#E4DDD3] rounded-xl p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[#1C1917]">1. Productos a actualizar</span>
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums ${
                  bulkSelectedIds.length === 0 ? 'bg-[#F5F2EC] text-[#78716C]' : 'bg-[#292524] text-white'
                }`}>
                  {bulkSelectedIds.length} elegidos
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px]">
                {!allBulkSelected && (
                  <button
                    type="button"
                    onClick={() => {
                      setBulkSelectedIds(activeProducts.map((p) => p.id));
                      setBulkPreview(null);
                      setBulkExcludedIds([]);
                    }}
                    className="text-[#57534E] hover:text-[#1C1917] font-medium underline cursor-pointer"
                  >
                    Todos
                  </button>
                )}
                {bulkSelectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setBulkSelectedIds([]);
                      setBulkPreview(null);
                      setBulkExcludedIds([]);
                    }}
                    className="text-[#78716C] hover:text-[#B91C1C] font-medium cursor-pointer"
                  >
                    Limpiar
                  </button>
                )}
              </div>
            </div>

            {bulkPriceGroups.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {bulkPriceGroups.map((g) => {
                  const isSel = bulkSelectedIds.length === g.ids.length && g.ids.every((id) => bulkSelectedSet.has(id));
                  return (
                    <button
                      key={g.value}
                      type="button"
                      onClick={() => toggleBulkPriceGroup(g.ids)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border font-medium cursor-pointer transition ${
                        isSel ? CHIP_ACTIVE : CHIP_IDLE
                      }`}
                    >
                      {isSel && <Check className="w-3 h-3" />}
                      <span>Todos los de {fmtMoney(g.value)} ({g.ids.length})</span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap gap-1">
              {bulkGroupedByCat.map(({ cat, items }) => {
                const ids = items.map((p) => p.id);
                const allIn = ids.every((id) => bulkSelectedSet.has(id));
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => toggleBulkCategoryIds(ids)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition ${
                      allIn ? CHIP_ACTIVE : CHIP_IDLE
                    }`}
                  >
                    {allIn && <Check className="w-3 h-3" />}
                    <span>{cat.name}</span>
                  </button>
                );
              })}
            </div>

            <div className="pt-1 border-t border-[#F0EBE3]">
              <button
                type="button"
                onClick={() => setShowBulkGrid((v) => !v)}
                className="w-full flex items-center justify-between py-1 text-[#57534E] hover:text-[#1C1917] font-medium cursor-pointer"
              >
                <span>Elegir gustos uno por uno</span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showBulkGrid ? 'rotate-180' : ''}`} />
              </button>
              {showBulkGrid && (
                <div className="max-h-40 overflow-y-auto pt-1.5 space-y-2">
                  {bulkGroupedByCat.map(({ cat, items }) => (
                    <div key={cat.id} className="space-y-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-[#78716C]">{cat.name}</div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1">
                        {items.map((p) => {
                          const checked = bulkSelectedSet.has(p.id);
                          return (
                            <label
                              key={p.id}
                              className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border cursor-pointer truncate ${
                                checked ? 'bg-[#FAF8F5] border-[#292524] font-medium' : 'bg-white border-[#EFEAE2]'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleBulkProduct(p.id)}
                                className="accent-[#292524] shrink-0"
                              />
                              <span className="truncate">{p.name}</span>
                              <span className="ml-auto text-[10px] text-[#78716C] tabular-nums shrink-0">{fmtMoney(p[bulkValueField])}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 2. Nuevo precio / Nuevo costo */}
          <div className="space-y-2 p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
            <span className="font-semibold text-[#1C1917] block">
              {bulkForm.targetField === 'franchise_cost' ? '2. Nuevo costo' : '2. Nuevo precio'}
            </span>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Modo</label>
                <select value={bulkForm.mode} onChange={(e) => { setBulkForm((f) => ({ ...f, mode: e.target.value })); setBulkPreview(null); setBulkExcludedIds([]); }} className="w-full px-2 py-1.5 rounded-lg border border-[#E4DDD3] bg-white">
                  <option value="fixed">Fijo ($)</option>
                  <option value="percent">%</option>
                  <option value="delta">Sumar ($)</option>
                </select>
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Valor</label>
                <input type="number" value={bulkForm.value} onChange={(e) => { setBulkForm((f) => ({ ...f, value: e.target.value })); setBulkPreview(null); setBulkExcludedIds([]); }} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white font-semibold tabular-nums" />
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Redondear</label>
                <input
                  type="number"
                  disabled={bulkForm.mode !== 'percent'}
                  value={bulkForm.roundTo}
                  onChange={(e) => { setBulkForm((f) => ({ ...f, roundTo: e.target.value })); setBulkPreview(null); setBulkExcludedIds([]); }}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white tabular-nums disabled:opacity-45"
                />
              </div>
            </div>
          </div>

          <button type="button" onClick={runBulkPreview} className="w-full py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:border-[#292524] font-medium cursor-pointer transition">
            Vista previa
          </button>

          {bulkPreview && (
            <div className="max-h-[180px] overflow-y-auto border border-[#E4DDD3] rounded-xl divide-y divide-[#F0EBE3]">
              {bulkPreview.items.length === 0 ? (
                <div className="py-4 text-center text-[#A8A29E]">No hay productos seleccionados.</div>
              ) : bulkPreview.items.map((i) => {
                const included = !bulkExcludedSet.has(i.id);
                return (
                  <label
                    key={i.id}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 cursor-pointer ${
                      included ? 'bg-white' : 'bg-[#FAF8F5] opacity-55 line-through'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={included}
                        onChange={() => {
                          setBulkExcludedIds((prev) => (prev.includes(i.id) ? prev.filter((x) => x !== i.id) : [...prev, i.id]));
                        }}
                        className="accent-[#292524] shrink-0"
                      />
                      <span className="font-medium truncate">{i.name}</span>
                    </span>
                    <span className="tabular-nums shrink-0">{fmtMoney(i.oldPrice)} → <strong className="text-[#15803D]">{fmtMoney(i.newPrice)}</strong></span>
                  </label>
                );
              })}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setBulkOpen(false)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">Cancelar</button>
            <button
              type="button"
              disabled={!bulkPreview || checkedPreviewIds.length === 0}
              onClick={applyBulkPrice}
              className="px-4 py-2 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              Aplicar a {checkedPreviewIds.length} {checkedPreviewIds.length === 1 ? 'producto' : 'productos'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Delete Product Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Eliminar producto"
        maxWidth="max-w-sm"
        borderCls="border-[#FECACA]"
      >
        {deleteTarget && (
          <div className="space-y-3 text-xs">
            <p className="text-[#44403C]">
              ¿Querés eliminar definitivamente <strong>{deleteTarget.name}</strong>? Solo es posible si no tiene ventas registradas; si ya se vendió, usá <strong>Ocultar</strong>.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">Cancelar</button>
              <button type="button" onClick={confirmDeleteProduct} className="px-4 py-2 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] text-white font-semibold cursor-pointer">Eliminar</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Smart Promo Editor Modal */}
      <PromoEditorModal
        open={Boolean(promoModal)}
        onClose={() => setPromoModal(null)}
        initialPromo={promoModal?.promo || null}
        products={products}
        categories={categories}
        onSaved={load}
      />

      {/* AI Price List Modal (only mounted/triggered when AI is enabled) */}
      {aiEnabled && (
        <PriceListAiModal
          open={priceListAiOpen}
          onClose={() => setPriceListAiOpen(false)}
          categories={categories}
          onApplied={load}
        />
      )}
    </div>
  );
}
