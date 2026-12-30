import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { X } from 'lucide-react';

const ToastContext = createContext(null);

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const timerRef = useRef(null);

  const hideToast = useCallback(() => {
    clearTimeout(timerRef.current);
    setToast(null);
  }, []);

  const showToast = useCallback((message, opts = {}) => {
    if (!message) return;
    clearTimeout(timerRef.current);
    const { type = 'info', duration = 3200, action = null } = opts;
    setToast({ id: Date.now(), message, type, action });
    timerRef.current = setTimeout(() => setToast(null), duration);
  }, []);

  const toneCls = toast?.type === 'error'
    ? 'bg-[#B91C1C] text-white border-[#991B1B]'
    : toast?.type === 'success'
      ? 'bg-[#1C1917] text-white border-[#292524]'
      : toast?.type === 'warning'
        ? 'bg-[#92400E] text-white border-[#78350F]'
        : 'bg-[#292524] text-white border-[#44403C]';

  return (
    <ToastContext.Provider value={{ showToast, hideToast }}>
      {children}
      {toast && (
        <div
          key={toast.id}
          className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[70] flex items-center gap-3 px-3.5 py-2 rounded-xl border shadow-xl text-xs font-medium max-w-[92vw] ${toneCls}`}
          role="status"
        >
          <span className="truncate">{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                const fn = toast.action.onClick;
                hideToast();
                fn?.();
              }}
              className="shrink-0 px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 font-semibold text-white cursor-pointer"
            >
              {toast.action.label}
            </button>
          )}
          <button
            type="button"
            onClick={hideToast}
            className="shrink-0 opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Cerrar"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext) || { showToast: () => {}, hideToast: () => {} };
}
