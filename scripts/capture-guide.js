import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { openDatabase, setSetting } from '../server/db/database.js';
import { DEFAULT_POS_SETTINGS, DEFAULT_SHOP_SETTINGS, seedDatabase } from '../server/db/seed.js';
import { createApp } from '../server/app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'client', 'public', 'guide');

app.commandLine.appendSwitch('js-flags', '--experimental-sqlite');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function capture(win, filename) {
  await delay(300);
  const img = await win.webContents.capturePage();
  const size = img.getSize();
  const outImg = size.width > 1280 ? img.resize({ width: 1280, quality: 'better' }) : img;
  const buf = outImg.toJPEG(80);
  const outPath = path.join(OUT_DIR, filename);
  fs.writeFileSync(outPath, buf);
  console.log(`Captured ${filename} (${Math.round(buf.length / 1024)} KB)`);
  return buf.length;
}

async function evalJs(win, code) {
  return win.webContents.executeJavaScript(code, true);
}

async function clickBtn(win, text, { exact = false, index = 0 } = {}) {
  const ok = await evalJs(win, `(() => {
    const target = ${JSON.stringify(text)};
    const btns = Array.from(document.querySelectorAll('button')).filter((b) => {
      const t = (b.innerText || b.textContent || '').replace(/\\s+/g, ' ').trim();
      return ${exact} ? t === target : t.includes(target);
    });
    const el = btns[${index}];
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.click();
    return true;
  })()`);
  if (!ok) throw new Error(`Button not found: "${text}" (exact=${exact}, index=${index})`);
  await delay(250);
}

async function clickByTitle(win, title) {
  const ok = await evalJs(win, `(() => {
    const el = document.querySelector(${JSON.stringify(`button[title="${title}"]`)});
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.click();
    return true;
  })()`);
  if (!ok) throw new Error(`Button with title not found: "${title}"`);
  await delay(250);
}

async function setInputValue(win, selector, value, { focus = true, index = 0 } = {}) {
  const ok = await evalJs(win, `(() => {
    const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const el = els[${index}];
    if (!el) return false;
    if (${focus}) {
      el.focus();
      el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    }
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`Input not found: ${selector} [${index}]`);
  await delay(220);
}

async function pressKey(win, key, selector = null) {
  await evalJs(win, `(() => {
    const el = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.activeElement || window'};
    if (!el) return false;
    el.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }));
    return true;
  })()`);
  await delay(250);
}

async function seedRichDemoData(baseUrl) {
  const post = async (urlPath, token, body) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`Demo seed failed ${urlPath}: ${res.status} ${await res.text()}`);
    return res.json();
  };

  const patch = async (urlPath, token, body) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`Demo patch failed ${urlPath}: ${res.status}`);
    return res.json();
  };

  const login = await post('/api/auth/login', '', { pin: '1234' });
  const token = login.token;

  const productsRes = await fetch(`${baseUrl}/api/products`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const products = await productsRes.json();
  const byCode = Object.fromEntries(products.map((p) => [p.code, p]));

  // Set franchise costs and target stocks
  await post('/api/products/bulk-price', token, { targetField: 'franchise_cost', mode: 'fixed', value: 1500 });
  for (const code of ['AR', 'AT', 'CL']) {
    if (byCode[code]) await patch(`/api/products/${byCode[code].id}`, token, { franchiseCost: 1950 });
  }
  for (const code of ['CR', 'SA', 'PO', 'HU', 'ES', 'PA']) {
    if (byCode[code]) await patch(`/api/products/${byCode[code].id}`, token, { targetStock: 96 });
  }

  // Open cash session with $15.000
  await post('/api/cash/open', token, { openingCash: 15000 });

  // Box intake (2 boxes x 48 Criolla)
  await post('/api/stock/in', token, {
    productId: byCode.CR.id,
    qty: 2,
    unitMode: 'box',
    unitsPerBox: 48,
    reason: 'Remito #452'
  });

  // Realistic orders (3 active/delivered + 1 cancelled)
  const o1 = await post('/api/orders', token, {
    items: [
      { productId: byCode.CR.id, qty: 6 },
      { productId: byCode.SA.id, qty: 4 },
      { productId: byCode.AR.id, qty: 2 }
    ],
    cooking: 'Horneadas',
    customerName: 'Martín',
    note: 'Separar picantes',
    paymentMethod: 'Efectivo',
    cashPaid: 40000,
    skipPrint: true
  });

  await post('/api/orders', token, {
    items: [
      { productId: byCode.PO.id, qty: 6 },
      { productId: byCode.HU.id, qty: 6 },
      { productId: byCode.ES.id, qty: 4 }
    ],
    cooking: 'Horneadas',
    customerName: 'Sofía',
    paymentMethod: 'Transferencia / QR',
    skipPrint: true
  });

  const o3 = await post('/api/orders', token, {
    items: [
      { productId: byCode.PA.id, qty: 4 },
      { productId: byCode.RQ.id, qty: 2 }
    ],
    cooking: 'Crudas',
    note: 'Para freír en casa',
    paymentMethod: 'Tarjeta',
    skipPrint: true
  });
  await patch(`/api/orders/${o3.order.id}/deliver`, token, {});

  const oCancel = await post('/api/orders', token, {
    items: [{ productId: byCode.CH.id, qty: 3 }],
    paymentMethod: 'Efectivo',
    skipPrint: true
  });
  await post(`/api/orders/${oCancel.order.id}/cancel`, token, { reason: 'Cliente canceló' });

  // Expenses
  await post('/api/cash/expenses', token, { amount: 3200, category: 'insumos', description: 'Servilletas y cajas' });
  await post('/api/cash/expenses', token, { amount: 4500, category: 'proveedor', description: 'Verdulería' });

  // Waste
  await post('/api/stock/waste', token, { productId: byCode.FU.id, qty: 2, reason: 'Quemada en horno' });

  return { token, firstOrderId: o1.order.id, byCode };
}

async function loginInUi(win, pin, userName = 'Dueño') {
  await evalJs(win, `localStorage.clear();`);
  await win.webContents.reload();
  await delay(550);
  if (userName) {
    await clickBtn(win, userName).catch(() => {});
    await delay(150);
  }
  const inputExists = await evalJs(win, `Boolean(document.querySelector('input[type="password"]'))`);
  if (!inputExists) {
    // Click keypad digits
    for (const d of pin) {
      await clickBtn(win, d, { exact: true });
    }
    await clickBtn(win, 'Entrar');
  } else {
    await setInputValue(win, 'input[type="password"]', pin);
    await clickBtn(win, 'Entrar');
  }
  await delay(650);
}

async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const db = openDatabase(':memory:');
  seedDatabase(db);
  setSetting(db, 'shop', {
    ...DEFAULT_SHOP_SETTINGS,
    name: 'La Casa de la Empanada',
    headerText: 'Empanadas artesanales al horno\nDelivery propio',
    address: 'Av. Colón 1420',
    phone: '351-555-0192',
    instagram: '@lacasadelaempanada',
    footerMessage: '¡Gracias por su compra!'
  });
  setSetting(db, 'pos', {
    ...DEFAULT_POS_SETTINGS,
    allowNegativeStock: true,
    consignmentMode: true,
    blindCashClose: false
  });

  const expressApp = createApp(db, {
    isDesktop: true,
    appVersion: '1.0.0',
    dbPath: ':memory:',
    backupsDir: path.join(ROOT_DIR, 'data', 'backups'),
    printHtmlSilent: async () => ({ sent: true, mode: 'electron_silent', target: 'POS80-CX' })
  });

  const server = http.createServer(expressApp);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const { byCode } = await seedRichDemoData(baseUrl);
  // Put Bondiola at -2 stock so negative stock alert banner renders in Stock
  db.prepare("UPDATE products SET stock = -2 WHERE id = ?").run(byCode.BO.id);
  // Give a beverage product so Consignación / Freezer clearly exclude drinks
  const drinkCat = db.prepare("SELECT id FROM categories WHERE slug = 'bebidas'").get();
  if (drinkCat) {
    db.prepare(`
      INSERT INTO products (category_id, code, name, description, price, stock, track_stock, is_consignment, uses_freezer, sort_order, active)
      VALUES (?, 'AG', 'Agua 500ml', 'Agua sin gas', 1500, 0, 0, 0, 0, 99, 1)
    `).run(drinkCat.id);
  }

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    backgroundColor: '#F5F2EC',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  await win.loadURL(baseUrl);
  await delay(500);

  // Login as Owner
  await loginInUi(win, '1234');
  const results = [];

  // 1. POS Keyboard smart dropdown ("4 calm")
  await setInputValue(win, 'input[placeholder="4 cri · Enter"]', '4 cri');
  await pressKey(win, 'Enter', 'input[placeholder="4 cri · Enter"]');
  await setInputValue(win, 'input[placeholder="4 cri · Enter"]', '2 hu');
  await pressKey(win, 'Enter', 'input[placeholder="4 cri · Enter"]');
  await setInputValue(win, 'input[placeholder="4 cri · Enter"]', '4 calm');
  results.push(['pos-keyboard.jpg', await capture(win, 'pos-keyboard.jpg')]);

  // 2. POS High qty confirmation modal ("33 cri")
  await setInputValue(win, 'input[placeholder="4 cri · Enter"]', '33 cri');
  await pressKey(win, 'Enter', 'input[placeholder="4 cri · Enter"]');
  results.push(['pos-highqty.jpg', await capture(win, 'pos-highqty.jpg')]);
  await clickBtn(win, 'Cancelar');

  // 3. POS Cards click mode with selected items
  await pressKey(win, 'Escape');
  await evalJs(win, `document.activeElement?.blur()`);
  results.push(['pos-cards-click.jpg', await capture(win, 'pos-cards-click.jpg')]);

  // 4. POS Checkout expanded (+ Cliente / Nota + Efectivo cash paid)
  await clickBtn(win, 'Cliente / Nota');
  await setInputValue(win, 'input[placeholder*="Cliente"]', 'Martín');
  await setInputValue(win, 'input[placeholder*="Nota"]', 'Separar picantes');
  await setInputValue(win, 'input[placeholder^="Paga "]', '20000');
  results.push(['pos-checkout.jpg', await capture(win, 'pos-checkout.jpg')]);

  // 5. POS Oven popover open
  await clickByTitle(win, 'Pedidos en horno');
  results.push(['pos-oven.jpg', await capture(win, 'pos-oven.jpg')]);
  await clickBtn(win, 'Cerrar');

  // 6. POS Cards input mode (switch setting briefly, reload POS)
  setSetting(db, 'pos', { ...DEFAULT_POS_SETTINGS, cardInputMode: 'input', allowNegativeStock: true, consignmentMode: true });
  await win.webContents.reload();
  await delay(650);
  results.push(['pos-cards-input.jpg', await capture(win, 'pos-cards-input.jpg')]);

  // Restore click mode
  setSetting(db, 'pos', { ...DEFAULT_POS_SETTINGS, cardInputMode: 'click', allowNegativeStock: true, consignmentMode: true });
  await win.webContents.reload();
  await delay(600);

  // 7. Stock Overview (with negative stock alert banner)
  await clickBtn(win, 'Stock');
  await delay(400);
  results.push(['stock-overview.jpg', await capture(win, 'stock-overview.jpg')]);

  // 8. Stock History tab
  await clickBtn(win, 'Historial');
  await delay(300);
  results.push(['stock-history.jpg', await capture(win, 'stock-history.jpg')]);

  // 9. Stock Intake draft modal (keyboard syntax 2c cri, 3d hu)
  await clickBtn(win, 'Actual');
  await clickBtn(win, '+ Remito / Ingreso');
  await delay(300);
  await setInputValue(win, 'input[placeholder*="2c cri"]', '2c cri');
  await pressKey(win, 'Enter', 'input[placeholder*="2c cri"]');
  await setInputValue(win, 'input[placeholder*="2c cri"]', '3d hu');
  await pressKey(win, 'Enter', 'input[placeholder*="2c cri"]');
  results.push(['stock-intake-keyboard.jpg', await capture(win, 'stock-intake-keyboard.jpg')]);

  // 10. Stock Intake AI Draft tab
  await clickBtn(win, 'Borrador IA');
  await delay(250);
  results.push(['stock-intake-ai.jpg', await capture(win, 'stock-intake-ai.jpg')]);
  await pressKey(win, 'Escape');
  await delay(250);

  // 11. Stock Freezer Audit modal (Cajas + Sueltas)
  await clickBtn(win, 'Conteo freezer');
  await delay(350);
  await setInputValue(win, 'div.fixed input[placeholder="0"]', '2', { index: 0 });
  await setInputValue(win, 'div.fixed input[placeholder="0"]', '10', { index: 1 });
  await setInputValue(win, 'div.fixed input[placeholder="0"]', '1', { index: 2 });
  await setInputValue(win, 'div.fixed input[placeholder="0"]', '4', { index: 3 });
  results.push(['stock-audit.jpg', await capture(win, 'stock-audit.jpg')]);
  await pressKey(win, 'Escape');
  await delay(250);

  // 12. Stock Reorder WhatsApp modal
  await clickBtn(win, 'Pedido WhatsApp');
  await delay(450);
  results.push(['stock-reorder.jpg', await capture(win, 'stock-reorder.jpg')]);
  await pressKey(win, 'Escape');
  await delay(250);

  // 13. Cash Open view (Owner)
  await clickBtn(win, 'Caja');
  await delay(450);
  results.push(['cash-open.jpg', await capture(win, 'cash-open.jpg')]);

  // 14. Receipt preview modal from Cash
  await clickByTitle(win, 'Ver / Reimprimir ticket');
  await delay(400);
  results.push(['pos-receipt.jpg', await capture(win, 'pos-receipt.jpg')]);
  await pressKey(win, 'Escape');
  await delay(250);

  // 15. Cash Close modal with live difference
  await clickBtn(win, 'Cerrar caja');
  await delay(300);
  await setInputValue(win, 'div.fixed input[type="number"]', '31500');
  results.push(['cash-close.jpg', await capture(win, 'cash-close.jpg')]);
  await pressKey(win, 'Escape');
  await delay(250);

  // 16. Catalog Products
  await clickBtn(win, 'Catálogo');
  await delay(450);
  results.push(['catalog-products.jpg', await capture(win, 'catalog-products.jpg')]);

  // 17. Catalog Product Modal (with Advanced expanded)
  await clickByTitle(win, 'Editar');
  await delay(300);
  await clickBtn(win, 'Avanzado');
  results.push(['catalog-product-modal.jpg', await capture(win, 'catalog-product-modal.jpg')]);
  await clickBtn(win, 'Cancelar');

  // 18. Catalog Bulk Price / Cost modal with preview
  await clickBtn(win, 'Precios / Costos');
  await delay(300);
  await clickBtn(win, 'Vista previa');
  await delay(350);
  results.push(['catalog-bulk.jpg', await capture(win, 'catalog-bulk.jpg')]);
  await clickBtn(win, 'Cancelar');

  // 19. Catalog Box Templates tab
  await clickBtn(win, 'Cajas Surtidas');
  await delay(300);
  results.push(['catalog-boxes.jpg', await capture(win, 'catalog-boxes.jpg')]);

  // 20. Reports Overview
  await clickBtn(win, 'Reportes');
  await delay(450);
  results.push(['reports-overview.jpg', await capture(win, 'reports-overview.jpg')]);

  // 21. Reports Consignación
  await clickBtn(win, 'Rendición a Franquicia');
  await delay(300);
  results.push(['reports-consignment.jpg', await capture(win, 'reports-consignment.jpg')]);

  // 22. Reports Freezer Rotation
  await clickBtn(win, 'Rotación y Freezer');
  await delay(300);
  results.push(['reports-freezer.jpg', await capture(win, 'reports-freezer.jpg')]);

  // 22b. Reports Intelligence
  await clickBtn(win, 'Inteligencia');
  await delay(400);
  results.push(['reports-intelligence.jpg', await capture(win, 'reports-intelligence.jpg')]);

  // 23. Config Mostrador
  await clickBtn(win, 'Config');
  await delay(350);
  results.push(['config-pos.jpg', await capture(win, 'config-pos.jpg')]);

  // 24. Config Local y Ticket
  await clickBtn(win, 'Local y Ticket');
  await delay(300);
  results.push(['config-shop.jpg', await capture(win, 'config-shop.jpg')]);

  // 25. Config Impresora
  await clickBtn(win, 'Impresora');
  await delay(350);
  results.push(['config-printer.jpg', await capture(win, 'config-printer.jpg')]);

  // 26. Config Impresora Wizard
  await clickBtn(win, 'Asistente de conexión');
  await delay(350);
  results.push(['config-printer-wizard.jpg', await capture(win, 'config-printer-wizard.jpg')]);
  await pressKey(win, 'Escape');
  await delay(250);

  // 27. Config Usuarios
  await clickBtn(win, 'Usuarios');
  await delay(300);
  results.push(['config-users.jpg', await capture(win, 'config-users.jpg')]);

  // 28. Config Sistema
  await clickBtn(win, 'Sistema');
  await delay(350);
  results.push(['config-system.jpg', await capture(win, 'config-system.jpg')]);

  // 28b. Config Módulos opcionales
  await clickBtn(win, 'Módulos opcionales');
  await delay(350);
  results.push(['config-modules.jpg', await capture(win, 'config-modules.jpg')]);

  // 29. Blind Cash Close as Employee (0000)
  setSetting(db, 'pos', {
    ...DEFAULT_POS_SETTINGS,
    blindCashClose: true,
    allowNegativeStock: true,
    consignmentMode: true
  });
  await loginInUi(win, '0000', 'Empleado');
  await clickBtn(win, 'Caja');
  await delay(450);
  results.push(['cash-blind-emp.jpg', await capture(win, 'cash-blind-emp.jpg')]);

  // Verify sizes
  const tiny = results.filter(([, bytes]) => bytes < 10240);
  const totalKb = Math.round(results.reduce((a, [, b]) => a + b, 0) / 1024);
  console.log(`\nDONE: ${results.length} screenshots saved (${totalKb} KB total) in ${OUT_DIR}`);
  if (tiny.length > 0) {
    console.error('WARNING tiny screenshots:', tiny);
    process.exitCode = 1;
  }

  win.destroy();
  server.close();
  db.close();
  app.quit();
}

app.whenReady().then(() => {
  run().catch((err) => {
    console.error('[capture-guide FAILED]', err);
    app.exit(1);
  });
});
