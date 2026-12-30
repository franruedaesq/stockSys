export function normalizeStr(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function roundQty(n) {
  return Math.round(Number(n || 0) * 1000) / 1000;
}

export function parseCommand(raw, { allowDecimals = false } = {}) {
  const text = normalizeStr(raw);
  if (!text) return { qty: 1, query: '', valid: false, pendingQty: false, isDecimal: false };

  if (allowDecimals) {
    // Pending decimal number: "0.", "0,", "1.2", "-0.5"
    if (text === '-' || /^-?\d+(?:[.,]\d*)?$/.test(text)) {
      const normalized = text.replace(',', '.');
      const qty = text === '-' || text.endsWith('.') ? (parseFloat(normalized) || 0) : roundQty(parseFloat(normalized));
      return { qty, query: '', valid: false, pendingQty: true, isDecimal: text.includes('.') || text.includes(',') };
    }

    // "0.5 cri", "0,75 cri", "3cri", "-0.25 cri"
    let md = text.match(/^(-?\d+(?:[.,]\d+)?)\s*([a-z][a-z0-9\s]*)$/);
    if (md) {
      const qty = roundQty(parseFloat(md[1].replace(',', '.')));
      return { qty, query: md[2].trim(), valid: true, pendingQty: false, isDecimal: !Number.isInteger(qty) };
    }

    // "cri 0.5", "cri 1,25"
    md = text.match(/^([a-z][a-z0-9\s]*?)\s+(-?\d+(?:[.,]\d+)?)$/);
    if (md) {
      const qty = roundQty(parseFloat(md[2].replace(',', '.')));
      return { qty, query: md[1].trim(), valid: true, pendingQty: false, isDecimal: !Number.isInteger(qty) };
    }
  } else {
    // Only digits (e.g. "4", "12") or leading minus "-" while typing quantity
    if (text === '-' || /^-?\d+$/.test(text)) {
      const qty = text === '-' ? -1 : parseInt(text, 10);
      return { qty, query: '', valid: false, pendingQty: true, isDecimal: false };
    }

    // "3 cri", "-1 cri", "3cri"
    let m = text.match(/^(-?\d+)\s*([a-z][a-z0-9\s]*)$/);
    if (m) {
      return { qty: parseInt(m[1], 10), query: m[2].trim(), valid: true, pendingQty: false, isDecimal: false };
    }

    // "cri 3", "ar -1"
    m = text.match(/^([a-z][a-z0-9\s]*?)\s+(-?\d+)$/);
    if (m) {
      return { qty: parseInt(m[2], 10), query: m[1].trim(), valid: true, pendingQty: false, isDecimal: false };
    }
  }

  // Only letters -> default qty 1
  return { qty: 1, query: text, valid: true, pendingQty: false, isDecimal: false };
}

export function subsequenceInfo(query, target) {
  let qi = 0;
  let first = -1;
  let last = -1;
  let contiguous = 0;
  let prevMatch = -2;

  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) {
      if (qi === 0 && ti > 0 && target[ti - 1] !== ' ') {
        continue;
      }
      if (first === -1) first = ti;
      last = ti;
      if (ti === prevMatch + 1) contiguous += 1;
      prevMatch = ti;
      qi += 1;
    }
  }

  if (qi < query.length) return null;
  return { first, last, span: last - first + 1, contiguous };
}

export function damerauLevenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const d = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

export function getCmdMatches(query, products = []) {
  if (!query) {
    return {
      items: products.filter((p) => p.isBestSeller).slice(0, 5).map((p) => ({
        p,
        tier: 0,
        score: 0,
        matchType: 'default'
      })),
      ambiguous: false
    };
  }

  const q = normalizeStr(query);
  const qCompact = q.replace(/\s+/g, '');
  const scored = [];

  for (const p of products) {
    const code = normalizeStr(p.code);
    const name = normalizeStr(p.name);
    const desc = normalizeStr(p.description || p.desc || '');
    const words = name.split(/\s+/);
    const aliases = (p.aliases || []).map(normalizeStr);

    let tier = 0;
    let bonus = 0;
    let matchType = '';

    if (code === q) {
      tier = 100;
      matchType = 'exact';
    } else if (name === q || aliases.includes(q)) {
      tier = 96;
      matchType = 'exact';
    } else if (name.startsWith(q)) {
      tier = 90;
      bonus = 0.5;
      matchType = 'prefix';
    } else if (words.some((w) => w.startsWith(q))) {
      tier = 90;
      matchType = 'prefix';
    } else if (aliases.some((a) => a.startsWith(q))) {
      tier = 86;
      matchType = 'prefix';
    } else if (name.includes(q) || aliases.some((a) => a.includes(q))) {
      tier = 78;
      matchType = 'prefix';
    } else if (qCompact.length >= 2) {
      const sub = subsequenceInfo(qCompact, name);
      if (sub) {
        tier = 65;
        const compactness = Math.max(0, 6 - (sub.span - qCompact.length));
        bonus = Math.min(4.5, compactness * 0.4 + sub.contiguous * 0.6 + (sub.first === 0 ? 1 : 0));
        matchType = 'subseq';
      }
    }

    if (tier === 0 && qCompact.length >= 4) {
      const candidates = [name, ...words, ...aliases];
      for (const cand of candidates) {
        if (Math.abs(cand.length - qCompact.length) <= 1 && damerauLevenshtein(qCompact, cand) <= 1) {
          tier = 50;
          matchType = 'fuzzy';
          break;
        }
        if (cand.length > qCompact.length && damerauLevenshtein(qCompact, cand.slice(0, qCompact.length)) <= 1) {
          tier = 50;
          bonus = -0.2;
          matchType = 'fuzzy';
          break;
        }
      }
    }

    if (tier === 0 && desc.includes(q)) {
      tier = 30;
      matchType = 'desc';
    }

    if (tier > 0) {
      const inStockBonus = !p.trackStock || p.stock > 0 ? 0.05 : -0.05;
      scored.push({
        p,
        tier,
        score: tier + bonus + inStockBonus,
        matchType
      });
    }
  }

  scored.sort((a, b) => b.tier - a.tier || b.score - a.score || a.p.name.localeCompare(b.p.name));
  const top = scored.slice(0, 5);
  const ambiguous = top.length >= 2 && top[0].tier === top[1].tier;
  return { items: top, ambiguous };
}

export function needsHighQtyConfirm(qty, settings) {
  if (!settings || !settings.confirmHighQtyEnabled) return false;
  const threshold = Math.max(1, Number(settings.confirmHighQtyThreshold) || 12);
  return qty > threshold;
}

export function getRepeatedDigitSuggestion(qty) {
  const s = String(qty);
  if (s.length === 2 && s[0] === s[1] && s[0] !== '0') {
    return Number(s[0]);
  }
  return null;
}
