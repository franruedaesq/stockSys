import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Clock,
  Download,
  Flame,
  HelpCircle,
  LogOut,
  Package,
  Settings,
  ShieldAlert,
  ShoppingBag,
  Wallet
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useSettings } from '../context/SettingsContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { apiFetch } from '../lib/api.js';
import { minutesSince } from '../lib/format.js';
import InstallUpdateModal from './InstallUpdateModal.jsx';
import SupportChatBubble from './SupportChatBubble.jsx';

const NAV_ITEMS = [
  { id: 'pos', label: 'Mostrador', icon: ShoppingBag, access: 'all' },
  { id: 'scheduled', label: 'Encargos', icon: Clock, access: 'scheduled' },
  { id: 'stock', label: 'Stock', icon: Package, access: 'all' },
  { id: 'cash', label: 'Caja', icon: Wallet, access: 'all' },
  { id: 'catalog', label: 'Catálogo', icon: BookOpen, access: 'owner' },
  { id: 'reports', label: 'Reportes', icon: BarChart3, access: 'owner' },
  { id: 'settings', label: 'Config', icon: Settings, access: 'config' }
];

export default function Layout({ activePage, onNavigate, ovenOrders = [], onDeliverOven, children }) {
  const { user, logout } = useAuth();
  const { settings } = useSettings();
  const { showToast } = useToast();
  const [ovenOpen, setOvenOpen] = useState(false);
  const [updater, setUpdater] = useState(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [remoteStatus, setRemoteStatus] = useState(null);
  const ovenRef = useRef(null);

  const isOwner = user?.role === 'owner';
  const isRemote = Boolean(user?.isRemote);
  const canConfig = isOwner || Boolean(user?.canConfigurePos);
  const shopName = settings.shop?.name || 'La Casa de la Empanada';
  const shopInitial = shopName.trim().charAt(0).toUpperCase() || 'S';

  const fetchRemoteStatus = useCallback(async () => {
    if (isRemote) return;
    try {
      const st = await apiFetch('/api/remote/status');
      setRemoteStatus(st);
    } catch {
      // ignore transient errors
    }
  }, [isRemote]);

  useEffect(() => {
    if (isRemote) return;
    fetchRemoteStatus();
    const interval = setInterval(fetchRemoteStatus, 5000);
    return () => clearInterval(interval);
  }, [isRemote, fetchRemoteStatus]);

  useEffect(() => {
    document.title = `${shopName} — StockSys`;
  }, [shopName]);

  // Poll desktop updater status quietly for the owner (no interruption during sales)
  const isActiveUpdate = updater?.status === 'checking' || updater?.status === 'downloading';
  useEffect(() => {
    if (!isOwner) {
      setUpdater(null);
      return;
    }
    let active = true;
    const fetchStatus = () => {
      apiFetch('/api/system/info')
        .then((info) => {
          if (active && info?.updater) setUpdater(info.updater);
        })
        .catch(() => {});
    };
    fetchStatus();
    const t0 = setTimeout(fetchStatus, 20000);
    const interval = setInterval(fetchStatus, isActiveUpdate ? 15000 : 2 * 60 * 1000);
    return () => {
      active = false;
      clearTimeout(t0);
      clearInterval(interval);
    };
  }, [isOwner, isActiveUpdate]);

  async function handleConfirmInstallUpdate() {
    setInstallingUpdate(true);
    try {
      await apiFetch('/api/system/install-update', { method: 'POST' });
      showToast('Creando backup y reiniciando StockSys...', { type: 'success' });
      setUpdateModalOpen(false);
    } catch (err) {
      showToast(err.message, { type: 'error' });
      setInstallingUpdate(false);
    }
  }

  useEffect(() => {
    if (!ovenOpen) return;
    const onOutside = (e) => {
      if (ovenRef.current && !ovenRef.current.contains(e.target)) {
        setOvenOpen(false);
      }
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') setOvenOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [ovenOpen]);

  const visibleNav = NAV_ITEMS.filter((item) => {
    if (item.access === 'owner') return isOwner;
    if (item.access === 'config') return canConfig;
    if (item.access === 'scheduled') return Boolean(settings.pos?.enableScheduledOrders);
    return true;
  });

  const ovenCount = ovenOrders.length;

  return (
    <div className="min-h-screen bg-[#F5F2EC] text-[#1C1917] flex flex-col">
      {isRemote && (
        <div className={`sticky top-0 z-40 px-3 py-1.5 text-xs font-semibold flex flex-wrap items-center justify-between gap-2 ${
          user?.remoteMode === 'support'
            ? 'bg-[#312E81] text-white'
            : 'bg-[#115E59] text-white'
        }`}>
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {user?.remoteMode === 'support'
                ? `MODO SOPORTE REMOTO · Conectado a: ${user?.remoteShopLabel || shopName}`
                : `ACCESO WEB DUEÑO · ${shopName}${user?.remoteReadOnly ? ' (Solo lectura)' : ''}`}
            </span>
          </div>
          {user?.remoteMode === 'support' ? (
            <a
              href="/__remote/exit-shop"
              className="px-2.5 py-0.5 rounded-lg bg-white/15 hover:bg-white/25 text-white whitespace-nowrap transition"
            >
              Volver al Panel de Flota
            </a>
          ) : (
            <a
              href="/__remote/logout"
              className="px-2.5 py-0.5 rounded-lg bg-white/15 hover:bg-white/25 text-white whitespace-nowrap transition"
            >
              Salir
            </a>
          )}
        </div>
      )}

      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-[#E8E2D9]">
        <div className="max-w-[1600px] mx-auto px-3 sm:px-4 h-13 flex items-center justify-between gap-2">
          {/* Brand */}
          <button
            type="button"
            onClick={() => onNavigate('pos')}
            className="flex items-center gap-2 min-w-0 cursor-pointer text-left shrink-0"
          >
            <div className="w-7 h-7 rounded-lg bg-[#D95D39] text-white flex items-center justify-center font-semibold text-sm shrink-0">
              {shopInitial}
            </div>
            <span className="font-semibold text-sm truncate hidden md:block max-w-[180px] text-[#1C1917]">
              {shopName}
            </span>
          </button>

          {/* Navigation — single crisp row */}
          <nav className="flex items-center gap-0.5 overflow-x-auto min-w-0">
            {visibleNav.map((item) => {
              const Icon = item.icon;
              const active = activePage === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs whitespace-nowrap transition cursor-pointer ${
                    active
                      ? 'bg-[#292524] text-white font-semibold'
                      : 'text-[#57534E] font-medium hover:bg-[#F5F2EC] hover:text-[#1C1917]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right actions */}
          <div className="flex items-center gap-1.5 shrink-0">
            {!isRemote && remoteStatus?.supportSessionActive && (
              <span
                title={`Soporte técnico conectado (${remoteStatus.supportActorName || 'Soporte'})`}
                className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#C7D2FE] bg-[#EEF2FF] text-[#3730A3] text-[11px] font-semibold whitespace-nowrap"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#4F46E5] animate-pulse" />
                Soporte conectado
              </span>
            )}

            {isOwner && updater?.status === 'downloaded' && (
              <button
                type="button"
                onClick={() => setUpdateModalOpen(true)}
                title="Actualización lista para instalar"
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#86EFAC] bg-[#DCFCE7] hover:bg-[#BBF7D0] text-[#15803D] text-xs font-semibold cursor-pointer transition whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>v{updater.availableVersion || 'nueva'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onNavigate('guide')}
              title="Guía de uso"
              className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition ${
                activePage === 'guide'
                  ? 'bg-[#292524] text-white border-[#292524]'
                  : 'border-[#E8E2D9] bg-[#FAF8F5] text-[#57534E] hover:bg-[#F5F2EC] hover:text-[#1C1917]'
              }`}
            >
              <HelpCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden lg:inline">Guía</span>
            </button>

            {settings.pos?.showOvenPanel !== false && (
              <div className="relative" ref={ovenRef}>
                <button
                  type="button"
                  onClick={() => setOvenOpen((v) => !v)}
                  className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition tabular-nums ${
                    ovenCount > 0
                      ? 'border-[#FCD34D] bg-[#FEF3C7] text-[#92400E] hover:bg-[#FDE68A]'
                      : 'border-[#E8E2D9] bg-[#FAF8F5] text-[#78716C] hover:bg-[#F5F2EC]'
                  }`}
                  title="Pedidos en horno"
                >
                  <Flame className="w-3.5 h-3.5" />
                  <span>{ovenCount}</span>
                </button>

                {ovenOpen && (
                  <div className="absolute right-0 mt-2 w-80 max-w-[90vw] bg-white border border-[#E4DDD3] rounded-xl shadow-xl z-40 overflow-hidden">
                    <div className="px-3 py-2 border-b border-[#EFEAE2] flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#1C1917]">En horno ({ovenCount})</span>
                      <button
                        type="button"
                        onClick={() => setOvenOpen(false)}
                        className="text-xs text-[#78716C] hover:text-[#1C1917] cursor-pointer"
                      >
                        Cerrar
                      </button>
                    </div>
                    <div className="max-h-72 overflow-y-auto divide-y divide-[#F0EBE3]">
                      {ovenCount === 0 ? (
                        <div className="py-6 text-center text-xs text-[#78716C]">Sin pedidos en horno</div>
                      ) : (
                        ovenOrders.map((o) => (
                          <div key={o.id} className="p-2.5 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <div className="font-semibold text-[#1C1917]">
                                #{o.order_number} · {o.cooking}
                                <span className="text-[#78716C] font-normal"> · {minutesSince(o.created_at)}m</span>
                              </div>
                              <div className="text-[#57534E] truncate">
                                {o.items.map((i) => `${i.qty}× ${i.product_name}`).join(', ')}
                              </div>
                              {o.note && <div className="text-[#B84323] font-medium truncate">{o.note}</div>}
                            </div>
                            <button
                              type="button"
                              onClick={() => onDeliverOven?.(o.id)}
                              className="shrink-0 px-2.5 py-1 rounded-lg bg-[#292524] hover:bg-[#1C1917] text-white font-medium cursor-pointer"
                            >
                              Listo
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={logout}
              title="Cambiar de usuario"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#E8E2D9] bg-[#FAF8F5] hover:bg-[#F5F2EC] text-[#44403C] text-xs font-medium cursor-pointer transition"
            >
              <span className="hidden sm:inline">{user?.name}</span>
              <LogOut className="w-3.5 h-3.5 text-[#78716C]" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1600px] w-full mx-auto px-3 sm:px-4 py-3">
        {children}
      </main>

      <SupportChatBubble
        chat={remoteStatus?.chat}
        isRemote={isRemote}
        onRefresh={fetchRemoteStatus}
      />

      <InstallUpdateModal
        open={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
        version={updater?.availableVersion || ''}
        ovenCount={ovenCount}
        installing={installingUpdate}
        onConfirm={handleConfirmInstallUpdate}
      />
    </div>
  );
}
