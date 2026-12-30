import React, { useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { SettingsProvider } from './context/SettingsContext.jsx';
import { ToastProvider, useToast } from './context/ToastContext.jsx';
import { apiFetch } from './lib/api.js';
import Layout from './components/Layout.jsx';
import LoginPinPage from './pages/LoginPinPage.jsx';
import PosPage from './pages/PosPage.jsx';
import StockPage from './pages/StockPage.jsx';
import CashPage from './pages/CashPage.jsx';
import CatalogPage from './pages/CatalogPage.jsx';
import ReportsPage from './pages/ReportsPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import GuidePage from './pages/GuidePage.jsx';

function AppContent() {
  const { user, loading } = useAuth();
  const { showToast } = useToast();
  const [activePage, setActivePage] = useState('pos');
  const [settingsTab, setSettingsTab] = useState('pos');
  const [ovenOrders, setOvenOrders] = useState([]);

  const refreshOven = useCallback(async () => {
    if (!user) return;
    try {
      const list = await apiFetch('/api/orders/oven');
      setOvenOrders(list);
    } catch {
      // Ignore transient errors
    }
  }, [user]);

  useEffect(() => {
    refreshOven();
    if (!user) return;
    const interval = setInterval(refreshOven, 15000);
    return () => clearInterval(interval);
  }, [user, refreshOven]);

  const handleDeliverOven = useCallback(async (orderId) => {
    try {
      await apiFetch(`/api/orders/${orderId}/deliver`, { method: 'PATCH' });
      await refreshOven();
      showToast('Pedido entregado', { type: 'success' });
    } catch (err) {
      showToast(err.message, { type: 'error' });
    }
  }, [refreshOven, showToast]);

  const navigate = useCallback((page, tab = null) => {
    if (page === 'printer') {
      setSettingsTab('printer');
      setActivePage('settings');
      return;
    }
    if (page === 'settings' && tab) {
      setSettingsTab(tab);
    }
    setActivePage(page);
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F5F2EC] flex items-center justify-center text-sm text-[#57534E]">
        Iniciando StockSys...
      </div>
    );
  }

  if (!user) {
    return <LoginPinPage />;
  }

  const isOwner = user.role === 'owner';
  const canConfig = isOwner || Boolean(user.canConfigurePos);
  let safePage = activePage;
  if (['catalog', 'reports'].includes(safePage) && !isOwner) safePage = 'pos';
  if (safePage === 'settings' && !canConfig) safePage = 'pos';

  return (
    <Layout
      activePage={safePage}
      onNavigate={navigate}
      ovenOrders={ovenOrders}
      onDeliverOven={handleDeliverOven}
    >
      {safePage === 'pos' && (
        <PosPage
          onRefreshOven={refreshOven}
          onNavigate={navigate}
          ovenOrders={ovenOrders}
          onDeliverOven={handleDeliverOven}
        />
      )}
      {safePage === 'stock' && <StockPage />}
      {safePage === 'cash' && <CashPage onRefreshOven={refreshOven} />}
      {safePage === 'catalog' && isOwner && <CatalogPage />}
      {safePage === 'reports' && isOwner && <ReportsPage />}
      {safePage === 'settings' && canConfig && (
        <SettingsPage initialTab={settingsTab} />
      )}
      {safePage === 'guide' && <GuidePage onNavigate={navigate} />}
    </Layout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <SettingsProvider>
        <ToastProvider>
          <AppContent />
        </ToastProvider>
      </SettingsProvider>
    </AuthProvider>
  );
}
