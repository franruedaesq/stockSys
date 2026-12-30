import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Database, Plus, RefreshCw, RotateCcw, Save, Trash2 } from 'lucide-react';
import { apiFetch, downloadWithAuth } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { ThermalTicketPreview } from '../components/ReceiptPreviewModal.jsx';
import { Modal, Switch } from '../components/ui.jsx';
import PrinterPage, { SAMPLE_ORDER } from './PrinterPage.jsx';
import OptionalModulesTab from '../components/OptionalModulesTab.jsx';

export default function SettingsPage({ initialTab = 'pos', onOpenOnboarding }) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const isOwner = user?.role === 'owner';
  const { settings, updatePosSettings, updateShopSettings, refreshSettings } = useSettings();

  const [tab, setTab] = useState(isOwner ? initialTab : 'pos');
  const [posForm, setPosForm] = useState(settings.pos);
  const [shopForm, setShopForm] = useState(settings.shop);
  const [mirrorDir, setMirrorDir] = useState(settings.system?.mirrorBackupDir || '');
  const [testingMirror, setTestingMirror] = useState(false);
  const [users, setUsers] = useState([]);
  const [sysInfo, setSysInfo] = useState(null);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [resetModal, setResetModal] = useState(null); // 'day0' | 'empty_catalog' | null
  const [resetPin, setResetPin] = useState('');
  const [resetting, setResetting] = useState(false);
  const [newUser, setNewUser] = useState({ name: '', pin: '' });
  const [pinDrafts, setPinDrafts] = useState({});

  useEffect(() => {
    setTab(isOwner ? initialTab : 'pos');
  }, [initialTab, isOwner]);

  const loadOwnerData = useCallback(async () => {
    if (!isOwner) return;
    try {
      const [list, info] = await Promise.all([
        apiFetch('/api/users'),
        apiFetch('/api/system/info')
      ]);
      setUsers(list);
      setSysInfo(info);
    } catch {
      // Ignore
    }
  }, [isOwner]);

  useEffect(() => {
    setPosForm(settings.pos);
    setShopForm(settings.shop);
    setMirrorDir(settings.system?.mirrorBackupDir || '');
  }, [settings]);

  async function saveMirrorDir(e) {
    e.preventDefault();
    try {
      await apiFetch('/api/settings/system', { method: 'PUT', body: { mirrorBackupDir: mirrorDir } });
      await refreshSettings?.();
      showToast('Carpeta espejo guardada', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function testMirrorDir() {
    setTestingMirror(true);
    try {
      const res = await apiFetch('/api/system/test-mirror', { method: 'POST', body: { mirrorBackupDir: mirrorDir } });
      showToast(res.message, { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setTestingMirror(false);
    }
  }

  useEffect(() => {
    loadOwnerData();
  }, [loadOwnerData]);

  // Auto-save POS toggles immediately with toast
  async function savePosPatch(patch) {
    const prev = posForm;
    const optimistic = { ...posForm, ...patch };
    setPosForm(optimistic);
    try {
      const saved = await updatePosSettings(patch);
      setPosForm(saved);
      showToast('Guardado', { type: 'success', duration: 1800 });
    } catch (err) {
      setPosForm(prev);
      showToast(err.message, { type: 'error' });
    }
  }

  async function saveShop(e) {
    e.preventDefault();
    try {
      await updateShopSettings(shopForm);
      showToast('Datos del local guardados', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function createUser(e) {
    e.preventDefault();
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: { name: newUser.name, role: 'employee', pin: newUser.pin, canManageStock: true, canCancelOrders: false, canConfigurePos: false }
      });
      setNewUser({ name: '', pin: '' });
      showToast('Usuario creado', { type: 'success' });
      await loadOwnerData();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function updateUser(u, patch) {
    try {
      await apiFetch(`/api/users/${u.id}`, { method: 'PATCH', body: patch });
      showToast(`${u.name} actualizado`, { type: 'success', duration: 2000 });
      setPinDrafts((prev) => ({ ...prev, [u.id]: '' }));
      await loadOwnerData();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleCheckUpdates() {
    setCheckingUpdates(true);
    try {
      const res = await apiFetch('/api/system/check-updates', { method: 'POST' });
      setSysInfo((prev) => (prev ? { ...prev, updater: res.updater } : prev));
      if (res.updater?.message) showToast(res.updater.message);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setCheckingUpdates(false);
    }
  }

  async function handleInstallUpdate() {
    try {
      await apiFetch('/api/system/install-update', { method: 'POST' });
      showToast('Creando backup y reiniciando...', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleLocalBackupNow() {
    try {
      const res = await apiFetch('/api/system/backup-now', { method: 'POST' });
      showToast(`Backup guardado: ${res.fileName}`, { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleConfirmReset(e) {
    e.preventDefault();
    if (!resetModal) return;
    setResetting(true);
    try {
      const res = await apiFetch('/api/system/reset', {
        method: 'POST',
        body: { mode: resetModal, pin: resetPin }
      });
      const bakNote = res.backupFileName ? ` · Backup: ${res.backupFileName}` : '';
      showToast(
        resetModal === 'day0'
          ? `Datos de prueba limpiados (Día 0)${bakNote}`
          : `Catálogo vaciado listo para cargar desde cero${bakNote}`,
        { type: 'success', duration: 6000 }
      );
      setResetModal(null);
      setResetPin('');
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setResetting(false);
    }
  }

  const tabs = isOwner
    ? [
        { id: 'pos', label: 'Mostrador' },
        { id: 'modules', label: 'Módulos opcionales' },
        { id: 'shop', label: 'Local y Ticket' },
        { id: 'printer', label: 'Impresora' },
        { id: 'users', label: 'Usuarios' },
        { id: 'system', label: 'Sistema' }
      ]
    : [{ id: 'pos', label: 'Mostrador' }];

  return (
    <div className="space-y-3.5">
      {/* Bare header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <h1 className="font-semibold text-xl text-[#1C1917]">Configuración</h1>
        {tabs.length > 1 && (
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border whitespace-nowrap cursor-pointer ${
                  tab === t.id
                    ? 'bg-[#292524] text-white border-[#292524]'
                    : 'bg-white text-[#57534E] border-[#E4DDD3] hover:border-[#C9C1B6]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* TAB 1: MOSTRADOR (centered clean column) */}
      {tab === 'pos' && (
        <div className="max-w-2xl mx-auto bg-white border border-[#E4DDD3] rounded-2xl p-5 shadow-xs space-y-4 text-xs">
          <div className="space-y-1">
            <h2 className="font-semibold text-sm text-[#1C1917] mb-2">Bloques visibles</h2>
            <div className="divide-y divide-[#F0EBE3] border border-[#EFEAE2] rounded-xl px-3">
              {[
                { key: 'showKeyboardBlock', title: 'Teclado rápido', desc: 'Barra "4 cri · Enter" con autocompletado y Ctrl+Z' },
                { key: 'showCardsBlock', title: 'Tarjetas por color', desc: 'Grilla agrupada por categoría' },
                { key: 'showCodeGuideBlock', title: 'Guía de códigos debajo', desc: 'Tira compacta al pie (siempre disponible en ?)' },
                { key: 'showOvenPanel', title: 'Panel En Horno', desc: 'Control de pedidos en espera' },
                { key: 'showOvenStrip', title: 'Tira "En Horno" sobre tarjetas', desc: 'Barra fina de 1 renglón con 1 click para marcar Listo (solo si hay pedidos)' },
                { key: 'showOvenInEmptyCart', title: 'Mostrar "En Horno" en ticket vacío', desc: 'Aprovecha el panel derecho cuando no estás cargando un pedido' },
                { key: 'showCookingToggle', title: 'Selector Horneadas / Crudas', desc: 'Ocultalo si el local vende solo horneadas' }
              ].map((item) => (
                <div key={item.key} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-[#1C1917]">{item.title}</div>
                    <div className="text-[#78716C]">{item.desc}</div>
                  </div>
                  <Switch
                    checked={Boolean(posForm[item.key])}
                    onChange={(v) => savePosPatch({ [item.key]: v })}
                    label={item.title}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Card Interaction Mode */}
          <div className="space-y-2 pt-2 border-t border-[#EFEAE2]">
            <div className="font-semibold text-[#1C1917]">Modo de tarjetas</div>
            <div className="grid grid-cols-2 gap-1 bg-[#F5F2EC] rounded-xl p-0.5">
              <button
                type="button"
                onClick={() => savePosPatch({ cardInputMode: 'click' })}
                className={`py-1.5 rounded-lg font-medium cursor-pointer transition ${
                  (posForm.cardInputMode || 'click') === 'click' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                }`}
              >
                Click rápido (+1)
              </button>
              <button
                type="button"
                onClick={() => savePosPatch({ cardInputMode: 'input' })}
                className={`py-1.5 rounded-lg font-medium cursor-pointer transition ${
                  posForm.cardInputMode === 'input' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                }`}
              >
                Input directo
              </button>
            </div>

            <div className="space-y-2 pt-1">
              <div className="font-semibold text-[#1C1917]">Densidad de tarjetas</div>
              <div className="grid grid-cols-2 gap-1 bg-[#F5F2EC] rounded-xl p-0.5">
                <button
                  type="button"
                  onClick={() => savePosPatch({ cardDensity: 'compact' })}
                  className={`py-1.5 rounded-lg font-medium cursor-pointer transition ${
                    (posForm.cardDensity || 'compact') === 'compact' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                  }`}
                >
                  Compacta (5 col.)
                </button>
                <button
                  type="button"
                  onClick={() => savePosPatch({ cardDensity: 'comfortable' })}
                  className={`py-1.5 rounded-lg font-medium cursor-pointer transition ${
                    posForm.cardDensity === 'comfortable' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                  }`}
                >
                  Cómoda (4 col.)
                </button>
              </div>
            </div>

            {posForm.cardInputMode === 'input' && (
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[#57534E]">Al repetir un gusto en input:</span>
                <div className="inline-flex bg-[#F5F2EC] rounded-lg p-0.5">
                  <button
                    type="button"
                    onClick={() => savePosPatch({ qtyRepeatMode: 'sum' })}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      posForm.qtyRepeatMode === 'sum' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                    }`}
                  >
                    Sumar
                  </button>
                  <button
                    type="button"
                    onClick={() => savePosPatch({ qtyRepeatMode: 'replace' })}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      posForm.qtyRepeatMode === 'replace' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'
                    }`}
                  >
                    Reemplazar
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* High qty alert */}
          <div className="space-y-2.5 pt-2 border-t border-[#EFEAE2]">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="font-semibold text-[#1C1917]">Alerta de cantidades altas</div>
                <div className="text-[#78716C]">Confirma antes de cargar ej. 33 en vez de 3</div>
              </div>
              <Switch
                checked={Boolean(posForm.confirmHighQtyEnabled)}
                onChange={(v) => savePosPatch({ confirmHighQtyEnabled: v })}
                label="Alerta de cantidades altas"
              />
            </div>

            <div className={`flex flex-wrap items-center justify-between gap-2 ${!posForm.confirmHighQtyEnabled ? 'opacity-45 pointer-events-none' : ''}`}>
              <span className="text-[#57534E]">Avisar si supera:</span>
              <div className="flex items-center gap-1.5">
                {[6, 12, 18, 24].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => savePosPatch({ confirmHighQtyThreshold: v })}
                    className={`px-2.5 py-1 rounded-lg border font-medium tabular-nums cursor-pointer ${
                      Number(posForm.confirmHighQtyThreshold) === v
                        ? 'bg-[#292524] text-white border-[#292524]'
                        : 'bg-[#FAF8F5] border-[#E4DDD3] text-[#44403C]'
                    }`}
                  >
                    {v}
                  </button>
                ))}
                <input
                  type="number"
                  min="1"
                  max="999"
                  value={posForm.confirmHighQtyThreshold}
                  onChange={(e) => setPosForm((p) => ({ ...p, confirmHighQtyThreshold: Number(e.target.value) }))}
                  onBlur={() => savePosPatch({ confirmHighQtyThreshold: Math.max(1, Math.min(999, Number(posForm.confirmHighQtyThreshold) || 12)) })}
                  className="w-14 text-center px-2 py-1 rounded-lg border border-[#E4DDD3] font-semibold tabular-nums"
                />
              </div>
            </div>
          </div>

          {/* Multi-local modules */}
          <div className="space-y-1 pt-2 border-t border-[#EFEAE2]">
            <h2 className="font-semibold text-sm text-[#1C1917] mb-2">Módulos operativos</h2>
            <div className="divide-y divide-[#F0EBE3] border border-[#EFEAE2] rounded-xl px-3">
              {[
                { key: 'consignmentMode', title: 'Modo Consignación / Franquicia', desc: 'Muestra la pestaña Rendición a Franquicia en Reportes' },
                { key: 'allowNegativeStock', title: 'Permitir vender con stock en 0', desc: 'Avisa en rojo pero no traba el cobro; deja stock negativo' },
                { key: 'blindCashClose', title: 'Arqueo ciego de caja para empleados', desc: 'Oculta monto esperado y diferencia al rol Empleado' }
              ].map((item) => (
                <div key={item.key} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-[#1C1917]">{item.title}</div>
                    <div className="text-[#78716C]">{item.desc}</div>
                  </div>
                  <Switch
                    checked={Boolean(posForm[item.key])}
                    onChange={(v) => savePosPatch({ [item.key]: v })}
                    label={item.title}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB: MÓDULOS OPCIONALES (Owner only) */}
      {isOwner && tab === 'modules' && (
        <OptionalModulesTab posForm={posForm} onToggle={savePosPatch} />
      )}

      {/* TAB 2: LOCAL Y TICKET (single source of truth + live 80mm preview) */}
      {tab === 'shop' && isOwner && (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-4 items-start">
          <form onSubmit={saveShop} className="bg-white border border-[#E4DDD3] rounded-2xl p-4 shadow-xs space-y-3 text-xs">
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Nombre de la empresa / local</label>
              <input type="text" value={shopForm.name || ''} onChange={(e) => setShopForm((s) => ({ ...s, name: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium" />
            </div>
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Encabezado del ticket (Header)</label>
              <textarea rows={2} placeholder="Ej: Empanadas artesanales al horno" value={shopForm.headerText || ''} onChange={(e) => setShopForm((s) => ({ ...s, headerText: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-[#E4DDD3]" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Dirección</label>
                <input type="text" value={shopForm.address || ''} onChange={(e) => setShopForm((s) => ({ ...s, address: e.target.value }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]" />
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Teléfono / WA</label>
                <input type="text" value={shopForm.phone || ''} onChange={(e) => setShopForm((s) => ({ ...s, phone: e.target.value }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]" />
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Instagram</label>
                <input type="text" value={shopForm.instagram || ''} onChange={(e) => setShopForm((s) => ({ ...s, instagram: e.target.value }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]" />
              </div>
            </div>
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Pie del ticket (Footer)</label>
              <textarea rows={2} placeholder="Ej: ¡Gracias por su compra!" value={shopForm.footerMessage || ''} onChange={(e) => setShopForm((s) => ({ ...s, footerMessage: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-[#E4DDD3]" />
            </div>
            <button type="submit" className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer">
              <Save className="w-3.5 h-3.5" /> Guardar
            </button>
          </form>

          <div className="bg-white border border-[#E4DDD3] rounded-2xl p-4 shadow-xs flex justify-center py-6 px-2">
            <div className="p-4 rounded-xl bg-[#EFEAE2]">
              <ThermalTicketPreview order={SAMPLE_ORDER} shopConfig={shopForm} printerConfig={settings.printer} tab="customer" />
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: IMPRESORA */}
      {tab === 'printer' && isOwner && <PrinterPage />}

      {/* TAB 4: USUARIOS */}
      {tab === 'users' && isOwner && (
        <div className="max-w-2xl mx-auto bg-white border border-[#E4DDD3] rounded-2xl p-5 shadow-xs space-y-3 text-xs">
          <div className="divide-y divide-[#F0EBE3]">
            {users.map((u) => (
              <div key={u.id} className="py-3 space-y-2 first:pt-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-sm text-[#1C1917]">{u.name}</span>{' '}
                    <span className="text-[#78716C]">· {u.role === 'owner' ? 'Dueño' : 'Empleado'}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="password"
                      maxLength={6}
                      placeholder="Nuevo PIN"
                      value={pinDrafts[u.id] || ''}
                      onChange={(e) => setPinDrafts((p) => ({ ...p, [u.id]: e.target.value.replace(/\D/g, '') }))}
                      className="w-24 px-2 py-1 rounded-lg border border-[#E4DDD3]"
                    />
                    <button
                      type="button"
                      disabled={!pinDrafts[u.id] || pinDrafts[u.id].length < 4}
                      onClick={() => updateUser(u, { pin: pinDrafts[u.id] })}
                      className="px-2.5 py-1 rounded-lg bg-[#292524] text-white font-medium disabled:opacity-35 cursor-pointer"
                    >
                      Cambiar
                    </button>
                  </div>
                </div>
                {u.role === 'employee' && (
                  <div className="space-y-1.5 pl-0.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[#57534E]">Cargar stock y mermas</span>
                      <Switch checked={u.canManageStock} onChange={(v) => updateUser(u, { canManageStock: v })} label="Stock" />
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#57534E]">Anular pedidos y corregir medios de pago</span>
                      <Switch checked={u.canCancelOrders} onChange={(v) => updateUser(u, { canCancelOrders: v })} label="Anular y corregir pagos" />
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#57534E]">Puede configurar el Mostrador</span>
                      <Switch checked={Boolean(u.canConfigurePos)} onChange={(v) => updateUser(u, { canConfigurePos: v })} label="Configurar Mostrador" />
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>

          <form onSubmit={createUser} className="pt-3 border-t border-[#EFEAE2] flex flex-wrap gap-2">
            <input type="text" required placeholder="Nombre" value={newUser.name} onChange={(e) => setNewUser((n) => ({ ...n, name: e.target.value }))} className="flex-1 min-w-[140px] px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]" />
            <input type="password" required maxLength={6} placeholder="PIN (4–6 dígitos)" value={newUser.pin} onChange={(e) => setNewUser((n) => ({ ...n, pin: e.target.value.replace(/\D/g, '') }))} className="w-32 px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]" />
            <button type="submit" className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> Crear
            </button>
          </form>

          <div className="p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] text-[11px] text-[#78716C]">
            <strong>Rescate de PIN de Dueño (soporte):</strong> si se olvida el PIN, creá el archivo vacío <code>reset-owner-pin.txt</code> en la carpeta de datos (<code>%APPDATA%\StockSys</code>) y reiniciá StockSys. Restablece el PIN de Dueño a <code>1234</code> y borra el archivo automáticamente.
          </div>
        </div>
      )}

      {/* TAB 5: SISTEMA */}
      {tab === 'system' && isOwner && (
        <div className="max-w-2xl mx-auto space-y-4">
          <div className="bg-white border border-[#E4DDD3] rounded-2xl p-5 shadow-xs space-y-3.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-sm text-[#1C1917]">StockSys v{sysInfo?.version || '1.0.0'}</div>
                <div className="text-[#78716C]">{sysInfo?.isDesktop ? 'Escritorio' : 'Web local'}</div>
              </div>
              <span className={`px-2 py-0.5 rounded-full font-medium ${
                sysInfo?.updater?.status === 'downloaded' ? 'bg-[#DCFCE7] text-[#15803D]' : 'bg-[#EFEAE2] text-[#44403C]'
              }`}>
                {sysInfo?.updater?.status === 'downloaded' ? 'Lista para instalar' : sysInfo?.updater?.status === 'up-to-date' ? 'Al día' : 'Local'}
              </span>
            </div>

            {sysInfo?.updater?.message && (
              <div className="text-[#57534E]">{sysInfo.updater.message}</div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleCheckUpdates}
                disabled={checkingUpdates}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E4DDD3] bg-white hover:bg-[#FAF8F5] font-medium cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
                {checkingUpdates ? 'Buscando...' : 'Buscar actualizaciones'}
              </button>

              {sysInfo?.updater?.status === 'downloaded' && (
                <button
                  type="button"
                  onClick={handleInstallUpdate}
                  className="px-3 py-2 rounded-xl bg-[#15803D] text-white font-semibold cursor-pointer"
                >
                  Reiniciar y actualizar
                </button>
              )}

              <button
                type="button"
                onClick={handleLocalBackupNow}
                className="px-3 py-2 rounded-xl border border-[#E4DDD3] bg-[#FAF8F5] hover:bg-[#EFEAE2] font-medium cursor-pointer"
              >
                Guardar backup
              </button>

              {sysInfo?.isDesktop && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await apiFetch('/api/system/open-data-folder', { method: 'POST' });
                    } catch (err) {
                      showToast(err.message, { type: 'error' });
                    }
                  }}
                  className="px-3 py-2 rounded-xl border border-[#E4DDD3] bg-white hover:bg-[#FAF8F5] font-medium cursor-pointer"
                >
                  Abrir carpeta de backups y logs
                </button>
              )}

              <button
                type="button"
                onClick={() => downloadWithAuth('/api/backup/download')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer"
              >
                <Database className="w-3.5 h-3.5" /> Descargar .db
              </button>

              {onOpenOnboarding && (
                <button
                  type="button"
                  onClick={onOpenOnboarding}
                  className="px-3 py-2 rounded-xl border border-[#E4DDD3] bg-white hover:bg-[#FAF8F5] font-medium cursor-pointer"
                >
                  Ejecutar asistente de bienvenida
                </button>
              )}
            </div>

            <form onSubmit={saveMirrorDir} className="pt-3 border-t border-[#EFEAE2] space-y-2">
              <div className="font-semibold text-[#1C1917]">Carpeta espejo de backup (opcional)</div>
              <div className="text-[#78716C]">Ej. carpeta local de Google Drive, OneDrive o Pendrive para copiar cada cierre de caja y backup manual.</div>
              <div className="flex flex-wrap gap-1.5">
                <input
                  type="text"
                  value={mirrorDir}
                  onChange={(e) => setMirrorDir(e.target.value)}
                  placeholder="Ej: C:\Users\Local\Google Drive\BackupsStockSys"
                  className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] font-mono text-[11px]"
                />
                <button type="button" disabled={testingMirror} onClick={testMirrorDir} className="px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] hover:bg-white font-medium cursor-pointer">
                  {testingMirror ? 'Probando...' : 'Probar'}
                </button>
                <button type="submit" className="px-3 py-1.5 rounded-lg bg-[#292524] text-white font-medium cursor-pointer">
                  Guardar
                </button>
              </div>
            </form>

            <div className="pt-2 border-t border-[#EFEAE2]">
              <button
                type="button"
                onClick={() => setShowTechDetails((v) => !v)}
                className="flex items-center gap-1 text-[#78716C] hover:text-[#1C1917] font-medium cursor-pointer"
              >
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showTechDetails ? 'rotate-180' : ''}`} />
                Detalles técnicos
              </button>
              {showTechDetails && sysInfo && (
                <div className="mt-2 p-2.5 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-1 text-[#57534E]">
                  <div className="break-all"><strong>DB:</strong> <code>{sysInfo.dbPath}</code></div>
                  <div className="break-all"><strong>Backups:</strong> <code>{sysInfo.backupsDir}</code></div>
                </div>
              )}
            </div>
          </div>

          <div className="bg-white border border-[#E4DDD3] rounded-2xl p-5 shadow-xs space-y-3 text-xs">
            <div>
              <h2 className="font-semibold text-sm text-[#1C1917]">Reiniciar datos (Día 0)</h2>
              <p className="text-[#78716C] mt-0.5">
                Antes de borrar se guarda un backup automático <code>.db</code> y se pide tu PIN de Dueño.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => { setResetPin(''); setResetModal('day0'); }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#FCD34D] bg-[#FFFBEB] hover:bg-[#FEF3C7] text-[#92400E] font-medium cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Limpiar pruebas (Día 0)
              </button>
              <button
                type="button"
                onClick={() => { setResetPin(''); setResetModal('empty_catalog'); }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#B91C1C] font-medium cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> Empezar catálogo vacío
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset confirmation modal */}
      <Modal
        open={Boolean(resetModal)}
        onClose={() => { if (!resetting) { setResetModal(null); setResetPin(''); } }}
        title={resetModal === 'day0' ? 'Limpiar pruebas (Día 0)' : 'Empezar catálogo vacío'}
        subtitle="Se creará un backup automático antes de aplicar"
        maxWidth="max-w-md"
        borderCls={resetModal === 'empty_catalog' ? 'border-[#FECACA]' : 'border-[#FCD34D]'}
      >
        {resetModal && (
          <form onSubmit={handleConfirmReset} className="space-y-3 text-xs">
            {resetModal === 'day0' ? (
              <div className="space-y-2 text-[#44403C]">
                <p>
                  <strong className="text-[#B91C1C]">Se borra:</strong> pedidos, cajas, gastos y movimientos de stock. El contador vuelve a <code>#101</code> y todo el stock queda en <code>0</code>.
                </p>
                <p>
                  <strong className="text-[#15803D]">Se conserva:</strong> productos, precios, categorías, cajas surtidas, usuarios/PINs, datos del local y la impresora ya calibrada.
                </p>
              </div>
            ) : (
              <div className="space-y-2 text-[#44403C]">
                <p>
                  <strong className="text-[#B91C1C]">Se borra:</strong> todo lo anterior más los productos, categorías, promos y cajas surtidas precargadas. No se volverán a recargar al reiniciar.
                </p>
                <p>
                  <strong className="text-[#15803D]">Se conserva:</strong> usuarios/PINs, datos del local y la configuración de la impresora.
                </p>
              </div>
            )}

            <div>
              <label className="font-medium text-[#57534E] block mb-1">Confirmá tu PIN de Dueño</label>
              <input
                type="password"
                required
                autoFocus
                maxLength={6}
                value={resetPin}
                onChange={(e) => setResetPin(e.target.value.replace(/\D/g, ''))}
                placeholder="PIN (4–6 dígitos)"
                className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] font-semibold tracking-widest focus:outline-none focus:border-[#D95D39]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={resetting}
                onClick={() => { setResetModal(null); setResetPin(''); }}
                className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={resetting || resetPin.length < 4}
                className={`px-4 py-2 rounded-lg text-white font-semibold cursor-pointer disabled:opacity-45 ${
                  resetModal === 'empty_catalog' ? 'bg-[#B91C1C] hover:bg-[#991B1B]' : 'bg-[#D95D39] hover:bg-[#C24D2B]'
                }`}
              >
                {resetting ? 'Limpiando...' : 'Confirmar reinicio'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
