import React from 'react';
import { Modal } from './ui.jsx';

export default function InstallUpdateModal({
  open,
  onClose,
  version = '',
  ovenCount = 0,
  installing = false,
  onConfirm
}) {
  return (
    <Modal
      open={open}
      onClose={() => { if (!installing) onClose?.(); }}
      title={`Actualización v${version || ''} lista`}
      subtitle="Backup automático antes de reiniciar"
      maxWidth="max-w-md"
    >
      <div className="space-y-3 text-xs">
        <p className="text-[#44403C] leading-relaxed">
          La versión <strong>v{version}</strong> ya está descargada. StockSys se va a cerrar y volver a abrir en unos segundos.{' '}
          <strong className="text-[#15803D]">Tus ventas, stock, caja y configuración quedan intactos</strong> (se guarda un backup automático antes de reiniciar).
        </p>

        <div className="p-3 rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] text-[#1E3A8A] space-y-1.5">
          <div className="font-semibold">
            Si Windows muestra una pantalla azul de aviso (&quot;Windows protegió su PC&quot;):
          </div>
          <ol className="list-decimal list-inside space-y-1 leading-relaxed">
            <li>Hacé click en <strong>Más información</strong></li>
            <li>Tocá <strong>Ejecutar de todas formas</strong></li>
            <li>En el instalador, tocá <strong>Siguiente → Instalar</strong> y StockSys vuelve a abrirse solo.</li>
          </ol>
        </div>

        {ovenCount > 0 && (
          <div className="p-2.5 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E]">
            Tenés <strong>{ovenCount} {ovenCount === 1 ? 'pedido' : 'pedidos'} en el horno</strong>. No se pierden al reiniciar, pero podés elegir «Más tarde» si estás atendiendo.
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={installing}
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer"
          >
            Más tarde (al cerrar)
          </button>
          <button
            type="button"
            disabled={installing}
            onClick={onConfirm}
            className="px-4 py-2 rounded-lg bg-[#15803D] hover:bg-[#166534] text-white font-semibold cursor-pointer disabled:opacity-50"
          >
            {installing ? 'Reiniciando...' : 'Instalar y reiniciar'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
