import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Edit2, Plus, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtMoney, fmtShortMoney } from '../lib/format.js';
import { useToast } from '../context/ToastContext.jsx';
import { Modal, Switch } from './ui.jsx';

export default function OptionalModulesTab({ posForm, onToggle }) {
  const { showToast } = useToast();

  // Payment accounts state
  const [accounts, setAccounts] = useState([]);
  const [accModal, setAccModal] = useState(null);

  // Sales channels state
  const [channels, setChannels] = useState([]);
  const [chModal, setChModal] = useState(null);

  const loadAccounts = useCallback(async () => {
    try {
      const list = await apiFetch('/api/payment-accounts?includeInactive=true');
      setAccounts(list);
    } catch {
      // Ignore when offline/initial
    }
  }, []);

  const loadChannels = useCallback(async () => {
    try {
      const list = await apiFetch('/api/sales-channels?includeInactive=true');
      setChannels(list);
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    if (posForm.enableMultiAccounts) loadAccounts();
  }, [posForm.enableMultiAccounts, loadAccounts]);

  useEffect(() => {
    if (posForm.enableSalesChannels) loadChannels();
  }, [posForm.enableSalesChannels, loadChannels]);

  // --- Payment accounts handlers ---
  async function saveAccount(e) {
    e.preventDefault();
    const d = accModal.data;
    try {
      const body = {
        name: d.name,
        alias: d.alias,
        cbu: d.cbu,
        monthlyLimit: Number(d.monthlyLimit) || 0,
        staticQr: d.staticQr || '',
        active: Boolean(d.active)
      };
      if (accModal.mode === 'create') {
        await apiFetch('/api/payment-accounts', { method: 'POST', body });
        showToast('Cuenta agregada', { type: 'success' });
      } else {
        await apiFetch(`/api/payment-accounts/${d.id}`, { method: 'PATCH', body });
        showToast('Cuenta actualizada', { type: 'success' });
      }
      setAccModal(null);
      await loadAccounts();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function toggleAccountActive(acc) {
    try {
      await apiFetch(`/api/payment-accounts/${acc.id}`, { method: 'PATCH', body: { active: !acc.active } });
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
      await apiFetch('/api/payment-accounts/reorder', {
        method: 'PATCH',
        body: { orderedIds: copy.map((a) => a.id) }
      });
    } catch (err) {
      showToast(err.message, { type: 'error' });
      await loadAccounts();
    }
  }

  async function deleteAccount(acc) {
    try {
      const res = await apiFetch(`/api/payment-accounts/${acc.id}`, { method: 'DELETE' });
      showToast(res.message || 'Cuenta eliminada', { type: res.deactivated ? 'warning' : 'success' });
      await loadAccounts();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  // --- Sales channels handlers ---
  async function saveChannel(e) {
    e.preventDefault();
    const d = chModal.data;
    try {
      const body = {
        name: d.name,
        adjustmentPercent: Number(d.adjustmentPercent) || 0,
        active: Boolean(d.active)
      };
      if (chModal.mode === 'create') {
        await apiFetch('/api/sales-channels', { method: 'POST', body });
        showToast('Canal agregado', { type: 'success' });
      } else {
        await apiFetch(`/api/sales-channels/${d.id}`, { method: 'PATCH', body });
        showToast('Canal actualizado', { type: 'success' });
      }
      setChModal(null);
      await loadChannels();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  async function toggleChannelActive(ch) {
    try {
      await apiFetch(`/api/sales-channels/${ch.id}`, { method: 'PATCH', body: { active: !ch.active } });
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
      await apiFetch('/api/sales-channels/reorder', {
        method: 'PATCH',
        body: { orderedIds: copy.map((c) => c.id) }
      });
    } catch (err) {
      showToast(err.message, { type: 'error' });
      await loadChannels();
    }
  }

  async function deleteChannel(ch) {
    try {
      const res = await apiFetch(`/api/sales-channels/${ch.id}`, { method: 'DELETE' });
      showToast(res.message || 'Canal eliminado', { type: res.deactivated ? 'warning' : 'success' });
      await loadChannels();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  return (
    <div className="max-w-3xl mx-auto space-y-3 text-xs">
      <div className="bg-white border border-[#E4DDD3] rounded-2xl p-5 shadow-xs space-y-1">
        <h2 className="font-semibold text-sm text-[#1C1917]">Módulos opcionales de expansión</h2>
        <p className="text-[#78716C] pb-2">
          Todos vienen apagados por defecto para mantener el Mostrador simple. Activá solo lo que necesite el local.
        </p>

        {/* 1. Multi Accounts */}
        <div className="border border-[#EFEAE2] rounded-xl p-3.5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-semibold text-[#1C1917]">Múltiples cuentas de cobro · Modo gratis ($0)</div>
              <div className="text-[#78716C]">
                Rota Alias/CBU/QR estático en Transferencia según tope mensual. Sin comisiones ni APIs. Solo se muestra en Mostrador si hay 2+ cuentas activas.
              </div>
            </div>
            <Switch
              checked={Boolean(posForm.enableMultiAccounts)}
              onChange={(v) => onToggle({ enableMultiAccounts: v })}
              label="Múltiples cuentas de cobro"
            />
          </div>

          {posForm.enableMultiAccounts && (
            <div className="pt-3 border-t border-[#F0EBE3] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[#57534E]">Cuentas configuradas ({accounts.length})</span>
                <button
                  type="button"
                  onClick={() => setAccModal({
                    mode: 'create',
                    data: { name: '', alias: '', cbu: '', monthlyLimit: '', staticQr: '', active: true }
                  })}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#292524] text-white font-medium cursor-pointer hover:bg-[#1C1917]"
                >
                  <Plus className="w-3.5 h-3.5" /> Nueva cuenta
                </button>
              </div>

              {accounts.length === 0 ? (
                <div className="p-3 rounded-lg bg-[#FAF8F5] border border-dashed border-[#D6CFC5] text-[#78716C]">
                  Todavía no hay cuentas cargadas. Agregá al menos 2 para que aparezcan como chips en el Mostrador al cobrar por Transferencia.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {accounts.map((acc, idx) => {
                    const pct = acc.monthlyLimit > 0 ? Math.min(100, Math.round((acc.monthTotal / acc.monthlyLimit) * 100)) : 0;
                    return (
                      <div key={acc.id} className={`p-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${acc.active ? 'bg-[#FAF8F5] border-[#E4DDD3]' : 'bg-[#F5F2EC]/60 border-[#EFEAE2] opacity-60'}`}>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[#1C1917]">{acc.name}</span>
                            {acc.alias && <code className="px-1.5 py-0.5 rounded bg-white border border-[#E4DDD3] text-[11px]">{acc.alias}</code>}
                            {acc.staticQr && <span className="px-1.5 py-0.5 rounded bg-[#EEF2FF] text-[#3730A3] font-medium text-[11px]">QR</span>}
                            {acc.limitReached && <span className="px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] font-medium text-[11px]">Tope alcanzado</span>}
                          </div>
                          <div className="text-[11px] text-[#78716C] tabular-nums">
                            Mes actual: <strong className="text-[#44403C]">{fmtMoney(acc.monthTotal)}</strong>
                            {acc.monthlyLimit > 0 && ` / ${fmtMoney(acc.monthlyLimit)} (${pct}%)`}
                            {acc.cbu && ` · CBU: ${acc.cbu}`}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button type="button" onClick={() => moveAccount(idx, -1)} disabled={idx === 0} className="p-1 rounded border border-[#E4DDD3] bg-white disabled:opacity-30 cursor-pointer" title="Subir"><ArrowUp className="w-3.5 h-3.5" /></button>
                          <button type="button" onClick={() => moveAccount(idx, 1)} disabled={idx === accounts.length - 1} className="p-1 rounded border border-[#E4DDD3] bg-white disabled:opacity-30 cursor-pointer" title="Bajar"><ArrowDown className="w-3.5 h-3.5" /></button>
                          <button type="button" onClick={() => setAccModal({ mode: 'edit', data: { ...acc, monthlyLimit: acc.monthlyLimit || '' } })} className="p-1 rounded border border-[#E4DDD3] bg-white cursor-pointer" title="Editar"><Edit2 className="w-3.5 h-3.5" /></button>
                          <Switch checked={acc.active} onChange={() => toggleAccountActive(acc)} label={`Activar ${acc.name}`} />
                          <button type="button" onClick={() => deleteAccount(acc)} className="p-1 rounded border border-[#FECACA] bg-white text-[#B91C1C] cursor-pointer" title="Eliminar"><Trash2 className="w-3.5 h-3.5" /></button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. Barcode Scanner */}
        <div className="border border-[#EFEAE2] rounded-xl p-3.5 mt-2.5 flex items-start justify-between gap-3">
          <div>
            <div className="font-semibold text-[#1C1917]">Lector de código de barras USB</div>
            <div className="text-[#78716C]">
              Habilita el campo <code>Código de barras</code> en Catálogo, el escaneo directo en la barra rápida del Mostrador (+1 u.) y el modo lector en Ingreso de Stock (+1 caja / +1 u.).
            </div>
          </div>
          <Switch
            checked={Boolean(posForm.enableBarcodeScanner)}
            onChange={(v) => onToggle({ enableBarcodeScanner: v })}
            label="Lector de código de barras USB"
          />
        </div>

        {/* 3. Sales Channels */}
        <div className="border border-[#EFEAE2] rounded-xl p-3.5 mt-2.5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-semibold text-[#1C1917]">Canales de venta</div>
              <div className="text-[#78716C]">
                Permite elegir Mostrador, WhatsApp o PedidosYa en el carrito con recargo/descuento opcional y desglose en Reportes. Apagado, todo se guarda como Mostrador.
              </div>
            </div>
            <Switch
              checked={Boolean(posForm.enableSalesChannels)}
              onChange={(v) => onToggle({ enableSalesChannels: v })}
              label="Canales de venta"
            />
          </div>

          {posForm.enableSalesChannels && (
            <div className="pt-3 border-t border-[#F0EBE3] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[#57534E]">Canales ({channels.length})</span>
                <button
                  type="button"
                  onClick={() => setChModal({ mode: 'create', data: { name: '', adjustmentPercent: '0', active: true } })}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#292524] text-white font-medium cursor-pointer hover:bg-[#1C1917]"
                >
                  <Plus className="w-3.5 h-3.5" /> Nuevo canal
                </button>
              </div>
              <div className="space-y-1.5">
                {channels.map((ch, idx) => (
                  <div key={ch.id} className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 ${ch.active ? 'bg-[#FAF8F5] border-[#E4DDD3]' : 'bg-[#F5F2EC]/60 border-[#EFEAE2] opacity-60'}`}>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#1C1917]">{ch.name}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums ${
                        ch.adjustmentPercent > 0 ? 'bg-[#FEF3C7] text-[#92400E]'
                          : ch.adjustmentPercent < 0 ? 'bg-[#DCFCE7] text-[#15803D]'
                            : 'bg-white border border-[#E4DDD3] text-[#78716C]'
                      }`}>
                        {ch.adjustmentPercent > 0 ? `+${ch.adjustmentPercent}% recargo` : ch.adjustmentPercent < 0 ? `${ch.adjustmentPercent}% desc.` : '0%'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button type="button" onClick={() => moveChannel(idx, -1)} disabled={idx === 0} className="p-1 rounded border border-[#E4DDD3] bg-white disabled:opacity-30 cursor-pointer" title="Subir"><ArrowUp className="w-3.5 h-3.5" /></button>
                      <button type="button" onClick={() => moveChannel(idx, 1)} disabled={idx === channels.length - 1} className="p-1 rounded border border-[#E4DDD3] bg-white disabled:opacity-30 cursor-pointer" title="Bajar"><ArrowDown className="w-3.5 h-3.5" /></button>
                      <button type="button" onClick={() => setChModal({ mode: 'edit', data: { ...ch } })} className="p-1 rounded border border-[#E4DDD3] bg-white cursor-pointer" title="Editar"><Edit2 className="w-3.5 h-3.5" /></button>
                      <Switch checked={ch.active} onChange={() => toggleChannelActive(ch)} label={`Activar ${ch.name}`} />
                      {ch.name.toLowerCase() !== 'mostrador' && (
                        <button type="button" onClick={() => deleteChannel(ch)} className="p-1 rounded border border-[#FECACA] bg-white text-[#B91C1C] cursor-pointer" title="Eliminar"><Trash2 className="w-3.5 h-3.5" /></button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 4. Decimal Qty / Kg */}
        <div className="border border-[#EFEAE2] rounded-xl p-3.5 mt-2.5 flex items-start justify-between gap-3">
          <div>
            <div className="font-semibold text-[#1C1917]">Venta por peso / decimales (Kg)</div>
            <div className="text-[#78716C]">
              Habilita la unidad <code>Kg</code> en Catálogo para vender con decimales (ej. <code>0.5</code>) únicamente en productos marcados como <code>Kg</code>. Los demás siguen en enteros.
            </div>
          </div>
          <Switch
            checked={Boolean(posForm.enableDecimalQty)}
            onChange={(v) => onToggle({ enableDecimalQty: v })}
            label="Venta por peso / decimales"
          />
        </div>
      </div>

      {/* Account modal */}
      <Modal
        open={Boolean(accModal)}
        onClose={() => setAccModal(null)}
        title={accModal?.mode === 'create' ? 'Nueva cuenta de cobro' : 'Editar cuenta de cobro'}
        subtitle="Modo manual gratis ($0 · 0% comisión)"
        maxWidth="max-w-md"
      >
        {accModal && (
          <form onSubmit={saveAccount} className="space-y-2.5 text-xs">
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Nombre corto *</label>
              <input
                required
                value={accModal.data.name}
                onChange={(e) => setAccModal({ ...accModal, data: { ...accModal.data, name: e.target.value } })}
                placeholder="Ej: Cuenta 1 (Local)"
                className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] focus:outline-none focus:border-[#D95D39]"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Alias</label>
                <input
                  value={accModal.data.alias}
                  onChange={(e) => setAccModal({ ...accModal, data: { ...accModal.data, alias: e.target.value } })}
                  placeholder="local.empanadas.mp"
                  className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] focus:outline-none focus:border-[#D95D39]"
                />
              </div>
              <div>
                <label className="font-medium text-[#57534E] block mb-1">Tope mensual ($)</label>
                <input
                  type="number"
                  min="0"
                  step="1000"
                  value={accModal.data.monthlyLimit}
                  onChange={(e) => setAccModal({ ...accModal, data: { ...accModal.data, monthlyLimit: e.target.value } })}
                  placeholder="0 = sin tope"
                  className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] tabular-nums focus:outline-none focus:border-[#D95D39]"
                />
                {Number(accModal.data.monthlyLimit) > 0 && (
                  <div className="text-[11px] text-[#78716C] mt-0.5">Se muestra como {fmtShortMoney(accModal.data.monthlyLimit)}</div>
                )}
              </div>
            </div>
            <div>
              <label className="font-medium text-[#57534E] block mb-1">CBU / CVU</label>
              <input
                value={accModal.data.cbu}
                onChange={(e) => setAccModal({ ...accModal, data: { ...accModal.data, cbu: e.target.value } })}
                placeholder="00000031000..."
                className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] font-mono focus:outline-none focus:border-[#D95D39]"
              />
            </div>
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Texto QR estático (opcional)</label>
              <textarea
                rows={3}
                value={accModal.data.staticQr}
                onChange={(e) => setAccModal({ ...accModal, data: { ...accModal.data, staticQr: e.target.value } })}
                placeholder="Pegá el string EMVCo / QR de tu billetera o dejalo vacío para imprimir solo Alias/CBU"
                className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] font-mono text-[11px] focus:outline-none focus:border-[#D95D39]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setAccModal(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">Cancelar</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Guardar</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Channel modal */}
      <Modal
        open={Boolean(chModal)}
        onClose={() => setChModal(null)}
        title={chModal?.mode === 'create' ? 'Nuevo canal de venta' : 'Editar canal de venta'}
        subtitle="Positivo = recargo %, negativo = descuento %"
        maxWidth="max-w-sm"
      >
        {chModal && (
          <form onSubmit={saveChannel} className="space-y-2.5 text-xs">
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Nombre *</label>
              <input
                required
                value={chModal.data.name}
                onChange={(e) => setChModal({ ...chModal, data: { ...chModal.data, name: e.target.value } })}
                placeholder="Ej: PedidosYa"
                className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] focus:outline-none focus:border-[#D95D39]"
              />
            </div>
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Ajuste porcentual (%)</label>
              <input
                type="number"
                step="0.5"
                min="-100"
                max="200"
                value={chModal.data.adjustmentPercent}
                onChange={(e) => setChModal({ ...chModal, data: { ...chModal.data, adjustmentPercent: e.target.value } })}
                placeholder="0 (ej. 15 o -10)"
                className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] tabular-nums focus:outline-none focus:border-[#D95D39]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setChModal(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">Cancelar</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Guardar</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
