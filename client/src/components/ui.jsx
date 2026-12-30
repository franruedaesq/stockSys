import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Info, X } from 'lucide-react';

export function Switch({ checked, onChange, disabled = false, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={label}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
        checked ? 'bg-[#D95D39]' : 'bg-[#D6CFC5]'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-sm transition-transform ${
          checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

export function Modal({ open, onClose, title, subtitle, maxWidth = 'max-w-md', borderCls = 'border-[#E4DDD3]', children }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1917]/45 p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className={`bg-white border ${borderCls} rounded-2xl ${maxWidth} w-full shadow-2xl flex flex-col max-h-[90vh]`}>
        {(title || onClose) && (
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#EFEAE2] shrink-0">
            <div className="min-w-0">
              {title && <h3 className="font-semibold text-sm text-[#1C1917] truncate">{title}</h3>}
              {subtitle && <p className="text-xs text-[#78716C] truncate">{subtitle}</p>}
            </div>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-lg text-[#78716C] hover:text-[#1C1917] hover:bg-[#F5F2EC] cursor-pointer shrink-0"
                aria-label="Cerrar"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        )}
        <div className="p-4 overflow-y-auto flex-1">
          {children}
        </div>
      </div>
    </div>
  );
}

export function InfoTip({ text, warn = false, className = '' }) {
  const triggerRef = useRef(null);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const open = hovered || pinned;

  const updatePos = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = 240;
    const left = Math.max(8, Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2));
    const placeBelow = rect.top < 78;
    const top = placeBelow ? rect.bottom + 6 : rect.top - 6;
    setPos({ top, left, placeBelow });
  };

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setPinned(false);
        setHovered(false);
      }
    };
    const onClickOutside = (e) => {
      if (triggerRef.current && !triggerRef.current.contains(e.target)) {
        setPinned(false);
      }
    };
    const onScroll = () => updatePos();
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, [open]);

  if (!text) return null;
  const Icon = warn ? AlertCircle : Info;

  return (
    <span className={`inline-flex items-center align-middle ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={text}
        onMouseEnter={() => { updatePos(); setHovered(true); }}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => { updatePos(); setHovered(true); }}
        onBlur={() => setHovered(false)}
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          updatePos();
          setPinned((v) => !v);
        }}
        className={`inline-flex items-center justify-center rounded-full p-0.5 cursor-help transition focus:outline-none focus:ring-2 focus:ring-[#D95D39]/30 ${
          warn ? 'text-[#D97706] hover:text-[#B45309]' : 'text-[#A8A29E] hover:text-[#57534E]'
        }`}
      >
        <Icon className="w-[15px] h-[15px]" />
      </button>
      {open && (
        <span
          role="tooltip"
          style={{
            position: 'fixed',
            left: `${pos.left}px`,
            top: `${pos.top}px`,
            transform: pos.placeBelow ? 'none' : 'translateY(-100%)'
          }}
          className="max-w-[240px] w-max px-2.5 py-2 rounded-lg bg-[#1C1917] text-white text-[11px] font-normal leading-snug shadow-lg z-[80] pointer-events-none whitespace-normal text-left"
        >
          {text}
        </span>
      )}
    </span>
  );
}
