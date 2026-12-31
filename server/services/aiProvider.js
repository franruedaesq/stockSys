import { getCmdMatches, normalizeStr } from '../lib/smartMatch.js';
import { sanitizeString } from './logger.js';

export const OPENAI_PRESET_MODELS = ['gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-6-luna', 'gpt-6.2-sol'];
export const GEMINI_PRESET_MODELS = ['gemini-2.5-flash', 'gemini-2.5-pro'];

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

export function maskApiKey(rawKey) {
  const clean = String(rawKey || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••••••';
  return `••••${clean.slice(-4)}`;
}

export function sanitizeAiSettings(cfg = {}) {
  const provider = cfg.provider === 'gemini' ? 'gemini' : 'openai';
  const defaultModel = provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-5.4-mini';
  const model = String(cfg.model || '').trim() || defaultModel;
  const rawKey = String(cfg.apiKey || '').trim();
  return {
    enabled: Boolean(cfg.enabled),
    provider,
    model,
    doubleVerify: cfg.doubleVerify !== false,
    hasApiKey: Boolean(rawKey),
    apiKeyMasked: maskApiKey(rawKey)
  };
}

function normalizeImageInput(img) {
  if (!img) return null;
  if (typeof img === 'string') {
    const m = img.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
    if (m) return { mimeType: m[1], base64: m[2].replace(/\s+/g, '') };
    return { mimeType: 'image/jpeg', base64: img.replace(/\s+/g, '') };
  }
  const raw = String(img.base64 || img.dataUrl || '').trim();
  if (!raw) return null;
  const m = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (m) return { mimeType: m[1], base64: m[2].replace(/\s+/g, '') };
  return {
    mimeType: String(img.mimeType || 'image/jpeg').trim() || 'image/jpeg',
    base64: raw.replace(/\s+/g, '')
  };
}

export function parseArsAmount(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? Math.max(0, Math.round(val)) : 0;
  }
  const raw = String(val ?? '').trim();
  if (!raw) return 0;
  const cleaned = raw.replace(/[^\d.,]/g, '');
  if (!cleaned) return 0;

  const hasDot = cleaned.includes('.');
  const hasComma = cleaned.includes(',');
  let normalized = cleaned;

  if (hasDot && hasComma) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      // Argentine/EU format: 15.400,50 -> 15400.50
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      // US format: 15,400.50 -> 15400.50
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (hasDot) {
    // Argentine thousands separator (e.g. 2.200 or 1.250.000) vs decimal (e.g. 2200.50)
    normalized = /^\d{1,3}(\.\d{3})+$/.test(cleaned) ? cleaned.replace(/\./g, '') : cleaned;
  } else if (hasComma) {
    // US thousands separator (e.g. 2,200) vs decimal (e.g. 2200,50)
    normalized = /^\d{1,3}(,\d{3})+$/.test(cleaned) ? cleaned.replace(/,/g, '') : cleaned.replace(',', '.');
  }

  const num = Number(normalized);
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
}

export function extractJsonFromAiText(rawText) {
  const str = String(rawText || '').trim();
  if (!str) throw new Error('La IA devolvió una respuesta vacía.');

  const fence = str.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1].trim() : str;

  try {
    return JSON.parse(candidate);
  } catch {
    const firstObj = candidate.indexOf('{');
    const lastObj = candidate.lastIndexOf('}');
    if (firstObj !== -1 && lastObj > firstObj) {
      return JSON.parse(candidate.slice(firstObj, lastObj + 1));
    }
    const firstArr = candidate.indexOf('[');
    const lastArr = candidate.lastIndexOf(']');
    if (firstArr !== -1 && lastArr > firstArr) {
      return JSON.parse(candidate.slice(firstArr, lastArr + 1));
    }
    throw new Error('La IA no devolvió un JSON válido.');
  }
}

export async function callAiJson({ config, prompt, images = [], runtime = {}, timeoutMs = 45000 }) {
  const provider = config?.provider === 'gemini' ? 'gemini' : 'openai';
  const model = String(config?.model || (provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-5.4-mini')).trim();
  const apiKey = String(config?.apiKey || '').trim();

  if (!apiKey) {
    throw Object.assign(new Error('Falta configurar la API Key de IA en Config → Funciones.'), { status: 400 });
  }

  const normImages = (Array.isArray(images) ? images : [])
    .slice(0, 10)
    .map(normalizeImageInput)
    .filter(Boolean);

  const openaiBase = String(
    runtime?.aiEndpoints?.openaiBaseUrl || process.env.STOCKSYS_OPENAI_BASE_URL || DEFAULT_OPENAI_BASE_URL
  ).replace(/\/+$/, '');
  const geminiBase = String(
    runtime?.aiEndpoints?.geminiBaseUrl || process.env.STOCKSYS_GEMINI_BASE_URL || DEFAULT_GEMINI_BASE_URL
  ).replace(/\/+$/, '');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let rawText = '';

    if (provider === 'openai') {
      const contentParts = [{ type: 'text', text: prompt }];
      for (const img of normImages) {
        contentParts.push({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.base64}`, detail: 'high' }
        });
      }

      const res = await fetch(`${openaiBase}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'system',
              content: 'Sos un asistente preciso de gestión para un local de empanadas en Argentina. Respondé SIEMPRE únicamente con JSON válido, sin texto adicional.'
            },
            {
              role: 'user',
              content: normImages.length > 0 ? contentParts : prompt
            }
          ],
          response_format: { type: 'json_object' }
        }),
        signal: controller.signal
      });

      const bodyText = await res.text();
      if (!res.ok) {
        let detail = '';
        try { detail = JSON.parse(bodyText)?.error?.message || ''; } catch { detail = bodyText.slice(0, 180); }
        throw Object.assign(
          new Error(`Error de OpenAI (${res.status}): ${sanitizeString(detail || 'verificá tu API Key y modelo')}`),
          { status: res.status === 401 || res.status === 403 ? 401 : 502 }
        );
      }

      const data = JSON.parse(bodyText);
      const msgContent = data?.choices?.[0]?.message?.content;
      rawText = Array.isArray(msgContent)
        ? msgContent.map((p) => p?.text || '').join('\n')
        : String(msgContent || '');
    } else {
      const parts = [{ text: prompt }];
      for (const img of normImages) {
        parts.push({
          inline_data: { mime_type: img.mimeType, data: img.base64 }
        });
      }

      const url = `${geminiBase}/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseMimeType: 'application/json'
          }
        }),
        signal: controller.signal
      });

      const bodyText = await res.text();
      if (!res.ok) {
        let detail = '';
        try { detail = JSON.parse(bodyText)?.error?.message || ''; } catch { detail = bodyText.slice(0, 180); }
        throw Object.assign(
          new Error(`Error de Gemini (${res.status}): ${sanitizeString(detail || 'verificá tu API Key y modelo')}`),
          { status: res.status === 401 || res.status === 403 ? 401 : 502 }
        );
      }

      const data = JSON.parse(bodyText);
      const respParts = data?.candidates?.[0]?.content?.parts || [];
      rawText = respParts.map((p) => p?.text || '').join('\n');
    }

    return extractJsonFromAiText(rawText);
  } catch (err) {
    if (err.name === 'AbortError') {
      throw Object.assign(new Error('Tiempo de espera agotado al consultar la IA. Probá con menos fotos o reintentá.'), { status: 504 });
    }
    const rawMsg = String(err.message || 'Error al consultar la IA');
    const withoutKey = apiKey ? rawMsg.split(apiKey).join('[REDACTED]') : rawMsg;
    const cleanMsg = sanitizeString(withoutKey);
    throw Object.assign(new Error(cleanMsg), { status: err.status || 502 });
  } finally {
    clearTimeout(timer);
  }
}

export async function testAiConnection({ config, runtime = {} }) {
  const parsed = await callAiJson({
    config,
    prompt: 'Respondé únicamente con este JSON exacto: {"ok": true}',
    images: [],
    runtime,
    timeoutMs: 15000
  });
  return { ok: Boolean(parsed?.ok !== false), provider: config.provider, model: config.model };
}

function getEffectiveUpb(product) {
  return Math.max(1, Number(product?.effectiveUnitsPerBox ?? product?.unitsPerBox ?? product?.categoryUnitsPerBox) || 48);
}

export function matchCatalogProduct(rawQuery, products = []) {
  const q = String(rawQuery || '').trim();
  if (!q) return { product: null, confidence: 'unmatched' };

  const upperQ = q.toUpperCase();
  const byCode = products.find((p) => String(p.code || '').toUpperCase() === upperQ);
  if (byCode) return { product: byCode, confidence: 'high' };

  const normQ = normalizeStr(q);
  const byExactName = products.find((p) => normalizeStr(p.name) === normQ);
  if (byExactName) return { product: byExactName, confidence: 'high' };

  const { items, ambiguous } = getCmdMatches(q, products);
  if (items.length === 0) return { product: null, confidence: 'unmatched' };
  const top = items[0];
  return {
    product: top.p,
    confidence: !ambiguous && top.tier >= 78 ? 'high' : 'review'
  };
}

function normalizeUnitMode(raw, fallback = 'box') {
  const k = normalizeStr(raw);
  if (['box', 'caja', 'cajas', 'cj', 'c'].includes(k)) return 'box';
  if (['dozen', 'docena', 'docenas', 'doc', 'd'].includes(k)) return 'dozen';
  if (['unit', 'unidad', 'unidades', 'un', 'u'].includes(k)) return 'unit';
  return fallback;
}

function unitModeLabel(mode) {
  if (mode === 'box') return 'cajas';
  if (mode === 'dozen') return 'doc.';
  return 'u.';
}

function normalizeRemitoList(rawItems, products, defaultUnitMode) {
  const arr = Array.isArray(rawItems) ? rawItems : [];
  const out = [];
  for (const it of arr) {
    const query = String(it?.code || it?.productCode || it?.name || it?.producto || '').trim();
    const qty = Math.max(0, Number(it?.qty ?? it?.cantidad ?? 0) || 0);
    if (!query && qty <= 0) continue;
    const unitMode = normalizeUnitMode(it?.unitMode || it?.unidad, defaultUnitMode);
    const { product, confidence } = matchCatalogProduct(query, products);
    const upb = Number(it?.unitsPerBox) > 0
      ? Math.max(1, Math.floor(Number(it.unitsPerBox)))
      : (product ? getEffectiveUpb(product) : 48);
    const cleanQty = product?.unitType === 'kg' && unitMode === 'unit'
      ? Math.round(qty * 1000) / 1000
      : Math.floor(qty);
    out.push({
      key: product ? `p:${product.id}` : `q:${normalizeStr(query)}`,
      query,
      product,
      productId: product ? product.id : null,
      productCode: product ? product.code : '',
      productName: product ? product.name : query,
      qty: cleanQty,
      unitMode,
      unitsPerBox: upb,
      confidence
    });
  }
  return out;
}

export function reconcileRemitoPasses(pass1Data, pass2Data, products, defaultUnitMode = 'box', doubleVerify = true) {
  const p1Items = normalizeRemitoList(pass1Data?.items || pass1Data?.lines, products, defaultUnitMode);
  const p2Items = doubleVerify && pass2Data
    ? normalizeRemitoList(pass2Data?.items || pass2Data?.lines, products, defaultUnitMode)
    : null;

  const meta = {
    remitoNumber: String(pass1Data?.remitoNumber || pass2Data?.remitoNumber || '').trim(),
    supplier: String(pass1Data?.supplier || pass2Data?.supplier || '').trim(),
    remitoDate: String(pass1Data?.remitoDate || pass2Data?.remitoDate || '').trim(),
    receiptTotal: parseArsAmount(pass1Data?.receiptTotal) || parseArsAmount(pass2Data?.receiptTotal)
  };

  if (!p2Items) {
    const lines = p1Items.map((it) => ({
      query: it.query,
      productId: it.productId,
      productCode: it.productCode,
      productName: it.productName,
      qty: it.qty,
      unitMode: it.unitMode,
      unitsPerBox: it.unitsPerBox,
      totalUnits: it.unitMode === 'box' ? it.qty * it.unitsPerBox : it.unitMode === 'dozen' ? it.qty * 12 : it.qty,
      confidence: it.productId && it.qty > 0 ? it.confidence : 'review',
      verifyStatus: it.productId && it.qty > 0 && it.confidence === 'high' ? 'single' : 'review',
      mismatchDetail: ''
    }));
    return { meta, lines };
  }

  // Merge duplicates within each pass by key
  const toMap = (list) => {
    const m = new Map();
    for (const it of list) {
      if (!m.has(it.key)) {
        m.set(it.key, { ...it });
      } else {
        const prev = m.get(it.key);
        if (prev.unitMode === it.unitMode) {
          prev.qty = Math.round((prev.qty + it.qty) * 1000) / 1000;
        } else {
          m.set(`${it.key}#${m.size}`, { ...it });
        }
      }
    }
    return m;
  };

  const m1 = toMap(p1Items);
  const m2 = toMap(p2Items);
  const allKeys = Array.from(new Set([...m1.keys(), ...m2.keys()]));

  const lines = allKeys.map((key) => {
    const a = m1.get(key) || null;
    const b = m2.get(key) || null;
    const chosen = a || b;

    let verifyStatus = 'mismatch';
    let mismatchDetail = '';

    if (a && b) {
      const same = a.qty === b.qty && a.unitMode === b.unitMode && a.unitsPerBox === b.unitsPerBox;
      if (same && chosen.productId && chosen.qty > 0 && chosen.confidence === 'high') {
        verifyStatus = 'verified';
      } else if (same && chosen.productId && chosen.qty > 0) {
        verifyStatus = 'mismatch';
        mismatchDetail = 'Coinciden cantidades, revisar variedad';
      } else {
        verifyStatus = 'mismatch';
        mismatchDetail = `P1: ${a.qty} ${unitModeLabel(a.unitMode)} vs P2: ${b.qty} ${unitModeLabel(b.unitMode)}`;
      }
    } else if (a && !b) {
      verifyStatus = 'mismatch';
      mismatchDetail = `Solo en P1: ${a.qty} ${unitModeLabel(a.unitMode)} (P2 no la detectó)`;
    } else if (!a && b) {
      verifyStatus = 'mismatch';
      mismatchDetail = `Solo en P2: ${b.qty} ${unitModeLabel(b.unitMode)} (P1 no la detectó)`;
    }

    return {
      query: chosen.query,
      productId: chosen.productId,
      productCode: chosen.productCode,
      productName: chosen.productName,
      qty: chosen.qty,
      unitMode: chosen.unitMode,
      unitsPerBox: chosen.unitsPerBox,
      totalUnits: chosen.unitMode === 'box' ? chosen.qty * chosen.unitsPerBox : chosen.unitMode === 'dozen' ? chosen.qty * 12 : chosen.qty,
      confidence: verifyStatus === 'verified' ? 'high' : (chosen.productId ? 'review' : 'unmatched'),
      verifyStatus,
      mismatchDetail,
      pass1: a ? { qty: a.qty, unitMode: a.unitMode, unitsPerBox: a.unitsPerBox } : null,
      pass2: b ? { qty: b.qty, unitMode: b.unitMode, unitsPerBox: b.unitsPerBox } : null
    };
  });

  return { meta, lines };
}

function normalizeAuditList(rawItems, products) {
  const arr = Array.isArray(rawItems) ? rawItems : [];
  const out = [];
  for (const it of arr) {
    const query = String(it?.code || it?.productCode || it?.name || it?.producto || '').trim();
    if (!query) continue;
    const { product, confidence } = matchCatalogProduct(query, products);
    const boxes = Math.max(0, Math.floor(Number(it?.boxes ?? it?.cajas) || 0));
    const loose = Math.max(0, Number(it?.loose ?? it?.sueltas ?? 0) || 0);
    out.push({
      key: product ? `p:${product.id}` : `q:${normalizeStr(query)}`,
      query,
      productId: product ? product.id : null,
      productCode: product ? product.code : '',
      productName: product ? product.name : query,
      boxes,
      loose: product?.unitType === 'kg' ? Math.round(loose * 1000) / 1000 : Math.floor(loose),
      confidence
    });
  }
  return out;
}

export function reconcileAuditPasses(pass1Data, pass2Data, products, doubleVerify = true) {
  const p1 = normalizeAuditList(pass1Data?.items, products);
  const p2 = doubleVerify && pass2Data ? normalizeAuditList(pass2Data?.items, products) : null;

  const toAuditMap = (list) => {
    const m = new Map();
    for (const it of list) {
      if (!m.has(it.key)) {
        m.set(it.key, { ...it });
      } else {
        const prev = m.get(it.key);
        prev.boxes += it.boxes;
        prev.loose = Math.round((prev.loose + it.loose) * 1000) / 1000;
      }
    }
    return m;
  };

  if (!p2) {
    return Array.from(toAuditMap(p1).values()).map((it) => ({
      ...it,
      verifyStatus: it.productId && it.confidence === 'high' ? 'single' : 'review',
      mismatchDetail: ''
    }));
  }

  const m1 = toAuditMap(p1);
  const m2 = toAuditMap(p2);
  const allKeys = Array.from(new Set([...m1.keys(), ...m2.keys()]));

  return allKeys.map((key) => {
    const a = m1.get(key) || null;
    const b = m2.get(key) || null;
    const chosen = a || b;

    let verifyStatus = 'mismatch';
    let mismatchDetail = '';
    if (a && b) {
      if (a.boxes === b.boxes && a.loose === b.loose && chosen.productId) {
        verifyStatus = 'verified';
      } else {
        mismatchDetail = `P1: ${a.boxes} cj + ${a.loose} u. vs P2: ${b.boxes} cj + ${b.loose} u.`;
      }
    } else if (a && !b) {
      mismatchDetail = `Solo en P1: ${a.boxes} cj + ${a.loose} u.`;
    } else if (!a && b) {
      mismatchDetail = `Solo en P2: ${b.boxes} cj + ${b.loose} u.`;
    }

    return {
      ...chosen,
      verifyStatus,
      mismatchDetail,
      pass1: a ? { boxes: a.boxes, loose: a.loose } : null,
      pass2: b ? { boxes: b.boxes, loose: b.loose } : null
    };
  });
}
