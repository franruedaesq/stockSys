import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ClipboardList, History, MessageCircle, Minus, Pencil, Plus, Search } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { fmtDate, fmtDateTime, fmtMoney } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Modal } from '../components/ui.jsx';
import StockIntakeModal from '../components/StockIntakeModal.jsx';
import FreezerAuditModal from '../components/FreezerAuditModal.jsx';
import ReorderModal from '../components/ReorderModal.jsx';
import StockOutflowModal from '../components/StockOutflowModal.jsx';

const MOV_LABELS = {
  in: { label: 'Ingreso', cls: 'bg-[#DCFCE7] text-[#15803D]' },
  sale: { label: 'Venta', cls: 'bg-[#E0F2FE] text-[#0369A1]' },
  waste: { label: 'Salida s/v', cls: 'bg-[#FEE2E2] text-[#B91C1C]' },
  adjustment: { label: 'Conteo', cls: 'bg-[#FEF3C7] text-[#B45309]' },
  cancel_return: { label: 'Anulación', cls: 'bg-[#EDE9FE] text-[#6D28D9]' }
};

export default function StockPage() {
  const { user } = useAuth();
  const { settings } = useSettings();
  const supplierLedgerEnabled = Boolean(settings?.pos?.enableSupplierLedger);
  const { showToast } = useToast();
  const canEdit = user?.role === 'owner' || user?.canManageStock;
  const canApplyDiscounts = user?.role === 'owner' || Boolean(user?.canApplyDiscounts);

  const [tab, setTab] = useState('freezer');
  const [summary, setSummary] = useState({ items: [], totalUnits: 0, lowCount: 0, outCount: 0, negativeCount: 0 });
  const [products, setProducts] = useState([]);
  const [boxTemplates, setBoxTemplates] = useState([]);
  const [movements, setMovements] = useState([]);
  const [receiptData, setReceiptData] = useState({ receipts: [], debtBySupplier: [], totalPendingDebt: 0 });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [onlyAlerts, setOnlyAlerts] = useState(false);

  const [intakeOpen, setIntakeOpen] = useState(false);
  const [intakeProduct, setIntakeProduct] = useState(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [reorderOpen, setReorderOpen] = useState(false);
  const [outflowOpen, setOutflowOpen] = useState(false);
  const [outflowInitItems, setOutflowInitItems] = useState([]);

  const [modal, setModal] = useState(null); // 'adjust' | null
  const [selectedProd, setSelectedProd] = useState(null);
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    try {
      const reqs = [
        apiFetch('/api/stock/summary'),
        apiFetch('/api/stock/movements?limit=120'),
        apiFetch('/api/products'),
        apiFetch('/api/box-templates')
      ];
      if (supplierLedgerEnabled) reqs.push(apiFetch('/api/stock/receipts'));
      const [sum, movs, prods, tpls, recs] = await Promise.all(reqs);
      setSummary(sum);
      setMovements(movs);
      setProducts(prods);
      setBoxTemplates(tpls);
      if (supplierLedgerEnabled && recs) setReceiptData(recs);
    } catch (err) {
      showToast(err.message, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [showToast, supplierLedgerEnabled]);

  useEffect(() => {
    load();
  }, [load]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return summary.items.filter((i) => {
      if (onlyAlerts && i.status !== 'low' && i.status !== 'out' && i.status !== 'negative') return false;
      if (q && !`${i.name} ${i.code} ${i.categoryName}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [summary.items, search, onlyAlerts]);

  function openIntake(prod = null) {
    setIntakeProduct(prod ? products.find((p) => p.id === prod.id) || null : null);
    setIntakeOpen(true);
  }

  function openOutflow(prod = null) {
    setOutflowInitItems(prod ? [{ productId: prod.id, qty: 1 }] : []);
    setOutflowOpen(true);
  }

  function openModal(type, prod = null) {
    setSelectedProd(prod || summary.items[0] || null);
    setQty(type === 'adjust' && prod ? String(Math.max(0, prod.stock)) : '');
    setReason('Conteo físico');
    setNote('');
    setModal(type);
  }

  async function submitModal(e) {
    e.preventDefault();
    try {
      if (modal === 'adjust') {
        await apiFetch('/api/stock/adjust', {
          method: 'POST',
          body: { productId: selectedProd.id, countedStock: Number(qty), reason, note }
        });
        showToast(`Stock ajustado en ${selectedProd.name}`, { type: 'success' });
      }
      setModal(null);
      await load();
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }

  const alertCount = summary.lowCount + summary.outCount + (summary.negativeCount || 0);

  return (
    <div className="space-y-3">
      {/* Bare header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex items-baseline gap-3">
          <h1 className="font-semibold text-xl text-[#1C1917]">Stock</h1>
          <span className="text-xs text-[#78716C] tabular-nums">{summary.totalUnits} u. en freezer</span>
        </div>

        {(canEdit || canApplyDiscounts) && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => openIntake(null)}
                  className="px-3 py-1.5 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-medium cursor-pointer"
                >
                  + Remito / Ingreso
                </button>
                <button
                  type="button"
                  onClick={() => setAuditOpen(true)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#E4DDD3] hover:border-[#C9C1B6] text-[#44403C] font-medium cursor-pointer"
                >
                  <ClipboardList className="w-3.5 h-3.5" /> Conteo freezer
                </button>
                <button
                  type="button"
                  onClick={() => setReorderOpen(true)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-[#E4DDD3] hover:border-[#15803D] text-[#44403C] hover:text-[#15803D] font-medium cursor-pointer"
                >
                  <MessageCircle className="w-3.5 h-3.5" /> Pedido WhatsApp
                </button>
              </>
            )}
            {canApplyDiscounts && (
              <button
                type="button"
                onClick={() => openOutflow(null)}
                className="px-3 py-1.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] hover:bg-[#FEE2E2] text-[#B91C1C] font-medium cursor-pointer"
              >
                Salida sin venta
              </button>
            )}
          </div>
        )}
      </div>

      {/* Negative stock alert banner */}
      {summary.negativeCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#B91C1C]">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {summary.negativeCount} {summary.negativeCount === 1 ? 'variedad quedó' : 'variedades quedaron'} con stock negativo por ventas sin ingreso cargado.
            </span>
          </div>
          {canEdit && (
            <button
              type="button"
              onClick={() => {
                setTab('freezer');
                setOnlyAlerts(true);
              }}
              className="px-2.5 py-1 rounded-lg bg-white border border-[#FCA5A5] text-[#B91C1C] font-semibold cursor-pointer"
            >
              Ver y regularizar
            </button>
          )}
        </div>
      )}

      {/* Tabs + filter row */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab('freezer')}
            className={`px-3 py-1.5 rounded-lg font-medium border cursor-pointer ${
              tab === 'freezer' ? 'bg-[#292524] text-white border-[#292524]' : 'bg-white text-[#57534E] border-[#E4DDD3]'
            }`}
          >
            Actual
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`flex items-center gap-1 px-3 py-1.5 rounded-lg font-medium border cursor-pointer ${
              tab === 'history' ? 'bg-[#292524] text-white border-[#292524]' : 'bg-white text-[#57534E] border-[#E4DDD3]'
            }`}
          >
            <History className="w-3.5 h-3.5" /> Historial
          </button>
          {supplierLedgerEnabled && (
            <button
              type="button"
              onClick={() => setTab('suppliers')}
              className={`px-3 py-1.5 rounded-lg font-medium border cursor-pointer ${
                tab === 'suppliers' ? 'bg-[#292524] text-white border-[#292524]' : 'bg-white text-[#57534E] border-[#E4DDD3]'
              }`}
            >
              Proveedores
              {receiptData.totalPendingDebt > 0 && (
                <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-[#FEF3C7] text-[#92400E] text-[10px] tabular-nums">
                  {fmtMoney(receiptData.totalPendingDebt)}
                </span>
              )}
            </button>
          )}
        </div>

        {tab === 'freezer' && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOnlyAlerts((v) => !v)}
              className={`px-2.5 py-1.5 rounded-lg border font-medium cursor-pointer tabular-nums ${
                onlyAlerts
                  ? 'bg-[#FEF3C7] text-[#92400E] border-[#FCD34D]'
                  : 'bg-white text-[#57534E] border-[#E4DDD3]'
              }`}
            >
              Bajo / Sin stock{alertCount > 0 ? ` (${alertCount})` : ''}
            </button>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#A8A29E] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar..."
                className="w-40 sm:w-48 pl-8 pr-2.5 py-1.5 rounded-lg border border-[#E4DDD3] bg-white focus:outline-none focus:border-[#D95D39]"
              />
            </div>
          </div>
        )}
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm text-[#78716C]">Cargando...</div>
      ) : tab === 'freezer' ? (
        <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-xs overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left">
              <tr>
                <th className="px-3.5 py-2.5">Variedad</th>
                <th className="px-3 py-2.5 text-right">Freezer</th>
                <th className="px-3 py-2.5 text-right">Entradas</th>
                <th className="px-3 py-2.5 text-right">Ventas</th>
                <th className="px-3 py-2.5 text-right">Mermas</th>
                <th className="px-3 py-2.5 text-center">Estado</th>
                {(canEdit || canApplyDiscounts) && <th className="px-3.5 py-2.5 text-right">Acciones</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EBE3]">
              {filteredItems.map((item) => (
                <tr key={item.id} className={item.status === 'negative' ? 'bg-[#FEF2F2]/60' : 'hover:bg-[#FAF8F5]'}>
                  <td className="px-3.5 py-2">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: item.colorHex }} />
                      <span className="font-mono text-[#A8A29E] w-6">{item.code}</span>
                      <span className="font-medium text-[#1C1917]">{item.name}</span>
                      {item.trackStock && (
                        <span className="text-[11px] text-[#A8A29E] tabular-nums hidden sm:inline" title="Por caja">
                          {item.effectiveUnitsPerBox}/cj
                        </span>
                      )}
                    </div>
                  </td>
                  <td className={`px-3 py-2 text-right font-semibold text-sm tabular-nums ${item.stock < 0 ? 'text-[#B91C1C]' : ''}`}>
                    {item.trackStock ? item.stock : '—'}
                  </td>
                  <td className={`px-3 py-2 text-right tabular-nums ${item.totalIn > 0 ? 'text-[#15803D] font-medium' : 'text-[#C7BFB4]'}`}>
                    {item.totalIn > 0 ? `+${item.totalIn}` : '0'}
                  </td>
                  <td className={`px-3 py-2 text-right tabular-nums ${item.totalSold > 0 ? 'text-[#44403C] font-medium' : 'text-[#C7BFB4]'}`}>
                    {item.totalSold > 0 ? `−${item.totalSold}` : '0'}
                  </td>
                  <td className={`px-3 py-2 text-right tabular-nums ${item.totalWaste > 0 ? 'text-[#B91C1C] font-medium' : 'text-[#C7BFB4]'}`}>
                    {item.totalWaste > 0 ? `−${item.totalWaste}` : '0'}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <span className={`px-2 py-0.5 rounded-full font-medium ${
                      item.status === 'ok' ? 'bg-[#DCFCE7] text-[#15803D]' :
                      item.status === 'low' ? 'bg-[#FEF3C7] text-[#B45309]' :
                      item.status === 'negative' ? 'bg-[#B91C1C] text-white' :
                      item.status === 'out' ? 'bg-[#FEE2E2] text-[#B91C1C]' :
                      'bg-[#EFEAE2] text-[#57534E]'
                    }`}>
                      {item.status === 'ok' ? 'OK' :
                       item.status === 'low' ? 'Bajo' :
                       item.status === 'negative' ? 'Negativo' :
                       item.status === 'out' ? 'Agotada' : 'Libre'}
                    </span>
                  </td>
                  {(canEdit || canApplyDiscounts) && (
                    <td className="px-3.5 py-2 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => openIntake(item)}
                            title="Sumar stock / remito"
                            className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#15803D] hover:text-[#15803D] inline-flex items-center justify-center text-[#57534E] cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canApplyDiscounts && (
                          <button
                            type="button"
                            onClick={() => openOutflow(item)}
                            title="Registrar salida sin venta"
                            className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#B91C1C] hover:text-[#B91C1C] inline-flex items-center justify-center text-[#57534E] cursor-pointer"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => openModal('adjust', item)}
                            title="Ajuste por conteo"
                            className="w-7 h-7 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#292524] hover:text-[#1C1917] inline-flex items-center justify-center text-[#57534E] cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : tab === 'suppliers' && supplierLedgerEnabled ? (
        <div className="space-y-3 text-xs">
          {receiptData.debtBySupplier.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {receiptData.debtBySupplier.map((d) => (
                <div key={d.supplier} className="rounded-2xl p-3.5 bg-[#FFFBEB] border border-[#FCD34D]">
                  <div className="text-[#92400E] font-medium">{d.supplier} ({d.pendingCount} pend.)</div>
                  <div className="text-xl font-semibold tabular-nums text-[#78350F] mt-0.5">{fmtMoney(d.pendingTotal)}</div>
                </div>
              ))}
            </div>
          )}
          <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-xs overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left">
                <tr>
                  <th className="px-3.5 py-2">Fecha</th>
                  <th className="px-3 py-2">Remito</th>
                  <th className="px-3 py-2">Proveedor</th>
                  <th className="px-3 py-2 text-right">Monto</th>
                  <th className="px-3 py-2 text-center">Estado</th>
                  <th className="px-3.5 py-2 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EBE3]">
                {receiptData.receipts.length === 0 ? (
                  <tr><td colSpan={6} className="py-8 text-center text-[#A8A29E]">Sin remitos registrados</td></tr>
                ) : receiptData.receipts.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3.5 py-2 text-[#78716C] tabular-nums">{fmtDate(r.remitoDate) || fmtDateTime(r.createdAt)}</td>
                    <td className="px-3 py-2 font-mono">{r.remitoNumber || '—'}</td>
                    <td className="px-3 py-2 font-medium">{r.supplier}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-semibold">{r.totalAmount > 0 ? fmtMoney(r.totalAmount) : '—'}</td>
                    <td className="px-3 py-2 text-center">
                      <span className={`px-2 py-0.5 rounded-full font-medium ${r.paymentStatus === 'paid' ? 'bg-[#DCFCE7] text-[#15803D]' : 'bg-[#FEF3C7] text-[#92400E]'}`}>
                        {r.paymentStatus === 'paid' ? 'Pagado' : 'Pendiente'}
                      </span>
                    </td>
                    <td className="px-3.5 py-2 text-right">
                      {canEdit && (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/stock/receipts/${r.id}/pay`, {
                              method: 'PATCH',
                              body: { paymentStatus: r.paymentStatus === 'paid' ? 'pending' : 'paid' }
                            });
                            await load();
                          }}
                          className="px-2.5 py-1 rounded-lg border border-[#E4DDD3] bg-white hover:border-[#292524] font-medium cursor-pointer"
                        >
                          {r.paymentStatus === 'paid' ? 'Marcar pend.' : 'Marcar pagado'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-xs overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#FAF8F5] border-b border-[#EFEAE2] text-[#78716C] font-medium text-left">
              <tr>
                <th className="px-3.5 py-2.5">Fecha</th>
                <th className="px-3 py-2.5">Producto</th>
                <th className="px-3 py-2.5">Tipo</th>
                <th className="px-3 py-2.5 text-right">Cambio</th>
                <th className="px-3 py-2.5 text-right">Quedó</th>
                <th className="px-3 py-2.5">Motivo</th>
                <th className="px-3.5 py-2.5">Usuario</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EBE3]">
              {movements.map((m) => {
                const meta = MOV_LABELS[m.type] || { label: m.type, cls: 'bg-[#EFEAE2] text-[#44403C]' };
                return (
                  <tr key={m.id} className="hover:bg-[#FAF8F5]">
                    <td className="px-3.5 py-2 tabular-nums text-[#78716C] whitespace-nowrap">{fmtDateTime(m.createdAt)}</td>
                    <td className="px-3 py-2 font-medium text-[#1C1917]">{m.productName}</td>
                    <td className="px-3 py-2">
                      <span className={`px-2 py-0.5 rounded-full font-medium ${meta.cls}`}>{meta.label}</span>
                    </td>
                    <td className={`px-3 py-2 text-right font-semibold tabular-nums ${m.qtyDelta >= 0 ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>
                      {m.qtyDelta >= 0 ? `+${m.qtyDelta}` : m.qtyDelta}
                      {m.unitMode === 'box' && (
                        <span className="font-normal text-[#78716C]"> ({m.rawQty} cj×{m.unitsPerBoxUsed})</span>
                      )}
                      {m.unitMode === 'dozen' && (
                        <span className="font-normal text-[#78716C]"> ({m.rawQty} doc)</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-[#44403C]">{m.stockAfter}</td>
                    <td className="px-3 py-2 text-[#57534E]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(m.remitoNumber || m.supplier || m.remitoDate) && (
                          <span className="px-1.5 py-0.5 rounded bg-[#EFEAE2] text-[#44403C] text-[11px] font-medium">
                            {[m.remitoNumber && `Remito ${m.remitoNumber}`, m.supplier, m.remitoDate].filter(Boolean).join(' · ')}
                          </span>
                        )}
                        <span>{m.reason}{m.note ? ` · ${m.note}` : ''}</span>
                      </div>
                    </td>
                    <td className="px-3.5 py-2 text-[#78716C]">{m.userName}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Unified Intake / Remitos Modal */}
      <StockIntakeModal
        open={intakeOpen}
        onClose={() => setIntakeOpen(false)}
        products={products}
        boxTemplates={boxTemplates}
        preselectProduct={intakeProduct}
        onSaved={load}
      />

      {/* Bulk Freezer Audit Modal */}
      <FreezerAuditModal
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        items={summary.items}
        onSaved={load}
      />

      {/* WhatsApp Reorder Modal */}
      <ReorderModal
        open={reorderOpen}
        onClose={() => setReorderOpen(false)}
      />

      {/* Multi-item Salida sin venta ($0) Modal */}
      {canApplyDiscounts && (
        <StockOutflowModal
          open={outflowOpen}
          onClose={() => setOutflowOpen(false)}
          mode="stock"
          products={products}
          initialItems={outflowInitItems}
          onSuccess={load}
        />
      )}

      {/* Quick Single Adjust Modal */}
      <Modal
        open={Boolean(modal)}
        onClose={() => setModal(null)}
        maxWidth="max-w-md"
        title="Ajuste rápido de stock"
      >
        <form onSubmit={submitModal} className="space-y-3.5 text-xs">
          <div>
            <label className="font-medium text-[#57534E] block mb-1">Producto</label>
            <select
              value={selectedProd?.id || ''}
              onChange={(e) => {
                const p = summary.items.find((x) => x.id === Number(e.target.value));
                setSelectedProd(p);
                if (modal === 'adjust' && p) setQty(String(Math.max(0, p.stock)));
              }}
              className="w-full px-3 py-2 rounded-lg border border-[#E4DDD3] bg-[#FAF8F5] font-medium"
            >
              {summary.items.map((p) => (
                <option key={p.id} value={p.id}>{p.name} ({p.stock} u.)</option>
              ))}
            </select>
          </div>
          <div>
            <label className="font-medium text-[#57534E] block mb-1">
              {modal === 'adjust' ? 'Cantidad real en freezer' : 'Unidades'}
            </label>
            <input
              type="number"
              min={modal === 'adjust' ? 0 : (selectedProd?.unitType === 'kg' ? 0.01 : 1)}
              step={selectedProd?.unitType === 'kg' ? '0.05' : '1'}
              required
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#D6CFC5] font-semibold text-sm tabular-nums focus:outline-none focus:border-[#D95D39]"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Motivo</label>
              <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]" />
            </div>
            <div>
              <label className="font-medium text-[#57534E] block mb-1">Nota</label>
              <input type="text" value={note} onChange={(e) => setNote(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg border border-[#E4DDD3]" />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setModal(null)} className="px-3.5 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
              Cancelar
            </button>
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer">
              Guardar
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
