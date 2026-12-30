import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Flame } from 'lucide-react';

export default function TurneroPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/public/turnero');
      if (!res.ok) throw new Error('offline');
      const json = await res.json();
      setData(json);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 4000);
    return () => clearInterval(id);
  }, [load]);

  if (!data && !error) {
    return (
      <div className="min-h-screen bg-[#1C1917] text-white flex items-center justify-center text-lg">
        Cargando turnero...
      </div>
    );
  }

  if (data && data.enabled === false) {
    return (
      <div className="min-h-screen bg-[#F5F2EC] text-[#1C1917] flex items-center justify-center p-6 text-center">
        <div className="max-w-md bg-white border border-[#E4DDD3] rounded-2xl p-8 shadow-sm space-y-2">
          <h1 className="text-xl font-semibold">Turnero desactivado</h1>
          <p className="text-sm text-[#78716C]">
            El Dueño puede activarlo desde <strong>Config → Módulos opcionales → Turnero de pantalla (/turnero)</strong>.
          </p>
        </div>
      </div>
    );
  }

  const inOven = data?.inOven || [];
  const ready = data?.ready || [];

  return (
    <div className="min-h-screen bg-[#1C1917] text-white flex flex-col p-6 gap-6">
      <header className="flex items-center justify-between border-b border-white/10 pb-4">
        <h1 className="text-3xl font-bold tracking-tight">{data?.shopName || 'StockSys'}</h1>
        <span className="text-sm text-white/60 tabular-nums">
          {error ? 'Reconectando...' : 'En vivo'}
        </span>
      </header>

      <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* IN OVEN */}
        <section className="rounded-3xl bg-[#292524] border border-[#F59E0B]/40 p-6 flex flex-col">
          <div className="flex items-center gap-3 mb-5 text-[#FCD34D]">
            <Flame className="w-8 h-8" />
            <h2 className="text-2xl font-bold uppercase tracking-wide">En horno</h2>
          </div>
          {inOven.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-white/40 text-xl">
              Sin pedidos en preparación
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4">
              {inOven.map((o) => (
                <div
                  key={o.orderNumber}
                  className="rounded-2xl bg-[#3B332C] border border-[#F59E0B]/30 p-5 text-center"
                >
                  <div className="text-5xl font-bold tabular-nums text-[#FDE68A]">#{o.orderNumber}</div>
                  {o.customerName && (
                    <div className="text-lg text-white/85 mt-1 truncate">{o.customerName}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* READY */}
        <section className="rounded-3xl bg-[#14532D]/40 border border-[#22C55E]/50 p-6 flex flex-col">
          <div className="flex items-center gap-3 mb-5 text-[#86EFAC]">
            <CheckCircle2 className="w-8 h-8" />
            <h2 className="text-2xl font-bold uppercase tracking-wide">Listo para retirar</h2>
          </div>
          {ready.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-white/40 text-xl">
              Aguardando pedidos listos
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4">
              {ready.map((o) => (
                <div
                  key={`${o.orderNumber}-${o.deliveredAt}`}
                  className="rounded-2xl bg-[#15803D] p-5 text-center shadow-lg"
                >
                  <div className="text-5xl font-bold tabular-nums text-white">#{o.orderNumber}</div>
                  {o.customerName && (
                    <div className="text-lg text-white/95 mt-1 truncate">{o.customerName}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
