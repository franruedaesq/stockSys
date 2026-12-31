import { Router } from 'express';
import { getSetting, localDateString } from '../db/database.js';
import { DEFAULT_AI_SETTINGS } from '../db/seed.js';
import { requireAuth, requireOwner, requireStockAccess } from '../middleware/auth.js';
import {
  callAiJson,
  matchCatalogProduct,
  parseArsAmount,
  reconcileAuditPasses,
  reconcileRemitoPasses,
  testAiConnection
} from '../services/aiProvider.js';
import { normalizeStr } from '../lib/smartMatch.js';

function loadActiveCatalog(db) {
  return db.prepare(`
    SELECT p.*, c.name AS category_name, c.slug AS category_slug, c.default_units_per_box
    FROM products p
    JOIN categories c ON c.id = p.category_id
    WHERE p.active = 1 AND c.active = 1
    ORDER BY p.sort_order ASC, p.id ASC
  `).all().map((r) => {
    let aliases = [];
    try { aliases = JSON.parse(r.aliases_json || '[]'); } catch { aliases = []; }
    const catBox = Math.max(1, Number(r.default_units_per_box) || 48);
    const ownBox = r.units_per_box ? Math.max(1, Number(r.units_per_box)) : null;
    return {
      id: r.id,
      categoryId: r.category_id,
      categoryName: r.category_name,
      code: r.code,
      name: r.name,
      price: r.price,
      stock: r.stock,
      aliases,
      unitType: r.unit_type === 'kg' ? 'kg' : 'unit',
      unitsPerBox: ownBox,
      categoryUnitsPerBox: catBox,
      effectiveUnitsPerBox: ownBox || catBox,
      active: true
    };
  });
}

function catalogSummaryText(products) {
  return products
    .map((p) => {
      const al = p.aliases.length ? ` (alias: ${p.aliases.join(', ')})` : '';
      return `- ${p.code} | ${p.name} | Cat: ${p.categoryName} | $${p.price} | ${p.effectiveUnitsPerBox} u./caja${al}`;
    })
    .join('\n');
}

function getEnabledAiConfig(db) {
  const cfg = { ...DEFAULT_AI_SETTINGS, ...(getSetting(db, 'ai', {}) || {}) };
  if (!cfg.enabled) {
    throw Object.assign(new Error('La lectura inteligente con IA está desactivada. Activála en Config → Funciones.'), { status: 400 });
  }
  if (!String(cfg.apiKey || '').trim()) {
    throw Object.assign(new Error('Falta configurar la API Key de IA en Config → Funciones.'), { status: 400 });
  }
  return cfg;
}

function suggestCode(name, usedCodes) {
  const clean = normalizeStr(name).replace(/[^a-z0-9\s]/g, '').trim();
  const words = clean.split(/\s+/).filter(Boolean);
  let base = '';
  if (words.length >= 2) {
    base = (words[0][0] + words[1][0]).toUpperCase();
  } else if (words.length === 1) {
    base = words[0].slice(0, 2).toUpperCase();
  } else {
    base = 'PR';
  }
  if (!usedCodes.has(base)) {
    usedCodes.add(base);
    return base;
  }
  if (words.length >= 1 && words[0].length >= 3) {
    const c3 = words[0].slice(0, 3).toUpperCase();
    if (!usedCodes.has(c3)) {
      usedCodes.add(c3);
      return c3;
    }
  }
  for (let i = 1; i <= 99; i++) {
    const cand = `${base}${i}`.slice(0, 6);
    if (!usedCodes.has(cand)) {
      usedCodes.add(cand);
      return cand;
    }
  }
  return `P${Date.now() % 10000}`;
}

export function createAiRouter(db, runtime = {}) {
  const router = Router();
  const auth = requireAuth(db);

  // Test AI connection (Owner only)
  router.post('/ai/test', auth, requireOwner, async (req, res, next) => {
    try {
      const saved = { ...DEFAULT_AI_SETTINGS, ...(getSetting(db, 'ai', {}) || {}) };
      const body = req.body || {};
      const provider = body.provider === 'gemini' ? 'gemini' : (body.provider === 'openai' ? 'openai' : saved.provider);
      const model = String(body.model || saved.model || (provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-5.4-mini')).trim();
      const rawKey = body.apiKey !== undefined && String(body.apiKey).trim() !== ''
        ? String(body.apiKey).trim()
        : String(saved.apiKey || '').trim();

      if (!rawKey) {
        return res.status(400).json({ error: 'Ingresá una API Key antes de probar la conexión.' });
      }

      const result = await testAiConnection({
        config: { provider, model, apiKey: rawKey },
        runtime
      });
      return res.json({ ok: true, ...result, message: `Conexión exitosa con ${provider === 'gemini' ? 'Google Gemini' : 'OpenAI'} (${model}).` });
    } catch (err) {
      return next(err);
    }
  });

  // 1. Foto de Remito (up to 10 photos + optional 2-pass double verification)
  router.post('/ai/parse-remito', auth, requireStockAccess, async (req, res, next) => {
    try {
      const cfg = getEnabledAiConfig(db);
      const { images = [], defaultUnitMode = 'box' } = req.body || {};
      if (!Array.isArray(images) || images.length === 0) {
        return res.status(400).json({ error: 'Subí al menos una foto del remito.' });
      }
      if (images.length > 10) {
        return res.status(400).json({ error: 'Podés subir hasta 10 fotos por remito.' });
      }

      const products = loadActiveCatalog(db);
      const catText = catalogSummaryText(products);
      const cleanDefault = ['box', 'dozen', 'unit'].includes(defaultUnitMode) ? defaultUnitMode : 'box';

      const basePrompt = `Analizá las fotos del remito de mercadería y devolvé ÚNICAMENTE un JSON válido con esta estructura:
{
  "remitoNumber": "",
  "supplier": "",
  "remitoDate": "YYYY-MM-DD o vacío",
  "receiptTotal": 0,
  "items": [
    { "code": "CR", "name": "Carne Criolla", "qty": 2, "unitMode": "${cleanDefault}", "unitsPerBox": 48 }
  ]
}
Reglas:
- "unitMode" debe ser "box" (cajas), "dozen" (docenas) o "unit" (unidades).
- Usá exactamente el código del catálogo cuando corresponda. Si no estás seguro, poné el texto leído en "name".
- Extraé número de remito, proveedor y fecha si aparecen. Si un dato no figura, dejalo vacío ("" o 0).
Catálogo actual:
${catText}`;

      const verifyPrompt = `Hacé una SEGUNDA LECTURA INDEPENDIENTE desde cero de estas mismas fotos de remito. Revisá cuidadosamente cada número, cantidad, unidad (cajas/docenas/unidades) y gusto para evitar errores de lectura.
Devolvé ÚNICAMENTE un JSON válido con el mismo formato:
{
  "remitoNumber": "",
  "supplier": "",
  "remitoDate": "YYYY-MM-DD o vacío",
  "receiptTotal": 0,
  "items": [
    { "code": "CR", "name": "Carne Criolla", "qty": 2, "unitMode": "${cleanDefault}", "unitsPerBox": 48 }
  ]
}
Catálogo actual:
${catText}`;

      const doubleVerify = cfg.doubleVerify !== false;
      let pass1;
      let pass2 = null;

      if (doubleVerify) {
        [pass1, pass2] = await Promise.all([
          callAiJson({ config: cfg, prompt: basePrompt, images, runtime }),
          callAiJson({ config: cfg, prompt: verifyPrompt, images, runtime })
        ]);
      } else {
        pass1 = await callAiJson({ config: cfg, prompt: basePrompt, images, runtime });
      }

      const reconciled = reconcileRemitoPasses(pass1, pass2, products, cleanDefault, doubleVerify);
      const summary = {
        total: reconciled.lines.length,
        verified: reconciled.lines.filter((l) => l.verifyStatus === 'verified').length,
        mismatch: reconciled.lines.filter((l) => l.verifyStatus === 'mismatch').length,
        unmatched: reconciled.lines.filter((l) => !l.productId).length
      };

      return res.json({
        ok: true,
        doubleVerified: doubleVerify,
        meta: reconciled.meta,
        lines: reconciled.lines,
        summary
      });
    } catch (err) {
      return next(err);
    }
  });

  // 2. Foto de Conteo de Freezer (up to 10 photos + optional 2-pass double verification)
  router.post('/ai/parse-freezer-audit', auth, requireStockAccess, async (req, res, next) => {
    try {
      const cfg = getEnabledAiConfig(db);
      const { images = [] } = req.body || {};
      if (!Array.isArray(images) || images.length === 0) {
        return res.status(400).json({ error: 'Subí al menos una foto de la planilla de conteo.' });
      }
      if (images.length > 10) {
        return res.status(400).json({ error: 'Podés subir hasta 10 fotos por conteo.' });
      }

      const products = loadActiveCatalog(db);
      const catText = catalogSummaryText(products);

      const prompt1 = `Leé la planilla manuscrita o impresa de conteo de freezer en las fotos y devolvé ÚNICAMENTE un JSON válido:
{
  "items": [
    { "code": "CR", "name": "Carne Criolla", "boxes": 2, "loose": 10 }
  ]
}
Reglas:
- "boxes" = cajas cerradas (entero >= 0).
- "loose" = unidades sueltas aparte de las cajas (número >= 0).
- Incluí solo variedades que figuren con conteo en la hoja. Usá los códigos del catálogo.
Catálogo:
${catText}`;

      const prompt2 = `Realizá una SEGUNDA LECTURA INDEPENDIENTE desde cero de la planilla de conteo de freezer para verificar cada dígito manuscrito (cajas cerradas y unidades sueltas).
Devolvé ÚNICAMENTE el JSON:
{
  "items": [
    { "code": "CR", "name": "Carne Criolla", "boxes": 2, "loose": 10 }
  ]
}
Catálogo:
${catText}`;

      const doubleVerify = cfg.doubleVerify !== false;
      let pass1;
      let pass2 = null;

      if (doubleVerify) {
        [pass1, pass2] = await Promise.all([
          callAiJson({ config: cfg, prompt: prompt1, images, runtime }),
          callAiJson({ config: cfg, prompt: prompt2, images, runtime })
        ]);
      } else {
        pass1 = await callAiJson({ config: cfg, prompt: prompt1, images, runtime });
      }

      const items = reconcileAuditPasses(pass1, pass2, products, doubleVerify);
      const summary = {
        total: items.length,
        verified: items.filter((i) => i.verifyStatus === 'verified').length,
        mismatch: items.filter((i) => i.verifyStatus === 'mismatch').length,
        unmatched: items.filter((i) => !i.productId).length
      };

      return res.json({ ok: true, doubleVerified: doubleVerify, items, summary });
    } catch (err) {
      return next(err);
    }
  });

  // 3. Foto de Lista de Precios / Carta (Owner only)
  router.post('/ai/parse-price-list', auth, requireOwner, async (req, res, next) => {
    try {
      const cfg = getEnabledAiConfig(db);
      const { images = [] } = req.body || {};
      if (!Array.isArray(images) || images.length === 0) {
        return res.status(400).json({ error: 'Subí al menos una foto de la lista de precios o carta.' });
      }
      if (images.length > 10) {
        return res.status(400).json({ error: 'Podés subir hasta 10 fotos.' });
      }

      const products = loadActiveCatalog(db);
      const categories = db.prepare('SELECT id, name, slug FROM categories WHERE active = 1 ORDER BY sort_order ASC, id ASC').all();
      const catText = catalogSummaryText(products);
      const catNames = categories.map((c) => c.name).join(', ');

      const prompt = `Leé la lista de precios / carta de las fotos y devolvé ÚNICAMENTE un JSON válido:
{
  "items": [
    { "code": "CR", "name": "Carne Criolla", "category": "Carnes", "price": 2200 }
  ]
}
Reglas:
- "price" debe ser el precio unitario en pesos argentinos (entero sin símbolos ni puntos, ej. 2200).
- Si un producto coincide con el catálogo actual, poné su "code" exacto.
- Si encontrás un producto nuevo que NO está en el catálogo, dejá "code": "" y poné su "name", "category" (eligiendo entre: ${catNames}) y "price".
- No incluyas promos de docena/media docena como productos, solo precios unitarios de cada variedad/producto.
Catálogo actual:
${catText}`;

      const parsed = await callAiJson({ config: cfg, prompt, images, runtime });
      const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];

      const matchedMap = new Map();
      const newProducts = [];
      const usedCodes = new Set(
        db.prepare('SELECT code FROM products').all().map((r) => String(r.code || '').toUpperCase())
      );

      for (const it of rawItems) {
        const name = String(it?.name || '').trim();
        const code = String(it?.code || '').trim();
        const price = parseArsAmount(it?.price);
        if (!name && !code) continue;

        const { product, confidence } = matchCatalogProduct(code || name, products);
        if (product && confidence === 'high') {
          matchedMap.set(product.id, {
            productId: product.id,
            code: product.code,
            name: product.name,
            categoryName: product.categoryName,
            currentPrice: product.price,
            newPrice: price,
            diff: price - product.price,
            changed: price !== product.price
          });
        } else {
          const rawCat = normalizeStr(it?.category || '');
          const matchedCat = categories.find((c) => normalizeStr(c.name) === rawCat || normalizeStr(c.slug) === rawCat) || categories[0];
          newProducts.push({
            suggestedCode: suggestCode(name || code, usedCodes),
            name: name || code,
            categoryId: matchedCat ? matchedCat.id : null,
            categoryName: matchedCat ? matchedCat.name : '',
            price
          });
        }
      }

      const matched = Array.from(matchedMap.values());
      return res.json({
        ok: true,
        matched,
        newProducts,
        summary: {
          matchedCount: matched.length,
          changedCount: matched.filter((m) => m.changed).length,
          newCount: newProducts.length
        }
      });
    } catch (err) {
      return next(err);
    }
  });

  // 4. Foto de ticket de gasto (Caja → + Gasto)
  router.post('/ai/parse-expense', auth, async (req, res, next) => {
    try {
      const cfg = getEnabledAiConfig(db);
      const { images = [] } = req.body || {};
      if (!Array.isArray(images) || images.length === 0) {
        return res.status(400).json({ error: 'Subí la foto del ticket o comprobante de gasto.' });
      }

      const prompt = `Leé este ticket/factura/comprobante de gasto y devolvé ÚNICAMENTE un JSON válido:
{
  "amount": 15400,
  "description": "Verdulería - cebollas y morrones",
  "category": "insumos",
  "date": "YYYY-MM-DD o vacío"
}
Reglas:
- "amount": total pagado en pesos argentinos redondeado a entero (sin $ ni separadores).
- "category": debe ser EXACTAMENTE una de estas opciones: "proveedor", "insumos", "retiro", "delivery", "otro".
- "description": descripción corta y clara en español (comercio + qué se compró, máx. 60 caracteres).`;

      const parsed = await callAiJson({ config: cfg, prompt, images: images.slice(0, 3), runtime });
      const validCats = ['proveedor', 'insumos', 'retiro', 'delivery', 'otro'];
      const amount = parseArsAmount(parsed?.amount);
      const category = validCats.includes(String(parsed?.category || '').toLowerCase())
        ? String(parsed.category).toLowerCase()
        : 'otro';
      const description = String(parsed?.description || '').trim().slice(0, 120);
      const date = String(parsed?.date || '').trim();

      return res.json({ ok: true, amount, category, description, date });
    } catch (err) {
      return next(err);
    }
  });

  // 5. Pegar pedido o subir captura de WhatsApp (Mostrador / Encargos)
  router.post('/ai/parse-whatsapp-order', auth, async (req, res, next) => {
    try {
      const cfg = getEnabledAiConfig(db);
      const text = String(req.body?.text || '').trim();
      const rawImages = Array.isArray(req.body?.images) ? req.body.images : [];
      const normImages = rawImages
        .filter((img) => {
          if (typeof img === 'string') return img.trim().length > 0;
          return img && typeof img.base64 === 'string' && img.base64.trim().length > 0;
        })
        .slice(0, 4);

      if (!text && normImages.length === 0) {
        return res.status(400).json({ error: 'Pegá el mensaje o subí una captura de pantalla de WhatsApp.' });
      }

      const products = loadActiveCatalog(db);
      const catText = catalogSummaryText(products);
      const today = localDateString();

      const textSection = text
        ? `\n\nMensaje de WhatsApp:\n"""\n${text.slice(0, 3000)}\n"""`
        : '';

      const prompt = `Interpretá este pedido recibido por WhatsApp (puede venir como texto y/o captura de pantalla del chat) en una casa de empanadas en Argentina (fecha de hoy: ${today}) y devolvé ÚNICAMENTE un JSON válido:
{
  "customerName": "",
  "customerPhone": "",
  "cooking": "Horneadas",
  "note": "",
  "pickupDate": "",
  "pickupTime": "",
  "items": [
    { "code": "CR", "name": "Carne Criolla", "qty": 4 }
  ]
}
Reglas:
- "cooking": "Crudas" si el cliente pidió crudas/para hornear, sino "Horneadas".
- "pickupTime": formato "HH:MM" (24h) SOLO si el cliente mencionó una hora de retiro (ej. "a las 9 de la noche" -> "21:00"), sino "".
- "pickupDate": "YYYY-MM-DD" si mencionó fecha u hora de retiro (si es hoy, "${today}"), sino "".
- "note": aclaraciones del pedido (ej. "sin picante", "bien doradas", "separar en 2 bolsas").
- Mapeá cada gusto al código exacto del catálogo. Si algo no coincide con ningún producto, poné el texto en "name" con "code": "".
Catálogo:
${catText}${textSection}`;

      const parsed = await callAiJson({ config: cfg, prompt, images: normImages, runtime });
      const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];

      const mergedByProd = new Map();
      const unmatched = [];

      for (const it of rawItems) {
        const query = String(it?.code || it?.name || '').trim();
        const rawQty = Number(it?.qty) || 0;
        if (!query || rawQty <= 0) continue;

        const { product, confidence } = matchCatalogProduct(query, products);
        if (product) {
          const qty = product.unitType === 'kg' ? Math.round(rawQty * 1000) / 1000 : Math.floor(rawQty);
          if (qty <= 0) continue;
          if (mergedByProd.has(product.id)) {
            const prev = mergedByProd.get(product.id);
            prev.qty = Math.round((prev.qty + qty) * 1000) / 1000;
          } else {
            mergedByProd.set(product.id, {
              productId: product.id,
              code: product.code,
              name: product.name,
              unitPrice: product.price,
              unitType: product.unitType,
              qty,
              confidence,
              rawQuery: query
            });
          }
        } else {
          unmatched.push({ rawQuery: query, qty: rawQty });
        }
      }

      const pickupTimeRaw = String(parsed?.pickupTime || '').trim();
      const pickupTime = /^\d{2}:\d{2}$/.test(pickupTimeRaw) ? pickupTimeRaw : '';
      const pickupDateRaw = String(parsed?.pickupDate || '').trim();
      const pickupDate = /^\d{4}-\d{2}-\d{2}$/.test(pickupDateRaw) ? pickupDateRaw : (pickupTime ? today : '');

      return res.json({
        ok: true,
        customerName: String(parsed?.customerName || '').trim().slice(0, 80),
        customerPhone: String(parsed?.customerPhone || '').trim().slice(0, 40),
        cooking: parsed?.cooking === 'Crudas' ? 'Crudas' : 'Horneadas',
        note: String(parsed?.note || '').trim().slice(0, 180),
        pickupDate,
        pickupTime,
        items: Array.from(mergedByProd.values()),
        unmatched
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
