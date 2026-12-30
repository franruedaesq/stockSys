import React, { useEffect, useState } from 'react';
import { Delete } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { setCurrentScreen } from '../lib/logger.js';
import { useAuth } from '../context/AuthContext.jsx';

export default function LoginPinPage() {
  const { login } = useAuth();
  const [users, setUsers] = useState([]);
  const [shopName, setShopName] = useState('StockSys');
  const [selectedId, setSelectedId] = useState(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setCurrentScreen('Login');
    apiFetch('/api/auth/users')
      .then((list) => {
        setUsers(list);
        if (list.length > 0) setSelectedId(list[0].id);
      })
      .catch(() => setError('No se pudo conectar con el servidor.'));
    apiFetch('/api/shop/public')
      .then((s) => {
        if (s && s.name) {
          setShopName(s.name);
          document.title = `${s.name} — StockSys`;
        }
      })
      .catch(() => {});
  }, []);

  async function submitPin(nextPin = pin) {
    if (nextPin.length < 4 || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await login(selectedId, nextPin);
    } catch (err) {
      setError(err.message || 'PIN incorrecto');
      setPin('');
    } finally {
      setSubmitting(false);
    }
  }

  function pressDigit(d) {
    if (pin.length >= 6) return;
    setPin((prev) => prev + d);
    setError('');
  }

  function pressBackspace() {
    setPin((prev) => prev.slice(0, -1));
    setError('');
  }

  useEffect(() => {
    const onKey = (e) => {
      if (e.key >= '0' && e.key <= '9') {
        pressDigit(e.key);
      } else if (e.key === 'Backspace') {
        pressBackspace();
      } else if (e.key === 'Enter' && pin.length >= 4) {
        submitPin(pin);
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && users.length > 1) {
        e.preventDefault();
        const idx = users.findIndex((u) => u.id === selectedId);
        const nextIdx = e.key === 'ArrowRight'
          ? (idx + 1) % users.length
          : (idx - 1 + users.length) % users.length;
        setSelectedId(users[nextIdx].id);
        setPin('');
        setError('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const dotCount = Math.max(4, pin.length);

  return (
    <div data-pin-screen="true" className="min-h-screen bg-[#F5F2EC] flex items-center justify-center p-4">
      <div className="bg-white border border-[#E4DDD3] rounded-2xl shadow-sm max-w-xs w-full p-6 space-y-5">
        <div className="text-center space-y-2">
          <div className="w-11 h-11 rounded-2xl bg-[#D95D39] text-white font-semibold text-lg flex items-center justify-center mx-auto">
            {shopName.trim().charAt(0).toUpperCase() || 'S'}
          </div>
          <h1 className="font-semibold text-base text-[#1C1917]">{shopName}</h1>
        </div>

        {/* User selector (also switchable with ←/→) */}
        <div className={`grid gap-1.5 ${users.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {users.map((u) => {
            const active = selectedId === u.id;
            return (
              <button
                key={u.id}
                type="button"
                onClick={() => {
                  setSelectedId(u.id);
                  setPin('');
                  setError('');
                }}
                className={`py-2 px-2.5 rounded-xl border text-center transition cursor-pointer ${
                  active
                    ? 'border-[#292524] bg-[#292524] text-white font-medium'
                    : 'border-[#E8E2D9] bg-[#FAF8F5] text-[#57534E] hover:border-[#C9C1B6]'
                }`}
              >
                <div className="text-xs truncate">{u.name}</div>
              </button>
            );
          })}
        </div>

        {/* PIN circles (4–6 digits) */}
        <div className="flex items-center justify-center gap-3 py-2 min-h-[32px]">
          {Array.from({ length: dotCount }).map((_, i) => (
            <span
              key={i}
              className={`w-3.5 h-3.5 rounded-full border-2 transition ${
                i < pin.length
                  ? 'bg-[#292524] border-[#292524]'
                  : 'bg-transparent border-[#D6CFC5]'
              }`}
            />
          ))}
        </div>

        {error && (
          <div className="text-xs text-[#B91C1C] font-medium text-center">{error}</div>
        )}

        {/* Numeric keypad */}
        <div className="grid grid-cols-3 gap-2">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => pressDigit(d)}
              className="h-12 rounded-xl border border-[#E8E2D9] bg-[#FAF8F5] hover:bg-white hover:border-[#C9C1B6] text-base font-medium text-[#1C1917] tabular-nums transition cursor-pointer"
            >
              {d}
            </button>
          ))}
          <button
            type="button"
            onClick={pressBackspace}
            className="h-12 rounded-xl border border-[#E8E2D9] bg-white hover:bg-[#FAF8F5] flex items-center justify-center text-[#78716C] cursor-pointer"
            aria-label="Borrar"
          >
            <Delete className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => pressDigit('0')}
            className="h-12 rounded-xl border border-[#E8E2D9] bg-[#FAF8F5] hover:bg-white hover:border-[#C9C1B6] text-base font-medium text-[#1C1917] tabular-nums transition cursor-pointer"
          >
            0
          </button>
          <button
            type="button"
            onClick={() => submitPin(pin)}
            disabled={pin.length < 4 || submitting}
            className="h-12 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] disabled:opacity-35 text-white font-semibold text-xs cursor-pointer transition"
          >
            {submitting ? '...' : 'Entrar'}
          </button>
        </div>
      </div>
    </div>
  );
}
