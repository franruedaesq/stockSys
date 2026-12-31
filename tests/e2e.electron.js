import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { app, BrowserWindow } from 'electron';
import { openDatabase } from '../server/db/database.js';
import { seedDatabase } from '../server/db/seed.js';
import { createApp } from '../server/app.js';

app.commandLine.appendSwitch('js-flags', '--experimental-sqlite');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// Global 90s watchdog so CI / local runs never hang silently
const watchdog = setTimeout(() => {
  console.error('[E2E TIMEOUT] Exceeded 90s watchdog');
  process.exit(1);
}, 90000);
watchdog.unref?.();

async function evalJs(win, code) {
  return win.webContents.executeJavaScript(code, true);
}

async function waitForText(win, text, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = await evalJs(win, `document.body.innerText.includes(${JSON.stringify(text)})`);
    if (found) return;
    await delay(100);
  }
  const snippet = await evalJs(win, 'document.body.innerText.slice(0, 600)');
  throw new Error(`Timed out waiting for text "${text}". Current screen:\n${snippet}`);
}

async function hasText(win, text) {
  return evalJs(win, `document.body.innerText.includes(${JSON.stringify(text)})`);
}

async function clickBtn(win, text, { exact = false, index = 0, scope = null } = {}) {
  const ok = await evalJs(win, `(() => {
    const root = ${scope ? `document.querySelector(${JSON.stringify(scope)})` : 'document'};
    if (!root) return false;
    const target = ${JSON.stringify(text)};
    const btns = Array.from(root.querySelectorAll('button')).filter((b) => {
      if (b.disabled) return false;
      const t = (b.innerText || b.textContent || '').replace(/\\s+/g, ' ').trim();
      return ${exact} ? t === target : t.includes(target);
    });
    const el = btns[${index}];
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.click();
    return true;
  })()`);
  if (!ok) throw new Error(`Button not found or disabled: "${text}" (exact=${exact}, index=${index})`);
  await delay(180);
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
  await delay(180);
}

async function toggleSwitchByLabel(win, labelText) {
  const ok = await evalJs(win, `(() => {
    const target = ${JSON.stringify(labelText)};
    const el = Array.from(document.querySelectorAll('button[role="switch"]')).find((b) => b.getAttribute('aria-label') === target);
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.click();
    return true;
  })()`);
  if (!ok) throw new Error(`Switch not found: "${labelText}"`);
  await delay(250);
}

async function setInputValue(win, selector, value, { index = 0, focus = true } = {}) {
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
  await delay(140);
}

async function pressKey(win, key, selector = null) {
  await evalJs(win, `(() => {
    const el = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.activeElement || window'};
    if (!el) return false;
    el.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }));
    return true;
  })()`);
  await delay(200);
}

async function loginWithPin(win, userLabel, pin) {
  await waitForText(win, userLabel);
  await clickBtn(win, userLabel);
  for (const ch of pin) {
    await clickBtn(win, ch, { exact: true });
  }
  await clickBtn(win, 'Entrar');
  await waitForText(win, 'Mostrador');
  await delay(300);
}

async function logout(win) {
  await clickByTitle(win, 'Cambiar de usuario');
  await waitForText(win, 'Entrar');
  await delay(200);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocksys-e2e-'));
  const dbPath = path.join(tmpDir, 'e2e.db');
  const backupsDir = path.join(tmpDir, 'backups');
  const db = openDatabase(dbPath);
  seedDatabase(db);

  const mockRemote = {
    enabled: true,
    connected: true,
    installId: 'e2e-install-0001-0002',
    clockDriftWarning: false,
    supportSessionActive: false,
    supportActorName: '',
    lastCloudBackupAt: null,
    chat: {
      open: false,
      sessionId: null,
      adminName: 'Soporte Técnico',
      unreadCount: 0,
      messages: []
    }
  };
  const expressApp = createApp(db, {
    isDesktop: true,
    appVersion: '1.3.0',
    dbPath,
    backupsDir,
    printHtmlSilent: async () => ({ sent: true, mode: 'electron_silent', target: 'MockPOS80' }),
    getRemoteStatus: () => ({ ...mockRemote, chat: { ...mockRemote.chat, messages: [...mockRemote.chat.messages] } }),
    uploadCloudBackup: async () => {
      mockRemote.lastCloudBackupAt = new Date().toISOString();
      return { ok: true, bytes: 20480, uploadedAt: mockRemote.lastCloudBackupAt };
    },
    markSupportChatRead: () => {
      mockRemote.chat.unreadCount = 0;
      return { ...mockRemote.chat };
    },
    sendSupportChatMessage: (text, user) => {
      const m = { id: `cli-${Date.now()}`, sender: 'client', senderName: user?.name || 'Local', text, ts: Date.now() };
      mockRemote.chat.messages.push(m);
      return { ok: true, message: m, chat: { ...mockRemote.chat } };
    }
  });
  const server = http.createServer(expressApp);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const pageErrors = [];
  const win = new BrowserWindow({
    show: false,
    width: 1366,
    height: 840,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  win.webContents.on('console-message', (_, level, message) => {
    if (level >= 3 && !String(message).includes('favicon')) {
      pageErrors.push(`CONSOLE[${level}]: ${message}`);
    }
  });
  win.webContents.on('render-process-gone', (_, details) => {
    pageErrors.push(`RENDER_GONE: ${JSON.stringify(details)}`);
  });

  const step = (label) => console.log(`  ✔ ${label}`);

  try {
    await win.loadURL(baseUrl);
    await evalJs(win, `
      window.__e2eErrors = [];
      window.addEventListener('error', (e) => window.__e2eErrors.push(e.message || String(e)));
      window.addEventListener('unhandledrejection', (e) => window.__e2eErrors.push(String(e.reason || e)));
    `);

    // 1. Login Owner (1234)
    await loginWithPin(win, 'Dueño', '1234');
    step('1. Login Dueño (1234) OK');

    // 2. Verify OFF isolation across Mostrador, Catálogo, and Stock
    assert.equal(await hasText(win, 'PedidosYa'), false, 'PedidosYa must be hidden when OFF');
    assert.equal(await hasText(win, 'WhatsApp'), false, 'WhatsApp must be hidden when OFF');
    assert.equal(await hasText(win, 'Crudas'), false, 'Horneadas/Crudas toggle must start hidden by default');

    await clickBtn(win, 'Catálogo');
    await waitForText(win, 'Carne Criolla');
    await clickByTitle(win, 'Editar');
    await waitForText(win, 'Editar producto');
    await clickBtn(win, 'Avanzado');
    assert.equal(await hasText(win, 'Código de barras (USB)'), false, 'Barcode field must be hidden when OFF');
    assert.equal(await hasText(win, 'Unidad de venta'), false, 'Unit type selector must be hidden when OFF');
    await clickBtn(win, 'Cancelar');

    await clickBtn(win, 'Stock');
    await waitForText(win, '+ Remito / Ingreso');
    await clickBtn(win, '+ Remito / Ingreso');
    await waitForText(win, 'Borrador');
    assert.equal(await hasText(win, 'Lector USB'), false, 'Lector USB must be hidden when OFF');
    await clickBtn(win, 'Cancelar');
    step('2. Aislamiento total con los 4 módulos en OFF OK');

    // 3. Mostrador: high qty alert + create orphan order (#101) before opening cash + InfoTip click check
    await clickBtn(win, 'Mostrador');
    await waitForText(win, 'Pedido vacío');
    // Test InfoTip click toggle opens tooltip without errors
    const tipOk = await evalJs(win, `(() => {
      const btn = document.querySelector('button[aria-label^="Atajos:"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert.equal(tipOk, true, 'InfoTip button on POS should exist and be clickable');
    await waitForText(win, 'Ctrl+Z deshacer');
    await pressKey(win, 'Escape');

    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '33 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await waitForText(win, 'Cancelar');
    assert.equal(await evalJs(win, `document.body.innerText.includes('33')`), true, 'High qty modal should appear');
    // With allowNegativeStock ON by default, confirm button must NOT be disabled when exceeding stock
    const confirmEnabled = await evalJs(win, `(() => {
      const btns = Array.from(document.querySelectorAll('button')).filter(b => b.innerText.includes('Sí, agregar'));
      return Boolean(btns[0] && !btns[0].disabled);
    })()`);
    assert.equal(confirmEnabled, true, 'HighQtyConfirmModal must stay enabled when allowNegativeStock is ON');
    await clickBtn(win, 'Cancelar');

    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '2 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await waitForText(win, '2 u.');
    await clickBtn(win, 'Cobrar');
    await waitForText(win, 'NO VÁLIDO COMO FACTURA');
    assert.equal(await hasText(win, '#101'), true, 'Order #101 should appear in preview');
    assert.equal(await hasText(win, 'undefined%'), false, 'Ticket preview must never contain undefined%');
    await clickBtn(win, 'Listo');
    step('3. InfoTip, alerta cantidad alta (permite negativo) y pedido huérfano #101 sin undefined% OK');

    // 4. Cash: attach orphan order on open + change payment method Efectivo -> Tarjeta
    await clickBtn(win, 'Caja');
    await waitForText(win, 'Abrir caja');
    assert.equal(await hasText(win, 'Incluir 1 pedido(s) cobrado(s) hoy antes de abrir caja'), true);
    await clickBtn(win, 'Abrir', { exact: true });
    await waitForText(win, '#101');
    assert.equal(await hasText(win, 'Efectivo'), true);

    await clickByTitle(win, 'Cambiar medio de pago');
    await waitForText(win, 'Cambiar pago · Pedido #101');
    await clickBtn(win, 'Tarjeta', { scope: 'div.fixed' });
    await clickBtn(win, 'Guardar pago');
    await delay(300);
    assert.equal(await evalJs(win, `document.querySelector('table')?.innerText.includes('Tarjeta')`), true);
    step('4. Caja: adjuntar huérfano y cambiar medio de pago OK');

    // 5. Config: show oven in empty cart + toggle visible payment methods + enable modules in Funciones
    await clickBtn(win, 'Config');
    await waitForText(win, 'Bloques visibles');
    await waitForText(win, 'Medios de pago visibles en Mostrador');
    await clickBtn(win, 'Tarjeta', { exact: true });
    await clickBtn(win, 'Mixto', { exact: true });
    await delay(150);
    await clickBtn(win, 'Mostrador');
    await waitForText(win, 'Efectivo');
    assert.equal(await evalJs(win, `Boolean(document.querySelector('aside')?.innerText.includes('Tarjeta'))`), false, 'Tarjeta must be hidden when unchecked');
    assert.equal(await evalJs(win, `Boolean(document.querySelector('aside')?.innerText.includes('Mixto'))`), false, 'Mixto must be hidden when unchecked');
    await clickBtn(win, 'Config');
    await waitForText(win, 'Medios de pago visibles en Mostrador');
    await clickBtn(win, 'Tarjeta', { exact: true });
    await clickBtn(win, 'Mixto', { exact: true });
    await delay(150);
    await toggleSwitchByLabel(win, 'Mostrar "En Horno" en ticket vacío');

    await clickBtn(win, 'Funciones');
    await waitForText(win, 'Reglas del local');
    await toggleSwitchByLabel(win, 'Inteligencia en Reportes');
    assert.equal(await hasText(win, 'Próximamente — Fase Pro'), false, 'Phase Pro card must be hidden');
    await clickBtn(win, 'Cobros, canales y venta');
    await toggleSwitchByLabel(win, 'Múltiples cuentas de cobro');
    await toggleSwitchByLabel(win, 'Lector de código de barras USB');
    await toggleSwitchByLabel(win, 'Canales de venta');
    await toggleSwitchByLabel(win, 'Venta por peso / decimales');
    await clickBtn(win, 'Clientes, proveedores y combos');
    await toggleSwitchByLabel(win, 'Combos y promos armables');

    // Create Account 1 (cap 5000, with static QR)
    await clickBtn(win, 'Nueva cuenta');
    await setInputValue(win, 'div.fixed input[placeholder*="Cuenta 1"]', 'Cuenta 1');
    await setInputValue(win, 'div.fixed input[placeholder*="local.empanadas"]', 'uno.mp');
    await setInputValue(win, 'div.fixed input[placeholder*="0 = sin tope"]', '5000');
    await setInputValue(win, 'div.fixed textarea', '000201010211');
    await clickBtn(win, 'Guardar', { scope: 'div.fixed' });
    await waitForText(win, 'uno.mp');

    // Create Account 2 (cap 50000)
    await clickBtn(win, 'Nueva cuenta');
    await setInputValue(win, 'div.fixed input[placeholder*="Cuenta 1"]', 'Cuenta 2');
    await setInputValue(win, 'div.fixed input[placeholder*="local.empanadas"]', 'dos.mp');
    await setInputValue(win, 'div.fixed input[placeholder*="0 = sin tope"]', '50000');
    await clickBtn(win, 'Guardar', { scope: 'div.fixed' });
    await waitForText(win, 'dos.mp');

    // Edit PedidosYa channel to +15%
    const pyEditOk = await evalJs(win, `(() => {
      const rows = Array.from(document.querySelectorAll('div')).filter((d) =>
        d.className && typeof d.className === 'string' && d.className.includes('flex items-center justify-between') && d.innerText.includes('PedidosYa') && d.querySelector('button[title="Editar"]')
      );
      const row = rows[rows.length - 1];
      if (!row) return false;
      row.querySelector('button[title="Editar"]').click();
      return true;
    })()`);
    if (!pyEditOk) throw new Error('Could not open PedidosYa edit modal');
    await waitForText(win, 'Editar canal de venta');
    await setInputValue(win, 'div.fixed input[type="number"]', '15');
    await clickBtn(win, 'Guardar', { scope: 'div.fixed' });
    await waitForText(win, '+15% recargo');

    // Create Kg product with barcode in Catálogo
    await clickBtn(win, 'Catálogo');
    await waitForText(win, 'Productos');
    await clickBtn(win, 'Producto', { exact: true });
    await waitForText(win, 'Nuevo producto');
    assert.equal(await hasText(win, 'Kg (decimales)'), true, 'Kg selector must show when ON');
    await setInputValue(win, 'div.fixed input[type="text"]', 'Helado', { index: 0 });
    await setInputValue(win, 'div.fixed input[placeholder="MZ"]', 'HE');
    await setInputValue(win, 'div.fixed input[type="number"]', '10000', { index: 0 });
    await setInputValue(win, 'div.fixed input[type="number"]', '10', { index: 1 });
    await clickBtn(win, 'Kg (decimales)', { scope: 'div.fixed' });
    await clickBtn(win, 'Avanzado', { scope: 'div.fixed' });
    assert.equal(await hasText(win, 'Código de barras (USB)'), true, 'Barcode field must show when ON');
    await setInputValue(win, 'div.fixed input[placeholder*="779"]', '7799990001');
    await clickBtn(win, 'Guardar', { scope: 'div.fixed' });
    await waitForText(win, 'Helado');

    // Create a Combo (2x Criolla for $4000, regular $5600, discount $1600) to verify discount clearing
    await clickBtn(win, 'Combos');
    await clickBtn(win, 'Nuevo combo');
    await waitForText(win, 'Precio del combo ($)');
    await setInputValue(win, 'div.fixed input[placeholder="Nombre combo"]', 'Combo Test');
    await setInputValue(win, 'div.fixed input[placeholder="Código"]', 'CT');
    await setInputValue(win, 'div.fixed input[type="number"]', '4000', { index: 0 });
    await setInputValue(win, 'div.fixed input[type="number"]', '2', { index: 1 });
    await clickBtn(win, 'Guardar', { scope: 'div.fixed' });
    await waitForText(win, 'Combo Test');
    step('5. Config ON + Cuentas + Canal + Producto Kg + Combo OK');

    // 6. Mostrador: empty-cart oven toggle + barcode + decimal + PedidosYa + accounts + QR SVG
    await clickBtn(win, 'Mostrador');
    await waitForText(win, 'Helado');
    // Verify "Pedido" button works even when cart is empty and oven panel is showing
    await waitForText(win, 'En horno');
    await clickBtn(win, 'Pedido', { scope: 'aside' });
    await waitForText(win, 'Pedido vacío');
    assert.equal(await evalJs(win, `Boolean(document.querySelector('aside')?.innerText.includes('Horneadas'))`), false, 'Cooking toggle should be hidden');

    // Scan barcode -> +1 kg Helado
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '7799990001');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await waitForText(win, '1 kg');

    // Decimal command -> +0.5 kg Helado = 1.5 kg ($15.000)
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '0.5 helado');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await waitForText(win, '1.5 kg');

    // Channel PedidosYa (+15%) -> $17.250
    await clickBtn(win, 'PedidosYa');
    await waitForText(win, '$17.250');

    // Payment Transf. / QR -> shows Account chips -> Cobrar -> Ticket shows Alias + QR <svg>
    await clickBtn(win, 'Transf. / QR');
    await waitForText(win, 'Cuenta 1');
    await waitForText(win, 'Cuenta 2');
    await clickBtn(win, 'Cobrar');
    await waitForText(win, 'DATOS PARA TRANSFERENCIA');
    assert.equal(await hasText(win, 'uno.mp'), true, 'Ticket preview must show Alias uno.mp');
    assert.equal(await hasText(win, 'PedidosYa'), true, 'Ticket preview must show channel PedidosYa');
    assert.equal(await evalJs(win, `Boolean(document.querySelector('#printable-receipt svg'))`), true, 'QR SVG must render offline');
    await clickBtn(win, 'Listo');

    // Verify Account 1 now shows "Tope"
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '1 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await clickBtn(win, 'Transf. / QR');
    await waitForText(win, 'Tope');
    await clickBtn(win, 'Vaciar');

    // Verify Combo discount clears automatically when reducing qty below combo requirement
    await clickBtn(win, 'Combo Test');
    await waitForText(win, 'Promo');
    assert.equal(await hasText(win, '$4.000'), true, 'Combo price should be $4.000');
    await clickBtn(win, '−', { scope: 'aside' });
    await delay(150);
    assert.equal(await evalJs(win, `Boolean(document.querySelector('aside')?.innerText.includes('Promo −'))`), false, 'Combo discount must clear when item removed');
    assert.equal(await hasText(win, '$2.800'), true, 'Single remaining Criolla must cost full $2.800');
    await clickBtn(win, 'Vaciar');

    // Verify StockIntakeModal quick input respects "Por defecto: Unidades" when typing "5 cri"
    await clickBtn(win, 'Stock');
    await clickBtn(win, '+ Remito / Ingreso');
    await waitForText(win, 'Cargar con foto / IA');
    await evalJs(win, `(() => {
      const sel = document.querySelector('select[title="Unidad por defecto al importar o escanear"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, 'unit');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await delay(120);
    await setInputValue(win, 'input[placeholder*="2c cri"]', '5 cri');
    await pressKey(win, 'Enter', 'input[placeholder*="2c cri"]');
    await waitForText(win, '+5 u.');
    await clickBtn(win, 'Cancelar');
    step('6. Mostrador ON (oven toggle + barcode + 0.5kg + PedidosYa + cuentas + QR) y Remitos default unit OK');

    // 7. Blind cash close as Employee (0000) + Guide role filtering
    await clickBtn(win, 'Config');
    await clickBtn(win, 'Funciones');
    await waitForText(win, 'Arqueo ciego para empleados');
    await toggleSwitchByLabel(win, 'Arqueo ciego para empleados');
    await logout(win);

    await loginWithPin(win, 'Empleado', '0000');
    await clickBtn(win, 'Caja');
    await waitForText(win, 'Arqueo ciego activo');
    assert.equal(await evalJs(win, `document.querySelector('thead')?.innerText.includes('Total')`), false, 'Total column must be hidden in blind mode');
    assert.equal(await evalJs(win, `document.querySelector('thead')?.innerText.includes('Pago')`), false, 'Pago column must be hidden in blind mode');
    await clickByTitle(win, 'Ver / Reimprimir comanda');
    await waitForText(win, 'HORNO · HORNEADAS');
    assert.equal(await hasText(win, 'Ticket Cliente'), false, 'Employee blind preview must hide Ticket Cliente');
    await pressKey(win, 'Escape');
    await delay(200);

    await clickBtn(win, 'Guía');
    await waitForText(win, 'Mostrador');
    assert.equal(await hasText(win, 'Config, Usuarios y Día 0'), false, 'Employee must not see Owner guide sections');
    await logout(win);
    step('7. Arqueo ciego Empleado (tabla + comanda) y filtro de Guía OK');

    // 8. Owner Reports (byChannel, Imprimir, Objetivo) + Guide Módulos opcionales
    await loginWithPin(win, 'Dueño', '1234');
    await clickBtn(win, 'Reportes');
    await waitForText(win, 'Ventas por canal');
    assert.equal(await hasText(win, 'PedidosYa'), true);
    await clickBtn(win, 'Rendición a Franquicia');
    await waitForText(win, 'Imprimir');
    await clickBtn(win, 'Rotación y Freezer');
    await waitForText(win, 'Objetivo');
    await clickBtn(win, 'Inteligencia');
    await waitForText(win, 'Mapa de calor (Día × Franja horaria)');
    await waitForText(win, 'Eventos del día');
    await waitForText(win, 'Copiar análisis para tu IA');

    await clickBtn(win, 'Guía');
    await waitForText(win, 'Config, Usuarios y Día 0');
    await clickBtn(win, 'Módulos opcionales');
    await waitForText(win, 'Múltiples cuentas de cobro');

    // Verify /turnero public route OFF vs ON
    await win.loadURL(`${baseUrl}/turnero`);
    await waitForText(win, 'Turnero desactivado');
    await win.loadURL(baseUrl);
    await waitForText(win, 'Mostrador');
    await clickBtn(win, 'Config');
    await waitForText(win, 'Asistente de puesta a punto');
    await clickBtn(win, 'Asistente de puesta a punto');
    await waitForText(win, '1. Local y PINs');
    await clickBtn(win, '2. Stock y cajas');
    await waitForText(win, 'Cambiar todas las categorías de empanadas a');
    await clickBtn(win, '3. Mostrador');
    await waitForText(win, 'Alerta de cantidades altas');
    await clickBtn(win, '4. Extras');
    await waitForText(win, 'Múltiples cuentas de cobro');
    await clickBtn(win, '5. Impresora');
    await waitForText(win, 'Sin impresora (Vista previa)');
    await clickBtn(win, 'Finalizar');
    await waitForText(win, 'Configuración');

    await clickBtn(win, 'Funciones');
    await clickBtn(win, 'Operación del local');
    await toggleSwitchByLabel(win, 'Turnero de pantalla');
    await win.loadURL(`${baseUrl}/turnero`);
    await waitForText(win, 'EN HORNO');
    step('8. Reportes (incl. Inteligencia), Guía Dueño y Turnero OFF/ON OK');

    // 9. v1.2.0: AI OFF isolation, live Packs in Mostrador (10 cri + 2 cal -> +2 cri), Manual Discount, Salida sin venta (Mostrador & Stock)
    await win.loadURL(baseUrl);
    await waitForText(win, 'Mostrador');
    assert.equal(await hasText(win, 'Pegar WA'), false, 'Pegar WA must be hidden when AI is OFF');

    // Configure $2.200 Comunes / $2.700 Especiales + Pack Comunes (6=12000, 12=23000) & Pack Especiales (6=16000, 12=32000) via API
    await evalJs(win, `((async () => {
      const token = localStorage.getItem('stocksys_token');
      const hdr = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
      const prods = await (await fetch('/api/products', { headers: hdr })).json();
      const comunes = prods.filter((p) => ['carnes', 'quesos', 'verduras', 'pasteles'].includes(p.categorySlug));
      const especiales = prods.filter((p) => p.categorySlug === 'especiales');
      for (const p of comunes) {
        await fetch('/api/products/' + p.id, { method: 'PATCH', headers: hdr, body: JSON.stringify({ price: 2200 }) });
      }
      for (const p of especiales) {
        await fetch('/api/products/' + p.id, { method: 'PATCH', headers: hdr, body: JSON.stringify({ price: 2700 }) });
      }
      await fetch('/api/promos', {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({
          name: 'Pack Comunes',
          promoKind: 'pack',
          productIds: comunes.map((p) => p.id),
          tiers: [{ qty: 6, price: 12000 }, { qty: 12, price: 23000 }],
          active: true
        })
      });
      await fetch('/api/promos', {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({
          name: 'Pack Especiales',
          promoKind: 'pack',
          productIds: especiales.map((p) => p.id),
          tiers: [{ qty: 6, price: 16000 }, { qty: 12, price: 32000 }],
          active: true
        })
      });
    })())`);
    // Reload Mostrador data by toggling tab and verify new PromoEditorModal ("Llevando X + Y" + "Ejemplo en vivo")
    await clickBtn(win, 'Catálogo');
    await waitForText(win, 'Productos');
    assert.equal(await hasText(win, 'Leer carta (IA)'), false, 'Leer carta (IA) must be hidden when AI is OFF');
    await clickBtn(win, 'Promos');
    await waitForText(win, 'Pack Comunes');
    await clickBtn(win, 'Nueva promo');
    await waitForText(win, 'Elegí qué tipo de promo querés armar');
    await clickBtn(win, 'Pack por cantidad', { scope: 'div.fixed' });
    await waitForText(win, '0 elegidos');
    await waitForText(win, 'Ejemplo en vivo:');
    await waitForText(win, 'Elegir gustos uno por uno');
    await clickBtn(win, 'Cambiar tipo', { scope: 'div.fixed' });
    await clickBtn(win, 'Combo automático (X + Y)', { scope: 'div.fixed' });
    await waitForText(win, 'Qué tiene que llevar el cliente');
    await waitForText(win, 'Precio final del combo ($)');
    await clickBtn(win, 'Cambiar tipo', { scope: 'div.fixed' });
    await clickBtn(win, 'Descuento directo', { scope: 'div.fixed' });
    assert.equal(await hasText(win, 'total pack'), false, 'Confusing "$ total pack" jargon must be removed from new product promos');
    await clickBtn(win, 'Cancelar', { scope: 'div.fixed' });
    await clickBtn(win, 'Mostrador');
    await waitForText(win, 'Carne Criolla');

    // Client audio case: 9 comunes ($12.000 + 3×$2.200 = $18.600) + 3 especiales ($8.100) = $26.700
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '9 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '3 cl');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await waitForText(win, '$26.700');
    // Verify Vaciar + Deshacer (5s toast action) restores the order
    await clickBtn(win, 'Vaciar');
    await waitForText(win, 'Pedido vaciado');
    await waitForText(win, 'Deshacer');
    await clickBtn(win, 'Deshacer');
    await waitForText(win, '$26.700');
    await clickBtn(win, 'Vaciar');
    await waitForText(win, 'Pedido vaciado');

    // 10 cri ($22.000 -> pack 6 $12.000 + 4*$2.200 = $20.800) + 2 cl (Calamar $5.400) = $26.200
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '10 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '2 cl');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await waitForText(win, '$26.200');
    assert.equal(await hasText(win, 'Pack Comunes'), true, 'Pack Comunes label should show in cart');

    // Add 2 cri -> 12 comunes ($23.000) + 2 especiales ($5.400) = $28.400 live!
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '2 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await waitForText(win, '$28.400');

    // Manual discount 10% + reason "Cupón IG" inside unified "+ Más opciones" -> $28.400 - $2.840 = $25.560
    await clickBtn(win, 'Más opciones', { scope: 'aside' });
    await waitForText(win, 'Descuento manual / Cupón');
    await clickBtn(win, '10%', { exact: true, scope: 'aside' });
    await setInputValue(win, 'aside input[placeholder*="Cupón IG"]', 'Cupón IG');
    await waitForText(win, '$25.560');
    await clickBtn(win, 'Cobrar');
    await waitForText(win, 'Descuento (Cupón IG)');
    assert.equal(await hasText(win, '$25.560'), true);
    await clickBtn(win, 'Listo');

    // Salida sin venta ($0) from Mostrador inside "+ Más opciones" with ticket $0 preview
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '2 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await clickBtn(win, 'Más opciones', { scope: 'aside' });
    await waitForText(win, 'Salida sin venta ($0)');
    await clickBtn(win, 'Salida sin venta ($0)', { scope: 'aside' });
    await waitForText(win, 'Salida sin venta ($0)');
    await evalJs(win, `(() => {
      const cb = Array.from(document.querySelectorAll('div.fixed label')).find((l) => l.innerText.includes('Imprimir ticket $0'))?.querySelector('input[type="checkbox"]');
      if (cb && !cb.checked) cb.click();
    })()`);
    await delay(120);
    await clickBtn(win, 'Registrar salida ($0)', { scope: 'div.fixed' });
    await waitForText(win, 'SALIDA SIN VENTA');
    assert.equal(await hasText(win, 'Descuento 100% (Regalo / Cortesía)'), true);
    await clickBtn(win, 'Listo');

    // Salida sin venta from Stock (multi-item keyboard)
    await clickBtn(win, 'Stock');
    await waitForText(win, 'Salida sin venta');
    await clickBtn(win, 'Salida sin venta');
    await waitForText(win, 'Salida sin venta ($0)');
    await setInputValue(win, 'div.fixed input[placeholder*="2 cri"]', '2 cri');
    await pressKey(win, 'Enter', 'div.fixed input[placeholder*="2 cri"]');
    await waitForText(win, 'Carne Criolla');
    await clickBtn(win, 'Rota de fábrica', { scope: 'div.fixed' });
    await clickBtn(win, 'Registrar salida ($0)', { scope: 'div.fixed' });
    await delay(300);
    step('9. v1.2.0 Packs en vivo (10+2 -> +2), Descuento manual y Salida sin venta Mostrador/Stock OK');

    // 10. Employee permission hiding + AI ON toggle across screens without errors
    await logout(win);
    await loginWithPin(win, 'Empleado', '0000');
    await clickBtn(win, 'Mostrador');
    await waitForText(win, 'Carne Criolla');
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '1 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await delay(200);
    await clickBtn(win, 'Más opciones', { scope: 'aside' });
    await waitForText(win, 'Opciones del pedido');
    assert.equal(await hasText(win, 'Descuento manual / Cupón'), false, 'Employee without permission must NOT see Descuento manual');
    assert.equal(
      await evalJs(win, `Array.from(document.querySelectorAll('button')).some((b) => (b.innerText || '').includes('Salida sin venta'))`),
      false,
      'Employee without permission must NOT see Salida sin venta button in Mostrador'
    );
    await clickBtn(win, 'Vaciar');

    await clickBtn(win, 'Stock');
    await waitForText(win, '+ Remito / Ingreso');
    assert.equal(
      await evalJs(win, `Array.from(document.querySelectorAll('button')).some((b) => (b.innerText || '').includes('Salida sin venta'))`),
      false,
      'Employee without permission must NOT see Salida sin venta button in Stock'
    );

    // Switch back to Owner, enable AI, verify entry points appear cleanly with 0 errors
    await logout(win);
    await loginWithPin(win, 'Dueño', '1234');
    await clickBtn(win, 'Config');
    await clickBtn(win, 'Funciones');
    await waitForText(win, 'Lectura inteligente con IA (API Key propia)');
    await toggleSwitchByLabel(win, 'Lectura inteligente con IA (API Key propia)');
    await waitForText(win, 'gpt-5.4-mini');
    await waitForText(win, 'Doble verificación (2 pasadas)');

    await clickBtn(win, 'Mostrador');
    await waitForText(win, 'Pegar WA');
    await clickBtn(win, 'Catálogo');
    await waitForText(win, 'Leer carta (IA)');
    await clickBtn(win, 'Caja');
    await waitForText(win, 'Foto ticket');
    await clickBtn(win, 'Stock');
    await clickBtn(win, '+ Remito / Ingreso');
    await waitForText(win, 'Subir fotos del remito');
    await waitForText(win, 'Usar sin API (copiar y pegar prompt)');
    assert.equal(await hasText(win, '1. Copiar instrucciones'), false, 'Manual prompt must be collapsed when AI is ON');
    await clickBtn(win, 'Cancelar', { scope: 'div.fixed' });
    await clickBtn(win, 'Conteo freezer');
    await waitForText(win, 'Subir foto de la hoja (IA)');
    await waitForText(win, 'Sin API: copiar/pegar prompt');
    assert.equal(await hasText(win, '1. Copiar instrucciones'), false, 'Audit manual prompt must be collapsed when AI is ON');
    await clickBtn(win, 'Cancelar', { scope: 'div.fixed' });
    step('10. v1.2.0 Permisos Empleado (oculto) + IA primero en Mostrador, Catálogo, Caja y Stock OK');

    // 11. v1.2.1 2-step PromoEditorModal full E2E: validation, pack selection, bundle X+Y, edit conditions, live Mostrador & payment promo
    await evalJs(win, `((async () => {
      const token = localStorage.getItem('stocksys_token');
      const hdr = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
      const cats = await (await fetch('/api/categories', { headers: hdr })).json();
      const bebidas = cats.find((c) => c.slug === 'bebidas');
      await fetch('/api/products', {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ categoryId: bebidas.id, code: 'CC', name: 'Coca 500', price: 3000, stock: 20, trackStock: true })
      });
    })())`);

    await clickBtn(win, 'Catálogo');
    await waitForText(win, 'Productos');
    await clickBtn(win, 'Promos');
    await waitForText(win, 'Pack Comunes');

    // 11a. Step 1 chooser shows all 4 cards + Pack validation blocks empty products
    await clickBtn(win, 'Nueva promo');
    await waitForText(win, 'Elegí qué tipo de promo querés armar');
    assert.equal(await hasText(win, 'Pack por cantidad'), true);
    assert.equal(await hasText(win, 'Combo automático (X + Y)'), true);
    assert.equal(await hasText(win, 'Descuento directo'), true);
    assert.equal(await hasText(win, 'Por medio de pago'), true);

    await clickBtn(win, 'Pack por cantidad', { scope: 'div.fixed' });
    await waitForText(win, '0 elegidos');
    await waitForText(win, 'Elegí uno o más productos arriba para ver el cálculo exacto.');
    await setInputValue(win, 'div.fixed input[placeholder="12000"]', '12000');
    await setInputValue(win, 'div.fixed input[placeholder*="Empanadas Comunes"]', 'Test Sin Productos');
    await clickBtn(win, 'Crear promo', { scope: 'div.fixed' });
    await delay(150);
    // Validation must block submit — modal stays open at 0 elegidos
    assert.equal(await hasText(win, '0 elegidos'), true, 'Pack submit with 0 products must be blocked');

    // Individual selection -> Limpiar -> Quick price chip
    await clickBtn(win, 'Elegir gustos uno por uno', { scope: 'div.fixed' });
    await waitForText(win, 'Carne Criolla');
    await evalJs(win, `(() => {
      const lbl = Array.from(document.querySelectorAll('div.fixed label')).find((l) => (l.innerText || '').includes('Carne Criolla'));
      lbl?.querySelector('input[type="checkbox"]')?.click();
    })()`);
    await waitForText(win, '1 elegidos');
    await clickBtn(win, 'Limpiar', { scope: 'div.fixed' });
    await waitForText(win, '0 elegidos');
    await clickBtn(win, 'Todos los de $2.200', { scope: 'div.fixed' });
    await delay(120);
    assert.equal(await evalJs(win, `document.body.innerText.includes('$12.000')`), true, 'Live example should display $12.000');

    // 11b. Create Combo automático (X + Y): 6 Comunes + 1 Coca 500 -> $14.000
    await clickBtn(win, 'Cambiar tipo', { scope: 'div.fixed' });
    await clickBtn(win, 'Combo automático (X + Y)', { scope: 'div.fixed' });
    await waitForText(win, 'Qué tiene que llevar el cliente');
    assert.equal(
      await evalJs(win, `document.querySelector('div.fixed select')?.value`),
      'fixed_total',
      'Bundle default benefit must be fixed_total (Precio final del combo)'
    );

    // Slot 1: qty 6, Todos los de $2.200
    await evalJs(win, `(() => {
      const btns = Array.from(document.querySelectorAll('div.fixed button')).filter((b) => (b.innerText || '').trim() === 'Elegir');
      btns[0]?.click();
    })()`);
    await delay(120);
    await setInputValue(win, 'div.fixed input[type="number"][min="1"]', '6');
    await clickBtn(win, 'Todos los de $2.200', { scope: 'div.fixed' });

    // Slot 2: accordion closes Slot 1, search Coca, check Coca 500
    await evalJs(win, `(() => {
      const btns = Array.from(document.querySelectorAll('div.fixed button')).filter((b) => (b.innerText || '').trim() === 'Elegir');
      btns[0]?.click();
    })()`);
    await delay(120);
    assert.equal(
      await evalJs(win, `document.querySelectorAll('div.fixed input[placeholder="Buscar producto..."]').length`),
      1,
      'Only 1 bundle slot should be expanded at a time (accordion)'
    );
    await setInputValue(win, 'div.fixed input[placeholder="Buscar producto..."]', 'Coca');
    await waitForText(win, 'Coca 500');
    await evalJs(win, `(() => {
      const lbl = Array.from(document.querySelectorAll('div.fixed label')).find((l) => (l.innerText || '').includes('Coca 500'));
      lbl?.querySelector('input[type="checkbox"]')?.click();
    })()`);
    await delay(120);

    await setInputValue(win, 'div.fixed input[placeholder="Ej: 14000"]', '14000');
    await setInputValue(win, 'div.fixed input[placeholder="Ej: 6 Comunes + Coca"]', 'Combo 6 + Coca UI');
    await waitForText(win, 'ahorra $2.200');
    await clickBtn(win, 'Crear promo', { scope: 'div.fixed' });
    await waitForText(win, 'Combo 6 + Coca UI');
    assert.equal(await hasText(win, 'Llevando X+Y'), true);

    // Live Mostrador check: 6 cri + 1 cc = $14.000, add 2 cri = $18.400
    await clickBtn(win, 'Mostrador');
    await waitForText(win, 'Carne Criolla');
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '6 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '1 cc');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await waitForText(win, '$14.000');
    assert.equal(await hasText(win, 'Combo 6 + Coca UI'), true);

    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '2 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await waitForText(win, '$18.400');
    await clickBtn(win, 'Vaciar');

    // 11c. Edit existing bundle promo: opens directly on form, restrict to Solo Efectivo
    await clickBtn(win, 'Catálogo');
    await waitForText(win, 'Productos');
    await clickBtn(win, 'Promos');
    await waitForText(win, 'Combo 6 + Coca UI');
    await evalJs(win, `(() => {
      const row = Array.from(document.querySelectorAll('div')).find((d) =>
        (d.innerText || '').includes('Combo 6 + Coca UI') && d.querySelector('button[title="Editar promo"]')
        && d.querySelectorAll('button[title="Editar promo"]').length === 1
      );
      row?.querySelector('button[title="Editar promo"]')?.click();
    })()`);
    await waitForText(win, 'Guardar cambios');
    assert.equal(await hasText(win, 'Cambiar tipo'), false, 'Edit mode must open directly in form without Cambiar tipo');
    await clickBtn(win, '+ Días o medio de pago', { scope: 'div.fixed' });
    await clickBtn(win, 'Solo Efectivo', { scope: 'div.fixed' });
    await clickBtn(win, 'Guardar cambios', { scope: 'div.fixed' });
    await waitForText(win, 'Solo Efectivo');

    // Live Mostrador check: Efectivo = $14.000, Tarjeta = $15.000
    await clickBtn(win, 'Mostrador');
    await waitForText(win, 'Carne Criolla');
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '6 cri');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await setInputValue(win, 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]', '1 cc');
    await pressKey(win, 'Enter', 'input[placeholder="Cant. y gusto (ej: 4 criolla) + Enter"]');
    await clickBtn(win, 'Efectivo', { scope: 'aside' });
    await waitForText(win, '$14.000');
    await clickBtn(win, 'Tarjeta', { scope: 'aside' });
    await waitForText(win, '$15.000');
    await clickBtn(win, 'Vaciar');

    // 11d. Create payment promo via UI: Solo Tarjeta 5% OFF
    await clickBtn(win, 'Catálogo');
    await waitForText(win, 'Productos');
    await clickBtn(win, 'Promos');
    await clickBtn(win, 'Nueva promo');
    await clickBtn(win, 'Por medio de pago', { scope: 'div.fixed' });
    await clickBtn(win, 'Solo Tarjeta', { scope: 'div.fixed' });
    await setInputValue(win, 'div.fixed input[type="number"][min="0"]', '5');
    await setInputValue(win, 'div.fixed input[placeholder="Ej: 10% OFF Efectivo"]', '5% Tarjeta UI');
    await waitForText(win, '$19.000');
    await waitForText(win, 'ahorra $1.000');
    await clickBtn(win, 'Crear promo', { scope: 'div.fixed' });
    await waitForText(win, '5% Tarjeta UI');

    // 11e. Selective Bulk Price Update modal (chips by price, category, individual grid, uncheck exception in preview)
    await clickBtn(win, 'Precios / Costos');
    await waitForText(win, '1. Productos a actualizar');
    await waitForText(win, '0 elegidos');
    await clickBtn(win, 'Todos los de $2.200', { scope: 'div.fixed' });
    await clickBtn(win, 'Elegir gustos uno por uno', { scope: 'div.fixed' });
    await waitForText(win, 'Carne Criolla');
    await evalJs(win, `(() => {
      const sel = document.querySelector('div.fixed select');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, 'delta');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await setInputValue(win, 'div.fixed input[type="number"]:not([disabled])', '100');
    await clickBtn(win, 'Vista previa', { scope: 'div.fixed' });
    await waitForText(win, '$2.300');
    // Uncheck first preview item as an exception
    await evalJs(win, `(() => {
      const cb = document.querySelector('div.fixed div.divide-y label input[type="checkbox"]');
      if (cb && cb.checked) cb.click();
    })()`);
    await delay(120);
    await evalJs(win, `(() => {
      const btn = Array.from(document.querySelectorAll('div.fixed button')).find((b) => /^Aplicar a \\d+/.test((b.innerText || '').trim()));
      btn?.click();
    })()`);
    await delay(300);
    await waitForText(win, 'precios actualizados');

    // 11f. Inline click-to-edit price in Catalog table + auto-include new product in matching Pack
    await clickBtn(win, 'Productos');
    await waitForText(win, 'Carne Criolla');
    await evalJs(win, `(() => {
      const btn = Array.from(document.querySelectorAll('table button[title="Click para editar precio"]'))[0];
      btn?.click();
    })()`);
    await delay(120);
    await setInputValue(win, 'table input[type="number"]', '2450');
    await pressKey(win, 'Enter', 'table input[type="number"]');
    await waitForText(win, '$2.450');

    // Create dedicated single-price pack promo so auto-include check is 100% deterministic
    await evalJs(win, `((async () => {
      const token = localStorage.getItem('stocksys_token');
      const hdr = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
      const prods = await (await fetch('/api/products', { headers: hdr })).json();
      const target = prods.find((p) => p.price === 2450);
      if (target) {
        await fetch('/api/promos', {
          method: 'POST',
          headers: hdr,
          body: JSON.stringify({
            name: 'Pack Test 2450',
            promoKind: 'pack',
            productIds: [target.id],
            tiers: [{ qty: 6, price: 13500 }],
            active: true
          })
        });
      }
    })())`);
    await clickBtn(win, 'Mostrador');
    await waitForText(win, 'Carne Criolla');
    await clickBtn(win, 'Catálogo');
    await waitForText(win, 'Carne Criolla');
    await clickBtn(win, 'Producto', { exact: true });
    await waitForText(win, 'Nuevo producto');
    await setInputValue(win, 'div.fixed input[type="text"]', 'Empanada Auto', { index: 0 });
    await setInputValue(win, 'div.fixed input[placeholder="MZ"]', 'EA');
    await setInputValue(win, 'div.fixed input[type="number"]', '2450', { index: 0 });
    await waitForText(win, 'Incluir automáticamente en "Pack Test 2450"');
    await clickBtn(win, 'Guardar', { scope: 'div.fixed' });
    await waitForText(win, 'Empanada Auto');
    const joinedPack = await evalJs(win, `((async () => {
      const token = localStorage.getItem('stocksys_token');
      const hdr = { Authorization: 'Bearer ' + token };
      const [prods, prs] = await Promise.all([
        fetch('/api/products', { headers: hdr }).then((r) => r.json()),
        fetch('/api/promos', { headers: hdr }).then((r) => r.json())
      ]);
      const ea = prods.find((p) => p.code === 'EA');
      const pk = prs.find((p) => p.name === 'Pack Test 2450');
      return Boolean(ea && pk && pk.productIds.includes(ea.id));
    })())`);
    assert.equal(joinedPack, true, 'New product must be auto-included in matching pack promo');
    step('11. v1.2.1 PromoEditorModal 2 pasos + Precios/Costos selectivo + Inline price + Auto-pack OK');

    // 12. Audit logs (Antes -> Después) visible & filterable in Config -> Sistema
    await clickBtn(win, 'Config');
    await waitForText(win, 'Sistema');
    await clickBtn(win, 'Sistema');
    await waitForText(win, 'Historial de cambios (Auditoría)');
    await waitForText(win, 'Carne Criolla');
    await waitForText(win, '2450');
    await evalJs(win, `(() => {
      const sel = document.querySelector('select');
      if (sel) {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, 'product');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    })()`);
    await delay(250);
    assert.equal(await hasText(win, 'Historial de cambios (Auditoría)'), true);
    step('12. Auditoría Antes → Después en Config → Sistema OK');

    // 13. Non-invasive support chat circle (hidden by default -> open -> reply -> close)
    const hiddenChatBtn = await evalJs(win, `Boolean(document.querySelector('button[aria-label="Abrir chat de soporte"]'))`);
    assert.equal(hiddenChatBtn, false, 'Support chat bubble must be invisible by default');

    mockRemote.supportSessionActive = true;
    mockRemote.chat.open = true;
    mockRemote.chat.sessionId = 'e2e-chat-1';
    mockRemote.chat.unreadCount = 1;
    mockRemote.chat.messages = [{ id: 'adm-1', sender: 'admin', senderName: 'Fran', text: 'Hola! Te ayudo con la impresora?', ts: Date.now() }];
    await evalJs(win, `fetch('/api/remote/status', { headers: { Authorization: 'Bearer ' + localStorage.getItem('stocksys_token') } })`);
    // Wait up to 7s for Layout's 5s remote status poll to reveal the circle
    const chatWaitStart = Date.now();
    let chatBtnVisible = false;
    while (Date.now() - chatWaitStart < 7500) {
      chatBtnVisible = await evalJs(win, `Boolean(document.querySelector('button[aria-label="Abrir chat de soporte"]'))`);
      if (chatBtnVisible) break;
      await delay(250);
    }
    assert.equal(chatBtnVisible, true, 'Support chat circle must appear when support opens chat');
    await waitForText(win, 'Soporte conectado');

    await evalJs(win, `document.querySelector('button[aria-label="Abrir chat de soporte"]')?.click()`);
    await waitForText(win, 'Hola! Te ayudo con la impresora?');
    await setInputValue(win, 'input[placeholder="Escribí tu respuesta..."]', 'Sí, todo listo!');
    await evalJs(win, `document.querySelector('button[aria-label="Enviar mensaje"]')?.click()`);
    await waitForText(win, 'Sí, todo listo!');

    mockRemote.supportSessionActive = false;
    mockRemote.chat.open = false;
    mockRemote.chat.messages = [];
    mockRemote.chat.unreadCount = 0;
    const chatCloseStart = Date.now();
    let chatGone = false;
    while (Date.now() - chatCloseStart < 7500) {
      chatGone = !(await evalJs(win, `Boolean(document.querySelector('button[aria-label="Abrir chat de soporte"]'))`));
      if (chatGone) break;
      await delay(250);
    }
    assert.equal(chatGone, true, 'Support chat bubble must disappear completely when closed by support');
    step('13. Burbuja de chat no invasiva + indicador Soporte conectado OK');

    // 14. Remote support card & manual cloud backup button + remoteSupport toggle
    await waitForText(win, 'Soporte remoto y backup en la nube');
    await clickBtn(win, 'Subir copia a la nube ahora');
    await waitForText(win, 'Copia subida a la nube');
    await toggleSwitchByLabel(win, 'Soporte técnico remoto');
    await waitForText(win, 'Configuración de soporte actualizada');
    await toggleSwitchByLabel(win, 'Soporte técnico remoto');
    await waitForText(win, 'Configuración de soporte actualizada');
    step('14. Tarjeta Soporte Remoto, backup nube y toggle OK');

    // 15. Restore backup API invalid payload leaves UI intact without errors
    const restoreCheck = await evalJs(win, `((async () => {
      const token = localStorage.getItem('stocksys_token');
      const r = await fetch('/api/system/restore-backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ fileName: 'corrupt.db', base64: btoa('not-sqlite-data'.repeat(100)), pin: '1234' })
      });
      return r.status;
    })())`);
    assert.equal(restoreCheck, 400);
    assert.equal(await hasText(win, 'Restaurar copia (.db)'), true);
    step('15. Validación de Restaurar copia (.db) en Sistema OK');

    const runtimeErrors = await evalJs(win, 'window.__e2eErrors || []');
    const allErrors = [...pageErrors, ...runtimeErrors];
    if (allErrors.length > 0) {
      throw new Error(`Browser errors detected:\n${allErrors.join('\n')}`);
    }

    console.log('\nE2E_ALL_PASS (15/15 scenarios, 0 browser errors)');
  } finally {
    clearTimeout(watchdog);
    if (!win.isDestroyed()) win.destroy();
    server.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    app.quit();
  }
}

app.whenReady().then(() => {
  run().catch((err) => {
    console.error('\n[E2E FAILED]', err);
    app.exit(1);
  });
});
