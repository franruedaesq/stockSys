import React, { useCallback, useEffect, useState } from 'react';
import { Edit2, Plus, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtMoney } from '../lib/format.js';
import { useToast } from '../context/ToastContext.jsx';
import { Modal, Switch } from './ui.jsx';

export default function CombosCatalogTab({ products = [] }) {
  const { showToast } = useToast();
  const [combos, setCombos] = useState([]);
  const [modal, setModal] = useState(null);

  const load = useCallback(async () => {
    try {
      setCombos(await apiFetch('/api/combos?includeInactive=true'));
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  function openNew() {
    const first = products.find((p) => p.active);
    setModal({
      mode: 'create',
      data: {
        name: '',
        code: '',
        price: 15000,
        description: '',
        items: first ? [{ productId: first.id, qty: 6 }] : []
      }
    });
  }

  async function save(e) {
    e.preventDefault();
    const d = modal.data;
    try {
      const body = {
        name: d.name,
        code: d.code,
        price: Number(d.price) || 0,
        description: d.description || '',
        items: d.items.map((i) => ({ productId: Number(i.productId), qty: Number(i.qty) }))
      };
      if (modal.mode === 'create') await apiFetch('/api/combos', { method: 'POST', body });
      else await apiFetch(`/api/combos/${d.id}`, { method: 'PATCH', body });
      setModal(null);
      showToast('Combo guardado', { type: 'success' });
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="flex justify-between items-center">
        <p className="text-[#78716C]">Cada combo suma sus productos reales en el Mostrador y descuenta el stock de cada componente.</p>
        <button type="button" onClick={openNew} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">
          <Plus className="w-3.5 h-3.5" /> Nuevo combo
        </button>
      </div>

      <div className="bg-white border border-[#E4DDD3] rounded-2xl divide-y divide-[#F0EBE3]">
        {combos.length === 0 ? (
          <div className="py-8 text-center text-[#A8A29E]">Sin combos creados</div>
        ) : combos.map((c) => (
          <div key={c.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-[#1C1917] flex items-center gap-1.5">
                <span className="px-1.5 py-0.5 rounded bg-[#EFEAE2] font-mono text-[11px]">{c.code}</span>
                {c.name}
                <span className="text-[#15803D] tabular-nums">{fmtMoney(c.price)}</span>
                {c.discountAmount > 0 && <span className="text-[#78716C] line-through tabular-nums">{fmtMoney(c.regularTotal)}</span>}
              </div>
              <div className="text-[#78716C] mt-0.5">
                {c.items.map((i) => `${i.qty}× ${i.productName}`).join(' + ')}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={c.active} onChange={async () => { await apiFetch(`/api/combos/${c.id}`, { method: 'PATCH', body: { active: !c.active } }); load(); }} label={`Activar ${c.name}`} />
              <button type="button" onClick={() => setModal({ mode: 'edit', data: { ...c, items: c.items.map((i) => ({ productId: i.productId, qty: i.qty })) } })} className="p-1.5 rounded-lg border border-[#E4DDD3] bg-white cursor-pointer"><Edit2 className="w-3.5 h-3.5" /></button>
              <button type="button" onClick={async () => { await apiFetch(`/api/combos/${c.id}`, { method: 'DELETE' }); load(); }} className="p-1.5 rounded-lg border border-[#FECACA] bg-white text-[#B91C1C] cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
            </div>
          </div>
        ))}
      </div>

      <Modal open={Boolean(modal)} onClose={() => setModal(null)} title={modal?.mode === 'create' ? 'Nuevo combo' : 'Editar combo'} maxWidth="max-w-md">
        {modal && (
          <form onSubmit={save} className="space-y-2.5 text-xs">
            <div className="grid grid-cols-3 gap-2">
              <input required placeholder="Nombre combo" value={modal.data.name} onChange={(e) => setModal((m) => ({ ...m, data: { ...m.data, name: e.target.value } }))} className="col-span-2 px-2.5 py-1.5 rounded-lg border border-[#D6CFC5]" />
              <input required placeholder="Código" maxLength={12} value={modal.data.code} onChange={(e) => setModal((m) => ({ ...m, data: { ...m.data, code: e.target.value.toUpperCase() } }))} className="px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] font-mono uppercase" />
            </div>
            <div>
              <label className="text-[#57534E] font-medium block mb-1">Precio del combo ($)</label>
              <input type="number" min="0" required value={modal.data.price} onChange={(e) => setModal((m) => ({ ...m, data: { ...m.data, price: e.target.value } }))} className="w-full px-2.5 py-1.5 rounded-lg border border-[#D6CFC5] font-semibold tabular-nums" />
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between items-center">
                <span className="font-medium text-[#57534E]">Componentes</span>
                <button type="button" onClick={() => setModal((m) => ({ ...m, data: { ...m.data, items: [...m.data.items, { productId: products[0]?.id || '', qty: 1 }] } }))} className="text-[#D95D39] font-medium cursor-pointer">+ Agregar ítem</button>
              </div>
              {modal.data.items.map((it, idx) => (
                <div key={idx} className="flex gap-1.5 items-center">
                  <select value={it.productId} onChange={(e) => setModal((m) => { const copy = [...m.data.items]; copy[idx] = { ...copy[idx], productId: e.target.value }; return { ...m, data: { ...m.data, items: copy } }; })} className="flex-1 px-2 py-1.5 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5]">
                    {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({fmtMoney(p.price)})</option>)}
                  </select>
                  <input type="number" min="0.1" step="0.5" value={it.qty} onChange={(e) => setModal((m) => { const copy = [...m.data.items]; copy[idx] = { ...copy[idx], qty: e.target.value }; return { ...m, data: { ...m.data, items: copy } }; })} className="w-16 text-center px-1.5 py-1.5 rounded-lg border border-[#E4DDD3] tabular-nums" />
                  <button type="button" onClick={() => setModal((m) => ({ ...m, data: { ...m.data, items: m.data.items.filter((_, i) => i !== idx) } }))} className="p-1 text-[#A8A29E] hover:text-[#B91C1C] cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setModal(null)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] cursor-pointer">Cancelar</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] text-white font-semibold cursor-pointer">Guardar</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
