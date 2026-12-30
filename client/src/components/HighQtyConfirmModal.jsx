import React, { useEffect, useRef } from 'react';
import { fmtMoney } from '../lib/format.js';
import { getRepeatedDigitSuggestion } from '../lib/smartMatch.js';

export default function HighQtyConfirmModal({ pending, product, threshold, allowNegativeStock = false, onCancel, onConfirm, onApplyFix }) {
  const cancelRef = useRef(null);

  useEffect(() => {
    if (pending && cancelRef.current) {
      const t = setTimeout(() => cancelRef.current?.focus(), 20);
      return () => clearTimeout(t);
    }
  }, [pending]);

  useEffect(() => {
    if (!pending) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending, onCancel]);

  if (!pending || !product) return null;

  const repeated = getRepeatedDigitSuggestion(pending.qty);
  const exceedsStock = product.trackStock && pending.qty > product.stock;
  const blocksConfirm = exceedsStock && !allowNegativeStock;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1917]/60 p-4">
      <div className="bg-white border-2 border-[#D97706] rounded-2xl max-w-sm w-full p-4 space-y-3.5 shadow-2xl">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#FEF3C7] border border-[#FCD34D] text-[#B45309] flex items-center justify-center font-extrabold text-base shrink-0">
            !
          </div>
          <div className="min-w-0">
            <h3 className="font-extrabold text-base text-[#1C1917] leading-snug">
              ¿Seguro que son {pending.qty}× {product.name}?
            </h3>
            <p className="text-xs text-[#57534E] mt-0.5">
              Supera el límite configurado de {threshold} u. por gusto.
            </p>
          </div>
        </div>

        <div className="p-2.5 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#78350F] space-y-1">
          <div>
            Subtotal estimado: <strong className="tabular-nums">{fmtMoney(pending.qty * product.price)}</strong>
          </div>
          {product.trackStock && (
            <div>
              Stock actual en freezer: <strong className="tabular-nums">{product.stock} u.</strong>
            </div>
          )}
          {exceedsStock && (
            <div className="text-[#B91C1C] font-bold">
              {allowNegativeStock
                ? `Supera el stock disponible (${product.stock} u.) — quedará negativo.`
                : `Supera el stock disponible (${product.stock} u.).`}
            </div>
          )}
        </div>

        {repeated !== null && (
          <button
            type="button"
            onClick={() => onApplyFix(repeated)}
            className="w-full py-2 px-3 rounded-xl bg-[#FFF3EC] hover:bg-[#FFE6D8] border-2 border-[#D95D39] text-[#B84323] font-extrabold text-xs transition cursor-pointer"
          >
            Quise poner {repeated}× {product.name} ({fmtMoney(repeated * product.price)})
          </button>
        )}

        <div className="grid grid-cols-2 gap-2 pt-0.5">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="py-2 px-3 rounded-xl border-2 border-[#D6CFC5] bg-[#FAF8F5] hover:bg-[#EFEAE2] text-[#1C1917] font-bold text-xs cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#292524]/30"
          >
            Cancelar (Esc)
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={blocksConfirm}
            className="py-2 px-3 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 disabled:cursor-not-allowed text-white font-bold text-xs cursor-pointer shadow-sm"
          >
            Sí, agregar {pending.qty}×
          </button>
        </div>
      </div>
    </div>
  );
}
