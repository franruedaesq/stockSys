import React, { useEffect, useMemo, useState } from 'react';
import { Printer } from 'lucide-react';
import QRCode from 'qrcode';
import { fmtDateTime, fmtMoney, fmtQty, roundQty } from '../lib/format.js';
import { apiFetch } from '../lib/api.js';
import { Modal } from './ui.jsx';

function OfflineQrSvg({ value, size = 148 }) {
  const svgData = useMemo(() => {
    const payload = String(value || '').trim();
    if (!payload) return null;
    try {
      const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
      const count = qr.modules.size;
      const margin = 2;
      const total = count + margin * 2;
      let d = '';
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          if (qr.modules.get(r, c)) d += `M${c + margin},${r + margin}h1v1h-1z`;
        }
      }
      return { total, d };
    } catch {
      return null;
    }
  }, [value]);

  if (!svgData) return null;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${svgData.total} ${svgData.total}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      className="mx-auto my-1 bg-white"
    >
      <path d={svgData.d} fill="#000" />
    </svg>
  );
}

function fmtLineQty(item) {
  const q = fmtQty(item.qty);
  return item.unit_type === 'kg' ? `${q}kg` : `${q}x`;
}

export function ThermalTicketPreview({ order, shopConfig = {}, printerConfig = {}, tab = 'kitchen' }) {
  if (!order) return null;
  const kOpts = printerConfig.kitchenOptions || {
    showShopName: false,
    largeFont: true,
    showPrices: false,
    showNotes: true,
    showCustomer: true,
    showTime: true
  };
  const cOpts = printerConfig.customerOptions || {
    showShopInfo: true,
    showHeader: true,
    showOrderNumber: true,
    showPayment: true,
    showChange: true,
    showFooter: true
  };

  const items = order.items || [];
  const totalUnits = roundQty(items.reduce((acc, i) => acc + Number(i.qty || 0), 0));

  if (tab === 'kitchen') {
    return (
      <div id="printable-receipt" className="thermal-paper w-[280px] px-4 py-5 text-xs leading-relaxed">
        <div className="text-center font-bold border-b-2 border-dashed border-neutral-800 pb-2 mb-2">
          {kOpts.showShopName && shopConfig.name && (
            <div className="text-xs uppercase mb-0.5">{shopConfig.name}</div>
          )}
          <div className="text-lg leading-tight">{order.is_outflow ? 'SALIDA SIN VENTA' : `PEDIDO #${order.order_number}`}</div>
          <div className="text-xs">HORNO · {String(order.cooking || 'Horneadas').toUpperCase()}</div>
          {kOpts.showTime !== false && (
            <div className="text-xs font-normal mt-0.5">Fecha: {fmtDateTime(order.created_at)}</div>
          )}
          {kOpts.showCustomer !== false && order.customer_name && (
            <div className="text-xs mt-1">CLIENTE: {order.customer_name.toUpperCase()}</div>
          )}
        </div>

        <div className="space-y-1.5 py-1 border-b border-dashed border-neutral-800">
          {items.map((i, idx) => (
            <div key={idx}>
              <div className={kOpts.largeFont !== false ? 'text-sm font-bold' : 'text-xs font-bold'}>
                {fmtLineQty(i)} {String(i.product_name || i.name).toUpperCase()}
              </div>
              {kOpts.showPrices && (
                <div className="text-right text-xs">{fmtMoney(i.subtotal)}</div>
              )}
            </div>
          ))}
        </div>

        <div className="pt-2 flex justify-between font-bold">
          <span>TOTAL UNIDADES:</span>
          <span>{totalUnits}</span>
        </div>

        {kOpts.showNotes !== false && order.note && (
          <div className="mt-2.5 p-1.5 bg-neutral-900 text-white font-bold text-center">
            NOTA: {order.note.toUpperCase()}
          </div>
        )}
      </div>
    );
  }

  return (
    <div id="printable-receipt" className="thermal-paper w-[280px] px-4 py-5 text-xs leading-relaxed">
      <div className="text-center border-b-2 border-dashed border-neutral-800 pb-2 mb-2">
        {cOpts.showShopInfo !== false && (
          <>
            <div className="font-bold text-sm">{String(shopConfig.name || 'La Casa de la Empanada').toUpperCase()}</div>
            {shopConfig.address && <div>{shopConfig.address}</div>}
            {shopConfig.phone && <div>Tel/WA: {shopConfig.phone}</div>}
            {shopConfig.instagram && <div>IG: {shopConfig.instagram}</div>}
          </>
        )}
        {cOpts.showHeader !== false && shopConfig.headerText && (
          <div className="whitespace-pre-line mt-0.5">{shopConfig.headerText}</div>
        )}
        {order.fiscal_invoice?.cae ? (
          <div className="font-bold mt-0.5">
            FACTURA {order.fiscal_invoice.invoice_type || 'C'} N° {String(order.fiscal_invoice.point_of_sale || 1).padStart(4, '0')}-{String(order.fiscal_invoice.invoice_number || 0).padStart(8, '0')}
          </div>
        ) : (
          <>
            <div className="mt-0.5">COMPROBANTE NO FISCAL</div>
            <div className="font-bold">NO VÁLIDO COMO FACTURA</div>
          </>
        )}
        {cOpts.showOrderNumber !== false && (
          <div className="font-bold mt-0.5">
            {order.is_outflow ? 'SALIDA SIN VENTA' : `Pedido #${order.order_number}`} · {fmtDateTime(order.created_at)}
          </div>
        )}
        {order.customer_name && <div>Cliente: {order.customer_name}</div>}
      </div>

      <div className="space-y-1 py-1 border-b border-dashed border-neutral-800">
        {items.map((i, idx) => {
          const unitPrice = Number(i.unit_price) > 0
            ? Number(i.unit_price)
            : (i.qty > 0 && i.subtotal > 0 ? Math.round(i.subtotal / i.qty) : 0);
          return (
            <div key={idx} className="flex justify-between gap-2">
              <span className="min-w-0">
                {fmtLineQty(i)} {i.product_name || i.name}
                {Number(i.qty) !== 1 && unitPrice > 0 && <span className="text-neutral-600"> ({fmtMoney(unitPrice)})</span>}
              </span>
              <span className="shrink-0 tabular-nums">{fmtMoney(i.subtotal)}</span>
            </div>
          );
        })}
      </div>

      <div className="pt-2 space-y-0.5">
        {((Number(order.discount) || 0) > 0 || (Number(order.promo_discount) || 0) > 0 || (Number(order.manual_discount) || 0) > 0) && (() => {
          const pDisc = Number(order.promo_discount) || 0;
          const mDisc = Number(order.manual_discount) || 0;
          const tDisc = Number(order.discount) || 0;
          const mReason = order.manual_discount_reason || order.outflow_reason || '';
          return (
            <>
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="tabular-nums">{fmtMoney(order.subtotal)}</span>
              </div>
              {pDisc > 0 && (
                <div className="flex justify-between gap-2">
                  <span className="truncate">{order.promo_label ? `Promo (${order.promo_label})` : 'Promo'}</span>
                  <span className="tabular-nums shrink-0">-{fmtMoney(pDisc)}</span>
                </div>
              )}
              {mDisc > 0 && (
                <div className="flex justify-between gap-2">
                  <span className="truncate">
                    {order.is_outflow
                      ? `Descuento 100%${mReason ? ` (${mReason})` : ''}`
                      : `Descuento${mReason ? ` (${mReason})` : ''}`}
                  </span>
                  <span className="tabular-nums shrink-0">-{fmtMoney(mDisc)}</span>
                </div>
              )}
              {pDisc === 0 && mDisc === 0 && tDisc > 0 && (
                <div className="flex justify-between">
                  <span>Descuento</span>
                  <span className="tabular-nums">-{fmtMoney(tDisc)}</span>
                </div>
              )}
            </>
          );
        })()}
        {order.channel_name && order.channel_name !== 'Mostrador' && (
          <div className="flex justify-between">
            <span>Canal</span>
            <span>{order.channel_name}</span>
          </div>
        )}
        {(Number(order.channel_adjustment_amount) || 0) !== 0 && (
          <div className="flex justify-between">
            <span>
              {(Number(order.channel_adjustment_amount) || 0) > 0
                ? `Recargo (${Number(order.channel_adjustment_percent) || 0}%)`
                : `Desc. canal (${Number(order.channel_adjustment_percent) || 0}%)`}
            </span>
            <span className="tabular-nums">
              {(Number(order.channel_adjustment_amount) || 0) > 0
                ? `+${fmtMoney(order.channel_adjustment_amount)}`
                : `-${fmtMoney(Math.abs(Number(order.channel_adjustment_amount) || 0))}`}
            </span>
          </div>
        )}
        <div className="flex justify-between font-bold text-sm pt-0.5">
          <span>TOTAL</span>
          <span className="tabular-nums">{fmtMoney(order.total)}</span>
        </div>
        {cOpts.showPayment !== false && (
          <div className="space-y-0.5 text-xs pt-0.5">
            <div className="flex justify-between">
              <span>Pago:</span>
              <span>{order.payment_method}</span>
            </div>
            {order.payment_method === 'Mixto' && order.payment_breakdown && Object.entries(order.payment_breakdown)
              .filter(([, amt]) => Number(amt) > 0)
              .map(([method, amt]) => (
                <div key={method} className="flex justify-between pl-2 text-neutral-700">
                  <span>- {method}:</span>
                  <span className="tabular-nums">{fmtMoney(amt)}</span>
                </div>
              ))}
            {cOpts.showChange !== false && order.payment_method === 'Efectivo' && order.cash_paid > 0 && (
              <>
                <div className="flex justify-between">
                  <span>Paga con:</span>
                  <span className="tabular-nums">{fmtMoney(order.cash_paid)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Vuelto:</span>
                  <span className="tabular-nums">{fmtMoney(order.change_amount)}</span>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {(order.payment_account_alias || order.payment_account_cbu || order.payment_account_qr) && (
        <div className="text-center mt-2.5 pt-2 border-t border-dashed border-neutral-800 space-y-0.5">
          <div className="font-bold">DATOS PARA TRANSFERENCIA</div>
          {order.payment_account_name && <div>{order.payment_account_name}</div>}
          {order.payment_account_alias && <div className="font-bold">Alias: {order.payment_account_alias}</div>}
          {order.payment_account_cbu && <div className="break-all text-[11px]">CBU/CVU: {order.payment_account_cbu}</div>}
          <div className="font-bold text-base pt-1 tabular-nums">
            {fmtMoney(Number(order.payment_account_amount) > 0 ? order.payment_account_amount : order.total)}
          </div>
          {order.payment_account_qr && (
            <div className="pt-1">
              <OfflineQrSvg value={order.payment_account_qr} size={148} />
              <div>Escaneá para pagar</div>
            </div>
          )}
        </div>
      )}

      {order.fiscal_invoice?.cae && (
        <div className="text-center mt-2.5 pt-2 border-t border-dashed border-neutral-800 space-y-0.5">
          <div className="font-bold">CAE: {order.fiscal_invoice.cae}</div>
          {order.fiscal_invoice.cae_due_date && <div>Vto. CAE: {order.fiscal_invoice.cae_due_date}</div>}
          {order.fiscal_invoice.qr_payload && <OfflineQrSvg value={order.fiscal_invoice.qr_payload} size={140} />}
        </div>
      )}

      <div className="text-center mt-3 pt-2 border-t border-dashed border-neutral-800">
        <div>Unidades: {totalUnits} ({order.cooking || 'Horneadas'})</div>
        {cOpts.showFooter !== false && shopConfig.footerMessage && (
          <div className="mt-1 font-medium whitespace-pre-line">{shopConfig.footerMessage}</div>
        )}
      </div>
    </div>
  );
}

export default function ReceiptPreviewModal({ order, printWarnings = [], shopConfig, printerConfig, onClose, title = 'Pedido confirmado', initialTab = null }) {
  const isBlindOrder = Boolean(order?.blindMode);
  const [tab, setTab] = useState(isBlindOrder ? 'kitchen' : (initialTab === 'kitchen' ? 'kitchen' : 'customer'));
  const [printing, setPrinting] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (order?.blindMode) setTab('kitchen');
    else if (initialTab === 'kitchen' || initialTab === 'customer') setTab(initialTab);
  }, [order, initialTab]);

  useEffect(() => {
    if (!order) return;
    const onKey = (e) => {
      if (e.key === 'Enter' && !['BUTTON', 'INPUT'].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [order, onClose]);

  if (!order) return null;

  async function handlePrint(targetType = tab) {
    if (!printerConfig || printerConfig.mode === 'preview') {
      if (targetType !== tab) setTab(targetType);
      setTimeout(() => window.print(), 60);
      return;
    }
    setPrinting(true);
    setMsg('');
    try {
      const res = await apiFetch('/api/printer/print', {
        method: 'POST',
        body: order.is_outflow ? { outflowOrder: order, type: targetType } : { orderId: order.id, type: targetType }
      });
      const label = targetType === 'customer' ? 'Ticket Cliente' : 'Comanda Horno';
      setMsg(res.result?.sent ? `${label} enviado a la impresora térmica.` : res.result?.message || 'Listo.');
    } catch (err) {
      setMsg(`Error: ${err.message}`);
    } finally {
      setPrinting(false);
    }
  }

  const otherType = tab === 'customer' ? 'kitchen' : 'customer';
  const otherLabel = tab === 'customer' ? '+ Comanda Horno' : '+ Ticket Cliente';
  const isPhysical = printerConfig?.mode && printerConfig.mode !== 'preview';

  return (
    <Modal
      open={Boolean(order)}
      onClose={onClose}
      title={title}
      subtitle="Vista previa 80mm"
      maxWidth="max-w-md"
    >
      <div className="space-y-3.5">
        {printWarnings.length > 0 && (
          <div className="p-2.5 rounded-lg bg-[#FEF3C7] border border-[#FCD34D] text-xs text-[#92400E]">
            {printWarnings.join(' · ')}
          </div>
        )}

        <div className="flex justify-center py-5 px-2 rounded-xl bg-[#EFEAE2] border border-[#E4DDD3]">
          <ThermalTicketPreview order={order} shopConfig={shopConfig} printerConfig={printerConfig} tab={tab} />
        </div>

        {!isBlindOrder && (
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setTab('customer')}
              className={`py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                tab === 'customer' ? 'bg-[#292524] text-white border-[#292524]' : 'border-[#E4DDD3] bg-[#FAF8F5] text-[#44403C]'
              }`}
            >
              Ticket Cliente
            </button>
            <button
              type="button"
              onClick={() => setTab('kitchen')}
              className={`py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                tab === 'kitchen' ? 'bg-[#292524] text-white border-[#292524]' : 'border-[#E4DDD3] bg-[#FAF8F5] text-[#44403C]'
              }`}
            >
              Comanda Horno
            </button>
          </div>
        )}

        {msg && <div className="text-xs text-center text-[#57534E]">{msg}</div>}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handlePrint(tab)}
            disabled={printing}
            className="flex-1 min-w-[130px] flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl border border-[#D6CFC5] bg-white hover:bg-[#FAF8F5] text-[#1C1917] font-medium text-xs cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            {printing ? 'Enviando...' : tab === 'customer' ? 'Imprimir Ticket' : 'Imprimir Comanda'}
          </button>
          {isPhysical && !isBlindOrder && (
            <button
              type="button"
              onClick={() => handlePrint(otherType)}
              disabled={printing}
              className="py-2 px-3 rounded-xl border border-[#E4DDD3] bg-[#FAF8F5] hover:bg-white text-[#44403C] font-medium text-xs cursor-pointer whitespace-nowrap"
            >
              {otherLabel}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="py-2 px-5 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold text-xs cursor-pointer"
          >
            Listo
          </button>
        </div>
      </div>
    </Modal>
  );
}
