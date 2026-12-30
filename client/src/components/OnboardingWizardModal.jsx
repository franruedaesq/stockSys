import React, { useState } from 'react';
import { Printer, Sparkles } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from './ui.jsx';

export default function OnboardingWizardModal({ open, onClose, onOpenPrinter }) {
  const { user } = useAuth();
  const { settings, updateShopSettings, updatePosSettings } = useSettings();
  const { showToast } = useToast();

  const [step, setStep] = useState(1);
  const [shopName, setShopName] = useState(settings?.shop?.name || '');
  const [newPin, setNewPin] = useState('');
  const [saving, setSaving] = useState(false);

  async function saveStep1() {
    setSaving(true);
    try {
      if (shopName.trim()) {
        await updateShopSettings({ ...settings.shop, name: shopName.trim() });
      }
      if (newPin.trim().length >= 4 && user?.id) {
        await apiFetch(`/api/users/${user.id}`, { method: 'PATCH', body: { pin: newPin.trim() } });
        showToast('PIN de Dueño actualizado', { type: 'success' });
      }
      setStep(2);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function finishWizard() {
    try {
      await updatePosSettings({ showOnboardingWizard: false });
    } catch {
      // Ignore
    }
    showToast('¡StockSys listo para usar!', { type: 'success' });
    onClose?.();
  }

  return (
    <Modal
      open={open}
      onClose={finishWizard}
      title="Asistente de bienvenida"
      subtitle={`Paso ${step} de 3 · Puesta a punto inicial`}
      maxWidth="max-w-md"
    >
      <div className="space-y-4 text-xs">
        <div className="grid grid-cols-3 gap-1.5">
          {['1. Local y PIN', '2. Catálogo', '3. Impresora'].map((label, i) => (
            <div
              key={label}
              className={`py-1.5 text-center rounded-lg font-medium border ${
                step === i + 1 ? 'bg-[#292524] text-white border-[#292524]' : 'bg-[#FAF8F5] text-[#78716C] border-[#E4DDD3]'
              }`}
            >
              {label}
            </div>
          ))}
        </div>

        {step === 1 && (
          <div className="space-y-3">
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Nombre del local</label>
              <input
                type="text"
                value={shopName}
                onChange={(e) => setShopName(e.target.value)}
                placeholder="Ej: La Paisanita Empanadas"
                className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5]"
              />
            </div>
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Nuevo PIN de Dueño (opcional, 4–6 dígitos)</label>
              <input
                type="password"
                maxLength={6}
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
                placeholder="Dejar vacío para mantener 1234"
                className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] tracking-widest"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={finishWizard} className="px-3 py-2 rounded-lg border border-[#E4DDD3] cursor-pointer">Omitir</button>
              <button type="button" disabled={saving} onClick={saveStep1} className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">
                Siguiente
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-1 text-[#44403C]">
              <div className="font-semibold flex items-center gap-1.5 text-[#1C1917]">
                <Sparkles className="w-4 h-4 text-[#D95D39]" /> Plantilla de catálogo
              </div>
              <p>
                Podés mantener la carta de empanadas precargada, importar un <strong>JSON/CSV</strong> desde <strong>Catálogo</strong>, o vaciar todo desde <strong>Config → Sistema → Empezar catálogo vacío</strong>.
              </p>
            </div>
            <div className="flex justify-between gap-2">
              <button type="button" onClick={() => setStep(1)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] cursor-pointer">Atrás</button>
              <button type="button" onClick={() => setStep(3)} className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">
                Siguiente
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-2 text-[#44403C]">
              <p>Conectá la impresora térmica <strong>POS80-CX</strong> (LAN o USB) y corré una sola prueba de calibración.</p>
              <button
                type="button"
                onClick={() => {
                  onClose?.();
                  onOpenPrinter?.();
                }}
                className="w-full py-2 px-3 rounded-lg bg-[#292524] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-4 h-4" /> Abrir asistente de impresora
              </button>
            </div>
            <div className="flex justify-between gap-2">
              <button type="button" onClick={() => setStep(2)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] cursor-pointer">Atrás</button>
              <button type="button" onClick={finishWizard} className="px-4 py-2 rounded-lg bg-[#15803D] text-white font-semibold cursor-pointer">
                Finalizar
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
