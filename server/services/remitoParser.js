import { getCmdMatches, normalizeStr } from '../../client/src/lib/smartMatch.js';

const UNIT_WORDS = {
  c: 'box',
  caja: 'box',
  cajas: 'box',
  cj: 'box',
  caj: 'box',
  b: 'box',
  box: 'box',
  pack: 'box',
  packs: 'box',
  d: 'dozen',
  doc: 'dozen',
  docena: 'dozen',
  docenas: 'dozen',
  dozen: 'dozen',
  dozens: 'dozen',
  dz: 'dozen',
  u: 'unit',
  un: 'unit',
  unid: 'unit',
  unidad: 'unit',
  unidades: 'unit',
  unit: 'unit',
  units: 'unit'
};

function parseUnitModeToken(tok, fallback = 'box') {
  const k = normalizeStr(tok).replace(/\.$/, '');
  return UNIT_WORDS[k] || fallback;
}

function getEffectiveUpb(product) {
  return Math.max(1, Number(product?.effectiveUnitsPerBox ?? product?.unitsPerBox ?? product?.categoryUnitsPerBox) || 48);
}

function matchProductQuery(rawQuery, products, barcode = '') {
  if (barcode) {
    const cleanBc = String(barcode).trim();
    const byBc = products.find((p) => p.barcode && p.barcode.trim() === cleanBc);
    if (byBc) {
      return {
        product: byBc,
        confidence: 'high',
        candidates: [{ id: byBc.id, code: byBc.code, name: byBc.name, effectiveUnitsPerBox: getEffectiveUpb(byBc) }]
      };
    }
  }

  const q = String(rawQuery || '').trim();
  if (!q) {
    return { product: null, confidence: 'unmatched', candidates: [] };
  }

  // Exact code match check first
  const upperQ = q.toUpperCase();
  const byCode = products.find((p) => String(p.code || '').toUpperCase() === upperQ);
  if (byCode) {
    return {
      product: byCode,
      confidence: 'high',
      candidates: [{ id: byCode.id, code: byCode.code, name: byCode.name, effectiveUnitsPerBox: getEffectiveUpb(byCode) }]
    };
  }

  const { items, ambiguous } = getCmdMatches(q, products);
  const candidates = items.map((m) => ({
    id: m.p.id,
    code: m.p.code,
    name: m.p.name,
    effectiveUnitsPerBox: getEffectiveUpb(m.p),
    tier: m.tier,
    matchType: m.matchType
  }));

  if (items.length === 0) {
    return { product: null, confidence: 'unmatched', candidates: [] };
  }

  const top = items[0];
  const highConf = !ambiguous && top.tier >= 78;
  return {
    product: top.p,
    confidence: highConf ? 'high' : 'review',
    candidates
  };
}

function makeLine({ rawLine, query, qty, unitMode, unitsPerBox, barcode, products, defaultUnitMode }) {
  const numQty = Math.max(0, Math.floor(Number(qty) || 0));
  const resolvedMode = parseUnitModeToken(unitMode, defaultUnitMode);
  const { product, confidence, candidates } = matchProductQuery(query, products, barcode);
  const upb = unitsPerBox && Number(unitsPerBox) > 0
    ? Math.max(1, Math.floor(Number(unitsPerBox)))
    : (product ? getEffectiveUpb(product) : 48);

  return {
    rawLine: String(rawLine || '').trim(),
    query: String(query || '').trim(),
    productId: product ? product.id : null,
    productCode: product ? product.code : '',
    productName: product ? product.name : '',
    qty: numQty,
    unitMode: resolvedMode,
    unitsPerBox: upb,
    totalUnits: resolvedMode === 'box' ? numQty * upb : resolvedMode === 'dozen' ? numQty * 12 : numQty,
    confidence: numQty <= 0 ? 'review' : confidence,
    candidates
  };
}

function parseJsonDraft(text, products, defaultUnitMode) {
  let cleaned = String(text || '').trim();
  // Strip markdown code fences if pasted directly from ChatGPT/Gemini/Claude
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) cleaned = fenceMatch[1].trim();

  const parsed = JSON.parse(cleaned);
  const arr = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.items)
      ? parsed.items
      : Array.isArray(parsed?.lines)
        ? parsed.lines
        : null;

  if (!arr) {
    throw new Error('El JSON debe ser una lista de ítems o un objeto con la clave "items".');
  }

  return arr.map((item) => {
    // Support both intake items and audit items (boxes + loose)
    if (item.boxes !== undefined || item.loose !== undefined) {
      const boxes = Math.max(0, Math.floor(Number(item.boxes) || 0));
      const loose = Math.max(0, Math.floor(Number(item.loose) || 0));
      const query = item.code || item.productCode || item.name || item.producto || '';
      const { product, confidence, candidates } = matchProductQuery(query, products, item.barcode);
      const upb = Number(item.unitsPerBox || item.units_per_box) > 0
        ? Math.floor(Number(item.unitsPerBox || item.units_per_box))
        : (product ? getEffectiveUpb(product) : 48);
      return {
        rawLine: JSON.stringify(item),
        query: String(query),
        productId: product ? product.id : null,
        productCode: product ? product.code : '',
        productName: product ? product.name : '',
        boxes,
        loose,
        qty: boxes,
        unitMode: 'box',
        unitsPerBox: upb,
        totalUnits: boxes * upb + loose,
        confidence,
        candidates
      };
    }

    const query = item.code || item.productCode || item.name || item.producto || item.variedad || '';
    const qty = item.qty ?? item.cantidad ?? item.quantity ?? 0;
    const unitMode = item.unitMode || item.unit || item.unidad || item.modo || defaultUnitMode;
    const unitsPerBox = item.unitsPerBox ?? item.units_per_box ?? item.unidadesPorCaja ?? null;
    return makeLine({
      rawLine: JSON.stringify(item),
      query,
      qty,
      unitMode,
      unitsPerBox,
      barcode: item.barcode || '',
      products,
      defaultUnitMode
    });
  });
}

function parseCsvLine(line, delimiter) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCsvDraft(text, products, defaultUnitMode) {
  const rawLines = String(text || '')
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length === 0) return [];

  // Detect delimiter (; , or tab)
  const sample = rawLines[0];
  const delim = sample.includes('\t') ? '\t' : sample.includes(';') ? ';' : ',';
  const firstCols = parseCsvLine(rawLines[0], delim).map((c) => normalizeStr(c));
  const hasHeader = firstCols.some((c) => ['codigo', 'code', 'producto', 'variedad', 'nombre', 'cantidad', 'qty', 'cajas', 'boxes', 'unidad'].includes(c));

  const startIdx = hasHeader ? 1 : 0;
  const colIdx = (names) => firstCols.findIndex((c) => names.includes(c));

  const idxCode = hasHeader ? colIdx(['codigo', 'code', 'cod']) : -1;
  const idxName = hasHeader ? colIdx(['producto', 'variedad', 'nombre', 'name', 'descripcion']) : -1;
  const idxQty = hasHeader ? colIdx(['cantidad', 'qty', 'cant', 'quantity']) : -1;
  const idxUnit = hasHeader ? colIdx(['unidad', 'unit', 'unitmode', 'modo', 'tipo']) : -1;
  const idxUpb = hasHeader ? colIdx(['uxcaja', 'unidadesporcaja', 'unitsperbox', 'porcaja']) : -1;
  const idxBoxes = hasHeader ? colIdx(['cajas', 'boxes']) : -1;
  const idxLoose = hasHeader ? colIdx(['sueltas', 'loose', 'resto']) : -1;

  const lines = [];
  for (let i = startIdx; i < rawLines.length; i++) {
    const cols = parseCsvLine(rawLines[i], delim);
    if (cols.every((c) => !c)) continue;

    if (hasHeader && (idxBoxes >= 0 || idxLoose >= 0)) {
      const query = (idxCode >= 0 && cols[idxCode]) || (idxName >= 0 && cols[idxName]) || cols[0] || '';
      const boxes = idxBoxes >= 0 ? Math.max(0, Math.floor(Number(cols[idxBoxes]) || 0)) : 0;
      const loose = idxLoose >= 0 ? Math.max(0, Math.floor(Number(cols[idxLoose]) || 0)) : 0;
      const { product, confidence, candidates } = matchProductQuery(query, products);
      const upb = idxUpb >= 0 && Number(cols[idxUpb]) > 0
        ? Math.floor(Number(cols[idxUpb]))
        : (product ? getEffectiveUpb(product) : 48);
      lines.push({
        rawLine: rawLines[i],
        query,
        productId: product ? product.id : null,
        productCode: product ? product.code : '',
        productName: product ? product.name : '',
        boxes,
        loose,
        qty: boxes,
        unitMode: 'box',
        unitsPerBox: upb,
        totalUnits: boxes * upb + loose,
        confidence,
        candidates
      });
      continue;
    }

    if (hasHeader && (idxCode >= 0 || idxName >= 0)) {
      const query = (idxCode >= 0 && cols[idxCode]) || (idxName >= 0 && cols[idxName]) || '';
      const qty = idxQty >= 0 ? cols[idxQty] : 0;
      const unitMode = idxUnit >= 0 ? cols[idxUnit] : defaultUnitMode;
      const upb = idxUpb >= 0 ? cols[idxUpb] : null;
      lines.push(makeLine({ rawLine: rawLines[i], query, qty, unitMode, unitsPerBox: upb, products, defaultUnitMode }));
    } else if (cols.length >= 2) {
      // Heuristic: "CR;2;box" or "2;CR;caja"
      const c0Num = /^\d+$/.test(cols[0]);
      const query = c0Num ? cols[1] : cols[0];
      const qty = c0Num ? cols[0] : cols[1];
      const unitMode = cols[2] || defaultUnitMode;
      const upb = cols[3] || null;
      lines.push(makeLine({ rawLine: rawLines[i], query, qty, unitMode, unitsPerBox: upb, products, defaultUnitMode }));
    }
  }

  return lines;
}

const SKIP_TEXT_REGEX = /^(remito|fecha|cliente|total|subtotal|cuit|direccion|telefono|tel:|hoja|pagina|observaciones|firma|condicion|iva|comprobante|nro|numero|factura|domicilio|localidad|entrega|transport)/i;

function parseFreeTextDraft(text, products, defaultUnitMode) {
  const rawLines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 2);

  const lines = [];
  for (const rawLine of rawLines) {
    if (SKIP_TEXT_REGEX.test(normalizeStr(rawLine))) continue;

    // Pattern 1: "2c cri", "3d hu", "10u po", "2 cajas carne criolla", "4 doc humita"
    let m = rawLine.match(/^(\d+)\s*(cajas?|cj|caj|docenas?|doc|dz|unidades?|unid|un|packs?|c|d|u|b)\b[\s:.\-]*(.+)$/i);
    if (m) {
      const qty = Number(m[1]);
      const unitTok = m[2];
      let query = m[3].replace(/\s+\$[\d.,]+.*$/, '').replace(/\s+x\s*\d+\s*u\.?$/i, '').trim();
      const upbMatch = m[3].match(/x\s*(\d+)\s*u/i);
      lines.push(makeLine({
        rawLine,
        query,
        qty,
        unitMode: unitTok,
        unitsPerBox: upbMatch ? Number(upbMatch[1]) : null,
        products,
        defaultUnitMode
      }));
      continue;
    }

    // Pattern 2: "Carne Criolla  2 cajas" or "Carne Criolla x 48" or "CR 2"
    m = rawLine.match(/^(.+?)\s+(?:x\s*)?(\d+)\s*(cajas?|cj|caj|docenas?|doc|dz|unidades?|unid|un|packs?|c|d|u|b)?$/i);
    if (m) {
      const query = m[1].replace(/[-–—:.]+$/, '').trim();
      const qty = Number(m[2]);
      const unitTok = m[3] || defaultUnitMode;
      // Avoid matching dates or invoice numbers like "2026"
      if (qty > 0 && qty < 1000 && /[a-z]/i.test(query)) {
        const res = makeLine({ rawLine, query, qty, unitMode: unitTok, unitsPerBox: null, products, defaultUnitMode });
        if (res.productId || res.candidates.length > 0) {
          lines.push(res);
          continue;
        }
      }
    }

    // Pattern 3: "2 Carne Criolla" (qty first without unit letter)
    m = rawLine.match(/^(\d+)\s+([a-zA-ZáéíóúÁÉÍÓÚñÑ].+)$/);
    if (m) {
      const qty = Number(m[1]);
      const query = m[2].replace(/\s+\$[\d.,]+.*$/, '').trim();
      if (qty > 0 && qty < 1000) {
        const res = makeLine({ rawLine, query, qty, unitMode: defaultUnitMode, unitsPerBox: null, products, defaultUnitMode });
        if (res.productId || res.candidates.length > 0) {
          lines.push(res);
          continue;
        }
      }
    }
  }

  return lines;
}

export async function extractTextFromPdfBase64(base64) {
  const clean = String(base64 || '').replace(/^data:application\/pdf;base64,/i, '').trim();
  if (!clean) throw new Error('Archivo PDF vacío.');
  const buf = Buffer.from(clean, 'base64');
  const uint8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);

  const { extractText } = await import('unpdf');
  const result = await extractText(uint8, { mergePages: true });
  return Array.isArray(result.text) ? result.text.join('\n') : String(result.text || '');
}

export function parseRemitoDraft({ text = '', format = 'auto', products = [], defaultUnitMode = 'box' }) {
  const trimmed = String(text || '').trim();
  if (!trimmed) {
    return { format: format === 'auto' ? 'text' : format, lines: [] };
  }

  let detectedFormat = format;
  if (format === 'auto') {
    const noFence = trimmed.replace(/^```(?:json)?/i, '').trim();
    if (noFence.startsWith('[') || noFence.startsWith('{') || trimmed.includes('```json')) {
      detectedFormat = 'json';
    } else if (trimmed.includes(';') || trimmed.includes('\t')) {
      detectedFormat = 'csv';
    } else {
      const firstLine = trimmed.split(/\r?\n/)[0] || '';
      if (firstLine.split(',').length >= 3) detectedFormat = 'csv';
      else detectedFormat = 'text';
    }
  }

  let lines = [];
  if (detectedFormat === 'json') {
    lines = parseJsonDraft(trimmed, products, defaultUnitMode);
  } else if (detectedFormat === 'csv') {
    lines = parseCsvDraft(trimmed, products, defaultUnitMode);
  } else {
    lines = parseFreeTextDraft(trimmed, products, defaultUnitMode);
  }

  return {
    format: detectedFormat,
    lines,
    summary: {
      total: lines.length,
      high: lines.filter((l) => l.confidence === 'high').length,
      review: lines.filter((l) => l.confidence === 'review').length,
      unmatched: lines.filter((l) => l.confidence === 'unmatched').length
    }
  };
}

export function buildAiSkillPrompt(shopName = 'StockSys', products = [], mode = 'intake') {
  const catalogLines = products
    .filter((p) => p.active !== false)
    .map((p) => {
      const aliases = Array.isArray(p.aliases) && p.aliases.length ? ` (alias: ${p.aliases.join(', ')})` : '';
      return `- ${p.code} | ${p.name} | ${getEffectiveUpb(p)} u./caja${aliases}`;
    })
    .join('\n');

  if (mode === 'audit') {
    return `Sos asistente de conteo de freezer para "${shopName}".
A partir de un dictado por voz, texto o foto que te pase, devolvé ÚNICAMENTE un bloque JSON válido con este formato (sin texto extra):

\`\`\`json
{
  "items": [
    { "code": "CR", "boxes": 2, "loose": 10 }
  ]
}
\`\`\`

Reglas:
- Usá exactamente los códigos del catálogo de abajo.
- "boxes" = cantidad de cajas cerradas (entero >= 0).
- "loose" = unidades sueltas aparte de las cajas (entero >= 0).
- Si algo no se entiende o dudás de la variedad, no lo inventes: poné el nombre aproximado en "code" para que lo revise en StockSys.

Catálogo actual de "${shopName}":
${catalogLines}`;
  }

  return `Sos asistente de carga de remitos e ingresos de stock para "${shopName}".
A partir de la foto de un remito en papel, PDF, texto o dictado por voz que te pase, devolvé ÚNICAMENTE un bloque JSON válido con este formato (sin texto extra):

\`\`\`json
{
  "items": [
    { "code": "CR", "qty": 2, "unitMode": "box" },
    { "code": "HU", "qty": 3, "unitMode": "dozen" },
    { "code": "PO", "qty": 12, "unitMode": "unit", "unitsPerBox": 48 }
  ]
}
\`\`\`

Reglas:
- "unitMode" debe ser "box" (cajas), "dozen" (docenas) o "unit" (unidades).
- "unitsPerBox" solo es necesario si la caja del remito trae una cantidad distinta a la del catálogo.
- Usá exactamente los códigos del catálogo de abajo. Si tenés duda con una línea, incluila igual con el texto leído en "code" para revisarla en StockSys.

Catálogo actual de "${shopName}":
${catalogLines}`;
}
