import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Trash2,
  Wifi
} from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtShortMoney } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { InfoTip, Modal, Switch } from './ui.jsx';

const STEPS = [
  { n: 1, label: '1. Local y PINs' },
  { n: 2, label: '2. Stock y cajas' },
  { n: 3, label: '3. Mostrador' },
  { n: 4, label: '4. Extras' },
  { n: 5, label: '5. Impresora' }
];

const EXCLUDED_EMPANADA_SLUGS = new Set(['pizzas', 'bebidas']);

export default function OnboardingWizardModal({ open, onClose, onNavigate }) {
  const { user } = useAuth();
  const { settings, updateShopSettings, updatePosSettings, updatePrinterSettings } = useSettings();
  const { showToast } = useToast();

  const [step, setStep] = useState(1);
  const [saving, setSaving] = useState(false);

  // Step 1: Shop & PINs
  const [shopForm, setShopForm] = useState({
    name: '',
    phone: '',
    instagram: '',
    footerMessage: '¡Gracias por su compra!'
  });
  const [ownerPin, setOwnerPin] = useState('');
  const [employeePin, setEmployeePin] = useState('');
  const [users, setUsers] = useState([]);

  // Step 2: Categories & Stock rules
  const [categories, setCategories] = useState([]);
  const [initialCatBoxes, setInitialCatBoxes] = useState({});
  const [empanadaBulkBox, setEmpanadaBulkBox] = useState('48');

  // Steps 2, 3, 4: POS settings draft
  const [posDraft, setPosDraft] = useState({});

  // Step 4: Quick payment accounts
  const [accounts, setAccounts] = useState([]);
  const [newAcc, setNewAcc] = useState({ name: '', alias: '', cbu: '', monthlyLimit: '', staticQr: '' });
  const [creatingAcc, setCreatingAcc] = useState(false);

  // Step 5: Printer quick setup
  const [printerDraft, setPrinterDraft] = useState({});
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [testingPrint, setTestingPrint] = useState(false);

  const loadAccounts = useCallback(async () => {
    try {
      const list = await apiFetch('/api/payment-accounts?includeInactive=true');
      setAccounts(list || []);
    } catch {
      setAccounts([]);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setOwnerPin('');
    setEmployeePin('');
    setScanResult(null);
    setNewAcc({ name: '', alias: '', cbu: '', monthlyLimit: '', staticQr: '' });

    setShopForm({
      name: settings?.shop?.name || '',
      phone: settings?.shop?.phone || '',
      instagram: settings?.shop?.instagram || '',
      footerMessage: settings?.shop?.footerMessage || '¡Gracias por su compra!'
    });
    setPosDraft({ ...(settings?.pos || {}) });
    setPrinterDraft({ ...(settings?.printer || {}) });

    Promise.all([
      apiFetch('/api/users').catch(() => []),
      apiFetch('/api/categories').catch(() => []),
      apiFetch('/api/payment-accounts?includeInactive=true').catch(() => [])
    ]).then(([userList, catList, accList]) => {
      setUsers(userList || []);
      const cats = (catList || []).map((c) => ({
        ...c,
        defaultUnitsPerBox: Math.max(1, Number(c.defaultUnitsPerBox) || 48)
      }));
      setCategories(cats);
      const map = {};
      for (const c of cats) map[c.id] = c.defaultUnitsPerBox;
      setInitialCatBoxes(map);
      setAccounts(accList || []);
    });
    // Hydrate once on modal open so navigating steps never resets edits
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const ownerUser = users.find((u) => u.id === user?.id) || users.find((u) => u.role === 'owner');
  const employeeUser = users.find((u) => u.role === 'employee');

  function patchPos(patch) {
    setPosDraft((prev) => ({ ...prev, ...patch }));
  }

  function applyEmpanadaBulk() {
    const val = Math.max(1, Math.floor(Number(empanadaBulkBox) || 48));
    setCategories((prev) => prev.map((c) => {
      const slug = String(c.slug || '').toLowerCase();
      if (EXCLUDED_EMPANADA_SLUGS.has(slug)) return c;
      return { ...c, defaultUnitsPerBox: val };
    }));
    showToast(`Categorías de empanadas ajustadas a ${val} por caja`, { type: 'success', duration: 1800 });
  }

  async function persistStep1() {
    const nextShop = {
      ...(settings?.shop || {}),
      name: shopForm.name.trim() || settings?.shop?.name || 'Mi Local',
      phone: shopForm.phone.trim(),
      instagram: shopForm.instagram.trim(),
      footerMessage: shopForm.footerMessage.trim() || '¡Gracias por su compra!'
    };
    await updateShopSettings(nextShop);

    if (ownerPin.trim()) {
      if (ownerPin.trim().length < 4) throw new Error('El PIN de Dueño debe tener entre 4 y 6 dígitos.');
      if (ownerUser) {
        await apiFetch(`/api/users/${ownerUser.id}`, { method: 'PATCH', body: { pin: ownerPin.trim() } });
        setOwnerPin('');
      }
    }
    if (employeePin.trim()) {
      if (employeePin.trim().length < 4) throw new Error('El PIN de Empleado debe tener entre 4 y 6 dígitos.');
      if (employeeUser) {
        await apiFetch(`/api/users/${employeeUser.id}`, { method: 'PATCH', body: { pin: employeePin.trim() } });
        setEmployeePin('');
      }
    }
  }

  async function persistCategories() {
    const changed = categories.filter(
      (c) => Number(c.defaultUnitsPerBox) > 0 && Number(c.defaultUnitsPerBox) !== Number(initialCatBoxes[c.id])
    );
    if (changed.length === 0) return;
    await Promise.all(
      changed.map((c) =>
        apiFetch(`/api/categories/${c.id}`, {
          method: 'PATCH',
          body: { defaultUnitsPerBox: Math.max(1, Math.floor(Number(c.defaultUnitsPerBox) || 48)) }
        })
      )
    );
    const updatedMap = { ...initialCatBoxes };
    for (const c of changed) updatedMap[c.id] = Math.max(1, Math.floor(Number(c.defaultUnitsPerBox) || 48));
    setInitialCatBoxes(updatedMap);
  }

  async function persistPos(extraPatch = {}) {
    const merged = { ...posDraft, ...extraPatch };
    if (!merged.showKeyboardBlock && !merged.showCardsBlock) {
      merged.showKeyboardBlock = true;
    }
    await updatePosSettings(merged);
  }

  async function persistPrinter() {
    await updatePrinterSettings({
      ...printerDraft,
      autoPrintCustomer: Boolean(printerDraft.autoPrintCustomer),
      autoPrintKitchen: Boolean(printerDraft.autoPrintKitchen)
    });
  }

  async function handleSaveStepAndNext() {
    setSaving(true);
    try {
      if (step === 1) await persistStep1();
      else if (step === 2) {
        await persistCategories();
        await persistPos({
          consignmentMode: posDraft.consignmentMode !== false,
          allowNegativeStock: posDraft.allowNegativeStock !== false
        });
      } else if (step === 3) {
        await persistPos();
      } else if (step === 4) {
        await persistPos();
      }
      setStep((s) => Math.min(5, s + 1));
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveAllAndExit(redirectPage = null, redirectTab = null, toastText = '¡StockSys configurado y listo!') {
    setSaving(true);
    try {
      await persistStep1();
      await persistCategories();
      await persistPos({ showOnboardingWizard: false });
      await persistPrinter();
      if (toastText) showToast(toastText, { type: 'success' });
      onClose?.();
      if (redirectPage) onNavigate?.(redirectPage, redirectTab);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDismiss() {
    try {
      await updatePosSettings({ showOnboardingWizard: false });
    } catch {
      // Ignore
    }
    onClose?.();
  }

  async function handleCreateQuickAccount(e) {
    e.preventDefault();
    if (!newAcc.name.trim()) return;
    setCreatingAcc(true);
    try {
      await apiFetch('/api/payment-accounts', {
        method: 'POST',
        body: {
          name: newAcc.name.trim(),
          alias: newAcc.alias.trim(),
          cbu: newAcc.cbu.trim(),
          monthlyLimit: Number(newAcc.monthlyLimit) || 0,
          staticQr: newAcc.staticQr.trim(),
          active: true
        }
      });
      setNewAcc({ name: '', alias: '', cbu: '', monthlyLimit: '', staticQr: '' });
      showToast('Cuenta agregada', { type: 'success', duration: 1800 });
      await loadAccounts();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setCreatingAcc(false);
    }
  }

  async function runPrinterScan() {
    setScanning(true);
    setScanResult(null);
    try {
      const res = await apiFetch('/api/printer/discover', { method: 'POST', body: { port: 9100 } });
      setScanResult(res);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setScanning(false);
    }
  }

  async function handleTestPrinter() {
    setTestingPrint(true);
    try {
      const res = await apiFetch('/api/printer/test', { method: 'POST', body: printerDraft });
      showToast(res.result?.sent ? `Prueba enviada (${res.result.target})` : res.result?.message || 'Listo', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setTestingPrint(false);
    }
  }

  const printerMode = printerDraft.mode || 'preview';

  return (
    <Modal
      open={open}
      onClose={handleDismiss}
      title="Asistente de puesta a punto"
      subtitle={`Paso ${step} de 5 · Podés avanzar o saltar a cualquier paso`}
      maxWidth="max-w-2xl"
    >
      <div className="space-y-4 text-xs">
        {/* Clickable 5-step header */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
          {STEPS.map((s) => (
            <button
              key={s.n}
              type="button"
              onClick={() => setStep(s.n)}
              className={`py-1.5 px-2 text-center rounded-lg font-medium border transition cursor-pointer truncate ${
                step === s.n
                  ? 'bg-[#292524] text-white border-[#292524]'
                  : step > s.n
                    ? 'bg-[#DCFCE7] text-[#15803D] border-[#BBF7D0]'
                    : 'bg-[#FAF8F5] text-[#78716C] border-[#E4DDD3] hover:border-[#C9C1B6]'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* STEP 1: Local, Ticket y PINs */}
        {step === 1 && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="sm:col-span-2">
                <label className="font-medium text-[#57534E] block mb-1">Nombre del local</label>
                <input
                  type="text"
                  value={shopForm.name}
                  onChange={(e) => setShopForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="Ej: La Paisanita Empanadas"
                  className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]"
                />
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Teléfono / WhatsApp</label>
                <input
                  type="text"
                  value={shopForm.phone}
                  onChange={(e) => setShopForm((f) => ({ ...f, phone: e.target.value }))}
                  placeholder="Ej: 351-555-0192"
                  className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]"
                />
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Instagram</label>
                <input
                  type="text"
                  value={shopForm.instagram}
                  onChange={(e) => setShopForm((f) => ({ ...f, instagram: e.target.value }))}
                  placeholder="Ej: @milocal"
                  className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="font-medium text-[#57534E] block mb-1">Pie del ticket</label>
                <input
                  type="text"
                  value={shopForm.footerMessage}
                  onChange={(e) => setShopForm((f) => ({ ...f, footerMessage: e.target.value }))}
                  placeholder="¡Gracias por su compra!"
                  className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-[#EFEAE2] grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="font-medium text-[#57534E] inline-flex items-center gap-1 mb-1">
                  PIN Dueño (opcional) <InfoTip text="4 a 6 números. Dejalo vacío para mantener el PIN actual." />
                </label>
                <input
                  type="password"
                  maxLength={6}
                  value={ownerPin}
                  onChange={(e) => setOwnerPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="Mantener actual"
                  className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] tracking-widest"
                />
              </div>
              <div>
                <label className="font-medium text-[#57534E] inline-flex items-center gap-1 mb-1">
                  PIN Empleado (opcional) <InfoTip text="4 a 6 números. Dejalo vacío para mantener el PIN actual." />
                </label>
                <input
                  type="password"
                  maxLength={6}
                  value={employeePin}
                  onChange={(e) => setEmployeePin(e.target.value.replace(/\D/g, ''))}
                  placeholder="Mantener actual"
                  className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] tracking-widest"
                />
              </div>
            </div>
          </div>
        )}

        {/* STEP 2: Stock y Unidades por caja */}
        {step === 2 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
              <div className="inline-flex items-center gap-1.5 font-medium text-[#44403C]">
                <span>Cambiar todas las categorías de empanadas a</span>
                <input
                  type="number"
                  min="1"
                  value={empanadaBulkBox}
                  onChange={(e) => setEmpanadaBulkBox(e.target.value)}
                  className="w-16 text-center px-1.5 py-1 rounded-lg border border-[#D6CFC5] bg-white font-semibold tabular-nums"
                />
                <InfoTip text="Si un producto puntual trae otra cantidad por caja, también podés cambiarlo editando ese producto en Catálogo." />
              </div>
              <button
                type="button"
                onClick={applyEmpanadaBulk}
                className="px-3 py-1.5 rounded-lg bg-[#292524] text-white font-medium cursor-pointer"
              >
                Aplicar
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {categories.map((c) => (
                <div
                  key={c.id}
                  className="p-2.5 rounded-xl border border-[#E4DDD3] bg-white flex items-center justify-between gap-2"
                  style={{ borderLeftWidth: '4px', borderLeftColor: c.color_hex || '#D95D39' }}
                >
                  <span className="font-medium text-[#1C1917] truncate">{c.name}</span>
                  <input
                    type="number"
                    min="1"
                    title={`Por caja: ${c.name}`}
                    value={c.defaultUnitsPerBox}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCategories((prev) => prev.map((x) => (x.id === c.id ? { ...x, defaultUnitsPerBox: val } : x)));
                    }}
                    className="w-14 text-center px-1.5 py-1 rounded-lg border border-[#D6CFC5] font-semibold tabular-nums shrink-0"
                  />
                </div>
              ))}
            </div>

            <div className="divide-y divide-[#F0EBE3] border border-[#EFEAE2] rounded-xl px-3">
              <div className="py-2.5 flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1.5">
                  <span className="font-medium text-[#1C1917]">Modo Consignación / Franquicia</span>
                  <InfoTip text="Muestra Rendición a Franquicia en Reportes y campos de costo en Catálogo." />
                </div>
                <Switch
                  checked={posDraft.consignmentMode !== false}
                  onChange={(v) => patchPos({ consignmentMode: v })}
                  label="Modo Consignación / Franquicia"
                />
              </div>
              <div className="py-2.5 flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1.5">
                  <span className="font-medium text-[#1C1917]">Permitir vender con stock en 0</span>
                  <InfoTip text="Avisa en rojo pero no traba la venta; el stock queda negativo hasta cargar el remito." />
                </div>
                <Switch
                  checked={posDraft.allowNegativeStock !== false}
                  onChange={(v) => patchPos({ allowNegativeStock: v })}
                  label="Permitir vender con stock en 0"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-3 text-[11px] text-[#78716C] pt-1">
              <button
                type="button"
                onClick={() => handleSaveAllAndExit('catalog', null, 'Guardado · Abriendo Catálogo')}
                className="underline hover:text-[#1C1917] cursor-pointer"
              >
                Abrir Catálogo
              </button>
              <button
                type="button"
                onClick={() => handleSaveAllAndExit('settings', 'system', 'Guardado · Abriendo Sistema')}
                className="underline hover:text-[#1C1917] cursor-pointer"
              >
                Limpiar pruebas (Día 0)
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: Mostrador y Alertas */}
        {step === 3 && (
          <div className="space-y-3">
            <div className="divide-y divide-[#F0EBE3] border border-[#EFEAE2] rounded-xl px-3">
              <div className="py-2.5 flex items-center justify-between gap-3">
                <span className="font-medium text-[#1C1917]">Teclado rápido</span>
                <Switch
                  checked={posDraft.showKeyboardBlock !== false}
                  onChange={(v) => patchPos({ showKeyboardBlock: v, ...(!v && !posDraft.showCardsBlock ? { showCardsBlock: true } : {}) })}
                  label="Teclado rápido"
                />
              </div>
              <div className="py-2.5 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium text-[#1C1917]">Tarjetas por color</span>
                  <Switch
                    checked={posDraft.showCardsBlock !== false}
                    onChange={(v) => patchPos({ showCardsBlock: v, ...(!v && !posDraft.showKeyboardBlock ? { showKeyboardBlock: true } : {}) })}
                    label="Tarjetas por color"
                  />
                </div>
                {posDraft.showCardsBlock !== false && (
                  <div className="grid grid-cols-2 gap-1 bg-[#F5F2EC] rounded-lg p-0.5 max-w-xs">
                    <button
                      type="button"
                      onClick={() => patchPos({ cardInputMode: 'click' })}
                      className={`py-1 rounded-md font-medium cursor-pointer ${
                        (posDraft.cardInputMode || 'click') === 'click' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                      }`}
                    >
                      Click +1
                    </button>
                    <button
                      type="button"
                      onClick={() => patchPos({ cardInputMode: 'input' })}
                      className={`py-1 rounded-md font-medium cursor-pointer ${
                        posDraft.cardInputMode === 'input' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                      }`}
                    >
                      Escribir cantidad
                    </button>
                  </div>
                )}
              </div>
              <div className="py-2.5 flex items-center justify-between gap-3">
                <span className="font-medium text-[#1C1917]">Selector Horneadas / Crudas</span>
                <Switch
                  checked={posDraft.showCookingToggle !== false}
                  onChange={(v) => patchPos({ showCookingToggle: v })}
                  label="Selector Horneadas / Crudas"
                />
              </div>
              <div className="py-2.5 flex items-center justify-between gap-3">
                <span className="font-medium text-[#1C1917]">Panel En Horno</span>
                <Switch
                  checked={posDraft.showOvenPanel !== false}
                  onChange={(v) => patchPos({ showOvenPanel: v })}
                  label="Panel En Horno"
                />
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1.5">
                  <span className="font-medium text-[#1C1917]">Alerta de cantidades altas</span>
                  <InfoTip text="Pide confirmar si se tipea ej. 33 en vez de 3." />
                </div>
                <Switch
                  checked={Boolean(posDraft.confirmHighQtyEnabled)}
                  onChange={(v) => patchPos({ confirmHighQtyEnabled: v })}
                  label="Alerta de cantidades altas"
                />
              </div>
              <div className={`flex flex-wrap items-center justify-between gap-2 ${!posDraft.confirmHighQtyEnabled ? 'opacity-45 pointer-events-none' : ''}`}>
                <span className="text-[#57534E]">Avisar si supera:</span>
                <div className="flex items-center gap-1.5">
                  {[6, 12, 18, 24].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => patchPos({ confirmHighQtyThreshold: v })}
                      className={`px-2.5 py-1 rounded-lg border font-medium tabular-nums cursor-pointer ${
                        Number(posDraft.confirmHighQtyThreshold) === v
                          ? 'bg-[#292524] text-white border-[#292524]'
                          : 'bg-white border-[#E4DDD3] text-[#44403C]'
                      }`}
                    >
                      {v}
                    </button>
                  ))}
                  <input
                    type="number"
                    min="1"
                    max="999"
                    value={posDraft.confirmHighQtyThreshold || 12}
                    onChange={(e) => patchPos({ confirmHighQtyThreshold: Number(e.target.value) })}
                    className="w-14 text-center px-2 py-1 rounded-lg border border-[#E4DDD3] bg-white font-semibold tabular-nums"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* STEP 4: Funciones extra (opcionales) */}
        {step === 4 && (
          <div className="space-y-3">
            <div className="divide-y divide-[#F0EBE3] border border-[#EFEAE2] rounded-xl px-3">
              {/* Multi-accounts with inline quick add */}
              <div className="py-2.5 space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="inline-flex items-center gap-1.5">
                    <span className="font-medium text-[#1C1917]">Múltiples cuentas de cobro</span>
                    <InfoTip text="Rota Alias/CBU/QR estático en Transferencia según tope mensual. Visible en Mostrador con 2+ cuentas activas." />
                  </div>
                  <Switch
                    checked={Boolean(posDraft.enableMultiAccounts)}
                    onChange={(v) => patchPos({ enableMultiAccounts: v })}
                    label="Múltiples cuentas de cobro"
                  />
                </div>
                {posDraft.enableMultiAccounts && (
                  <div className="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-2">
                    {accounts.length > 0 && (
                      <div className="space-y-1">
                        {accounts.map((acc) => (
                          <div key={acc.id} className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E4DDD3] flex items-center justify-between gap-2">
                            <div className="min-w-0 truncate">
                              <span className="font-semibold">{acc.name}</span>
                              {acc.alias && <span className="text-[#78716C]"> · {acc.alias}</span>}
                              {acc.monthlyLimit > 0 && <span className="text-[#78716C]"> · Tope {fmtShortMoney(acc.monthlyLimit)}</span>}
                            </div>
                            <button
                              type="button"
                              onClick={async () => {
                                await apiFetch(`/api/payment-accounts/${acc.id}`, { method: 'DELETE' });
                                loadAccounts();
                              }}
                              className="text-[#A8A29E] hover:text-[#B91C1C] p-1 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <form onSubmit={handleCreateQuickAccount} className="space-y-1.5">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                        <input
                          required
                          placeholder="Nombre"
                          value={newAcc.name}
                          onChange={(e) => setNewAcc((a) => ({ ...a, name: e.target.value }))}
                          className="px-2 py-1.5 rounded-lg border border-[#D6CFC5] bg-white"
                        />
                        <input
                          placeholder="Alias"
                          value={newAcc.alias}
                          onChange={(e) => setNewAcc((a) => ({ ...a, alias: e.target.value }))}
                          className="px-2 py-1.5 rounded-lg border border-[#D6CFC5] bg-white"
                        />
                        <input
                          placeholder="CBU / CVU"
                          value={newAcc.cbu}
                          onChange={(e) => setNewAcc((a) => ({ ...a, cbu: e.target.value }))}
                          className="px-2 py-1.5 rounded-lg border border-[#D6CFC5] bg-white font-mono"
                        />
                        <div className="flex gap-1">
                          <input
                            type="number"
                            min="0"
                            placeholder="Tope $"
                            value={newAcc.monthlyLimit}
                            onChange={(e) => setNewAcc((a) => ({ ...a, monthlyLimit: e.target.value }))}
                            className="w-full min-w-0 px-2 py-1.5 rounded-lg border border-[#D6CFC5] bg-white tabular-nums"
                          />
                          <button
                            type="submit"
                            disabled={creatingAcc}
                            className="px-2.5 rounded-lg bg-[#292524] text-white inline-flex items-center justify-center shrink-0 cursor-pointer"
                            title="Agregar cuenta"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          placeholder="Texto QR estático (opcional — solo QRs comerciales)"
                          value={newAcc.staticQr}
                          onChange={(e) => setNewAcc((a) => ({ ...a, staticQr: e.target.value }))}
                          className="flex-1 px-2 py-1.5 rounded-lg border border-[#D6CFC5] bg-white font-mono text-[11px]"
                        />
                        <InfoTip text="Solo para QRs comerciales (Mercado Pago, Getnet, Nave, etc.). Para transferencias comunes por Alias o CBU dejalo vacío." />
                      </div>
                    </form>
                  </div>
                )}
              </div>

              {[
                { key: 'enableDecimalQty', label: 'Venta por peso / decimales (Kg)', tip: 'Permite cargar cantidades como 0.5 kg en productos marcados como Kg.' },
                { key: 'enableSalesChannels', label: 'Canales de venta', tip: 'Mostrador, WhatsApp y PedidosYa con ajuste % opcional.' },
                { key: 'enableBarcodeScanner', label: 'Lector de código de barras USB', tip: 'Permite escanear códigos en Mostrador y Remitos.' },
                { key: 'blindCashClose', label: 'Arqueo ciego para empleados', tip: 'Oculta totales, esperado y diferencia al rol Empleado en Caja y pedidos.' }
              ].map((item) => (
                <div key={item.key} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="inline-flex items-center gap-1.5">
                    <span className="font-medium text-[#1C1917]">{item.label}</span>
                    <InfoTip text={item.tip} />
                  </div>
                  <Switch
                    checked={Boolean(posDraft[item.key])}
                    onChange={(v) => patchPos({ [item.key]: v })}
                    label={item.label}
                  />
                </div>
              ))}
            </div>

            <div className="text-[11px] text-[#78716C] pt-1">
              <button
                type="button"
                onClick={() => handleSaveAllAndExit('settings', 'modules', 'Guardado · Abriendo Funciones')}
                className="underline hover:text-[#1C1917] cursor-pointer"
              >
                Ver todas las funciones en Config → Funciones
              </button>
            </div>
          </div>
        )}

        {/* STEP 5: Impresora rápida */}
        {step === 5 && (
          <div className="space-y-3">
            <div className="divide-y divide-[#F0EBE3] border border-[#EFEAE2] rounded-xl px-3">
              <div className="py-2.5 flex items-center justify-between gap-3">
                <span className="font-medium text-[#1C1917]">Imprimir ticket cliente al cobrar</span>
                <Switch
                  checked={printerDraft.autoPrintCustomer !== false}
                  onChange={(v) => setPrinterDraft((p) => ({ ...p, autoPrintCustomer: v }))}
                  label="Imprimir ticket cliente al cobrar"
                />
              </div>
              <div className="py-2.5 flex items-center justify-between gap-3">
                <span className="font-medium text-[#1C1917]">Imprimir comanda de horno al cobrar</span>
                <Switch
                  checked={Boolean(printerDraft.autoPrintKitchen)}
                  onChange={(v) => setPrinterDraft((p) => ({ ...p, autoPrintKitchen: v }))}
                  label="Imprimir comanda de horno al cobrar"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 bg-[#F5F2EC] p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setPrinterDraft((p) => ({ ...p, mode: 'preview' }))}
                className={`py-2 rounded-lg font-medium cursor-pointer transition ${
                  printerMode === 'preview' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                }`}
              >
                Sin impresora (Vista previa)
              </button>
              <button
                type="button"
                onClick={() => {
                  if (printerMode === 'preview') setPrinterDraft((p) => ({ ...p, mode: 'lan' }));
                  runPrinterScan();
                }}
                className={`py-2 rounded-lg font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition ${
                  printerMode !== 'preview' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                }`}
              >
                <Search className="w-3.5 h-3.5" /> Buscar impresora (Red / USB)
              </button>
            </div>

            {printerMode !== 'preview' && (
              <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-2.5">
                {scanning && (
                  <div className="py-3 text-center text-[#78716C] flex items-center justify-center gap-2">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Buscando impresoras en red y USB...
                  </div>
                )}

                {!scanning && scanResult && (
                  <div className="space-y-2">
                    {scanResult.lan?.length > 0 && (
                      <div className="space-y-1">
                        <div className="font-medium text-[#57534E] flex items-center gap-1"><Wifi className="w-3.5 h-3.5" /> Red (cable)</div>
                        {scanResult.lan.map((d) => {
                          const selected = printerDraft.mode === 'lan' && printerDraft.lanIp === d.ip;
                          return (
                            <button
                              key={d.ip}
                              type="button"
                              onClick={() => setPrinterDraft((p) => ({ ...p, mode: 'lan', lanIp: d.ip, lanPort: d.port || 9100 }))}
                              className={`w-full px-3 py-2 rounded-lg border flex items-center justify-between cursor-pointer ${
                                selected ? 'bg-[#FFF3EC] border-[#D95D39]' : 'bg-white border-[#E4DDD3]'
                              }`}
                            >
                              <span className="font-mono font-semibold">{d.ip}:{d.port || 9100}</span>
                              {selected && <CheckCircle2 className="w-4 h-4 text-[#D95D39]" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {scanResult.usb?.installed?.length > 0 && (
                      <div className="space-y-1">
                        <div className="font-medium text-[#57534E] flex items-center gap-1"><Printer className="w-3.5 h-3.5" /> USB en Windows</div>
                        {scanResult.usb.installed.map((u) => {
                          const selected = (printerDraft.mode === 'usb' || printerDraft.mode === 'electron_silent') && printerDraft.usbPrinterName === u.name;
                          return (
                            <button
                              key={u.name}
                              type="button"
                              onClick={() => setPrinterDraft((p) => ({ ...p, mode: 'usb', usbPrinterName: u.name }))}
                              className={`w-full px-3 py-2 rounded-lg border flex items-center justify-between cursor-pointer ${
                                selected ? 'bg-[#FFF3EC] border-[#D95D39]' : 'bg-white border-[#E4DDD3]'
                              }`}
                            >
                              <span className="font-medium truncate">{u.name}</span>
                              {selected && <CheckCircle2 className="w-4 h-4 text-[#D95D39]" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {(!scanResult.lan?.length && !scanResult.usb?.installed?.length) && (
                      <div className="text-[#78716C]">
                        No se detectaron impresoras automáticamente. Podés cargar la IP abajo o usar <strong>Vista previa</strong>.
                      </div>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap gap-2 items-center">
                  {printerDraft.mode === 'lan' ? (
                    <input
                      type="text"
                      placeholder="IP (ej: 192.168.1.50)"
                      value={printerDraft.lanIp || ''}
                      onChange={(e) => setPrinterDraft((p) => ({ ...p, lanIp: e.target.value }))}
                      className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] bg-white font-mono"
                    />
                  ) : (
                    <input
                      type="text"
                      placeholder="Nombre impresora en Windows"
                      value={printerDraft.usbPrinterName || ''}
                      onChange={(e) => setPrinterDraft((p) => ({ ...p, usbPrinterName: e.target.value }))}
                      className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] bg-white"
                    />
                  )}
                  <button
                    type="button"
                    onClick={handleTestPrinter}
                    disabled={testingPrint}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D6CFC5] bg-white hover:bg-[#F5F2EC] font-medium cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> {testingPrint ? 'Enviando...' : 'Imprimir prueba'}
                  </button>
                </div>
              </div>
            )}

            <div className="text-[11px] text-[#78716C] pt-1">
              <button
                type="button"
                onClick={() => handleSaveAllAndExit('settings', 'printer', 'Guardado · Abriendo Impresora')}
                className="underline hover:text-[#1C1917] cursor-pointer"
              >
                Más opciones avanzadas de impresora
              </button>
            </div>
          </div>
        )}

        {/* Footer navigation */}
        <div className="flex items-center justify-between gap-2 pt-3 border-t border-[#EFEAE2]">
          <button
            type="button"
            disabled={saving}
            onClick={step === 1 ? handleDismiss : () => setStep((s) => Math.max(1, s - 1))}
            className="px-3.5 py-2 rounded-lg border border-[#E4DDD3] bg-white hover:bg-[#FAF8F5] font-medium cursor-pointer"
          >
            {step === 1 ? 'Omitir' : 'Atrás'}
          </button>
          <div className="flex items-center gap-2">
            {step < 5 ? (
              <button
                type="button"
                disabled={saving}
                onClick={handleSaveStepAndNext}
                className="px-4 py-2 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-45"
              >
                {saving ? 'Guardando...' : 'Siguiente'}
              </button>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSaveAllAndExit()}
                className="px-5 py-2 rounded-lg bg-[#15803D] hover:bg-[#166534] text-white font-semibold cursor-pointer disabled:opacity-45"
              >
                {saving ? 'Guardando...' : 'Finalizar'}
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
