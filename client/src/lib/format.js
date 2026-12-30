export function fmtMoney(n) {
  return '$' + Number(n || 0).toLocaleString('es-AR');
}

export function fmtShortMoney(n) {
  const num = Number(n || 0);
  if (Math.abs(num) >= 1_000_000) {
    const val = num / 1_000_000;
    return `$${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1).replace('.', ',')}M`;
  }
  if (Math.abs(num) >= 1_000) {
    const val = num / 1_000;
    return `$${val % 1 === 0 ? val.toFixed(0) : val.toFixed(0)}k`;
  }
  return `$${Math.round(num)}`;
}

export function roundQty(n) {
  return Math.round(Number(n || 0) * 1000) / 1000;
}

export function fmtQty(qty, unitType = 'unit', { withUnit = false } = {}) {
  const n = roundQty(qty);
  const str = Number.isInteger(n) ? String(n) : String(n).replace(/(\.\d*?[1-9])0+$/, '$1');
  if (withUnit && unitType === 'kg') return `${str} kg`;
  return str;
}

export function fmtTime(ts) {
  if (!ts) return '';
  const m = String(ts).match(/(\d{2}:\d{2})/);
  return m ? m[1] : String(ts);
}

export function fmtDateTime(ts) {
  if (!ts) return '';
  const m = String(ts).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/);
  if (!m) return String(ts);
  return `${m[3]}/${m[2]}/${m[1]} ${m[4]}`;
}

export function fmtDate(d) {
  if (!d) return '';
  const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(d);
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function monthStartISO() {
  return todayISO().slice(0, 7) + '-01';
}

export function daysAgoISO(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function minutesSince(ts) {
  if (!ts) return 0;
  const iso = String(ts).replace(' ', 'T');
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - dt.getTime()) / 60000));
}
