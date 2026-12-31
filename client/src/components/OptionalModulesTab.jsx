import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Copy, Edit2, Plus, Sparkles, Trash2, Tv, Users, X } from 'lucide-react';
import QRCode from 'qrcode';
import { apiFetch } from '../lib/api.js';
import { fmtMoney, fmtShortMoney } from '../lib/format.js';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { InfoTip, Modal, Switch } from './ui.jsx';

const OPENAI_PRESETS = ['gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-6-luna', 'gpt-6.2-sol'];
const GEMINI_PRESETS = ['gemini-2.5-flash', 'gemini-2.5-pro'];
const QR_STATIC_TIP = 'Solo para QRs comerciales (Mercado Pago, Getnet, Nave, etc.). Para transferencias comunes por Alias o CBU dejalo vacío.';

function SmallQrSvg({ value, size = 128 }) {
  const data = useMemo(() => {
    const payload = String(value || '').trim();
    if (!payload) return null;
    try {
      const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
      const count = qr.modules.size;
      const total = count + 4;
      let d = '';
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          if (qr.modules.get(r, c)) d += `M${c + 2},${r + 2}h1v1h-1z`;
        }
      }
      return { total, d };
    } catch {
      return null;
    }
  }, [value]);
  if (!data) return null;
  return (
    <svg viewBox={`0 0 ${data.total} ${data.total}`} width={size} height={size} shapeRendering="crispEdges" className="bg-white border border-[#E4DDD3] rounded-lg">
      <path d={data.d} fill="#000" />
    </svg>
  );
}

function AccordionGroup({ title, activeCount, open, onToggle, children }) {
  return (
    <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-xs overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        className="w-full px-5 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-[#FAF8F5] transition cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="font-semibold text-sm text-[#1C1917]">{title}</h2>
          <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums ${
            activeCount > 0 ? 'bg-[#FFF3EC] text-[#B84323]' : 'bg-[#F5F2EC] text-[#78716C]'
          }`}>
            {activeCount} {activeCount === 1 ? 'activa' : 'activas'}
          </span>
        </div>
        <ChevronDown className={`w-4 h-4 text-[#78716C] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="px-5 pb-4 pt-1 border-t border-[#F0EBE3] space-y-2.5">
          {children}
        </div>
      )}
    </div>
  );
}

export default function OptionalModulesTab({ posForm, onToggle }) {
  const { settings, updateAiSettings } = useSettings();
  const { showToast } = useToast();

  const aiCfg = settings?.ai || { enabled: false, provider: 'openai', model: 'gpt-5.4-mini', doubleVerify: true, hasApiKey: false, apiKeyMasked: '' };
  const [aiForm, setAiForm] = useState({
    provider: aiCfg.provider || 'openai',
    model: aiCfg.model || 'gpt-5.4-mini',
    apiKey: '',
    doubleVerify: aiCfg.doubleVerify !== false
  });
  const [savingAi, setSavingAi] = useState(false);
  const [testingAi, setTestingAi] = useState(false);

  useEffect(() => {
    setAiForm((prev) => ({
      ...prev,
      provider: aiCfg.provider || 'openai',
      model: aiCfg.model || (aiCfg.provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-5.4-mini'),
      doubleVerify: aiCfg.doubleVerify !== false
    }));
  }, [aiCfg.provider, aiCfg.model, aiCfg.doubleVerify]);

  async function toggleAiEnabled(enabled) {
    try {
      await updateAiSettings({ enabled });
      showToast(enabled ? 'Lectura inteligente con IA activada' : 'Lectura inteligente con IA desactivada', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function saveAiConfig(e) {
    e.preventDefault();
    setSavingAi(true);
    try {
      const payload = {
        provider: aiForm.provider,
        model: aiForm.model.trim() || (aiForm.provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-5.4-mini'),
        doubleVerify: aiForm.doubleVerify
      };
      if (aiForm.apiKey.trim()) payload.apiKey = aiForm.apiKey.trim();
      await updateAiSettings(payload);
      setAiForm((prev) => ({ ...prev, apiKey: '' }));
      showToast('Configuración de IA guardada', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setSavingAi(false);
    }
  }

  async function testAiConfig() {
    setTestingAi(true);
    try {
      const res = await apiFetch('/api/ai/test', {
        method: 'POST',
        body: {
          provider: aiForm.provider,
          model: aiForm.model.trim() || (aiForm.provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-5.4-mini'),
          ...(aiForm.apiKey.trim() ? { apiKey: aiForm.apiKey.trim() } : {})
        }
      });
      showToast(res.message || 'Conexión exitosa', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setTestingAi(false);
    }
  }

  const [accounts, setAccounts] = useState([]);
  const [accModal, setAccModal] = useState(null);

  const [channels, setChannels] = useState([]);
  const [chModal, setChModal] = useState(null);

  const [newChip, setNewChip] = useState('');
  const [lanUrls, setLanUrls] = useState([]);

  const [customers, setCustomers] = useState([]);
  const [custModal, setCustModal] = useState(null);

  const g1Active = [posForm.enableMultiAccounts, posForm.enableBarcodeScanner, posForm.enableSalesChannels, posForm.enableDecimalQty].filter(Boolean).length;
  const g2Active = [posForm.enableWhatsappSummary, posForm.enableQuickNotes, posForm.enableScheduledOrders, posForm.enableCustomerDisplay].filter(Boolean).length;
  const g3Active = [posForm.enableCustomers, posForm.enableSupplierLedger, posForm.enableCombos].filter(Boolean).length;

  const [openGroups, setOpenGroups] = useState(() => ({
    payments: g1Active > 0,
    ops: g2Active > 0,
    crm: g3Active > 0
  }));

  const toggleGroup = (key) => setOpenGroups((prev) => ({ ...prev, [key]: !prev[key] }));

  const loadAccounts = useCallback(async () => {
    try { setAccounts(await apiFetch('/api/payment-accounts?includeInactive=true')); } catch { /* ignore */ }
  }, []);
  const loadChannels = useCallback(async () => {
    try { setChannels(await apiFetch('/api/sales-channels?includeInactive=true')); } catch { /* ignore */ }
  }, []);
  const loadCustomers = useCallback(async () => {
    try { setCustomers(await apiFetch('/api/customers?includeInactive=true')); } catch { /* ignore */ }
  }, []);
  const loadLanUrls = useCallback(async () => {
    try {
      const res = await apiFetch('/api/system/lan-urls');
      setLanUrls(res.urls || []);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { if (posForm.enableMultiAccounts) loadAccounts(); }, [posForm.enableMultiAccounts, loadAccounts]);
  useEffect(() => { if (posForm.enableSalesChannels) loadChannels(); }, [posForm.enableSalesChannels, loadChannels]);
  useEffect(() => { if (posForm.enableCustomers) loadCustomers(); }, [posForm.enableCustomers, loadCustomers]);
  useEffect(() => { if (posForm.enableCustomerDisplay) loadLanUrls(); }, [posForm.enableCustomerDisplay, loadLanUrls]);

  // --- Payment accounts ---
  async function saveAccount(e) {
    e.preventDefault();
    const d = accModal.data;
    try {
      const body = { name: d.name, alias: d.alias, cbu: d.cbu, monthlyLimit: Number(d.monthlyLimit) || 0, staticQr: d.staticQr || '', active: Boolean(d.active) };
      if (accModal.mode === 'create') await apiFetch('/api/payment-accounts', { method: 'POST', body });
      else await apiFetch(`/api/payment-accounts/${d.id}`, { method: 'PATCH', body });
      setAccModal(null);
      showToast('Cuenta guardada', { type: 'success' });
      await loadAccounts();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function moveAccount(idx, dir) {
    const swap = idx + dir;
    if (swap < 0 || swap >= accounts.length) return;
    const copy = [...accounts];
    [copy[idx], copy[swap]] = [copy[swap], copy[idx]];
    setAccounts(copy);
    try {
      await apiFetch('/api/payment-accounts/reorder', { method: 'PATCH', body: { orderedIds: copy.map((a) => a.id) } });
    } catch (err) { showToast(err.message, { type: 'error' }); await loadAccounts(); }
  }

  // --- Channels ---
  async function saveChannel(e) {
    e.preventDefault();
    const d = chModal.data;
    try {
      const body = { name: d.name, adjustmentPercent: Number(d.adjustmentPercent) || 0, active: Boolean(d.active) };
      if (chModal.mode === 'create') await apiFetch('/api/sales-channels', { method: 'POST', body });
      else await apiFetch(`/api/sales-channels/${d.id}`, { method: 'PATCH', body });
      setChModal(null);
      showToast('Canal guardado', { type: 'success' });
      await loadChannels();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function moveChannel(idx, dir) {
    const swap = idx + dir;
    if (swap < 0 || swap >= channels.length) return;
    const copy = [...channels];
    [copy[idx], copy[swap]] = [copy[swap], copy[idx]];
    setChannels(copy);
    try {
      await apiFetch('/api/sales-channels/reorder', { method: 'PATCH', body: { orderedIds: copy.map((c) => c.id) } });
    } catch (err) { showToast(err.message, { type: 'error' }); await loadChannels(); }
  }

  // --- Quick note chips ---
  const chips = Array.isArray(posForm.quickNoteChips) ? posForm.quickNoteChips : [];
  async function addQuickChip(e) {
    e.preventDefault();
    const clean = newChip.trim();
    if (!clean || chips.includes(clean)) return;
    setNewChip('');
    await onToggle({ quickNoteChips: [...chips, clean] });
  }

  // --- Customers ---
  async function saveCustomer(e) {
    e.preventDefault();
    const d = custModal.data;
    try {
      const body = { name: d.name, phone: d.phone, address: d.address, notes: d.notes, stampsCount: Number(d.stampsCount) || 0 };
      if (custModal.mode === 'create') await apiFetch('/api/customers', { method: 'POST', body });
      else await apiFetch(`/api/customers/${d.id}`, { method: 'PATCH', body });
      setCustModal(null);
      showToast('Cliente guardado', { type: 'success' });
      await loadCustomers();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  const turneroUrl = lanUrls[0] || `${window.location.origin}/turnero`;

  return (
    <div className="max-w-2xl mx-auto space-y-3 text-xs">
      {/* CORE: Reglas del local (Owner only) */}
      <div className="bg-white border border-[#E4DDD3] rounded-2xl p-5 shadow-xs space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-sm text-[#1C1917]">Reglas del local</h2>
          <span className="text-[11px] text-[#78716C]">Solo Dueño</span>
        </div>
        <div className="divide-y divide-[#F0EBE3] border border-[#EFEAE2] rounded-xl px-3">
          {[
            {
              key: 'consignmentMode',
              title: 'Modo Consignación',
              tip: 'Muestra Rendición a Franquicia en Reportes y campos de costo en Catálogo.'
            },
            {
              key: 'allowNegativeStock',
              title: 'Permitir vender con stock en 0',
              tip: 'Avisa en rojo pero deja cobrar; el stock queda negativo hasta cargar el remito.'
            },
            {
              key: 'blindCashClose',
              title: 'Arqueo ciego para empleados',
              tip: 'Oculta totales, esperado y diferencia al rol Empleado en Caja y pedidos.'
            },
            {
              key: 'enableIntelligence',
              title: 'Inteligencia en Reportes',
              tip: 'Activa la pestaña Inteligencia en Reportes y etiquetas de eventos al cerrar caja.'
            }
          ].map((item) => (
            <div key={item.key} className="py-2.5 flex items-center justify-between gap-3">
              <div className="inline-flex items-center gap-1.5">
                <span className="font-medium text-[#1C1917]">{item.title}</span>
                <InfoTip text={item.tip} />
              </div>
              <Switch
                checked={item.key === 'consignmentMode' || item.key === 'allowNegativeStock' ? posForm[item.key] !== false : Boolean(posForm[item.key])}
                onChange={(v) => onToggle({ [item.key]: v })}
                label={item.title}
              />
            </div>
          ))}
        </div>
      </div>

      {/* SECTION LABEL: Extras opcionales */}
      <div className="flex items-center justify-between px-1 pt-1">
        <span className="font-semibold text-[#57534E] uppercase tracking-wider text-[11px]">Extras opcionales</span>
        <span className="text-[#78716C]">Apagados por defecto</span>
      </div>

      {/* GROUP 1: Cobros, Canales y Venta */}
      <AccordionGroup
        title="Cobros, canales y venta"
        activeCount={g1Active}
        open={openGroups.payments}
        onToggle={() => toggleGroup('payments')}
      >
        <div className="border border-[#EFEAE2] rounded-xl p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1.5">
              <span className="font-semibold text-[#1C1917]">Múltiples cuentas de cobro</span>
              <InfoTip text="Rota Alias/CBU/QR estático en Transferencia según tope mensual. Visible en Mostrador con 2+ cuentas activas." />
            </div>
            <Switch checked={Boolean(posForm.enableMultiAccounts)} onChange={(v) => onToggle({ enableMultiAccounts: v })} label="Múltiples cuentas de cobro" />
          </div>
          {posForm.enableMultiAccounts && (
            <div className="pt-2.5 border-t border-[#F0EBE3] space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[#57534E]">Cuentas ({accounts.length})</span>
                <button type="button" onClick={() => setAccModal({ mode: 'create', data: { name: '', alias: '', cbu: '', monthlyLimit: '', staticQr: '', active: true } })} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#292524] text-white font-medium cursor-pointer">
                  <Plus className="w-3.5 h-3.5" /> Nueva cuenta
                </button>
              </div>
              {accounts.map((acc, idx) => (
                <div key={acc.id} className={`p-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${acc.active ? 'bg-[#FAF8F5] border-[#E4DDD3]' : 'opacity-60 border-[#EFEAE2]'}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-semibold">{acc.name}</span>
                      {acc.alias && <code className="px-1.5 py-0.5 rounded bg-white border border-[#E4DDD3] text-[11px]">{acc.alias}</code>}
                      {acc.staticQr && <span className="px-1.5 py-0.5 rounded bg-[#EEF2FF] text-[#3730A3] font-medium text-[11px]">QR</span>}
                      {acc.limitReached && <span className="px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] font-medium text-[11px]">Tope</span>}
                    </div>
                    <div className="text-[11px] text-[#78716C] tabular-nums">
                      Mes: {fmtMoney(acc.monthTotal)}{acc.monthlyLimit > 0 ? ` / ${fmtMoney(acc.monthlyLimit)}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={() => moveAccount(idx, -1)} disabled={idx === 0} className="p-1 rounded border border-[#E4DDD3] bg-white disabled:opacity-30 cursor-pointer"><ArrowUp className="w-3.5 h-3.5" /></button>
                    <button type="button" onClick={() => moveAccount(idx, 1)} disabled={idx === accounts.length - 1} className="p-1 rounded border border-[#E4DDD3] bg-white disabled:opacity-30 cursor-pointer"><ArrowDown className="w-3.5 h-3.5" /></button>
                    <button type="button" onClick={() => setAccModal({ mode: 'edit', data: { ...acc, monthlyLimit: acc.monthlyLimit || '' } })} className="p-1 rounded border border-[#E4DDD3] bg-white cursor-pointer"><Edit2 className="w-3.5 h-3.5" /></button>
                    <Switch checked={acc.active} onChange={async () => { await apiFetch(`/api/payment-accounts/${acc.id}`, { method: 'PATCH', body: { active: !acc.active } }); loadAccounts(); }} label={`Activar ${acc.name}`} />
                    <button type="button" onClick={async () => { await apiFetch(`/api/payment-accounts/${acc.id}`, { method: 'DELETE' }); loadAccounts(); }} className="p-1 rounded border border-[#FECACA] bg-white text-[#B91C1C] cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border border-[#EFEAE2] rounded-xl p-3 flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-[#1C1917]">Lector de código de barras USB</span>
            <InfoTip text="Habilita el campo de código de barras en Catálogo, escaneo en Mostrador (+1 u.) y modo lector en Remitos." />
          </div>
          <Switch checked={Boolean(posForm.enableBarcodeScanner)} onChange={(v) => onToggle({ enableBarcodeScanner: v })} label="Lector de código de barras USB" />
        </div>

        <div className="border border-[#EFEAE2] rounded-xl p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1.5">
              <span className="font-semibold text-[#1C1917]">Canales de venta</span>
              <InfoTip text="Mostrador, WhatsApp o PedidosYa con recargo/descuento opcional y desglose en Reportes." />
            </div>
            <Switch checked={Boolean(posForm.enableSalesChannels)} onChange={(v) => onToggle({ enableSalesChannels: v })} label="Canales de venta" />
          </div>
          {posForm.enableSalesChannels && (
            <div className="pt-2.5 border-t border-[#F0EBE3] space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[#57534E]">Canales ({channels.length})</span>
                <button type="button" onClick={() => setChModal({ mode: 'create', data: { name: '', adjustmentPercent: '0', active: true } })} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#292524] text-white font-medium cursor-pointer">
                  <Plus className="w-3.5 h-3.5" /> Nuevo canal
                </button>
              </div>
              {channels.map((ch, idx) => (
                <div key={ch.id} className={`p-2 rounded-xl border flex items-center justify-between gap-2 ${ch.active ? 'bg-[#FAF8F5] border-[#E4DDD3]' : 'opacity-60 border-[#EFEAE2]'}`}>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{ch.name}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums ${ch.adjustmentPercent > 0 ? 'bg-[#FEF3C7] text-[#92400E]' : ch.adjustmentPercent < 0 ? 'bg-[#DCFCE7] text-[#15803D]' : 'bg-white border border-[#E4DDD3] text-[#78716C]'}`}>
                      {ch.adjustmentPercent > 0 ? `+${ch.adjustmentPercent}% recargo` : ch.adjustmentPercent < 0 ? `${ch.adjustmentPercent}% desc.` : '0%'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={() => moveChannel(idx, -1)} disabled={idx === 0} className="p-1 rounded border border-[#E4DDD3] bg-white disabled:opacity-30 cursor-pointer"><ArrowUp className="w-3.5 h-3.5" /></button>
                    <button type="button" onClick={() => moveChannel(idx, 1)} disabled={idx === channels.length - 1} className="p-1 rounded border border-[#E4DDD3] bg-white disabled:opacity-30 cursor-pointer"><ArrowDown className="w-3.5 h-3.5" /></button>
                    <button type="button" onClick={() => setChModal({ mode: 'edit', data: { ...ch } })} title="Editar" className="p-1 rounded border border-[#E4DDD3] bg-white cursor-pointer"><Edit2 className="w-3.5 h-3.5" /></button>
                    <Switch checked={ch.active} onChange={async () => { await apiFetch(`/api/sales-channels/${ch.id}`, { method: 'PATCH', body: { active: !ch.active } }); loadChannels(); }} label={`Activar ${ch.name}`} />
                    {ch.name.toLowerCase() !== 'mostrador' && (
                      <button type="button" onClick={async () => { await apiFetch(`/api/sales-channels/${ch.id}`, { method: 'DELETE' }); loadChannels(); }} className="p-1 rounded border border-[#FECACA] bg-white text-[#B91C1C] cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border border-[#EFEAE2] rounded-xl p-3 flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-[#1C1917]">Venta por peso / decimales (Kg)</span>
            <InfoTip text="Habilita la unidad Kg en Catálogo para vender con decimales solo en productos marcados como Kg." />
          </div>
          <Switch checked={Boolean(posForm.enableDecimalQty)} onChange={(v) => onToggle({ enableDecimalQty: v })} label="Venta por peso / decimales" />
        </div>
      </AccordionGroup>

      {/* GROUP 2: Operación del Local */}
      <AccordionGroup
        title="Operación del local"
        activeCount={g2Active}
        open={openGroups.ops}
        onToggle={() => toggleGroup('ops')}
      >
        <div className="border border-[#EFEAE2] rounded-xl p-3 flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-[#1C1917]">Resumen de cierre para WhatsApp</span>
            <InfoTip text="Botón en Caja para copiar ventas, medios, gastos, diferencia y top 5 variedades del turno." />
          </div>
          <Switch checked={Boolean(posForm.enableWhatsappSummary)} onChange={(v) => onToggle({ enableWhatsappSummary: v })} label="Resumen de cierre para WhatsApp" />
        </div>

        <div className="border border-[#EFEAE2] rounded-xl p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1.5">
              <span className="font-semibold text-[#1C1917]">Chips de notas rápidas</span>
              <InfoTip text='Etiquetas de 1 click dentro de "Cliente / Nota" en el carrito (ej. Bien doradas, Poco picante).' />
            </div>
            <Switch checked={Boolean(posForm.enableQuickNotes)} onChange={(v) => onToggle({ enableQuickNotes: v })} label="Chips de notas rápidas" />
          </div>
          {posForm.enableQuickNotes && (
            <div className="pt-2 border-t border-[#F0EBE3] space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {chips.map((c) => (
                  <span key={c} className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[#FAF8F5] border border-[#E4DDD3] text-[#44403C]">
                    {c}
                    <button type="button" onClick={() => onToggle({ quickNoteChips: chips.filter((x) => x !== c) })} className="text-[#A8A29E] hover:text-[#B91C1C] cursor-pointer"><X className="w-3 h-3" /></button>
                  </span>
                ))}
              </div>
              <form onSubmit={addQuickChip} className="flex gap-1.5">
                <input value={newChip} onChange={(e) => setNewChip(e.target.value)} placeholder="Nueva etiqueta..." className="flex-1 px-2.5 py-1.5 rounded-lg border border-[#D6CFC5]" />
                <button type="submit" className="px-3 py-1.5 rounded-lg bg-[#292524] text-white font-medium cursor-pointer">Agregar</button>
              </form>
            </div>
          )}
        </div>

        <div className="border border-[#EFEAE2] rounded-xl p-3 flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-[#1C1917]">Encargos / Pedidos programados</span>
            <InfoTip text="Agrega la pestaña Encargos con hora de retiro, cuenta regresiva y alerta cuando faltan ≤ 20 min." />
          </div>
          <Switch checked={Boolean(posForm.enableScheduledOrders)} onChange={(v) => onToggle({ enableScheduledOrders: v })} label="Encargos / Pedidos programados" />
        </div>

        <div className="border border-[#EFEAE2] rounded-xl p-3 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1.5">
              <Tv className="w-3.5 h-3.5 text-[#57534E]" />
              <span className="font-semibold text-[#1C1917]">Turnero de pantalla (/turnero)</span>
              <InfoTip text="Pantalla pública local sin PIN para TV/tablet mostrando EN HORNO y LISTO PARA RETIRAR." />
            </div>
            <Switch checked={Boolean(posForm.enableCustomerDisplay)} onChange={(v) => onToggle({ enableCustomerDisplay: v })} label="Turnero de pantalla" />
          </div>
          {posForm.enableCustomerDisplay && (
            <div className="pt-2 border-t border-[#F0EBE3] flex flex-wrap items-center gap-3">
              <SmallQrSvg value={turneroUrl} size={96} />
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="text-[#57534E]">Abrí este link en una tablet/TV en el mismo Wi-Fi:</div>
                <code className="block px-2.5 py-1.5 rounded-lg bg-[#FAF8F5] border border-[#E4DDD3] break-all">{turneroUrl}</code>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(turneroUrl);
                    showToast('URL del turnero copiada', { type: 'success' });
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E4DDD3] bg-white font-medium cursor-pointer"
                >
                  <Copy className="w-3 h-3" /> Copiar link
                </button>
              </div>
            </div>
          )}
        </div>
      </AccordionGroup>

      {/* GROUP 3: Clientes, Proveedores y Combos */}
      <AccordionGroup
        title="Clientes, proveedores y combos"
        activeCount={g3Active}
        open={openGroups.crm}
        onToggle={() => toggleGroup('crm')}
      >
        <div className="border border-[#EFEAE2] rounded-xl p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-[#57534E]" />
              <span className="font-semibold text-[#1C1917]">Libreta de clientes frecuentes</span>
              <InfoTip text='Autocompletado en Mostrador, botón "Lo de siempre" y contador local de sellos.' />
            </div>
            <Switch checked={Boolean(posForm.enableCustomers)} onChange={(v) => onToggle({ enableCustomers: v })} label="Libreta de clientes frecuentes" />
          </div>
          {posForm.enableCustomers && (
            <div className="pt-2 border-t border-[#F0EBE3] space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-[#57534E]">Clientes ({customers.length})</span>
                <button type="button" onClick={() => setCustModal({ mode: 'create', data: { name: '', phone: '', address: '', notes: '', stampsCount: 0 } })} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#292524] text-white font-medium cursor-pointer">
                  <Plus className="w-3.5 h-3.5" /> Nuevo cliente
                </button>
              </div>
              <div className="max-h-48 overflow-y-auto space-y-1">
                {customers.map((c) => (
                  <div key={c.id} className="p-2 rounded-lg bg-[#FAF8F5] border border-[#E4DDD3] flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-semibold">{c.name}</span>
                      {c.phone && <span className="text-[#78716C]"> · {c.phone}</span>}
                      <span className="ml-2 px-1.5 py-0.5 rounded bg-white border border-[#E4DDD3] text-[10px] font-medium">{c.stampsCount} sellos</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button type="button" onClick={() => setCustModal({ mode: 'edit', data: { ...c } })} className="p-1 rounded border border-[#E4DDD3] bg-white cursor-pointer"><Edit2 className="w-3 h-3" /></button>
                      <button type="button" onClick={async () => { await apiFetch(`/api/customers/${c.id}`, { method: 'DELETE' }); loadCustomers(); }} className="p-1 rounded border border-[#FECACA] bg-white text-[#B91C1C] cursor-pointer"><Trash2 className="w-3 h-3" /></button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="border border-[#EFEAE2] rounded-xl p-3 flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-[#1C1917]">Cuenta corriente de proveedores</span>
            <InfoTip text="Seguimiento de remitos Pagado / Pendiente y deuda acumulada por proveedor en Stock." />
          </div>
          <Switch checked={Boolean(posForm.enableSupplierLedger)} onChange={(v) => onToggle({ enableSupplierLedger: v })} label="Cuenta corriente de proveedores" />
        </div>

        <div className="border border-[#EFEAE2] rounded-xl p-3 flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-[#1C1917]">Combos y promos armables</span>
            <InfoTip text="Habilita la pestaña Combos en Catálogo y chips rápidos en Mostrador descontando el stock real de cada producto." />
          </div>
          <Switch checked={Boolean(posForm.enableCombos)} onChange={(v) => onToggle({ enableCombos: v })} label="Combos y promos armables" />
        </div>
      </AccordionGroup>

      {/* AI ASSISTANT (100% optional, Owner only, OFF by default) */}
      <div className="bg-white border border-[#E4DDD3] rounded-2xl p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-[#D95D39]" />
            <span className="font-semibold text-sm text-[#1C1917]">Lectura inteligente con IA (API Key propia)</span>
            <InfoTip text="100% opcional (apagado por defecto). Permite leer fotos de remitos, conteo de freezer, listas de precios, tickets de gastos y pedidos de WhatsApp con tu propia API Key de OpenAI o Google Gemini." />
          </div>
          <Switch
            checked={Boolean(aiCfg.enabled)}
            onChange={toggleAiEnabled}
            label="Lectura inteligente con IA (API Key propia)"
          />
        </div>

        {aiCfg.enabled && (
          <form onSubmit={saveAiConfig} className="pt-3 border-t border-[#F0EBE3] space-y-3">
            <div className="grid grid-cols-2 gap-1.5 bg-[#F5F2EC] p-0.5 rounded-xl">
              {[
                { id: 'openai', label: 'OpenAI (ChatGPT)' },
                { id: 'gemini', label: 'Google Gemini' }
              ].map((prov) => (
                <button
                  key={prov.id}
                  type="button"
                  onClick={() => setAiForm((f) => ({
                    ...f,
                    provider: prov.id,
                    model: prov.id === 'gemini' ? 'gemini-2.5-flash' : 'gpt-5.4-mini'
                  }))}
                  className={`py-1.5 rounded-lg font-medium cursor-pointer transition ${
                    aiForm.provider === prov.id ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                  }`}
                >
                  {prov.label}
                </button>
              ))}
            </div>

            <div className="space-y-1.5">
              <label className="font-medium text-[#57534E] block">Modelo</label>
              <div className="flex flex-wrap gap-1.5">
                {(aiForm.provider === 'gemini' ? GEMINI_PRESETS : OPENAI_PRESETS).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setAiForm((f) => ({ ...f, model: m }))}
                    className={`px-2.5 py-1 rounded-lg border font-mono text-[11px] cursor-pointer ${
                      aiForm.model === m
                        ? 'bg-[#292524] text-white border-[#292524]'
                        : 'bg-[#FAF8F5] text-[#44403C] border-[#E4DDD3] hover:border-[#292524]'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={aiForm.model}
                onChange={(e) => setAiForm((f) => ({ ...f, model: e.target.value }))}
                placeholder="Modelo personalizado..."
                className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] font-mono text-[11px]"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="font-medium text-[#57534E]">
                  API Key ({aiForm.provider === 'gemini' ? 'Google AI Studio' : 'OpenAI'})
                </label>
                {aiCfg.hasApiKey && (
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full bg-[#DCFCE7] text-[#15803D] font-mono text-[11px]">
                      Guardada {aiCfg.apiKeyMasked || '••••'}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        await updateAiSettings({ clearApiKey: true });
                        showToast('API Key eliminada', { type: 'success' });
                      }}
                      className="text-[#B91C1C] hover:underline cursor-pointer text-[11px]"
                    >
                      Borrar key
                    </button>
                  </div>
                )}
              </div>
              <input
                type="password"
                autoComplete="off"
                value={aiForm.apiKey}
                onChange={(e) => setAiForm((f) => ({ ...f, apiKey: e.target.value }))}
                placeholder={aiCfg.hasApiKey ? 'Dejá vacío para mantener la API Key actual (••••)' : 'Pegá tu API Key (nunca se muestra ni se guarda en logs)'}
                className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] font-mono text-[11px]"
              />
            </div>

            <div className="flex items-center justify-between gap-3 py-1">
              <div className="inline-flex items-center gap-1.5">
                <span className="font-medium text-[#1C1917]">Doble verificación (2 pasadas)</span>
                <InfoTip text="En Remitos y Conteo de Freezer, la IA lee las fotos dos veces de forma independiente. Las filas que coinciden se marcan en verde (Verificado ✓) y las diferencias en amarillo para revisar." />
              </div>
              <Switch
                checked={Boolean(aiForm.doubleVerify)}
                onChange={(v) => setAiForm((f) => ({ ...f, doubleVerify: v }))}
                label="Doble verificación (2 pasadas)"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={testingAi || (!aiForm.apiKey.trim() && !aiCfg.hasApiKey)}
                onClick={testAiConfig}
                className="px-3 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:bg-white font-medium cursor-pointer disabled:opacity-45"
              >
                {testingAi ? 'Probando...' : 'Probar conexión'}
              </button>
              <button
                type="submit"
                disabled={savingAi}
                className="px-4 py-1.5 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-45"
              >
                {savingAi ? 'Guardando...' : 'Guardar IA'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Account modal */}
      <Modal open={Boolean(accModal)} onClose={() => setAccModal(null)} title={accModal?.mode === 'create' ? 'Nueva cuenta de cobro' : 'Editar cuenta'} maxWidth="max-w-md">
        {accModal && (
          <form onSubmit={saveAccount} className="space-y-2.5 text-xs">
            <input required placeholder="Ej: Cuenta 1 (Local)" value={accModal.data.name} onChange={(e) => setAccModal({ ...accModal, data: { ...accModal.data, name: e.target.value } })} className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]" />
            <div className="grid grid-cols-2 gap-2">
              <input placeholder="local.empanadas.mp" value={accModal.data.alias} onChange={(e) => setAccModal({ ...accModal, data: { ...accModal.data, alias: e.target.value } })} className="px-3 py-2 rounded-lg border border-[#D6CFC5]" />
              <div>
                <input type="number" min="0" step="1000" placeholder="0 = sin tope" value={accModal.data.monthlyLimit} onChange={(e) => setAccModal({ ...accModal, data: { ...accModal.data, monthlyLimit: e.target.value } })} className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] tabular-nums" />
                {Number(accModal.data.monthlyLimit) > 0 && <div className="text-[11px] text-[#78716C] mt-0.5">{fmtShortMoney(accModal.data.monthlyLimit)}</div>}
              </div>
            </div>
            <input placeholder="CBU / CVU" value={accModal.data.cbu} onChange={(e) => setAccModal({ ...accModal, data: { ...accModal.data, cbu: e.target.value } })} className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] font-mono" />
            <div className="space-y-1">
              <label className="font-medium text-[#57534E] inline-flex items-center gap-1">
                Texto QR estático (opcional) <InfoTip text={QR_STATIC_TIP} />
              </label>
              <textarea rows={3} placeholder="Solo para QRs comerciales (Mercado Pago, Getnet, Nave). Dejalo vacío para Alias/CBU." value={accModal.data.staticQr} onChange={(e) => setAccModal({ ...accModal, data: { ...accModal.data, staticQr: e.target.value } })} className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] font-mono text-[11px]" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAccModal(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] cursor-pointer">Cancelar</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Guardar</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Channel modal */}
      <Modal open={Boolean(chModal)} onClose={() => setChModal(null)} title={chModal?.mode === 'create' ? 'Nuevo canal de venta' : 'Editar canal de venta'} maxWidth="max-w-sm">
        {chModal && (
          <form onSubmit={saveChannel} className="space-y-2.5 text-xs">
            <input required placeholder="Ej: PedidosYa" value={chModal.data.name} onChange={(e) => setChModal({ ...chModal, data: { ...chModal.data, name: e.target.value } })} className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]" />
            <input type="number" step="0.5" min="-100" max="200" placeholder="0 (ej. 15 o -10)" value={chModal.data.adjustmentPercent} onChange={(e) => setChModal({ ...chModal, data: { ...chModal.data, adjustmentPercent: e.target.value } })} className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] tabular-nums" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setChModal(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] cursor-pointer">Cancelar</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Guardar</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Customer modal */}
      <Modal open={Boolean(custModal)} onClose={() => setCustModal(null)} title={custModal?.mode === 'create' ? 'Nuevo cliente' : 'Editar cliente'} maxWidth="max-w-sm">
        {custModal && (
          <form onSubmit={saveCustomer} className="space-y-2.5 text-xs">
            <input required placeholder="Nombre *" value={custModal.data.name} onChange={(e) => setCustModal({ ...custModal, data: { ...custModal.data, name: e.target.value } })} className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]" />
            <input placeholder="Teléfono / WhatsApp" value={custModal.data.phone} onChange={(e) => setCustModal({ ...custModal, data: { ...custModal.data, phone: e.target.value } })} className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]" />
            <input placeholder="Dirección" value={custModal.data.address} onChange={(e) => setCustModal({ ...custModal, data: { ...custModal.data, address: e.target.value } })} className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]" />
            <input placeholder="Notas" value={custModal.data.notes} onChange={(e) => setCustModal({ ...custModal, data: { ...custModal.data, notes: e.target.value } })} className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCustModal(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] cursor-pointer">Cancelar</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Guardar</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
