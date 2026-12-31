import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch } from '../lib/api.js';
import { useAuth } from './AuthContext.jsx';

const SettingsContext = createContext(null);

const DEFAULT_SETTINGS = {
  shop: {
    name: 'La Casa de la Empanada',
    headerText: '',
    address: '',
    phone: '',
    instagram: '',
    footerMessage: '¡Gracias por su compra!'
  },
  pos: {
    showKeyboardBlock: true,
    showCardsBlock: true,
    showCodeGuideBlock: false,
    showOvenPanel: true,
    showOvenStrip: true,
    showOvenInEmptyCart: false,
    showCookingToggle: false,
    visiblePaymentMethods: ['Efectivo', 'Transferencia / QR', 'Tarjeta', 'Mixto'],
    cardDensity: 'compact',
    cardInputMode: 'click',
    qtyRepeatMode: 'sum',
    confirmHighQtyEnabled: true,
    confirmHighQtyThreshold: 12,
    consignmentMode: true,
    allowNegativeStock: true,
    blindCashClose: false,
    enableIntelligence: false
  },
  system: {
    mirrorBackupDir: '',
    remoteSupportEnabled: true,
    cloudBackupEnabled: true
  },
  ai: {
    enabled: false,
    provider: 'openai',
    model: 'gpt-5.4-mini',
    doubleVerify: true,
    hasApiKey: false,
    apiKeyMasked: ''
  },
  printer: {
    mode: 'preview',
    lanIp: '192.168.1.50',
    lanPort: 9100,
    usbPrinterName: '',
    paperWidth: 80,
    columns: 48,
    codePage: 'cp858',
    cutMode: 'gs_v_66',
    allowSilentFallback: true,
    autoCut: true,
    autoPrintKitchen: false,
    autoPrintCustomer: true,
    kitchenCopies: 1,
    customerCopies: 1,
    kitchenOptions: {
      showShopName: false,
      largeFont: true,
      showPrices: false,
      showNotes: true,
      showCustomer: true,
      showTime: true
    },
    customerOptions: {
      showShopInfo: true,
      showHeader: true,
      showOrderNumber: true,
      showPayment: true,
      showChange: true,
      showFooter: true
    }
  }
};

export function SettingsProvider({ children }) {
  const { user } = useAuth();
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);

  const loadSettings = useCallback(async () => {
    if (!user) return;
    try {
      const data = await apiFetch('/api/settings');
      setSettings(data);
      setLoaded(true);
    } catch {
      // Keep defaults on transient errors
    }
  }, [user]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const updatePosSettings = useCallback(async (patch) => {
    const next = await apiFetch('/api/settings/pos', { method: 'PUT', body: patch });
    setSettings((prev) => ({ ...prev, pos: next }));
    return next;
  }, []);

  const updateShopSettings = useCallback(async (patch) => {
    const next = await apiFetch('/api/settings/shop', { method: 'PUT', body: patch });
    setSettings((prev) => ({ ...prev, shop: next }));
    return next;
  }, []);

  const updatePrinterSettings = useCallback(async (patch) => {
    const next = await apiFetch('/api/printer/config', { method: 'PUT', body: patch });
    setSettings((prev) => ({ ...prev, printer: next }));
    return next;
  }, []);

  const updateAiSettings = useCallback(async (patch) => {
    const next = await apiFetch('/api/settings/ai', { method: 'PUT', body: patch });
    setSettings((prev) => ({ ...prev, ai: next }));
    return next;
  }, []);

  return (
    <SettingsContext.Provider value={{
      settings,
      loaded,
      loadSettings,
      refreshSettings: loadSettings,
      updatePosSettings,
      updateShopSettings,
      updatePrinterSettings,
      updateAiSettings
    }}>
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettings() {
  return useContext(SettingsContext);
}
