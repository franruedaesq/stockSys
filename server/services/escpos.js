// ESC/POS binary generator & HTML 80mm renderer for POS80-CX thermal printers
import QRCode from 'qrcode';

export const COLS_80MM = 48;

function roundQty(n) {
  return Math.round(Number(n || 0) * 1000) / 1000;
}

function fmtItemQty(item) {
  const q = roundQty(item.qty);
  const str = Number.isInteger(q) ? String(q) : String(q).replace(/(\.\d*?[1-9])0+$/, '$1');
  return item.unit_type === 'kg' ? `${str}kg` : `${str}x`;
}

export function qrToSvg(text, sizePx = 156) {
  const payload = String(text || '').trim();
  if (!payload) return '';
  try {
    const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const margin = 2;
    const total = count + margin * 2;
    let d = '';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.modules.get(r, c)) {
          d += `M${c + margin},${r + margin}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" style="display:block;margin:4px auto;background:#fff"><path d="${d}" fill="#000"/></svg>`;
  } catch {
    return '';
  }
}

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export const CODE_PAGES = {
  cp858: { id: 19, label: 'CP858' },
  cp850: { id: 2, label: 'CP850' },
  wpc1252: { id: 16, label: 'WPC1252' },
  ascii: { id: null, label: 'Sin tildes (ASCII)' }
};

export const CUT_MODES = {
  gs_v_66: [GS, 0x56, 66, 0],
  gs_v_1: [GS, 0x56, 1],
  esc_i: [ESC, 0x69],
  none: null
};

const CP850_MAP = {
  'á': 0xa0,
  'é': 0x82,
  'í': 0xa1,
  'ó': 0xa2,
  'ú': 0xa3,
  'ñ': 0xa4,
  'Ñ': 0xa5,
  'ü': 0x81,
  'Ü': 0x9a,
  'Á': 0xb5,
  'É': 0x90,
  'Í': 0xd6,
  'Ó': 0xe0,
  'Ú': 0xe9,
  '¿': 0xa8,
  '¡': 0xad,
  '°': 0xf8,
  '×': 0x78,
  '·': 0xfa,
  '—': 0x2d,
  '–': 0x2d
};

const CP858_MAP = {
  ...CP850_MAP,
  '€': 0xd5
};

function encodeText(text, codePage = 'cp858') {
  const str = String(text ?? '');
  const bytes = [];
  const cp = CODE_PAGES[codePage] ? codePage : 'cp858';

  for (const ch of str) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) {
      bytes.push(code);
      continue;
    }

    if (cp === 'wpc1252') {
      if (ch === '€') bytes.push(0x80);
      else if (ch === '—' || ch === '–') bytes.push(0x2d);
      else if (ch === '×') bytes.push(0x78);
      else if (code >= 0xa0 && code <= 0xff) bytes.push(code);
      else bytes.push(0x3f);
      continue;
    }

    if (cp === 'cp858' && Object.prototype.hasOwnProperty.call(CP858_MAP, ch)) {
      bytes.push(CP858_MAP[ch]);
      continue;
    }

    if (cp === 'cp850' && Object.prototype.hasOwnProperty.call(CP850_MAP, ch)) {
      bytes.push(CP850_MAP[ch]);
      continue;
    }

    const stripped = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (ch === '¡') bytes.push(0x21);
    else if (ch === '¿') bytes.push(0x3f);
    else if (ch === '·') bytes.push(0x2e);
    else if (ch === '—' || ch === '–') bytes.push(0x2d);
    else if (ch === '×') bytes.push(0x78);
    else if (stripped && stripped.charCodeAt(0) >= 0x20 && stripped.charCodeAt(0) <= 0x7e) {
      bytes.push(stripped.charCodeAt(0));
    } else {
      bytes.push(0x3f);
    }
  }
  return Buffer.from(bytes);
}

function money(n) {
  return '$' + Number(n || 0).toLocaleString('es-AR');
}

function formatDateTime(createdAt) {
  if (!createdAt) {
    const d = new Date();
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
  }
  const str = String(createdAt);
  const full = str.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/);
  if (full) return `${full[3]}/${full[2]}/${full[1]} ${full[4]}`;
  const timeOnly = str.match(/(\d{2}:\d{2})/);
  return timeOnly ? timeOnly[1] : str;
}

function getItemUnitPrice(item) {
  if (Number(item.unit_price) > 0) return Number(item.unit_price);
  if (Number(item.qty) > 0 && Number(item.subtotal) > 0) return Math.round(Number(item.subtotal) / Number(item.qty));
  return 0;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function padTwoCols(left, right, width = COLS_80MM) {
  const l = String(left ?? '');
  const r = String(right ?? '');
  const space = width - l.length - r.length;
  if (space >= 1) return l + ' '.repeat(space) + r;
  const maxLeft = Math.max(4, width - r.length - 1);
  return l.slice(0, maxLeft) + ' ' + r;
}

function wrapText(text, width = COLS_80MM) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines = [];
  let line = '';
  for (const w of words) {
    if (!line) {
      line = w;
    } else if (line.length + 1 + w.length <= width) {
      line += ' ' + w;
    } else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function resolveCutMode(printerConfig = {}) {
  if (printerConfig.autoCut === false) return 'none';
  const mode = printerConfig.cutMode;
  return mode && Object.prototype.hasOwnProperty.call(CUT_MODES, mode) ? mode : 'gs_v_66';
}

function resolveColumns(printerConfig = {}) {
  return Number(printerConfig.columns) === 42 ? 42 : 48;
}

function resolveCodePage(printerConfig = {}) {
  return CODE_PAGES[printerConfig.codePage] ? printerConfig.codePage : 'cp858';
}

class EscPosBuilder {
  constructor({ columns = COLS_80MM, codePage = 'cp858', cutMode = 'gs_v_66' } = {}) {
    this.columns = columns === 42 ? 42 : 48;
    this.codePage = CODE_PAGES[codePage] ? codePage : 'cp858';
    this.cutMode = Object.prototype.hasOwnProperty.call(CUT_MODES, cutMode) ? cutMode : 'gs_v_66';
    this.chunks = [];
  }

  raw(bytes) {
    this.chunks.push(Buffer.from(bytes));
    return this;
  }

  setCodePage(cp) {
    if (!CODE_PAGES[cp]) return this;
    this.codePage = cp;
    const id = CODE_PAGES[cp].id;
    if (id !== null) {
      this.raw([ESC, 0x74, id]);
    }
    return this;
  }

  init(codePage = this.codePage) {
    // ESC @ (reset) + optional ESC t <page>
    this.raw([ESC, 0x40]);
    this.setCodePage(codePage);
    return this;
  }

  align(mode = 'left') {
    const val = mode === 'center' ? 1 : mode === 'right' ? 2 : 0;
    return this.raw([ESC, 0x61, val]);
  }

  bold(on = true) {
    return this.raw([ESC, 0x45, on ? 1 : 0]);
  }

  invert(on = true) {
    return this.raw([GS, 0x42, on ? 1 : 0]);
  }

  size(w = 1, h = 1) {
    const cw = Math.max(1, Math.min(8, w)) - 1;
    const ch = Math.max(1, Math.min(8, h)) - 1;
    return this.raw([GS, 0x21, (cw << 4) | ch]);
  }

  line(text = '') {
    this.chunks.push(encodeText(text, this.codePage));
    this.chunks.push(Buffer.from([LF]));
    return this;
  }

  divider(char = '-') {
    return this.line(char.repeat(this.columns));
  }

  feed(lines = 3) {
    return this.raw([ESC, 0x64, Math.max(1, Math.min(10, lines))]);
  }

  cut(mode = this.cutMode) {
    const seq = CUT_MODES[mode];
    if (seq) this.raw(seq);
    return this;
  }

  qrCode(data, moduleSize = 5) {
    const payload = Buffer.from(String(data || '').trim(), 'utf8');
    if (payload.length === 0) return this;
    const size = Math.max(3, Math.min(8, Math.floor(Number(moduleSize) || 5)));
    const storeLen = payload.length + 3;
    const pL = storeLen & 0xff;
    const pH = (storeLen >> 8) & 0xff;
    // Function 165: Model 2
    this.raw([GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0x00]);
    // Function 167: Module size
    this.raw([GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, size]);
    // Function 169: Error correction M (49 = 0x31)
    this.raw([GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31]);
    // Function 180: Store data
    this.raw([GS, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30]);
    this.chunks.push(payload);
    // Function 181: Print QR
    this.raw([GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30]);
    return this;
  }

  toBuffer() {
    return Buffer.concat(this.chunks);
  }
}

export function buildKitchenTicket(order, printerConfig = {}, shopConfig = {}) {
  const opts = {
    showShopName: false,
    largeFont: true,
    showPrices: false,
    showNotes: true,
    showCustomer: true,
    showTime: true,
    ...(printerConfig.kitchenOptions || {})
  };
  const columns = resolveColumns(printerConfig);
  const doubleCols = Math.floor(columns / 2);
  const cutMode = resolveCutMode(printerConfig);
  const b = new EscPosBuilder({
    columns,
    codePage: resolveCodePage(printerConfig),
    cutMode
  });

  b.init();
  b.align('center');
  if (opts.showShopName && shopConfig.name) {
    b.bold(true).line(String(shopConfig.name).toUpperCase()).bold(false);
  }
  b.bold(true);
  b.size(2, 2);
  b.line(order.is_outflow ? 'SALIDA SIN VENTA' : `PEDIDO #${order.order_number}`);
  b.size(1, 1);
  b.line(`HORNO · ${String(order.cooking || 'Horneadas').toUpperCase()}`);
  b.bold(false);

  if (opts.showTime) {
    b.line(`Fecha: ${formatDateTime(order.created_at)}`);
  }
  if (opts.showCustomer && order.customer_name) {
    b.bold(true).line(`CLIENTE: ${order.customer_name.toUpperCase()}`).bold(false);
  }

  b.align('left');
  b.divider('=');

  const items = order.items || [];
  let totalUnits = 0;
  for (const item of items) {
    totalUnits = roundQty(totalUnits + Number(item.qty || 0));
    const label = `${fmtItemQty(item)} ${String(item.product_name || item.name).toUpperCase()}`;
    if (opts.largeFont) {
      b.bold(true).size(2, 2);
      for (const l of wrapText(label, doubleCols)) b.line(l);
      b.size(1, 1).bold(false);
    } else {
      b.bold(true).line(label).bold(false);
    }
    if (opts.showPrices) {
      b.align('right').line(money(item.subtotal)).align('left');
    }
  }

  b.divider('-');
  b.bold(true).line(padTwoCols('TOTAL UNIDADES:', String(totalUnits), columns)).bold(false);

  if (opts.showNotes && order.note) {
    b.line('');
    b.align('center').invert(true).bold(true);
    for (const nl of wrapText(` NOTA: ${order.note.toUpperCase()} `, columns - 4)) {
      b.line(` ${nl} `);
    }
    b.bold(false).invert(false).align('left');
  }

  b.divider('=');
  b.feed(4);
  b.cut();
  return b.toBuffer();
}

export function buildCustomerTicket(order, shopConfig = {}, printerConfig = {}) {
  const opts = {
    showShopInfo: true,
    showHeader: true,
    showOrderNumber: true,
    showPayment: true,
    showChange: true,
    showFooter: true,
    ...(printerConfig.customerOptions || {})
  };
  const columns = resolveColumns(printerConfig);
  const cutMode = resolveCutMode(printerConfig);
  const b = new EscPosBuilder({
    columns,
    codePage: resolveCodePage(printerConfig),
    cutMode
  });

  b.init();
  b.align('center');
  if (opts.showShopInfo) {
    b.bold(true).size(1, 2).line(String(shopConfig.name || 'La Casa de la Empanada').toUpperCase()).size(1, 1).bold(false);
    if (shopConfig.address) b.line(shopConfig.address);
    if (shopConfig.phone) b.line(`Tel/WA: ${shopConfig.phone}`);
    if (shopConfig.instagram) b.line(`IG: ${shopConfig.instagram}`);
  }
  if (opts.showHeader && shopConfig.headerText) {
    for (const rawLine of String(shopConfig.headerText).split('\n')) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      for (const l of wrapText(trimmed, columns - 4)) b.line(l);
    }
  }
  const hasFiscal = Boolean(order.fiscal_invoice && order.fiscal_invoice.cae);
  if (hasFiscal) {
    const fi = order.fiscal_invoice;
    const pto = String(fi.point_of_sale || 1).padStart(4, '0');
    const nro = String(fi.invoice_number || 0).padStart(8, '0');
    b.bold(true).line(`FACTURA ${fi.invoice_type || 'C'} N° ${pto}-${nro}`).bold(false);
  } else {
    b.line('COMPROBANTE NO FISCAL');
    b.bold(true).line('NO VÁLIDO COMO FACTURA').bold(false);
  }
  if (opts.showOrderNumber) {
    const headerTitle = order.is_outflow
      ? `SALIDA SIN VENTA · ${formatDateTime(order.created_at)}`
      : `Pedido #${order.order_number} · ${formatDateTime(order.created_at)}`;
    b.bold(true).line(headerTitle).bold(false);
  }
  if (order.customer_name) {
    b.line(`Cliente: ${order.customer_name}`);
  }

  b.align('left');
  b.divider('=');
  b.bold(true).line(padTwoCols('CANT  VARIEDAD', 'SUBTOTAL', columns)).bold(false);
  b.divider('-');

  const items = order.items || [];
  let totalUnits = 0;
  for (const item of items) {
    totalUnits = roundQty(totalUnits + Number(item.qty || 0));
    const unitPrice = getItemUnitPrice(item);
    const name = item.product_name || item.name;
    const qLabel = fmtItemQty(item);
    const label = Number(item.qty) !== 1 && unitPrice > 0 ? `${name} (${money(unitPrice)})` : name;
    const left = `${qLabel.padStart(4, ' ')}  ${label}`;
    const right = money(item.subtotal);
    if (left.length + right.length + 1 <= columns) {
      b.line(padTwoCols(left, right, columns));
    } else {
      b.line(`${qLabel.padStart(4, ' ')}  ${name}`);
      const subLeft = Number(item.qty) !== 1 && unitPrice > 0 ? `      ${roundQty(item.qty)} x ${money(unitPrice)}` : '';
      b.line(padTwoCols(subLeft, right, columns));
    }
  }

  b.divider('-');
  const promoDisc = Number(order.promo_discount) || 0;
  const manualDisc = Number(order.manual_discount) || 0;
  const totalDisc = Number(order.discount) || 0;
  if (totalDisc > 0 || promoDisc > 0 || manualDisc > 0) {
    b.line(padTwoCols('Subtotal:', money(order.subtotal), columns));
    if (promoDisc > 0) {
      const pLbl = order.promo_label ? `Promo (${order.promo_label}):` : 'Promo:';
      b.line(padTwoCols(pLbl, `-${money(promoDisc)}`, columns));
    }
    if (manualDisc > 0) {
      const mReason = order.manual_discount_reason || order.outflow_reason || '';
      const mLbl = order.is_outflow
        ? `Descuento 100%${mReason ? ` (${mReason})` : ''}:`
        : `Descuento${mReason ? ` (${mReason})` : ''}:`;
      b.line(padTwoCols(mLbl, `-${money(manualDisc)}`, columns));
    }
    if (promoDisc === 0 && manualDisc === 0 && totalDisc > 0) {
      b.line(padTwoCols('Descuento / Promo:', `-${money(totalDisc)}`, columns));
    }
  }
  if (order.channel_name && order.channel_name !== 'Mostrador') {
    b.line(padTwoCols('Canal:', String(order.channel_name), columns));
  }
  const chAdj = Number(order.channel_adjustment_amount) || 0;
  if (chAdj !== 0) {
    const chPct = Number(order.channel_adjustment_percent) || 0;
    const chLabel = chAdj > 0
      ? `Recargo (${chPct}%):`
      : `Desc. canal (${chPct}%):`;
    b.line(padTwoCols(chLabel, chAdj > 0 ? `+${money(chAdj)}` : `-${money(Math.abs(chAdj))}`, columns));
  }

  b.bold(true).size(1, 2);
  b.line(padTwoCols('TOTAL', money(order.total), columns));
  b.size(1, 1).bold(false);

  if (opts.showPayment) {
    b.line(padTwoCols('Medio de pago:', order.payment_method, columns));
    if (order.payment_method === 'Mixto' && order.payment_breakdown) {
      for (const [method, amount] of Object.entries(order.payment_breakdown)) {
        if (Number(amount) > 0) {
          b.line(padTwoCols(`  - ${method}:`, money(amount), columns));
        }
      }
    }
    if (opts.showChange && order.payment_method === 'Efectivo' && order.cash_paid > 0) {
      b.line(padTwoCols('Paga con:', money(order.cash_paid), columns));
      b.line(padTwoCols('Vuelto:', money(order.change_amount), columns));
    }
  }

  // Optional transfer account block + static QR (ESC/POS native GS ( k)
  const hasTransferBlock = Boolean(order.payment_account_alias || order.payment_account_cbu || order.payment_account_qr);
  if (hasTransferBlock) {
    const transferAmt = Number(order.payment_account_amount) > 0 ? Number(order.payment_account_amount) : Number(order.total || 0);
    b.divider('-');
    b.align('center');
    b.bold(true).line('DATOS PARA TRANSFERENCIA').bold(false);
    if (order.payment_account_name) b.line(String(order.payment_account_name));
    b.align('left');
    if (order.payment_account_alias) b.bold(true).line(`Alias: ${order.payment_account_alias}`).bold(false);
    if (order.payment_account_cbu) b.line(`CBU/CVU: ${order.payment_account_cbu}`);
    b.align('center');
    b.bold(true).size(2, 2).line(money(transferAmt)).size(1, 1).bold(false);
    if (order.payment_account_qr) {
      b.line('');
      b.qrCode(order.payment_account_qr, 5);
      b.line('Escaneá para pagar');
    }
  }

  // Optional future ARCA fiscal CAE + QR block (rendered only when fiscal_invoice.cae exists)
  if (hasFiscal) {
    const fi = order.fiscal_invoice;
    b.divider('-');
    b.align('center');
    b.bold(true).line(`CAE: ${fi.cae}`).bold(false);
    if (fi.cae_due_date) b.line(`Vto. CAE: ${fi.cae_due_date}`);
    if (fi.qr_payload) {
      b.line('');
      b.qrCode(fi.qr_payload, 5);
    }
  }

  b.divider('=');
  b.align('center');
  b.line(`Unidades: ${totalUnits} (${order.cooking || 'Horneadas'})`);
  if (opts.showFooter && shopConfig.footerMessage) {
    b.line('');
    for (const rawLine of String(shopConfig.footerMessage).split('\n')) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      for (const l of wrapText(trimmed, columns - 4)) b.line(l);
    }
  }
  b.feed(4);
  b.cut();
  return b.toBuffer();
}

export function buildTestTicket(shopConfig = {}, printerConfig = {}) {
  const columns = resolveColumns(printerConfig);
  const cutMode = resolveCutMode(printerConfig);
  const b = new EscPosBuilder({
    columns,
    codePage: resolveCodePage(printerConfig),
    cutMode
  });

  b.init();
  b.align('center');
  b.bold(true).size(2, 2).line('PRUEBA 80MM').size(1, 1).bold(false);
  b.line(shopConfig.name || 'StockSys');
  b.line('POS80-CX · ESC/POS OK');
  b.align('left');
  b.divider('=');
  b.line('1234567890'.repeat(Math.ceil(columns / 10)).slice(0, columns));
  b.line('Acentos: á é í ó ú ñ Ñ ü Ü ¿ ¡');
  b.bold(true).size(2, 2).line('4x CARNE CRIOLLA').size(1, 1).bold(false);
  b.invert(true).line(' NOTA INVERTIDA: SEPARAR PICANTES ').invert(false);
  b.divider('=');
  b.align('center').line(`Modo: ${String(printerConfig.mode || 'preview').toUpperCase()} · ${columns} col · ${b.codePage.toUpperCase()}`);
  b.feed(4);
  b.cut();
  return b.toBuffer();
}

export function buildCalibrationTicket(printerConfig = {}) {
  const cutMode = resolveCutMode(printerConfig);
  const b = new EscPosBuilder({ columns: 48, codePage: 'cp858', cutMode });
  b.init('cp858');
  b.align('center');
  b.bold(true).size(1, 2).line('CALIBRACION POS80').size(1, 1).bold(false);
  b.line('StockSys · 1 solo ticket');
  b.align('left');
  b.divider('-');

  b.bold(true).line('1) TILDES Y ENIE:').bold(false);
  b.setCodePage('cp858').line('1) Árabe · Salteña · Atún · ¡Ñ!');
  b.setCodePage('cp850').line('2) Árabe · Salteña · Atún · ¡Ñ!');
  b.setCodePage('wpc1252').line('3) Árabe · Salteña · Atún · ¡Ñ!');
  b.setCodePage('cp858');

  b.divider('-');
  b.bold(true).line('2) ANCHO (entra en 1 renglon?):').bold(false);
  b.line('123456789012345678901234567890123456789012345678');
  b.line('.........................................42...48');

  b.divider('-');
  b.bold(true).line(`3) CORTE: ${cutMode}`).bold(false);
  b.feed(4);
  b.cut(cutMode);
  return b.toBuffer();
}

export function buildCutTestTicket(cutMode = 'gs_v_66') {
  const safeCut = Object.prototype.hasOwnProperty.call(CUT_MODES, cutMode) ? cutMode : 'gs_v_66';
  const b = new EscPosBuilder({ columns: 42, codePage: 'ascii', cutMode: safeCut });
  b.init('ascii');
  b.align('center');
  b.bold(true).line(`PRUEBA DE CORTE: ${safeCut}`).bold(false);
  b.line('StockSys');
  b.feed(4);
  b.cut(safeCut);
  return b.toBuffer();
}

export function buildPrintableHtml(order, shopConfig = {}, printerConfig = {}, type = 'kitchen') {
  const isKitchen = type === 'kitchen';
  const kOpts = {
    showShopName: false,
    largeFont: true,
    showPrices: false,
    showNotes: true,
    showCustomer: true,
    showTime: true,
    ...(printerConfig.kitchenOptions || {})
  };
  const cOpts = {
    showShopInfo: true,
    showHeader: true,
    showOrderNumber: true,
    showPayment: true,
    showChange: true,
    showFooter: true,
    ...(printerConfig.customerOptions || {})
  };
  const items = order.items || [];
  const totalUnits = roundQty(items.reduce((acc, i) => acc + Number(i.qty || 0), 0));

  let bodyHtml = '';
  if (isKitchen) {
    bodyHtml = `
      <div class="center bold border-b">
        ${kOpts.showShopName && shopConfig.name ? `<div>${escapeHtml(String(shopConfig.name).toUpperCase())}</div>` : ''}
        <div class="xl">${order.is_outflow ? 'SALIDA SIN VENTA' : `PEDIDO #${escapeHtml(order.order_number)}`}</div>
        <div>HORNO · ${escapeHtml(String(order.cooking || 'Horneadas').toUpperCase())}</div>
        ${kOpts.showTime !== false ? `<div class="normal">Fecha: ${escapeHtml(formatDateTime(order.created_at))}</div>` : ''}
        ${kOpts.showCustomer !== false && order.customer_name ? `<div>CLIENTE: ${escapeHtml(String(order.customer_name).toUpperCase())}</div>` : ''}
      </div>
      <div class="border-b py">
        ${items.map((i) => `
          <div class="${kOpts.largeFont !== false ? 'lg bold' : 'bold'}">${escapeHtml(fmtItemQty(i))} ${escapeHtml(String(i.product_name || i.name).toUpperCase())}</div>
          ${kOpts.showPrices ? `<div class="right">${escapeHtml(money(i.subtotal))}</div>` : ''}
        `).join('')}
      </div>
      <div class="row bold py"><span>TOTAL UNIDADES:</span><span>${totalUnits}</span></div>
      ${kOpts.showNotes !== false && order.note ? `<div class="note">NOTA: ${escapeHtml(String(order.note).toUpperCase())}</div>` : ''}
    `;
  } else {
    bodyHtml = `
      <div class="center border-b">
        ${cOpts.showShopInfo !== false ? `
          <div class="lg bold">${escapeHtml(String(shopConfig.name || 'La Casa de la Empanada').toUpperCase())}</div>
          ${shopConfig.address ? `<div>${escapeHtml(shopConfig.address)}</div>` : ''}
          ${shopConfig.phone ? `<div>Tel/WA: ${escapeHtml(shopConfig.phone)}</div>` : ''}
          ${shopConfig.instagram ? `<div>IG: ${escapeHtml(shopConfig.instagram)}</div>` : ''}
        ` : ''}
        ${cOpts.showHeader !== false && shopConfig.headerText ? `<div class="pre">${escapeHtml(shopConfig.headerText)}</div>` : ''}
        ${order.fiscal_invoice?.cae
          ? `<div class="bold">FACTURA ${escapeHtml(order.fiscal_invoice.invoice_type || 'C')} N° ${escapeHtml(String(order.fiscal_invoice.point_of_sale || 1).padStart(4, '0'))}-${escapeHtml(String(order.fiscal_invoice.invoice_number || 0).padStart(8, '0'))}</div>`
          : `<div>COMPROBANTE NO FISCAL</div><div class="bold">NO VÁLIDO COMO FACTURA</div>`}
        ${cOpts.showOrderNumber !== false ? `<div class="bold">${order.is_outflow ? 'SALIDA SIN VENTA' : `Pedido #${escapeHtml(order.order_number)}`} · ${escapeHtml(formatDateTime(order.created_at))}</div>` : ''}
        ${order.customer_name ? `<div>Cliente: ${escapeHtml(order.customer_name)}</div>` : ''}
      </div>
      <div class="border-b py">
        ${items.map((i) => {
          const unitPrice = getItemUnitPrice(i);
          const unitSuffix = Number(i.qty) !== 1 && unitPrice > 0 ? ` (${money(unitPrice)})` : '';
          return `
          <div class="row">
            <span>${escapeHtml(fmtItemQty(i))} ${escapeHtml(i.product_name || i.name)}${escapeHtml(unitSuffix)}</span>
            <span>${escapeHtml(money(i.subtotal))}</span>
          </div>`;
        }).join('')}
      </div>
      <div class="py">
        ${((Number(order.discount) || 0) > 0 || (Number(order.promo_discount) || 0) > 0 || (Number(order.manual_discount) || 0) > 0) ? (() => {
          const pDisc = Number(order.promo_discount) || 0;
          const mDisc = Number(order.manual_discount) || 0;
          const tDisc = Number(order.discount) || 0;
          const mReason = order.manual_discount_reason || order.outflow_reason || '';
          const pLabel = order.promo_label ? `Promo (${escapeHtml(order.promo_label)})` : 'Promo';
          const mLabel = order.is_outflow
            ? `Descuento 100%${mReason ? ` (${escapeHtml(mReason)})` : ''}`
            : `Descuento${mReason ? ` (${escapeHtml(mReason)})` : ''}`;
          return `
            <div class="row"><span>Subtotal</span><span>${escapeHtml(money(order.subtotal))}</span></div>
            ${pDisc > 0 ? `<div class="row"><span>${pLabel}</span><span>-${escapeHtml(money(pDisc))}</span></div>` : ''}
            ${mDisc > 0 ? `<div class="row"><span>${mLabel}</span><span>-${escapeHtml(money(mDisc))}</span></div>` : ''}
            ${pDisc === 0 && mDisc === 0 && tDisc > 0 ? `<div class="row"><span>Descuento</span><span>-${escapeHtml(money(tDisc))}</span></div>` : ''}
          `;
        })() : ''}
        ${order.channel_name && order.channel_name !== 'Mostrador' ? `<div class="row"><span>Canal</span><span>${escapeHtml(order.channel_name)}</span></div>` : ''}
        ${(Number(order.channel_adjustment_amount) || 0) !== 0 ? `
          <div class="row">
            <span>${(Number(order.channel_adjustment_amount) || 0) > 0 ? `Recargo (${escapeHtml(Number(order.channel_adjustment_percent) || 0)}%)` : `Desc. canal (${escapeHtml(Number(order.channel_adjustment_percent) || 0)}%)`}</span>
            <span>${(Number(order.channel_adjustment_amount) || 0) > 0 ? `+${escapeHtml(money(order.channel_adjustment_amount))}` : `-${escapeHtml(money(Math.abs(Number(order.channel_adjustment_amount) || 0)))}`}</span>
          </div>
        ` : ''}
        <div class="row lg bold"><span>TOTAL</span><span>${escapeHtml(money(order.total))}</span></div>
        ${cOpts.showPayment !== false ? `
          <div class="row"><span>Pago:</span><span>${escapeHtml(order.payment_method)}</span></div>
          ${order.payment_method === 'Mixto' && order.payment_breakdown ? Object.entries(order.payment_breakdown)
            .filter(([, amt]) => Number(amt) > 0)
            .map(([method, amt]) => `<div class="row"><span>&nbsp;&nbsp;- ${escapeHtml(method)}:</span><span>${escapeHtml(money(amt))}</span></div>`)
            .join('') : ''}
          ${cOpts.showChange !== false && order.payment_method === 'Efectivo' && order.cash_paid > 0 ? `
            <div class="row"><span>Paga con:</span><span>${escapeHtml(money(order.cash_paid))}</span></div>
            <div class="row"><span>Vuelto:</span><span>${escapeHtml(money(order.change_amount))}</span></div>
          ` : ''}
        ` : ''}
      </div>
      ${(order.payment_account_alias || order.payment_account_cbu || order.payment_account_qr) ? `
        <div class="center border-t py">
          <div class="bold">DATOS PARA TRANSFERENCIA</div>
          ${order.payment_account_name ? `<div>${escapeHtml(order.payment_account_name)}</div>` : ''}
          ${order.payment_account_alias ? `<div class="bold">Alias: ${escapeHtml(order.payment_account_alias)}</div>` : ''}
          ${order.payment_account_cbu ? `<div style="word-break:break-all">CBU/CVU: ${escapeHtml(order.payment_account_cbu)}</div>` : ''}
          <div class="xl bold mt">${escapeHtml(money(Number(order.payment_account_amount) > 0 ? order.payment_account_amount : order.total))}</div>
          ${order.payment_account_qr ? `${qrToSvg(order.payment_account_qr, 156)}<div>Escaneá para pagar</div>` : ''}
        </div>
      ` : ''}
      ${order.fiscal_invoice?.cae ? `
        <div class="center border-t py">
          <div class="bold">CAE: ${escapeHtml(order.fiscal_invoice.cae)}</div>
          ${order.fiscal_invoice.cae_due_date ? `<div>Vto. CAE: ${escapeHtml(order.fiscal_invoice.cae_due_date)}</div>` : ''}
          ${order.fiscal_invoice.qr_payload ? qrToSvg(order.fiscal_invoice.qr_payload, 148) : ''}
        </div>
      ` : ''}
      <div class="center border-t py">
        <div>Unidades: ${totalUnits} (${escapeHtml(order.cooking || 'Horneadas')})</div>
        ${cOpts.showFooter !== false && shopConfig.footerMessage ? `<div class="pre bold mt">${escapeHtml(shopConfig.footerMessage)}</div>` : ''}
      </div>
    `;
  }

  return `<!DOCTYPE html>
<html lang="es-AR">
<head>
  <meta charset="UTF-8" />
  <style>
    @page { size: 80mm auto; margin: 0; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 4mm;
      width: 78mm;
      font-family: ui-monospace, "Courier New", monospace;
      font-size: 11px;
      line-height: 1.35;
      color: #000;
      background: #fff;
    }
    .center { text-align: center; }
    .right { text-align: right; }
    .bold { font-weight: 700; }
    .normal { font-weight: 400; }
    .xl { font-size: 18px; }
    .lg { font-size: 14px; }
    .py { padding: 4px 0; }
    .mt { margin-top: 6px; }
    .pre { white-space: pre-line; }
    .border-b { border-bottom: 1px dashed #000; padding-bottom: 6px; margin-bottom: 6px; }
    .border-t { border-top: 1px dashed #000; padding-top: 6px; margin-top: 6px; }
    .row { display: flex; justify-content: space-between; gap: 6px; }
    .note { margin-top: 8px; padding: 5px; background: #000; color: #fff; font-weight: 700; text-align: center; }
  </style>
</head>
<body>${bodyHtml}</body>
</html>`;
}

export function buildCalibrationHtml(shopConfig = {}) {
  return buildPrintableHtml({
    order_number: 'PRUEBA',
    created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
    cooking: 'Horneadas',
    customer_name: 'Prueba Driver Windows',
    note: 'Árabe · Salteña · Atún · ¡Ñ!',
    payment_method: 'Efectivo',
    cash_paid: 0,
    change_amount: 0,
    subtotal: 0,
    discount: 0,
    total: 0,
    items: [
      { qty: 1, product_name: 'Árabe · Salteña · Atún', subtotal: 0 },
      { qty: 1, product_name: 'Modo Driver Windows UTF-8 OK', subtotal: 0 }
    ]
  }, shopConfig, { kitchenOptions: { showShopName: true, largeFont: true, showNotes: true, showTime: true, showCustomer: true } }, 'kitchen');
}

export function buildCashCloseTicket(summary, shopConfig = {}, printerConfig = {}) {
  const columns = resolveColumns(printerConfig);
  const cutMode = resolveCutMode(printerConfig);
  const b = new EscPosBuilder({
    columns,
    codePage: resolveCodePage(printerConfig),
    cutMode
  });
  const byMethod = summary.salesByMethod || {};

  b.init();
  b.align('center');
  b.bold(true).size(1, 2).line('CIERRE DE CAJA').size(1, 1).bold(false);
  if (shopConfig.name) b.line(String(shopConfig.name).toUpperCase());
  b.line(`Caja #${summary.id}`);
  b.align('left');
  b.divider('=');
  b.line(padTwoCols('Apertura:', String(summary.openedAt || '').slice(0, 16), columns));
  b.line(padTwoCols('Abrió:', String(summary.openedByName || '-'), columns));
  if (summary.closedAt) {
    b.line(padTwoCols('Cierre:', String(summary.closedAt).slice(0, 16), columns));
    b.line(padTwoCols('Cerró:', String(summary.closedByName || '-'), columns));
  }
  b.divider('-');
  b.line(padTwoCols('Pedidos válidos:', String(summary.validOrdersCount || 0), columns));
  b.line(padTwoCols('Pedidos anulados:', String(summary.cancelledCount || 0), columns));
  b.divider('-');
  b.bold(true).line('VENTAS POR MEDIO:').bold(false);
  b.line(padTwoCols('  Efectivo:', money(byMethod.Efectivo || 0), columns));
  b.line(padTwoCols('  Transf. / QR:', money(byMethod['Transferencia / QR'] || 0), columns));
  b.line(padTwoCols('  Tarjeta:', money(byMethod.Tarjeta || 0), columns));
  b.bold(true).line(padTwoCols('TOTAL VENTAS:', money(summary.totalSales || 0), columns)).bold(false);
  b.divider('-');
  b.line(padTwoCols('Fondo inicial:', money(summary.openingCash || 0), columns));
  b.line(padTwoCols('Ventas efectivo:', money(byMethod.Efectivo || 0), columns));
  b.line(padTwoCols('Gastos / retiros:', `-${money(summary.totalExpenses || 0)}`, columns));
  b.divider('-');
  b.bold(true).line(padTwoCols('ESPERADO EN CAJÓN:', money(summary.expectedCash || 0), columns)).bold(false);
  if (summary.countedCash !== null && summary.countedCash !== undefined) {
    b.line(padTwoCols('EFECTIVO CONTADO:', money(summary.countedCash), columns));
    const diff = Number(summary.difference) || 0;
    const diffLabel = diff === 0 ? '$0 (Exacta)' : (diff > 0 ? `+${money(diff)} (Sobra)` : `-${money(Math.abs(diff))} (Falta)`);
    b.bold(true).size(1, 2).line(padTwoCols('DIFERENCIA:', diffLabel, columns)).size(1, 1).bold(false);
  }
  if (summary.notes) {
    b.divider('-');
    for (const l of wrapText(`Nota: ${summary.notes}`, columns)) b.line(l);
  }
  b.divider('=');
  b.align('center').line('StockSys · Uso interno');
  b.feed(4);
  b.cut();
  return b.toBuffer();
}

export function buildCashCloseHtml(summary, shopConfig = {}) {
  const byMethod = summary.salesByMethod || {};
  const diff = Number(summary.difference) || 0;
  const diffLabel = diff === 0 ? '$0 (Exacta)' : (diff > 0 ? `+${money(diff)} (Sobra)` : `-${money(Math.abs(diff))} (Falta)`);
  return `<!DOCTYPE html>
<html lang="es-AR">
<head>
  <meta charset="UTF-8" />
  <style>
    @page { size: 80mm auto; margin: 0; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 4mm; width: 78mm; font-family: ui-monospace, "Courier New", monospace; font-size: 11px; line-height: 1.35; color: #000; background: #fff; }
    .center { text-align: center; }
    .bold { font-weight: 700; }
    .lg { font-size: 14px; }
    .py { padding: 4px 0; }
    .border-b { border-bottom: 1px dashed #000; padding-bottom: 6px; margin-bottom: 6px; }
    .row { display: flex; justify-content: space-between; gap: 6px; }
  </style>
</head>
<body>
  <div class="center border-b">
    <div class="lg bold">CIERRE DE CAJA</div>
    ${shopConfig.name ? `<div>${escapeHtml(String(shopConfig.name).toUpperCase())}</div>` : ''}
    <div>Caja #${escapeHtml(summary.id)}</div>
  </div>
  <div class="border-b py">
    <div class="row"><span>Apertura:</span><span>${escapeHtml(String(summary.openedAt || '').slice(0, 16))}</span></div>
    <div class="row"><span>Abrió:</span><span>${escapeHtml(summary.openedByName || '-')}</span></div>
    ${summary.closedAt ? `<div class="row"><span>Cierre:</span><span>${escapeHtml(String(summary.closedAt).slice(0, 16))}</span></div>` : ''}
    ${summary.closedByName ? `<div class="row"><span>Cerró:</span><span>${escapeHtml(summary.closedByName)}</span></div>` : ''}
  </div>
  <div class="border-b py">
    <div class="row"><span>Pedidos válidos:</span><span>${escapeHtml(summary.validOrdersCount || 0)}</span></div>
    <div class="row"><span>Anulados:</span><span>${escapeHtml(summary.cancelledCount || 0)}</span></div>
  </div>
  <div class="border-b py">
    <div class="bold">VENTAS POR MEDIO</div>
    <div class="row"><span>Efectivo</span><span>${escapeHtml(money(byMethod.Efectivo || 0))}</span></div>
    <div class="row"><span>Transf. / QR</span><span>${escapeHtml(money(byMethod['Transferencia / QR'] || 0))}</span></div>
    <div class="row"><span>Tarjeta</span><span>${escapeHtml(money(byMethod.Tarjeta || 0))}</span></div>
    <div class="row bold"><span>TOTAL VENTAS</span><span>${escapeHtml(money(summary.totalSales || 0))}</span></div>
  </div>
  <div class="border-b py">
    <div class="row"><span>Fondo inicial</span><span>${escapeHtml(money(summary.openingCash || 0))}</span></div>
    <div class="row"><span>Ventas efectivo</span><span>${escapeHtml(money(byMethod.Efectivo || 0))}</span></div>
    <div class="row"><span>Gastos / retiros</span><span>-${escapeHtml(money(summary.totalExpenses || 0))}</span></div>
    <div class="row bold"><span>ESPERADO EN CAJÓN</span><span>${escapeHtml(money(summary.expectedCash || 0))}</span></div>
    ${summary.countedCash !== null && summary.countedCash !== undefined ? `
      <div class="row"><span>EFECTIVO CONTADO</span><span>${escapeHtml(money(summary.countedCash))}</span></div>
      <div class="row lg bold"><span>DIFERENCIA</span><span>${escapeHtml(diffLabel)}</span></div>
    ` : ''}
  </div>
  ${summary.notes ? `<div class="py">Nota: ${escapeHtml(summary.notes)}</div>` : ''}
  <div class="center py">StockSys · Uso interno</div>
</body>
</html>`;
}
