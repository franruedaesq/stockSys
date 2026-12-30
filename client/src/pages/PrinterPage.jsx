import React, { useEffect, useState } from 'react';
import { ChevronDown, Printer, RefreshCw, Save, Wand2 } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { ThermalTicketPreview } from '../components/ReceiptPreviewModal.jsx';
import PrinterWizardModal from '../components/PrinterWizardModal.jsx';
import { InfoTip, Switch } from '../components/ui.jsx';

export const SAMPLE_ORDER = {
  order_number: 106,
  created_at: '2026-12-30 20:42:00',
  cooking: 'Horneadas',
  customer_name: 'Martín',
  note: 'Separar picantes',
  payment_method: 'Efectivo',
  cash_paid: 30000,
  change_amount: 3400,
  subtotal: 26600,
  discount: 0,
  total: 26600,
  items: [
    { qty: 4, product_name: 'Carne Criolla', subtotal: 11200 },
    { qty: 3, product_name: 'Pollo', subtotal: 8400 },
    { qty: 2, product_name: 'Árabe', subtotal: 7000 }
  ]
};

const MODE_LABELS = {
  preview: 'Vista Previa',
  lan: 'Red (cable)',
  usb: 'USB directo',
  electron_silent: 'Driver Windows'
};

export default function PrinterPage() {
  const { settings, updatePrinterSettings } = useSettings();
  const { showToast } = useToast();
  const [form, setForm] = useState(settings.printer);
  const [previewTab, setPreviewTab] = useState('customer');
  const [winPrinters, setWinPrinters] = useState([]);
  const [platform, setPlatform] = useState('');
  const [testing, setTesting] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  useEffect(() => {
    setForm(settings.printer);
    apiFetch('/api/printer/config').then((c) => setPlatform(c.platform || '')).catch(() => {});
  }, [settings.printer]);

  async function detectPrinters() {
    try {
      const res = await apiFetch('/api/printer/windows-printers');
      setWinPrinters(res.printers || []);
      if ((res.printers || []).length === 0) {
        showToast(res.platform === 'win32' ? 'No se detectaron impresoras' : 'Detección USB solo en Windows');
      }
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleSave(override = null) {
    const next = override ? { ...form, ...override } : form;
    try {
      const saved = await updatePrinterSettings(next);
      setForm(saved);
      showToast('Impresora guardada', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function handleTestPrint() {
    setTesting(true);
    try {
      const res = await apiFetch('/api/printer/test', { method: 'POST', body: form });
      showToast(res.result?.sent ? `Prueba enviada (${res.result.target})` : res.result?.message || 'Listo', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setTesting(false);
    }
  }

  const toggleNested = (group, key, val) => {
    setForm((prev) => ({
      ...prev,
      [group]: { ...prev[group], [key]: val }
    }));
  };

  const isDirty = JSON.stringify(form) !== JSON.stringify(settings.printer);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-4 items-start">
      <div className="bg-white border border-[#E4DDD3] rounded-2xl p-4 shadow-xs space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="font-semibold text-sm text-[#1C1917]">Impresora térmica (80mm)</h2>
            <span className={`px-2 py-0.5 rounded-full font-medium ${
              form.mode === 'preview' ? 'bg-[#EFEAE2] text-[#44403C]' : 'bg-[#DCFCE7] text-[#15803D]'
            }`}>
              {MODE_LABELS[form.mode] || form.mode}
            </span>
            <InfoTip text="Vista Previa muestra el ticket en pantalla. Red (cable) es la opción más estable. USB directo envía comandos rápidos y Driver Windows imprime usando el driver normal." />
          </div>
          <button
            type="button"
            onClick={() => setWizardOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#292524] hover:bg-[#1C1917] text-white font-medium cursor-pointer"
          >
            <Wand2 className="w-3.5 h-3.5" /> Asistente de conexión
          </button>
        </div>

        {/* Connection mode (4 modes) */}
        <div className="space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 bg-[#F5F2EC] rounded-xl p-0.5">
            {[
              { id: 'preview', label: 'Vista Previa' },
              { id: 'lan', label: 'Red (cable)' },
              { id: 'usb', label: 'USB directo' },
              { id: 'electron_silent', label: 'Driver Windows' }
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setForm((f) => ({ ...f, mode: m.id }))}
                className={`py-1.5 rounded-lg font-medium cursor-pointer transition ${
                  form.mode === m.id ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C] hover:text-[#1C1917]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {form.mode === 'lan' && (
            <div className="grid grid-cols-3 gap-2 p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
              <div className="col-span-2">
                <label className="font-medium text-[#57534E] block mb-1">IP</label>
                <input type="text" value={form.lanIp || ''} onChange={(e) => setForm((f) => ({ ...f, lanIp: e.target.value }))} placeholder="192.168.1.50" className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white font-mono" />
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Puerto</label>
                <input type="number" value={form.lanPort || 9100} onChange={(e) => setForm((f) => ({ ...f, lanPort: Number(e.target.value) }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white font-mono" />
              </div>
            </div>
          )}

          {(form.mode === 'usb' || form.mode === 'electron_silent') && (
            <div className="space-y-2 p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={form.usbPrinterName || ''}
                  onChange={(e) => setForm((f) => ({ ...f, usbPrinterName: e.target.value }))}
                  placeholder="Nombre en Windows (ej: POS80)"
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
                />
                <button type="button" onClick={detectPrinters} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#E4DDD3] bg-white font-medium cursor-pointer">
                  <RefreshCw className="w-3.5 h-3.5" /> Detectar
                </button>
              </div>
              {winPrinters.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {winPrinters.map((wp) => (
                    <button key={wp} type="button" onClick={() => setForm((f) => ({ ...f, usbPrinterName: wp }))} className="px-2 py-1 rounded bg-white border border-[#E4DDD3] font-medium cursor-pointer">
                      {wp}
                    </button>
                  ))}
                </div>
              )}
              {form.mode === 'electron_silent' && (
                <p className="text-[#57534E]">Imprime HTML 80mm en silencio usando el driver de Windows (UTF-8 nativo, solo en app `.exe`).</p>
              )}
              {form.mode === 'usb' && platform && platform !== 'win32' && (
                <p className="text-[#78716C]">USB directo aplica al ejecutar en Windows.</p>
              )}
            </div>
          )}
        </div>

        {/* General switches */}
        <div className="divide-y divide-[#F0EBE3] border border-[#EFEAE2] rounded-xl px-3">
          {[
            ['autoPrintCustomer', 'Imprimir ticket cliente al cobrar'],
            ['autoPrintKitchen', 'Imprimir comanda de horno al cobrar'],
            ['autoCut', 'Corte automático']
          ].map(([key, label]) => (
            <div key={key} className="py-2.5 flex items-center justify-between gap-2">
              <span className="font-medium text-[#1C1917]">{label}</span>
              <Switch checked={Boolean(form[key])} onChange={(v) => setForm((f) => ({ ...f, [key]: v }))} label={label} />
            </div>
          ))}
        </div>

        {/* Format toggles */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="p-3 rounded-xl border border-[#EFEAE2] space-y-2">
            <div className="font-semibold text-[#1C1917]">Comanda de Horno</div>
            {[
              ['showShopName', 'Nombre del local'],
              ['largeFont', 'Letra grande'],
              ['showPrices', 'Precios'],
              ['showNotes', 'Notas destacadas'],
              ['showCustomer', 'Nombre cliente'],
              ['showTime', 'Fecha y hora']
            ].map(([k, lbl]) => (
              <div key={k} className="flex items-center justify-between gap-2">
                <span className="text-[#44403C]">{lbl}</span>
                <Switch checked={Boolean(form.kitchenOptions?.[k])} onChange={(v) => toggleNested('kitchenOptions', k, v)} label={lbl} />
              </div>
            ))}
          </div>

          <div className="p-3 rounded-xl border border-[#EFEAE2] space-y-2">
            <div className="font-semibold text-[#1C1917]">Ticket Cliente</div>
            {[
              ['showShopInfo', 'Datos del local'],
              ['showHeader', 'Encabezado (header)'],
              ['showOrderNumber', 'Número, fecha y hora'],
              ['showPayment', 'Medio de pago'],
              ['showChange', 'Vuelto'],
              ['showFooter', 'Pie (footer)']
            ].map(([k, lbl]) => (
              <div key={k} className="flex items-center justify-between gap-2">
                <span className="text-[#44403C]">{lbl}</span>
                <Switch checked={Boolean(form.customerOptions?.[k])} onChange={(v) => toggleNested('customerOptions', k, v)} label={lbl} />
              </div>
            ))}
          </div>
        </div>

        {/* Collapsible Advanced ESC/POS Calibration Settings */}
        <div className="pt-1 border-t border-[#EFEAE2]">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex items-center gap-1 text-[#78716C] hover:text-[#1C1917] font-medium cursor-pointer"
          >
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
            Ajustes avanzados (CodePage, ancho y corte)
          </button>

          {showAdvanced && (
            <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2 p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2]">
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Tildes (CodePage)</label>
                <select
                  value={form.codePage || 'cp858'}
                  onChange={(e) => setForm((f) => ({ ...f, codePage: e.target.value }))}
                  className="w-full px-2 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
                >
                  <option value="cp858">CP858 (ESC t 19)</option>
                  <option value="cp850">CP850 (ESC t 2)</option>
                  <option value="wpc1252">WPC1252 (ESC t 16)</option>
                  <option value="ascii">Sin tildes (ASCII)</option>
                </select>
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Ancho de papel</label>
                <select
                  value={Number(form.columns) === 42 ? 42 : 48}
                  onChange={(e) => setForm((f) => ({ ...f, columns: Number(e.target.value) }))}
                  className="w-full px-2 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
                >
                  <option value={48}>48 columnas</option>
                  <option value={42}>42 columnas</option>
                </select>
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Comando de corte</label>
                <select
                  value={form.cutMode || 'gs_v_66'}
                  onChange={(e) => setForm((f) => ({ ...f, cutMode: e.target.value }))}
                  className="w-full px-2 py-1.5 rounded-lg border border-[#E4DDD3] bg-white"
                >
                  <option value="gs_v_66">GS V 66 0</option>
                  <option value="gs_v_1">GS V 1</option>
                  <option value="esc_i">ESC i</option>
                  <option value="none">Sin corte</option>
                </select>
              </div>
              <label className="sm:col-span-3 flex items-center justify-between pt-1">
                <span className="text-[#57534E]">Usar Driver Windows automático si falla USB directo</span>
                <Switch
                  checked={form.allowSilentFallback !== false}
                  onChange={(v) => setForm((f) => ({ ...f, allowSilentFallback: v }))}
                  label="Fallback automático"
                />
              </label>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => handleSave()} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer">
            <Save className="w-3.5 h-3.5" /> Guardar
          </button>
          <button type="button" onClick={handleTestPrint} disabled={testing} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#E4DDD3] bg-white hover:bg-[#FAF8F5] font-medium cursor-pointer">
            <Printer className="w-3.5 h-3.5" /> {testing ? 'Enviando...' : 'Prueba'}
          </button>
          {isDirty && (
            <span className="px-2 py-0.5 rounded-full bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] font-medium">
              Cambios sin guardar
            </span>
          )}
        </div>
      </div>

      {/* Live Preview */}
      <div className="bg-white border border-[#E4DDD3] rounded-2xl p-4 shadow-xs space-y-3">
        <div className="grid grid-cols-2 gap-1 bg-[#F5F2EC] rounded-lg p-0.5 text-xs">
          <button type="button" onClick={() => setPreviewTab('kitchen')} className={`py-1.5 rounded-md font-medium cursor-pointer ${previewTab === 'kitchen' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'}`}>
            Horno
          </button>
          <button type="button" onClick={() => setPreviewTab('customer')} className={`py-1.5 rounded-md font-medium cursor-pointer ${previewTab === 'customer' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#78716C]'}`}>
            Cliente
          </button>
        </div>
        <div className="flex justify-center py-6 px-2 rounded-xl bg-[#EFEAE2]">
          <ThermalTicketPreview order={SAMPLE_ORDER} shopConfig={settings.shop} printerConfig={form} tab={previewTab} />
        </div>
      </div>

      <PrinterWizardModal
        open={wizardOpen}
        initialConfig={form}
        onClose={() => setWizardOpen(false)}
        onSave={handleSave}
      />
    </div>
  );
}
