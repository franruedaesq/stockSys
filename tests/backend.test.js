import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createBackupSnapshot, getSchemaVersion, openDatabase, localDateString } from '../server/db/database.js';
import { DatabaseSync } from 'node:sqlite';
import { seedDatabase } from '../server/db/seed.js';
import { applyOwnerPinRescue, clearAllSessions } from '../server/middleware/auth.js';
import { createApp } from '../server/app.js';
import {
  buildCalibrationTicket,
  buildCashCloseTicket,
  buildCustomerTicket,
  buildCutTestTicket,
  buildKitchenTicket,
  buildPrintableHtml,
  buildTestTicket
} from '../server/services/escpos.js';
import { buildAfipQrUrl, defaultFiscalProvider } from '../server/services/fiscalProvider.js';
import { createMercadoPagoProvider } from '../server/services/mercadopagoProvider.js';
import { createLogger, redactSensitive } from '../server/services/logger.js';
import { printDocument } from '../server/services/printer.js';

async function startTestServer(runtime = {}) {
  clearAllSessions();
  const db = openDatabase(':memory:');
  seedDatabase(db);
  const app = createApp(db, runtime);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function req(path, { method = 'GET', token = '', body } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }

  return {
    db,
    baseUrl,
    req,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test('seed creates 22 menu products with correct prices and PIN auth enforces roles', async () => {
  const { req, close } = await startTestServer();
  try {
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    const ownerLogin = await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } });
    assert.equal(ownerLogin.status, 200);
    assert.equal(ownerLogin.data.user.role, 'owner');
    const ownerToken = ownerLogin.data.token;

    const empLogin = await req('/api/auth/login', { method: 'POST', body: { pin: '0000' } });
    assert.equal(empLogin.status, 200);
    assert.equal(empLogin.data.user.role, 'employee');
    const empToken = empLogin.data.token;

    const badLogin = await req('/api/auth/login', { method: 'POST', body: { pin: '9999' } });
    assert.equal(badLogin.status, 401);

    // Employee blocked from owner-only endpoints and POS config by default
    const empReports = await req('/api/reports/overview', { token: empToken });
    assert.equal(empReports.status, 403);
    assert.equal(empLogin.data.user.canConfigurePos, false);

    const empPosBlocked = await req('/api/settings/pos', {
      method: 'PUT',
      token: empToken,
      body: { cardInputMode: 'input' }
    });
    assert.equal(empPosBlocked.status, 403);

    // Owner grants canConfigurePos to Employee -> now allowed to update cardInputMode
    const grant = await req(`/api/users/${empLogin.data.user.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { canConfigurePos: true }
    });
    assert.equal(grant.status, 200);
    assert.equal(grant.data.canConfigurePos, true);

    const empPosAllowed = await req('/api/settings/pos', {
      method: 'PUT',
      token: empToken,
      body: { cardInputMode: 'input' }
    });
    assert.equal(empPosAllowed.status, 200);
    assert.equal(empPosAllowed.data.cardInputMode, 'input');

    const products = await req('/api/products', { token: ownerToken });
    assert.equal(products.status, 200);
    assert.equal(products.data.length, 22);

    const specials = products.data.filter((p) => p.price === 3500).map((p) => p.name).sort();
    assert.deepEqual(specials, ['Atún', 'Calamar', 'Árabe']);
    assert.equal(products.data.filter((p) => p.price === 2800).length, 19);
  } finally {
    await close();
  }
});

test('full POS, stock (dozen/waste/adjust), cash session, cancellation, and monthly report flow', async () => {
  const { baseUrl, req, close } = await startTestServer();
  try {
    const { data: { token } } = await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } });
    const { data: products } = await req('/api/products', { token });
    const criolla = products.find((p) => p.code === 'CR');
    const arabe = products.find((p) => p.code === 'AR');
    assert.equal(criolla.stock, 24);
    assert.equal(arabe.stock, 12);

    // Open cash session with $10.000
    const opened = await req('/api/cash/open', { method: 'POST', token, body: { openingCash: 10000 } });
    assert.equal(opened.status, 201);

    // Stock in by dozen: 5 doc = 60 u. on Carne Criolla (24 -> 84)
    const stockIn = await req('/api/stock/in', {
      method: 'POST',
      token,
      body: { productId: criolla.id, qty: 5, unitMode: 'dozen', reason: 'Producción mañana' }
    });
    assert.equal(stockIn.status, 201);
    assert.equal(stockIn.data.results[0].added, 60);
    assert.equal(stockIn.data.results[0].stockAfter, 84);

    // Register waste: 2 u. Carne Criolla (84 -> 82)
    const waste = await req('/api/stock/waste', {
      method: 'POST',
      token,
      body: { productId: criolla.id, qty: 2, reason: 'Quemada' }
    });
    assert.equal(waste.status, 201);
    assert.equal(waste.data.result.stockAfter, 82);

    // Sale #1: 4x Criolla ($11.200) + 2x Árabe ($7.000) = $18.200 cash paid $20.000 (change $1.800)
    const sale1 = await req('/api/orders', {
      method: 'POST',
      token,
      body: {
        items: [
          { productId: criolla.id, qty: 4 },
          { productId: arabe.id, qty: 2 }
        ],
        cooking: 'Horneadas',
        note: 'Separar picantes',
        paymentMethod: 'Efectivo',
        cashPaid: 20000,
        skipPrint: true
      }
    });
    assert.equal(sale1.status, 201);
    assert.equal(sale1.data.order.total, 18200);
    assert.equal(sale1.data.order.change_amount, 1800);
    assert.equal(sale1.data.order.status, 'in_oven');

    // Sale #2: 3x Criolla ($8.400) via Transferencia / QR (will be cancelled)
    const sale2 = await req('/api/orders', {
      method: 'POST',
      token,
      body: {
        items: [{ productId: criolla.id, qty: 3 }],
        paymentMethod: 'Transferencia / QR',
        skipPrint: true
      }
    });
    assert.equal(sale2.status, 201);

    // Cancel sale #2 -> returns 3x Criolla to stock
    const cancelled = await req(`/api/orders/${sale2.data.order.id}/cancel`, {
      method: 'POST',
      token,
      body: { reason: 'Cliente canceló' }
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.order.status, 'cancelled');

    // Expense: $2.000 insumos
    const exp = await req('/api/cash/expenses', {
      method: 'POST',
      token,
      body: { amount: 2000, category: 'insumos', description: 'Servilletas' }
    });
    assert.equal(exp.status, 201);
    // Expected cash = 10000 + 18200 - 2000 = 26200
    assert.equal(exp.data.session.expectedCash, 26200);

    // Close cash session with $26.000 -> difference = -$200
    const closed = await req('/api/cash/close', {
      method: 'POST',
      token,
      body: { countedCash: 26000 }
    });
    assert.equal(closed.status, 200);
    assert.equal(closed.data.session.difference, -200);

    // Physical adjust on Criolla: currently 82 - 4 - 3 + 3 = 78, set to 77 (-1)
    const adj = await req('/api/stock/adjust', {
      method: 'POST',
      token,
      body: { productId: criolla.id, countedStock: 77 }
    });
    assert.equal(adj.status, 201);
    assert.equal(adj.data.result.delta, -1);

    // Report check: opening(0) + entries(24+60=84) - sales(4+3=7) - waste(2) + adj(-1) + returns(3) = 77
    const today = localDateString();
    const report = await req(`/api/reports/overview?from=${today}&to=${today}`, { token });
    assert.equal(report.status, 200);
    const crBal = report.data.stockBalance.find((r) => r.code === 'CR');
    assert.equal(crBal.entries, 84);
    assert.equal(crBal.sales, 7);
    assert.equal(crBal.waste, 2);
    assert.equal(crBal.adjustments, -1);
    assert.equal(crBal.returns, 3);
    assert.equal(crBal.closing, 77);
    assert.equal(crBal.currentStock, 77);

    // CSV export includes UTF-8 BOM (verified on raw bytes, since fetch().text() strips BOM) and semicolons
    const csvRes = await fetch(`${baseUrl}/api/reports/export/stock.csv?from=${today}&to=${today}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(csvRes.status, 200);
    const rawCsv = Buffer.from(await csvRes.arrayBuffer());
    assert.deepEqual([...rawCsv.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.ok(rawCsv.subarray(3).toString('utf8').startsWith('Codigo;Variedad;'));

    // POS visibility validation rejects hiding both keyboard and cards
    const badPos = await req('/api/settings/pos', {
      method: 'PUT',
      token,
      body: { showKeyboardBlock: false, showCardsBlock: false }
    });
    assert.equal(badPos.status, 400);

    // Valid POS toggle saves cleanly
    const okPos = await req('/api/settings/pos', {
      method: 'PUT',
      token,
      body: {
        showKeyboardBlock: true,
        showCardsBlock: false,
        showCodeGuideBlock: false,
        confirmHighQtyThreshold: 18,
        cardDensity: 'comfortable',
        showOvenStrip: false,
        showOvenInEmptyCart: false
      }
    });
    assert.equal(okPos.status, 200);
    assert.equal(okPos.data.showCardsBlock, false);
    assert.equal(okPos.data.confirmHighQtyThreshold, 18);
    assert.equal(okPos.data.cardDensity, 'comfortable');
    assert.equal(okPos.data.showOvenStrip, false);
    assert.equal(okPos.data.showOvenInEmptyCart, false);

    // Shop name, multiline headerText, and multiline footerMessage persist & expose public name
    const savedShop = await req('/api/settings/shop', {
      method: 'PUT',
      token,
      body: {
        name: 'Don Pedro Empanadas',
        headerText: 'Artesanales al horno\nDelivery propio',
        footerMessage: 'Gracias por elegirnos\nSeguinos en @donpedro'
      }
    });
    assert.equal(savedShop.status, 200);
    assert.equal(savedShop.data.name, 'Don Pedro Empanadas');
    assert.equal(savedShop.data.headerText, 'Artesanales al horno\nDelivery propio');
    assert.equal(savedShop.data.footerMessage, 'Gracias por elegirnos\nSeguinos en @donpedro');

    const pubShop = await req('/api/shop/public');
    assert.equal(pubShop.status, 200);
    assert.equal(pubShop.data.name, 'Don Pedro Empanadas');
  } finally {
    await close();
  }
});

test('ESC/POS generator builds valid 80mm buffers with init, double-size, accents, and auto-cut', () => {
  const order = {
    order_number: 106,
    created_at: '2026-12-30 20:42:00',
    cooking: 'Horneadas',
    customer_name: 'Martín',
    note: 'Separar picantes',
    payment_method: 'Efectivo',
    cash_paid: 30000,
    change_amount: 3400,
    subtotal: 26600,
    discount: 0,
    total: 26600,
    items: [
      { qty: 4, product_name: 'Carne Criolla', subtotal: 11200 },
      { qty: 2, product_name: 'Árabe', subtotal: 7000 }
    ]
  };

  const kitchen = buildKitchenTicket(
    order,
    { autoCut: true, kitchenOptions: { showShopName: true } },
    { name: 'Don Pedro Empanadas' }
  );
  const customer = buildCustomerTicket(
    order,
    {
      name: 'Don Pedro Empanadas',
      headerText: 'Artesanales al horno\nAbierto todos los dias',
      footerMessage: 'Gracias por venir\nVuelva pronto'
    },
    { autoCut: true, customerOptions: { showHeader: true, showFooter: true } }
  );
  const testBuf = buildTestTicket({ name: 'StockSys' }, { mode: 'lan', autoCut: true });

  for (const buf of [kitchen, customer, testBuf]) {
    // Starts with ESC @ (0x1B 0x40)
    assert.equal(buf[0], 0x1b);
    assert.equal(buf[1], 0x40);
    // Contains partial cut GS V 66 0 (0x1D 0x56 0x42 0x00)
    assert.ok(buf.includes(Buffer.from([0x1d, 0x56, 0x42, 0x00])));
  }

  // Kitchen uses double-size command GS ! 0x11 and optional shop name
  assert.ok(kitchen.includes(Buffer.from([0x1d, 0x21, 0x11])));
  assert.ok(kitchen.includes(Buffer.from('DON PEDRO EMPANADAS')));
  // Kitchen contains note text
  assert.ok(kitchen.includes(Buffer.from('SEPARAR PICANTES')));
  // Customer contains shop name, header lines, footer lines, TOTAL, date/time, unit price, and non-fiscal/invoice notices
  assert.ok(customer.includes(Buffer.from('DON PEDRO EMPANADAS')));
  assert.ok(customer.includes(Buffer.from('Artesanales al horno')));
  assert.ok(customer.includes(Buffer.from('Abierto todos los dias')));
  assert.ok(customer.includes(Buffer.from('Gracias por venir')));
  assert.ok(customer.includes(Buffer.from('Vuelva pronto')));
  assert.ok(customer.includes(Buffer.from('COMPROBANTE NO FISCAL')));
  // In CP858, 'Á' encodes to 0xB5
  assert.ok(customer.includes(Buffer.from([0x4e, 0x4f, 0x20, 0x56, 0xb5, 0x4c, 0x49, 0x44, 0x4f, 0x20, 0x43, 0x4f, 0x4d, 0x4f, 0x20, 0x46, 0x41, 0x43, 0x54, 0x55, 0x52, 0x41])));
  assert.ok(customer.includes(Buffer.from('30/12/2026 20:42')));
  assert.ok(customer.includes(Buffer.from('$2.800')));
  assert.ok(customer.includes(Buffer.from('TOTAL')));
  assert.ok(kitchen.includes(Buffer.from('30/12/2026 20:42')));
});

test('system info endpoint and rotating backup snapshot work cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocksys-bak-test-'));
  let installCalls = 0;
  const { db, req, close } = await startTestServer({
    installUpdateNow: () => {
      installCalls += 1;
      return { installing: true };
    }
  });
  try {
    const { data: { token } } = await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } });
    const { data: { token: empToken } } = await req('/api/auth/login', { method: 'POST', body: { pin: '0000' } });

    const info = await req('/api/system/info', { token });
    assert.equal(info.status, 200);
    assert.equal(info.data.version, '1.0.0');
    assert.equal(info.data.updater.status, 'web');

    // Employee blocked from triggering install-update; owner allowed
    const empInstall = await req('/api/system/install-update', { method: 'POST', token: empToken });
    assert.equal(empInstall.status, 403);
    assert.equal(installCalls, 0);

    const ownerInstall = await req('/api/system/install-update', { method: 'POST', token });
    assert.equal(ownerInstall.status, 200);
    assert.equal(ownerInstall.data.installing, true);
    assert.equal(installCalls, 1);

    // Create 4 snapshots with maxKeep = 2 and verify rotation keeps only 2
    for (let i = 0; i < 4; i++) {
      const snap = createBackupSnapshot(db, tmpDir, 'pre-update', 2);
      assert.ok(snap.bytes > 4096);
      await new Promise((r) => setTimeout(r, 10));
    }
    const remaining = fs.readdirSync(tmpDir).filter((f) => f.startsWith('stocksys-pre-update-') && f.endsWith('.db'));
    assert.equal(remaining.length, 2);
  } finally {
    await close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('printer calibration ticket, cut modes, 42/48 cols, codePages, and electron_silent fallback', async () => {
  // Calibration ticket includes all 3 CodePage switches + 48-char ruler
  const cal = buildCalibrationTicket({ cutMode: 'gs_v_66' });
  assert.ok(cal.includes(Buffer.from([0x1b, 0x74, 19]))); // cp858
  assert.ok(cal.includes(Buffer.from([0x1b, 0x74, 2])));  // cp850
  assert.ok(cal.includes(Buffer.from([0x1b, 0x74, 16]))); // wpc1252
  assert.ok(cal.includes(Buffer.from('123456789012345678901234567890123456789012345678')));

  // Cut modes
  assert.ok(buildCutTestTicket('gs_v_66').includes(Buffer.from([0x1d, 0x56, 66, 0])));
  assert.ok(buildCutTestTicket('gs_v_1').includes(Buffer.from([0x1d, 0x56, 1])));
  assert.ok(buildCutTestTicket('esc_i').includes(Buffer.from([0x1b, 0x69])));
  assert.ok(!buildCutTestTicket('none').includes(Buffer.from([0x1d, 0x56])));

  // 42-col divider check & ASCII mode strips accents
  const ascii42 = buildTestTicket({ name: 'Empanadas' }, { columns: 42, codePage: 'ascii', cutMode: 'esc_i' });
  assert.ok(ascii42.includes(Buffer.from('='.repeat(42))));
  assert.ok(!ascii42.includes(Buffer.from('='.repeat(48))));
  assert.ok(!ascii42.includes(Buffer.from([0x1b, 0x74]))); // ascii omits ESC t

  // HTML 80mm escapes special chars, keeps Spanish accents, date/time, non-invoice notice, unit price & Mixto breakdown
  const html = buildPrintableHtml({
    order_number: 55,
    created_at: '2026-12-30 21:00:00',
    cooking: 'Horneadas',
    customer_name: 'José <VIP>',
    note: 'Sin picante',
    payment_method: 'Mixto',
    payment_breakdown: { Efectivo: 3500, 'Transferencia / QR': 3500 },
    total: 7000,
    items: [{ qty: 2, product_name: 'Árabe', unit_price: 3500, subtotal: 7000 }]
  }, { name: 'La Paisanita', headerText: 'Header', footerMessage: 'Footer' }, {}, 'customer');
  assert.ok(html.includes('Árabe'));
  assert.ok(html.includes('José &lt;VIP&gt;'));
  assert.ok(html.includes('NO VÁLIDO COMO FACTURA'));
  assert.ok(html.includes('30/12/2026 21:00'));
  assert.ok(html.includes('($3.500)'));
  assert.ok(html.includes('Transferencia / QR'));
  assert.ok(html.includes('80mm auto'));

  // API persistence + mocked electron_silent print
  let silentCalls = 0;
  const { req, close } = await startTestServer({
    printHtmlSilent: async (docHtml, deviceName) => {
      silentCalls += 1;
      assert.ok(docHtml.includes('<!DOCTYPE html>'));
      return { sent: true, mode: 'electron_silent', target: deviceName || 'Predeterminada' };
    }
  });
  try {
    const { data: { token } } = await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } });

    const saved = await req('/api/printer/config', {
      method: 'PUT',
      token,
      body: { mode: 'electron_silent', columns: 42, codePage: 'wpc1252', cutMode: 'esc_i', usbPrinterName: 'POS80' }
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.mode, 'electron_silent');
    assert.equal(saved.data.columns, 42);
    assert.equal(saved.data.codePage, 'wpc1252');
    assert.equal(saved.data.cutMode, 'esc_i');
    assert.equal(saved.data.hasSilentPrint, true);

    const calRes = await req('/api/printer/calibrate', {
      method: 'POST',
      token,
      body: { mode: 'electron_silent', usbPrinterName: 'POS80' }
    });
    assert.equal(calRes.status, 200);
    assert.equal(calRes.data.result.sent, true);
    assert.equal(calRes.data.result.mode, 'electron_silent');
    assert.equal(silentCalls, 1);

    const prevCal = await req('/api/printer/calibrate', {
      method: 'POST',
      token,
      body: { mode: 'preview' }
    });
    assert.equal(prevCal.status, 200);
    assert.equal(prevCal.data.result.sent, false);
  } finally {
    await close();
  }
});

test('SQLite migration v1 -> v4 preserves existing data, creates backups, and sets user_version = 4', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocksys-mig-test-'));
  const dbFile = path.join(tmpDir, 'legacy.db');
  try {
    // Build a minimal v1 database with existing product & movement
    const raw = new DatabaseSync(dbFile);
    raw.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, role TEXT NOT NULL, pin_hash TEXT NOT NULL, can_manage_stock INTEGER NOT NULL DEFAULT 1, can_cancel_orders INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, color_hex TEXT NOT NULL DEFAULT '#DC2626', bg_hex TEXT NOT NULL DEFAULT '#FEF2F2', border_hex TEXT NOT NULL DEFAULT '#FECACA', sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER NOT NULL, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price INTEGER NOT NULL, stock INTEGER NOT NULL DEFAULT 0, low_stock_threshold INTEGER NOT NULL DEFAULT 5, track_stock INTEGER NOT NULL DEFAULT 1, is_best_seller INTEGER NOT NULL DEFAULT 0, aliases_json TEXT NOT NULL DEFAULT '[]', sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE stock_movements (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, user_id INTEGER, order_id INTEGER, type TEXT NOT NULL CHECK (type IN ('in','sale','waste','adjustment','cancel_return')), qty_delta INTEGER NOT NULL, unit_mode TEXT NOT NULL DEFAULT 'unit' CHECK (unit_mode IN ('unit','dozen')), raw_qty INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', stock_after INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, order_number INTEGER NOT NULL UNIQUE, session_id INTEGER, user_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'in_oven', cooking TEXT NOT NULL DEFAULT 'Horneadas', customer_name TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', subtotal INTEGER NOT NULL DEFAULT 0, discount INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0, payment_method TEXT NOT NULL DEFAULT 'Efectivo', payment_breakdown_json TEXT NOT NULL DEFAULT '{}', cash_paid INTEGER NOT NULL DEFAULT 0, change_amount INTEGER NOT NULL DEFAULT 0, cancel_reason TEXT NOT NULL DEFAULT '', cancelled_by INTEGER, cancelled_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), delivered_at TEXT);
      CREATE TABLE order_items (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, product_id INTEGER NOT NULL, product_name TEXT NOT NULL, product_code TEXT NOT NULL, unit_price INTEGER NOT NULL, qty INTEGER NOT NULL, subtotal INTEGER NOT NULL);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO settings (key, value_json) VALUES ('pos', '{"allowNegativeStock":false,"showKeyboardBlock":true}');
      INSERT INTO categories (name, slug) VALUES ('Carnes', 'carnes'), ('Bebidas', 'bebidas');
      INSERT INTO products (category_id, code, name, price, stock) VALUES (1, 'CR', 'Carne Criolla', 2800, 30), (2, 'CO', 'Coca 500', 2000, 10);
      INSERT INTO stock_movements (product_id, type, qty_delta, unit_mode, raw_qty, reason, stock_after) VALUES (1, 'in', 30, 'unit', 30, 'Inicial', 30);
      PRAGMA user_version = 1;
    `);
    raw.close();

    // Open with openDatabase -> triggers v1 -> v2 -> v3 -> v4 migration + backups
    const migrated = openDatabase(dbFile);
    assert.equal(getSchemaVersion(migrated), 4);
    assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(), []);
    const expectedTables = ['scheduled_orders', 'day_events', 'customers', 'stock_receipts', 'combos', 'combo_items', 'fiscal_invoices'];
    const existingTables = new Set(migrated.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name));
    for (const t of expectedTables) {
      assert.equal(existingTables.has(t), true, `Missing migrated table: ${t}`);
    }
    const prods = migrated.prepare('SELECT code, stock, is_consignment, uses_freezer, unit_type FROM products ORDER BY id').all();
    assert.equal(prods.length, 2);
    assert.equal(prods[0].stock, 30);
    assert.equal(prods[0].is_consignment, 1);
    assert.equal(prods[0].unit_type, 'unit');
    assert.equal(prods[1].is_consignment, 0);
    assert.equal(prods[1].uses_freezer, 0);

    // Check REAL column affinity on products.stock & order_items.qty
    const stockCol = migrated.prepare('PRAGMA table_info(products)').all().find((c) => c.name === 'stock');
    assert.equal(stockCol.type, 'REAL');
    const qtyCol = migrated.prepare('PRAGMA table_info(order_items)').all().find((c) => c.name === 'qty');
    assert.equal(qtyCol.type, 'REAL');

    // Existing pos setting updated to allowNegativeStock: true and 4 optional modules false
    const posCfg = JSON.parse(migrated.prepare("SELECT value_json FROM settings WHERE key = 'pos'").get().value_json);
    assert.equal(posCfg.allowNegativeStock, true);
    assert.equal(posCfg.enableMultiAccounts, false);
    assert.equal(posCfg.enableBarcodeScanner, false);
    assert.equal(posCfg.enableSalesChannels, false);
    assert.equal(posCfg.enableDecimalQty, false);

    const movs = migrated.prepare('SELECT qty_delta, units_per_box_used, remito_number FROM stock_movements').all();
    assert.equal(movs.length, 1);
    assert.equal(movs[0].qty_delta, 30);
    assert.equal(movs[0].units_per_box_used, 1);
    assert.equal(movs[0].remito_number, '');

    // Pre-migration backups exist
    const backupsV2 = fs.readdirSync(path.join(tmpDir, 'backups')).filter((f) => f.includes('pre-migrate-v2'));
    assert.equal(backupsV2.length, 1);
    const backupsV4 = fs.readdirSync(path.join(tmpDir, 'backups')).filter((f) => f.includes('pre-migrate-v4'));
    assert.equal(backupsV4.length, 1);
    migrated.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('boxes intake, audit, remito parser, AI prompt, reorder, negative stock, consignment/freezer reports, blind close, and catalog clone', async () => {
  const { baseUrl, req, close } = await startTestServer();
  try {
    const ownerLogin = await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } });
    const ownerToken = ownerLogin.data.token;
    const empLogin = await req('/api/auth/login', { method: 'POST', body: { pin: '0000' } });
    const empToken = empLogin.data.token;

    const { data: products } = await req('/api/products', { token: ownerToken });
    const criolla = products.find((p) => p.code === 'CR');
    const humita = products.find((p) => p.code === 'HU');

    // Box templates seeded
    const tpls = await req('/api/box-templates', { token: ownerToken });
    assert.equal(tpls.status, 200);
    assert.ok(tpls.data.length >= 1);

    // Box intake with custom unitsPerBox override (2 boxes x 50 u. = 100 u.)
    const boxIn = await req('/api/stock/in', {
      method: 'POST',
      token: ownerToken,
      body: { productId: criolla.id, qty: 2, unitMode: 'box', unitsPerBox: 50, reason: 'Remito #10' }
    });
    assert.equal(boxIn.status, 201);
    assert.equal(boxIn.data.results[0].added, 100);
    assert.equal(boxIn.data.results[0].unitsPerBoxUsed, 50);
    assert.equal(boxIn.data.results[0].stockAfter, 124);

    // Parse remito draft: JSON, CSV, and free text
    const jsonDraft = await req('/api/stock/parse-remito', {
      method: 'POST',
      token: ownerToken,
      body: { text: '```json\n{"items":[{"code":"CR","qty":2,"unitMode":"box"},{"code":"HU","qty":3,"unitMode":"dozen"}]}\n```' }
    });
    assert.equal(jsonDraft.status, 200);
    assert.equal(jsonDraft.data.format, 'json');
    assert.equal(jsonDraft.data.lines.length, 2);
    assert.equal(jsonDraft.data.lines[0].totalUnits, 96);
    assert.equal(jsonDraft.data.lines[1].totalUnits, 36);

    const textDraft = await req('/api/stock/parse-remito', {
      method: 'POST',
      token: ownerToken,
      body: { text: '2c cri\n3d humita' }
    });
    assert.equal(textDraft.status, 200);
    assert.equal(textDraft.data.lines.length, 2);
    assert.equal(textDraft.data.lines[0].productCode, 'CR');
    assert.equal(textDraft.data.lines[1].productCode, 'HU');

    // AI Prompt
    const promptRes = await req('/api/stock/ai-prompt?mode=intake', { token: ownerToken });
    assert.equal(promptRes.status, 200);
    assert.ok(promptRes.data.prompt.includes('CR | Carne Criolla'));

    // Set franchiseCost = 1500 & targetStock = 200 on Criolla via bulk cost + product patch
    const bulkCost = await req('/api/products/bulk-price', {
      method: 'POST',
      token: ownerToken,
      body: { targetField: 'franchise_cost', mode: 'fixed', value: 1500 }
    });
    assert.equal(bulkCost.status, 200);
    await req(`/api/products/${criolla.id}`, { method: 'PATCH', token: ownerToken, body: { targetStock: 200 } });

    // Create order #1 (2x Criolla @ cost 1500)
    const o1 = await req('/api/orders', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: criolla.id, qty: 2 }], paymentMethod: 'Efectivo', skipPrint: true }
    });
    assert.equal(o1.status, 201);
    assert.equal(o1.data.order.items[0].unit_cost, 1500);

    // Raise franchiseCost to 2000 AFTER sale #1 -> order #1 historical unit_cost MUST stay 1500!
    await req(`/api/products/${criolla.id}`, { method: 'PATCH', token: ownerToken, body: { franchiseCost: 2000 } });

    // Create a drink (not consignment, not freezer) and sell 1
    const cats = await req('/api/categories', { token: ownerToken });
    const drinkCat = cats.data.find((c) => c.slug === 'bebidas');
    const drink = await req('/api/products', {
      method: 'POST',
      token: ownerToken,
      body: { categoryId: drinkCat.id, code: 'AG', name: 'Agua 500', price: 1500, trackStock: false }
    });
    assert.equal(drink.status, 201);
    assert.equal(drink.data.isConsignment, false);
    assert.equal(drink.data.usesFreezer, false);

    // Bulk freezer audit on Humita: 1 box (48) + 5 loose = 53
    const auditRes = await req('/api/stock/audit', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: humita.id, boxes: 1, loose: 5 }] }
    });
    assert.equal(auditRes.status, 201);
    assert.equal(auditRes.data.results[0].stockAfter, 53);

    // Reorder suggestion includes Criolla (stock 122 < target 200 -> 78 shortage -> 2 boxes)
    const reorder = await req('/api/stock/reorder-suggestion', { token: ownerToken });
    assert.equal(reorder.status, 200);
    const crReo = reorder.data.items.find((i) => i.code === 'CR');
    assert.equal(crReo.suggestedBoxes, 2);
    assert.ok(reorder.data.whatsappText.includes('Carne Criolla'));

    // Reports: Consignación uses historical cost (2 * 1500 = 3000, NOT 4000!) & excludes Agua
    const today = localDateString();
    const rep = await req(`/api/reports/overview?from=${today}&to=${today}`, { token: ownerToken });
    assert.equal(rep.status, 200);
    const crCons = rep.data.consignment.items.find((i) => i.code === 'CR');
    assert.equal(crCons.netSoldUnits, 2);
    assert.equal(crCons.franchiseDue, 3000);
    assert.equal(crCons.localProfit, 2600);
    assert.equal(rep.data.consignment.items.some((i) => i.code === 'AG'), false);
    assert.equal(rep.data.freezerRotation.items.some((i) => i.code === 'AG'), false);

    // Consignación CSV export BOM check
    const csvRes = await fetch(`${baseUrl}/api/reports/export/consignment.csv?from=${today}&to=${today}`, {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(csvRes.status, 200);
    const rawCsv = Buffer.from(await csvRes.arrayBuffer());
    assert.deepEqual([...rawCsv.subarray(0, 3)], [0xef, 0xbb, 0xbf]);

    // allowNegativeStock: allowed by default (ON), blocked when turned OFF
    await req('/api/settings/pos', { method: 'PUT', token: ownerToken, body: { allowNegativeStock: false } });
    await req(`/api/products/${criolla.id}`, { method: 'PATCH', token: ownerToken, body: { stock: 0 } });
    await req('/api/stock/adjust', { method: 'POST', token: ownerToken, body: { productId: criolla.id, countedStock: 0 } });
    const blockedSale = await req('/api/orders', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: criolla.id, qty: 2 }], paymentMethod: 'Efectivo', skipPrint: true }
    });
    assert.equal(blockedSale.status, 409);

    await req('/api/settings/pos', { method: 'PUT', token: ownerToken, body: { allowNegativeStock: true, blindCashClose: true } });
    const negSale = await req('/api/orders', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: criolla.id, qty: 2 }], paymentMethod: 'Efectivo', skipPrint: true }
    });
    assert.equal(negSale.status, 201);
    const stockSum = await req('/api/stock/summary', { token: ownerToken });
    assert.equal(stockSum.data.negativeCount, 1);

    // Blind Cash Close: employee cannot see expectedCash / salesByMethod / difference
    await req('/api/cash/open', { method: 'POST', token: empToken, body: { openingCash: 5000 } });
    const empCur = await req('/api/cash/current', { token: empToken });
    assert.equal(empCur.data.session.blindMode, true);
    assert.equal(empCur.data.session.expectedCash, null);
    assert.equal(empCur.data.session.salesByMethod, null);

    const empClose = await req('/api/cash/close', { method: 'POST', token: empToken, body: { countedCash: 4500 } });
    assert.equal(empClose.data.session.blindMode, true);
    assert.equal(empClose.data.session.difference, null);

    const ownerHist = await req('/api/cash/history', { token: ownerToken });
    assert.equal(ownerHist.data[0].blindMode, false);
    assert.equal(ownerHist.data[0].expectedCash, 5000);
    assert.equal(ownerHist.data[0].difference, -500);

    // 80mm cash close ticket buffer
    const closeBuf = buildCashCloseTicket(ownerHist.data[0], { name: 'La Paisanita' }, { autoCut: true });
    assert.equal(closeBuf[0], 0x1b);
    assert.equal(closeBuf[1], 0x40);
    assert.ok(closeBuf.includes(Buffer.from('CIERRE DE CAJA')));

    // Catalog export & import preserves existing stock
    const exported = await req('/api/catalog/export', { token: ownerToken });
    assert.equal(exported.status, 200);
    assert.equal(exported.data.format, 'stocksys-catalog-v3');
    const imported = await req('/api/catalog/import', {
      method: 'POST',
      token: ownerToken,
      body: exported.data
    });
    assert.equal(imported.status, 200);
    assert.ok(imported.data.productsUpdated >= 22);
    const afterImp = await req('/api/products', { token: ownerToken });
    assert.equal(afterImp.data.find((p) => p.code === 'CR').stock, -2);
  } finally {
    await close();
  }
});

test('printer async error returns JSON instead of hanging, product delete respects sales, and system reset works cleanly', async () => {
  const { db, req, close } = await startTestServer();
  try {
    const { data: { token } } = await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } });

    // Invalid LAN IP returns HTTP 500 JSON cleanly instead of hanging
    const badLan = await req('/api/printer/test', {
      method: 'POST',
      token,
      body: { mode: 'lan', lanIp: '127.0.0.1', lanPort: 1 }
    });
    assert.equal(badLan.status, 500);
    assert.ok(badLan.data.error);

    // Product without sales can be deleted
    const { data: products } = await req('/api/products', { token });
    const criolla = products.find((p) => p.code === 'CR');
    const cats = await req('/api/categories', { token });
    const tempProd = await req('/api/products', {
      method: 'POST',
      token,
      body: { categoryId: cats.data[0].id, code: 'TMP', name: 'Temporal Test', price: 1000, stock: 5 }
    });
    assert.equal(tempProd.status, 201);
    const delOk = await req(`/api/products/${tempProd.data.id}`, { method: 'DELETE', token });
    assert.equal(delOk.status, 200);

    // Sell Criolla -> delete must return 409
    const sale = await req('/api/orders', {
      method: 'POST',
      token,
      body: { items: [{ productId: criolla.id, qty: 1 }], paymentMethod: 'Efectivo', skipPrint: true }
    });
    assert.equal(sale.status, 201);
    const delBlocked = await req(`/api/products/${criolla.id}`, { method: 'DELETE', token });
    assert.equal(delBlocked.status, 409);

    // Reset with wrong PIN -> 401
    const badReset = await req('/api/system/reset', { method: 'POST', token, body: { mode: 'day0', pin: '9999' } });
    assert.equal(badReset.status, 401);

    // Day-0 reset clears orders/movements and zeroes stock while preserving 22 products
    const day0 = await req('/api/system/reset', { method: 'POST', token, body: { mode: 'day0', pin: '1234' } });
    assert.equal(day0.status, 200);
    assert.equal(day0.data.mode, 'day0');
    const afterDay0Prods = await req('/api/products', { token });
    assert.equal(afterDay0Prods.data.length, 22);
    assert.ok(afterDay0Prods.data.every((p) => p.stock === 0));
    assert.equal((await req('/api/orders', { token })).data.length, 0);

    // Empty-catalog reset clears products/categories and seedDatabase does NOT re-insert them
    const emptyRes = await req('/api/system/reset', { method: 'POST', token, body: { mode: 'empty_catalog', pin: '1234' } });
    assert.equal(emptyRes.status, 200);
    assert.equal((await req('/api/products?includeInactive=true', { token })).data.length, 0);
    assert.equal((await req('/api/categories?includeInactive=true', { token })).data.length, 0);
    seedDatabase(db);
    assert.equal((await req('/api/products?includeInactive=true', { token })).data.length, 0);
    assert.equal((await req('/api/categories?includeInactive=true', { token })).data.length, 0);
  } finally {
    await close();
  }
});

test('Fase 2: CSV catalog, remito metadata, multi-accounts + QR, sales channels, and decimal Kg', async () => {
  const { req, close, baseUrl } = await startTestServer();
  try {
    const { data: { token } } = await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } });

    // Defaults: allowNegativeStock ON, 4 expansion modules OFF
    const initSettings = await req('/api/settings', { token });
    assert.equal(initSettings.data.pos.allowNegativeStock, true);
    assert.equal(initSettings.data.pos.enableMultiAccounts, false);
    assert.equal(initSettings.data.pos.enableBarcodeScanner, false);
    assert.equal(initSettings.data.pos.enableSalesChannels, false);
    assert.equal(initSettings.data.pos.enableDecimalQty, false);

    // CSV Export + Import
    const csvRes = await fetch(`${baseUrl}/api/catalog/export.csv`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(csvRes.status, 200);
    const csvBody = await csvRes.text();
    assert.ok(csvBody.includes('codigo;nombre;categoria'));
    assert.ok(csvBody.includes('CR;Carne Criolla'));

    const csvImp = await req('/api/catalog/import-csv', {
      method: 'POST',
      token,
      body: { csvText: 'codigo;nombre;categoria;precio;unidad;codigo_barras\nHE;Helado x Kg;Postres;12000;kg;779000111' }
    });
    assert.equal(csvImp.status, 200);
    assert.equal(csvImp.data.created, 1);

    const prods = (await req('/api/products', { token })).data;
    const criolla = prods.find((p) => p.code === 'CR');
    const helado = prods.find((p) => p.code === 'HE');
    assert.equal(helado.unitType, 'kg');
    assert.equal(helado.barcode, '779000111');

    // Remito metadata persisted in stock_movements
    const remitoIn = await req('/api/stock/in', {
      method: 'POST',
      token,
      body: {
        remitoNumber: 'R-0099',
        supplier: 'Franquicia Central',
        remitoDate: '2026-12-30',
        items: [{ productId: helado.id, qty: 2.5, unitMode: 'unit' }]
      }
    });
    assert.equal(remitoIn.status, 201);
    const movs = (await req(`/api/stock/movements?productId=${helado.id}`, { token })).data;
    assert.equal(movs[0].remitoNumber, 'R-0099');
    assert.equal(movs[0].supplier, 'Franquicia Central');
    assert.equal(movs[0].stockAfter, 2.5);

    // Decimal Kg OFF -> rejects 0.5
    const badDec = await req('/api/orders', {
      method: 'POST',
      token,
      body: { items: [{ productId: helado.id, qty: 0.5 }], paymentMethod: 'Efectivo', skipPrint: true }
    });
    assert.equal(badDec.status, 400);

    // Sales channels OFF -> ignores channelId and forces Mostrador 0%
    const channels = (await req('/api/sales-channels', { token })).data;
    const pedidosYa = channels.find((c) => c.name === 'PedidosYa');
    await req(`/api/sales-channels/${pedidosYa.id}`, { method: 'PATCH', token, body: { adjustmentPercent: 15 } });
    const offChOrder = await req('/api/orders', {
      method: 'POST',
      token,
      body: { items: [{ productId: criolla.id, qty: 1 }], channelId: pedidosYa.id, paymentMethod: 'Efectivo', skipPrint: true }
    });
    assert.equal(offChOrder.data.order.channel_name, 'Mostrador');
    assert.equal(offChOrder.data.order.total, criolla.price);

    // Turn ON multiAccounts, salesChannels, decimalQty
    await req('/api/settings/pos', {
      method: 'PUT',
      token,
      body: { enableMultiAccounts: true, enableSalesChannels: true, enableDecimalQty: true }
    });

    // Decimal Kg ON -> allows 0.5 on kg product, rejects 0.5 on unit product
    const kgSale = await req('/api/orders', {
      method: 'POST',
      token,
      body: { items: [{ productId: helado.id, qty: 0.5 }], channelId: pedidosYa.id, paymentMethod: 'Efectivo', skipPrint: true }
    });
    assert.equal(kgSale.status, 201);
    assert.equal(kgSale.data.order.subtotal, 6000);
    assert.equal(kgSale.data.order.channel_name, 'PedidosYa');
    assert.equal(kgSale.data.order.channel_adjustment_amount, 900);
    assert.equal(kgSale.data.order.total, 6900);
    const heladoAfter = (await req('/api/products', { token })).data.find((p) => p.code === 'HE');
    assert.equal(heladoAfter.stock, 2);

    const badUnitDec = await req('/api/orders', {
      method: 'POST',
      token,
      body: { items: [{ productId: criolla.id, qty: 0.5 }], paymentMethod: 'Efectivo', skipPrint: true }
    });
    assert.equal(badUnitDec.status, 400);

    // Multi-accounts: monthly cap + Mixto + ESC/POS QR + HTML SVG QR
    const acc1 = (await req('/api/payment-accounts', {
      method: 'POST',
      token,
      body: { name: 'Cuenta 1', alias: 'local.uno.mp', cbu: '000000310001', monthlyLimit: 5000, staticQr: '000201010211' }
    })).data;
    const acc2 = (await req('/api/payment-accounts', {
      method: 'POST',
      token,
      body: { name: 'Cuenta 2', alias: 'local.dos.mp', cbu: '000000310002', monthlyLimit: 50000 }
    })).data;
    assert.equal(acc1.provider, 'manual_transfer');

    const trOrder = await req('/api/orders', {
      method: 'POST',
      token,
      body: {
        items: [{ productId: criolla.id, qty: 2 }],
        paymentMethod: 'Mixto',
        paymentBreakdown: { Efectivo: 600, 'Transferencia / QR': 5000 },
        paymentAccountId: acc1.id,
        skipPrint: true
      }
    });
    assert.equal(trOrder.status, 201);
    assert.equal(trOrder.data.order.payment_account_alias, 'local.uno.mp');
    assert.equal(trOrder.data.order.payment_account_amount, 5000);

    // Verify monthly accumulation & limitReached
    const accList = (await req('/api/payment-accounts', { token })).data;
    assert.equal(accList.find((a) => a.id === acc1.id).monthTotal, 5000);
    assert.equal(accList.find((a) => a.id === acc1.id).limitReached, true);
    assert.equal(accList.find((a) => a.id === acc2.id).limitReached, false);

    // ESC/POS native QR command (GS ( k = 0x1d 0x28 0x6b) & HTML SVG
    const escBuf = buildCustomerTicket(trOrder.data.order, { name: 'Local Test' }, {});
    assert.ok(escBuf.includes(Buffer.from([0x1d, 0x28, 0x6b])));
    assert.ok(escBuf.includes(Buffer.from('local.uno.mp')));
    const htmlQr = buildPrintableHtml(trOrder.data.order, { name: 'Local Test' }, {}, 'customer');
    assert.ok(htmlQr.includes('<svg'));
    assert.ok(htmlQr.includes('local.uno.mp'));

    // Reports include byChannel
    const rep = (await req('/api/reports/overview', { token })).data;
    assert.ok(rep.byChannel.some((c) => c.channelName === 'PedidosYa' && c.revenue === 6900));
  } finally {
    await close();
  }
});

test('Fase 2.5 Hardening: delivered_at local, orphan attach, blind orders masking, change payment, closed cash lock, backup on close, and USB fallback', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocksys-harden-'));
  const { db, req, close } = await startTestServer({ backupsDir: tmpDir });
  try {
    const ownerToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } })).data.token;
    const empToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '0000' } })).data.token;
    const prods = (await req('/api/products', { token: ownerToken })).data;
    const criolla = prods.find((p) => p.code === 'CR');
    const stockBefore = criolla.stock;

    // 1. showOvenPanel: false -> delivered_at uses localTimestamp() matching created_at
    await req('/api/settings/pos', {
      method: 'PUT',
      token: ownerToken,
      body: { showOvenPanel: false, showCookingToggle: false, blindCashClose: true, enableMultiAccounts: true }
    });
    const orphanOrderRes = await req('/api/orders', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: criolla.id, qty: 2 }], paymentMethod: 'Efectivo', skipPrint: true }
    });
    assert.equal(orphanOrderRes.status, 201);
    const orphanOrder = orphanOrderRes.data.order;
    assert.equal(orphanOrder.status, 'delivered');
    assert.equal(orphanOrder.delivered_at.slice(0, 16), orphanOrder.created_at.slice(0, 16));

    // 2. GET /api/cash/current reports orphan today order (masked for employee)
    const curOwner = (await req('/api/cash/current', { token: ownerToken })).data;
    assert.equal(curOwner.orphanTodayOrdersCount, 1);
    assert.equal(curOwner.orphanTodayTotal, criolla.price * 2);
    const curEmp = (await req('/api/cash/current', { token: empToken })).data;
    assert.equal(curEmp.orphanTodayOrdersCount, 1);
    assert.equal(curEmp.orphanTodayTotal, null);

    // 3. Open cash with attachTodayOrphans: true -> attaches orphan order
    const openRes = (await req('/api/cash/open', {
      method: 'POST',
      token: ownerToken,
      body: { openingCash: 10000, attachTodayOrphans: true }
    })).data;
    assert.equal(openRes.attachedOrphansCount, 1);
    assert.equal(openRes.session.expectedCash, 10000 + criolla.price * 2);

    // 4. blindCashClose masks GET /api/orders & GET /api/orders/:id for Employee, NOT Owner
    const empOrders = (await req(`/api/orders?sessionId=${openRes.session.id}`, { token: empToken })).data;
    assert.equal(empOrders.length, 1);
    assert.equal(empOrders[0].total, null);
    assert.equal(empOrders[0].subtotal, null);
    assert.equal(empOrders[0].payment_method, null);
    assert.equal(empOrders[0].payment_breakdown, null);
    assert.equal(empOrders[0].items[0].subtotal, null);
    assert.equal(empOrders[0].blindMode, true);
    const empSingle = (await req(`/api/orders/${orphanOrder.id}`, { token: empToken })).data;
    assert.equal(empSingle.total, null);

    const ownerOrders = (await req(`/api/orders?sessionId=${openRes.session.id}`, { token: ownerToken })).data;
    assert.equal(ownerOrders[0].total, criolla.price * 2);

    // 5. PATCH /api/orders/:id/payment: Employee without permission gets 403
    const forbiddenPay = await req(`/api/orders/${orphanOrder.id}/payment`, {
      method: 'PATCH',
      token: empToken,
      body: { paymentMethod: 'Transferencia / QR' }
    });
    assert.equal(forbiddenPay.status, 403);

    // Owner changes payment Efectivo -> Transferencia / QR with account; stock MUST NOT change
    const acc = (await req('/api/payment-accounts', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Cuenta A', alias: 'cuenta.a.mp', cbu: '0001' }
    })).data;
    const stockMid = (await req('/api/products', { token: ownerToken })).data.find((p) => p.code === 'CR').stock;
    assert.equal(stockMid, stockBefore - 2);
    const changed = await req(`/api/orders/${orphanOrder.id}/payment`, {
      method: 'PATCH',
      token: ownerToken,
      body: { paymentMethod: 'Transferencia / QR', paymentAccountId: acc.id }
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.data.order.payment_method, 'Transferencia / QR');
    assert.equal(changed.data.order.payment_account_alias, 'cuenta.a.mp');
    assert.equal(changed.data.order.payment_account_amount, criolla.price * 2);
    assert.ok(changed.data.order.note.includes('Efectivo → Transferencia / QR'));
    const stockAfterPay = (await req('/api/products', { token: ownerToken })).data.find((p) => p.code === 'CR').stock;
    assert.equal(stockAfterPay, stockMid);

    // 6. Close cash -> creates cash-close backup & freezes history
    const closed = await req('/api/cash/close', {
      method: 'POST',
      token: ownerToken,
      body: { countedCash: 9500 }
    });
    assert.equal(closed.status, 200);
    assert.equal(closed.data.session.expectedCash, 10000);
    assert.equal(closed.data.session.difference, -500);

    const closeBackups = fs.readdirSync(tmpDir).filter((f) => f.startsWith('stocksys-cash-close-') && f.endsWith('.db'));
    assert.equal(closeBackups.length, 1);

    // 7. Closed session blocks cancel & payment change with 409; history stays frozen
    const blockedCancel = await req(`/api/orders/${orphanOrder.id}/cancel`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'Tarde' }
    });
    assert.equal(blockedCancel.status, 409);

    const blockedPay = await req(`/api/orders/${orphanOrder.id}/payment`, {
      method: 'PATCH',
      token: ownerToken,
      body: { paymentMethod: 'Tarjeta' }
    });
    assert.equal(blockedPay.status, 409);

    const hist = (await req('/api/cash/history', { token: ownerToken })).data;
    assert.equal(hist[0].expectedCash, 10000);
    assert.equal(hist[0].difference, -500);

    // 8. Check direct DB closed-session integrity even if row mutated externally
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(orphanOrder.id);
    const histFrozen = (await req('/api/cash/history', { token: ownerToken })).data;
    assert.equal(histFrozen[0].expectedCash, 10000);
    assert.equal(histFrozen[0].difference, -500);

    // 9. USB RAW failure falls back cleanly to electron_silent with Spanish message
    const fb = await printDocument({
      printerConfig: { mode: 'usb', usbPrinterName: 'NO_EXISTE_POS80', allowSilentFallback: true },
      rawBuffer: Buffer.from([0x1b, 0x40]),
      html: '<html><body>Test</body></html>',
      runtime: {
        printHtmlSilent: async () => ({ sent: true, mode: 'electron_silent', target: 'POS80' })
      }
    });
    assert.equal(fb.sent, true);
    assert.equal(fb.fallbackFrom, 'usb');
    assert.ok(fb.message.includes('Driver silencioso'));
  } finally {
    await close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Combinaciones cruzadas: Promo + Canal + Kg + Mixto + Cuenta -> cambio a Efectivo -> Anulación + rescate PIN', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocksys-cross-'));
  const { db, req, close } = await startTestServer({ backupsDir: tmpDir });
  try {
    const ownerToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } })).data.token;
    await req('/api/settings/pos', {
      method: 'PUT',
      token: ownerToken,
      body: { enableSalesChannels: true, enableMultiAccounts: true, enableDecimalQty: true }
    });

    // Enable promo: 10% off from 2 units
    const promos = (await req('/api/promos', { token: ownerToken })).data;
    if (promos.length > 0) {
      await req(`/api/promos/${promos[0].id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: { minQty: 2, discountType: 'percent', discountValue: 10, active: true }
      });
    } else {
      await req('/api/promos', {
        method: 'POST',
        token: ownerToken,
        body: { name: 'Promo 10%', minQty: 2, discountType: 'percent', discountValue: 10, active: true }
      });
    }

    // Channel PedidosYa +15%
    const channels = (await req('/api/sales-channels', { token: ownerToken })).data;
    const py = channels.find((c) => c.name === 'PedidosYa');
    await req(`/api/sales-channels/${py.id}`, { method: 'PATCH', token: ownerToken, body: { adjustmentPercent: 15 } });

    // Accounts
    const acc1 = (await req('/api/payment-accounts', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Cuenta 1', alias: 'c1.mp', monthlyLimit: 5000 }
    })).data;
    await req('/api/payment-accounts', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Cuenta 2', alias: 'c2.mp', monthlyLimit: 50000 }
    });

    // Product Kg (stock 5, price 10000)
    const cats = (await req('/api/categories', { token: ownerToken })).data;
    const helado = (await req('/api/products', {
      method: 'POST',
      token: ownerToken,
      body: { categoryId: cats[0].id, code: 'HL', name: 'Helado', price: 10000, unitType: 'kg', stock: 5 }
    })).data;
    const criolla = (await req('/api/products', { token: ownerToken })).data.find((p) => p.code === 'CR');
    const crStockInit = criolla.stock;

    // Order: 2x Criolla ($5600) + 0.5kg Helado ($5000) = $10600 - 10% ($1060) = $9540 + 15% ($1431) = $10971
    // Paid Mixto: Efectivo 5971 + Transf 5000 (Cuenta 1)
    const ordRes = await req('/api/orders', {
      method: 'POST',
      token: ownerToken,
      body: {
        items: [{ productId: criolla.id, qty: 2 }, { productId: helado.id, qty: 0.5 }],
        channelId: py.id,
        paymentMethod: 'Mixto',
        paymentBreakdown: { Efectivo: 5971, 'Transferencia / QR': 5000 },
        paymentAccountId: acc1.id,
        skipPrint: true
      }
    });
    assert.equal(ordRes.status, 201);
    const ord = ordRes.data.order;
    assert.equal(ord.subtotal, 10600);
    assert.equal(ord.discount, 1060);
    assert.equal(ord.channel_adjustment_amount, 1431);
    assert.equal(ord.total, 10971);
    assert.equal(ord.payment_account_amount, 5000);

    // Check Account 1 reached monthly cap & stocks decreased cleanly
    let accs = (await req('/api/payment-accounts', { token: ownerToken })).data;
    assert.equal(accs.find((a) => a.id === acc1.id).monthTotal, 5000);
    assert.equal(accs.find((a) => a.id === acc1.id).limitReached, true);
    let pAfter = (await req('/api/products', { token: ownerToken })).data;
    assert.equal(pAfter.find((p) => p.id === helado.id).stock, 4.5);
    assert.equal(pAfter.find((p) => p.id === criolla.id).stock, crStockInit - 2);

    // Change Mixto -> Efectivo: clears account usage, keeps stock unchanged
    const chPay = await req(`/api/orders/${ord.id}/payment`, {
      method: 'PATCH',
      token: ownerToken,
      body: { paymentMethod: 'Efectivo', cashPaid: 11000 }
    });
    assert.equal(chPay.status, 200);
    assert.equal(chPay.data.order.payment_account_id, null);
    assert.equal(chPay.data.order.payment_account_amount, 0);
    assert.equal(chPay.data.order.change_amount, 29);

    accs = (await req('/api/payment-accounts', { token: ownerToken })).data;
    assert.equal(accs.find((a) => a.id === acc1.id).monthTotal, 0);
    assert.equal(accs.find((a) => a.id === acc1.id).limitReached, false);
    pAfter = (await req('/api/products', { token: ownerToken })).data;
    assert.equal(pAfter.find((p) => p.id === helado.id).stock, 4.5);

    // Cancel order -> restores exact REAL stocks without float drift
    const cancelRes = await req(`/api/orders/${ord.id}/cancel`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'Prueba cruzada' }
    });
    assert.equal(cancelRes.status, 200);
    pAfter = (await req('/api/products', { token: ownerToken })).data;
    assert.equal(pAfter.find((p) => p.id === helado.id).stock, 5);
    assert.equal(pAfter.find((p) => p.id === criolla.id).stock, crStockInit);

    // Owner PIN rescue helper: change owner PIN -> write reset-owner-pin.txt -> run rescue -> verify 1234 works & file removed
    const users = (await req('/api/users', { token: ownerToken })).data;
    const owner = users.find((u) => u.role === 'owner');
    await req(`/api/users/${owner.id}`, { method: 'PATCH', token: ownerToken, body: { pin: '9876' } });
    const oldLogin = await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } });
    assert.equal(oldLogin.status, 401);

    const rescueFile = path.join(tmpDir, 'reset-owner-pin.txt');
    fs.writeFileSync(rescueFile, '', 'utf8');
    const rescueRes = applyOwnerPinRescue(db, tmpDir);
    assert.equal(rescueRes.rescued, true);
    assert.equal(fs.existsSync(rescueFile), false);
    const rescuedLogin = await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } });
    assert.equal(rescuedLogin.status, 200);
  } finally {
    await close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.1.0 Evolución: mirror backup, whatsapp summary, encargos, turnero, inteligencia, clientes, proveedores, combos y stubs Pro', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocksys-v110-'));
  const backupsDir = path.join(tmpDir, 'backups');
  const mirrorDir = path.join(tmpDir, 'mirror');
  const { db, req, close } = await startTestServer({ backupsDir });
  try {
    const ownerToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } })).data.token;
    const empToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '0000' } })).data.token;
    const prods = (await req('/api/products', { token: ownerToken })).data;
    const criolla = prods.find((p) => p.code === 'CR');
    const pollo = prods.find((p) => p.code === 'PO');
    const crStockInit = criolla.stock;

    // 1. All new v1.1.0 optional modules default to OFF
    const initCfg = (await req('/api/settings', { token: ownerToken })).data;
    assert.equal(initCfg.pos.enableWhatsappSummary, false);
    assert.equal(initCfg.pos.enableQuickNotes, false);
    assert.equal(initCfg.pos.enableScheduledOrders, false);
    assert.equal(initCfg.pos.enableCustomerDisplay, false);
    assert.equal(initCfg.pos.enableCustomers, false);
    assert.equal(initCfg.pos.enableSupplierLedger, false);
    assert.equal(initCfg.pos.enableCombos, false);
    assert.equal(initCfg.pos.showOnboardingWizard, false);
    assert.equal(initCfg.pos.enableFiscalArca, false);
    assert.equal(initCfg.pos.enableMercadoPagoQr, false);

    // Pro stubs remain disabled even if a client tries to flip them ON
    await req('/api/settings/pos', {
      method: 'PUT',
      token: ownerToken,
      body: { enableFiscalArca: true, enableMercadoPagoQr: true }
    });
    const afterPro = (await req('/api/settings', { token: ownerToken })).data;
    assert.equal(afterPro.pos.enableFiscalArca, false);
    assert.equal(afterPro.pos.enableMercadoPagoQr, false);

    // 2. Mirror backup config + test-mirror + automatic copy on cash-close
    const testMir = await req('/api/system/test-mirror', { method: 'POST', token: ownerToken, body: { mirrorBackupDir: mirrorDir } });
    assert.equal(testMir.status, 200);
    assert.equal(testMir.data.ok, true);
    await req('/api/settings/system', { method: 'PUT', token: ownerToken, body: { mirrorBackupDir: mirrorDir } });

    // 3. Turnero public route: OFF returns enabled: false (no auth required)
    const turneroOff = await req('/api/public/turnero');
    assert.equal(turneroOff.status, 200);
    assert.equal(turneroOff.data.enabled, false);

    // Turn ON v1.1.0 modules
    await req('/api/settings/pos', {
      method: 'PUT',
      token: ownerToken,
      body: {
        enableWhatsappSummary: true,
        enableQuickNotes: true,
        enableScheduledOrders: true,
        enableCustomerDisplay: true,
        enableCustomers: true,
        enableSupplierLedger: true,
        enableCombos: true,
        blindCashClose: true
      }
    });

    // 4. Open cash session + Customers + last-order + stamps_count
    const sess = (await req('/api/cash/open', { method: 'POST', token: ownerToken, body: { openingCash: 5000 } })).data.session;
    const cust = (await req('/api/customers', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Lucía Pérez', phone: '3515551234', address: 'Belgrano 100' }
    })).data;
    const ordRes = await req('/api/orders', {
      method: 'POST',
      token: ownerToken,
      body: {
        items: [{ productId: criolla.id, qty: 3 }],
        customerId: cust.id,
        customerName: cust.name,
        paymentMethod: 'Efectivo',
        skipPrint: true
      }
    });
    assert.equal(ordRes.status, 201);
    const custAfter = (await req('/api/customers', { token: ownerToken })).data.find((c) => c.id === cust.id);
    assert.equal(custAfter.stampsCount, 1);
    const lastOrd = (await req(`/api/customers/${cust.id}/last-order`, { token: ownerToken })).data;
    assert.equal(lastOrd.items[0].productId, criolla.id);
    assert.equal(lastOrd.items[0].qty, 3);

    // 5. Turnero ON returns inOven order without prices or PIN
    const turneroOn = await req('/api/public/turnero');
    assert.equal(turneroOn.status, 200);
    assert.equal(turneroOn.data.enabled, true);
    assert.equal(turneroOn.data.inOven.length, 1);
    assert.equal(turneroOn.data.inOven[0].orderNumber, ordRes.data.order.order_number);
    assert.equal(turneroOn.data.inOven[0].total, undefined);

    // 6. Scheduled order (Encargo) -> send-to-oven creates real order & deducts stock
    const today = localDateString();
    const sch = (await req('/api/scheduled-orders', {
      method: 'POST',
      token: ownerToken,
      body: {
        customerName: 'Pedro',
        pickupDate: today,
        pickupTime: '21:30',
        items: [{ productId: pollo.id, qty: 4 }],
        paymentStatus: 'pending',
        paymentMethod: 'Transferencia / QR'
      }
    })).data;
    assert.equal(sch.status, 'scheduled');
    const poBefore = (await req('/api/products', { token: ownerToken })).data.find((p) => p.id === pollo.id).stock;
    const sent = await req(`/api/scheduled-orders/${sch.id}/send-to-oven`, { method: 'POST', token: ownerToken, body: { paymentMethod: 'Efectivo' } });
    assert.equal(sent.status, 200);
    assert.equal(sent.data.scheduled.status, 'sent_to_oven');
    const poAfter = (await req('/api/products', { token: ownerToken })).data.find((p) => p.id === pollo.id).stock;
    assert.equal(poAfter, poBefore - 4);

    // 7. WhatsApp cash close summary (403 for blind Employee, 200 for Owner) + mirror backup created on close
    await req('/api/cash/close', { method: 'POST', token: ownerToken, body: { countedCash: 5000 + criolla.price * 3 + pollo.price * 4 } });
    const waEmp = await req(`/api/cash/sessions/${sess.id}/whatsapp-summary`, { token: empToken });
    assert.equal(waEmp.status, 403);
    const waOwner = await req(`/api/cash/sessions/${sess.id}/whatsapp-summary`, { token: ownerToken });
    assert.equal(waOwner.status, 200);
    assert.ok(waOwner.data.text.includes('Cierre de Caja'));
    assert.ok(fs.readdirSync(mirrorDir).some((f) => f.includes('cash-close')));

    // 8. Supplier ledger (stock_receipts pending -> paid)
    const recIn = await req('/api/stock/in', {
      method: 'POST',
      token: ownerToken,
      body: {
        remitoNumber: 'R-777',
        supplier: 'Molino Sur',
        receiptTotal: 45000,
        paymentStatus: 'pending',
        items: [{ productId: criolla.id, qty: 1, unitMode: 'box' }]
      }
    });
    assert.equal(recIn.status, 201);
    let ledger = (await req('/api/stock/receipts', { token: ownerToken })).data;
    assert.equal(ledger.totalPendingDebt, 45000);
    assert.equal(ledger.debtBySupplier[0].supplier, 'Molino Sur');
    await req(`/api/stock/receipts/${ledger.receipts[0].id}/pay`, { method: 'PATCH', token: ownerToken, body: { paymentStatus: 'paid' } });
    ledger = (await req('/api/stock/receipts', { token: ownerToken })).data;
    assert.equal(ledger.totalPendingDebt, 0);

    // 9. Combos CRUD
    const combo = (await req('/api/combos', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Combo Duo',
        code: 'DUO',
        price: 10000,
        items: [{ productId: criolla.id, qty: 2 }, { productId: pollo.id, qty: 2 }]
      }
    })).data;
    assert.equal(combo.code, 'DUO');
    assert.ok(combo.discountAmount > 0);
    const comboUpd = await req(`/api/combos/${combo.id}`, { method: 'PATCH', token: ownerToken, body: { price: 9500 } });
    assert.equal(comboUpd.data.price, 9500);
    const comboDel = await req(`/api/combos/${combo.id}`, { method: 'DELETE', token: ownerToken });
    assert.equal(comboDel.status, 200);

    // 10. Day events + Intelligence report
    const ev = await req('/api/day-events', { method: 'POST', token: ownerToken, body: { eventDate: today, tag: 'Lluvia', note: 'Tormenta' } });
    assert.equal(ev.status, 201);
    const intel = (await req(`/api/reports/intelligence?from=${today}&to=${today}`, { token: ownerToken })).data;
    assert.equal(intel.heatmap.length, 7);
    assert.ok(intel.monthlyTrend.current.revenue > 0);
    assert.ok(Array.isArray(intel.freezerRecommendations));
    assert.equal(intel.eventImpact[0].tag, 'Lluvia');
    assert.ok(intel.topCustomers.some((c) => c.name === 'Pedro'));
    assert.ok(intel.topCustomers.some((c) => c.name === 'Lucía Pérez'));
    assert.ok(intel.aiAnalysisPrompt.includes('Lluvia'));
    await req(`/api/day-events/${ev.data.id}`, { method: 'DELETE', token: ownerToken });

    // 11. Fiscal ARCA + Mercado Pago stubs & CAE/QR rendering when fiscal_invoice present
    assert.equal(defaultFiscalProvider.getStatus().ready, false);
    assert.equal((await defaultFiscalProvider.emitInvoice()).ok, false);
    const mp = createMercadoPagoProvider(db);
    assert.equal(mp.getStatus().ready, false);
    assert.equal((await mp.createDynamicQrOrder()).ok, false);

    const qrPayload = buildAfipQrUrl({ cuit: 20123456789, ptoVta: 1, nroCmp: 42, importe: 8400, codAut: 74123456789012 });
    assert.ok(qrPayload.startsWith('https://www.afip.gob.ar/fe/qr/?p='));
    const ordWithFiscal = {
      ...ordRes.data.order,
      fiscal_invoice: {
        invoice_type: 'C',
        point_of_sale: 1,
        invoice_number: 42,
        cae: '74123456789012',
        cae_due_date: '2027-01-10',
        qr_payload: qrPayload
      }
    };
    const escFiscal = buildCustomerTicket(ordWithFiscal, { name: 'Local Fiscal' }, {});
    assert.ok(escFiscal.includes(Buffer.from('FACTURA C')));
    assert.ok(escFiscal.includes(Buffer.from('74123456789012')));
    const htmlFiscal = buildPrintableHtml(ordWithFiscal, { name: 'Local Fiscal' }, {}, 'customer');
    assert.ok(htmlFiscal.includes('FACTURA C'));
    assert.ok(htmlFiscal.includes('74123456789012'));
    assert.ok(htmlFiscal.includes('<svg'));

    // Criolla stock check (initial - 3 sold + 48 box in)
    const crFinal = (await req('/api/products', { token: ownerToken })).data.find((p) => p.id === criolla.id).stock;
    assert.equal(crFinal, crStockInit - 3 + 48);
  } finally {
    await close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pulido & Bug fixes: seguridad PUT /settings/pos, reorder-suggestion sin anulados/viejos, sin undefined% en ticket y reset completo', async () => {
  const { db, req, close } = await startTestServer();
  try {
    const ownerToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } })).data.token;

    // Clean defaults check for uncluttered POS (checked before mutating settings)
    const def = (await req('/api/settings', { token: ownerToken })).data;
    assert.equal(def.pos.showCodeGuideBlock, false);
    assert.equal(def.pos.showOvenInEmptyCart, false);
    assert.equal(def.pos.enableIntelligence, false);

    const users = (await req('/api/users', { token: ownerToken })).data;
    const emp = users.find((u) => u.role === 'employee');

    // Grant canConfigurePos to Employee
    await req(`/api/users/${emp.id}`, { method: 'PATCH', token: ownerToken, body: { canConfigurePos: true } });
    const empToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '0000' } })).data.token;

    // Owner enables blindCashClose & disables enableIntelligence
    await req('/api/settings/pos', {
      method: 'PUT',
      token: ownerToken,
      body: { blindCashClose: true, allowNegativeStock: false, consignmentMode: true, enableIntelligence: false, showOnboardingWizard: false }
    });

    // Employee with canConfigurePos tries to disable blindCashClose / enable negative / flip intelligence / wizard
    const empPatch = await req('/api/settings/pos', {
      method: 'PUT',
      token: empToken,
      body: {
        cardDensity: 'comfortable',
        blindCashClose: false,
        allowNegativeStock: true,
        consignmentMode: false,
        enableIntelligence: true,
        showOnboardingWizard: true
      }
    });
    assert.equal(empPatch.status, 200);
    assert.equal(empPatch.data.cardDensity, 'comfortable'); // visual allowed
    assert.equal(empPatch.data.blindCashClose, true); // protected
    assert.equal(empPatch.data.allowNegativeStock, false); // protected
    assert.equal(empPatch.data.consignmentMode, true); // protected
    assert.equal(empPatch.data.enableIntelligence, false); // protected
    assert.equal(empPatch.data.showOnboardingWizard, false); // protected

    // Reorder suggestion must ignore cancelled orders and orders older than requested days
    const prods = (await req('/api/products', { token: ownerToken })).data;
    const criolla = prods.find((p) => p.code === 'CR');
    await req('/api/settings/pos', { method: 'PUT', token: ownerToken, body: { allowNegativeStock: true } });
    const oCancelled = (await req('/api/orders', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: criolla.id, qty: 10 }], paymentMethod: 'Efectivo', skipPrint: true }
    })).data.order;
    await req(`/api/orders/${oCancelled.id}/cancel`, { method: 'POST', token: ownerToken, body: { reason: 'Test' } });

    const oOld = (await req('/api/orders', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: criolla.id, qty: 8 }], paymentMethod: 'Efectivo', skipPrint: true }
    })).data.order;
    db.prepare("UPDATE orders SET created_at = '2020-01-01 12:00:00' WHERE id = ?").run(oOld.id);

    const oRecent = (await req('/api/orders', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: criolla.id, qty: 5 }], paymentMethod: 'Efectivo', skipPrint: true }
    })).data.order;

    const reo = (await req('/api/stock/reorder-suggestion?days=7&coverDays=7', { token: ownerToken })).data;
    const crReo = reo.items.find((i) => i.code === 'CR');
    assert.equal(crReo.soldRecent, 5);

    // Ticket rendering with undefined channel_adjustment_amount / percent must NEVER output undefined%
    const orderNoChannel = { ...oRecent, channel_adjustment_amount: undefined, channel_adjustment_percent: undefined };
    const esc = buildCustomerTicket(orderNoChannel, { name: 'Test' }, {});
    assert.equal(esc.includes(Buffer.from('undefined')), false);
    const html = buildPrintableHtml(orderNoChannel, { name: 'Test' }, {}, 'customer');
    assert.equal(html.includes('undefined'), false);

    // Full reset clears fiscal_invoices, stock_receipts, scheduled_orders, day_events, combos, combo_items
    db.prepare("INSERT INTO fiscal_invoices (order_id, cae, status) VALUES (?, '123', 'ok')").run(oRecent.id);
    db.prepare("INSERT INTO scheduled_orders (pickup_date, pickup_time, items_json) VALUES ('2026-12-30', '21:00', '[]')").run();
    db.prepare("INSERT INTO stock_receipts (supplier, total_amount) VALUES ('Prov', 1000)").run();
    db.prepare("INSERT INTO day_events (event_date, tag) VALUES ('2026-12-30', 'Lluvia')").run();
    const comboRes = await req('/api/combos', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Combo Reset', code: 'RST', price: 5000, items: [{ productId: criolla.id, qty: 2 }] }
    });
    assert.equal(comboRes.status, 201);

    const day0 = await req('/api/system/reset', { method: 'POST', token: ownerToken, body: { mode: 'day0', pin: '1234' } });
    assert.equal(day0.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM fiscal_invoices').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM scheduled_orders').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM stock_receipts').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM day_events').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM combos').get().c, 1);

    const empty = await req('/api/system/reset', { method: 'POST', token: ownerToken, body: { mode: 'empty_catalog', pin: '1234' } });
    assert.equal(empty.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM combos').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM combo_items').get().c, 0);
  } finally {
    await close();
  }
});

test('Black-box logger: daily file, REF, 5MB rotation, 14-day pruning, strict redaction, client-log limits, and diagnostic report', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocksys-logs-'));
  const logsDir = path.join(tmpDir, 'logs');
  const backupsDir = path.join(tmpDir, 'backups');
  fs.mkdirSync(logsDir, { recursive: true });

  // Place a 20-day-old log file that must be pruned on init
  const oldFile = path.join(logsDir, 'stocksys-2020-01-01.log');
  fs.writeFileSync(oldFile, 'old entry\n', 'utf8');

  const logger = createLogger({ logsDir, maxDays: 14, maxBytes: 450 });
  assert.equal(fs.existsSync(oldFile), false, 'Old log file (>14 days) must be pruned');

  // Verify rotation when exceeding maxBytes
  const first = logger.error('server', 'Error inicial de prueba', { meta: { detail: 'A'.repeat(250) } });
  assert.match(first.ref, /^REF:\d{4}-[0-9A-F]{4}$/);
  logger.error('server', 'Segundo error que dispara rotación', { meta: { detail: 'B'.repeat(250) } });
  const today = localDateString();
  assert.equal(fs.existsSync(path.join(logsDir, `stocksys-${today}.log`)), true);
  assert.equal(fs.existsSync(path.join(logsDir, `stocksys-${today}.1.log`)), true);

  // Verify deep redaction helper
  const redacted = redactSensitive({
    pin: '9988',
    pin_hash: 'salt:secretHash',
    authorization: 'Bearer abcdef123456',
    token: 'tok_live_xyz',
    password: 'pw!',
    nested: { note: 'url=/api/backup?token=SUPERSECRET999 PIN: 4321' }
  });
  assert.equal(redacted.pin, '[REDACTED]');
  assert.equal(redacted.pin_hash, '[REDACTED]');
  assert.equal(redacted.authorization, '[REDACTED]');
  assert.equal(redacted.token, '[REDACTED]');
  assert.equal(redacted.password, '[REDACTED]');
  assert.equal(redacted.nested.note.includes('SUPERSECRET999'), false);
  assert.equal(redacted.nested.note.includes('4321'), false);

  // Spin up server with clean high-limit logger
  const srvLogsDir = path.join(tmpDir, 'srv-logs');
  const srvLogger = createLogger({ logsDir: srvLogsDir });
  const { baseUrl, req, close } = await startTestServer({ logsDir: srvLogsDir, backupsDir, logger: srvLogger, userDataDir: tmpDir });
  try {
    const ownerToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } })).data.token;
    const empToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '0000' } })).data.token;

    // 1. Pre-login client-log works and redacts sensitive fields
    const clPre = await req('/api/system/client-log', {
      method: 'POST',
      body: {
        level: 'ERROR',
        source: 'client',
        message: 'Fallo test con Bearer MY_SECRET_TOKEN_XYZ y pin=7766',
        screen: 'Mostrador',
        meta: { pin: '7766', pin_hash: 'abc:def', authorization: 'Bearer XYZ999' },
        breadcrumbs: [
          { ts: '20:41:01', type: 'nav', detail: 'Mostrador → Caja' },
          { ts: '20:41:05', type: 'click', detail: 'Cobrar $16.800' },
          { ts: '20:41:06', type: 'api', detail: 'POST /api/orders?token=LEAKED_Q → 500 (12ms)' }
        ]
      }
    });
    assert.equal(clPre.status, 201);
    assert.match(clPre.data.ref, /^REF:\d{4}-[0-9A-F]{4}$/);

    // Check log file contents for readability + strict redaction
    const logContent = fs.readFileSync(path.join(srvLogsDir, `stocksys-${today}.log`), 'utf8');
    assert.ok(logContent.includes('Mostrador → Caja'));
    assert.ok(logContent.includes('Cobrar $16.800'));
    assert.equal(logContent.includes('MY_SECRET_TOKEN_XYZ'), false);
    assert.equal(logContent.includes('7766'), false);
    assert.equal(logContent.includes('LEAKED_Q'), false);
    assert.equal(logContent.includes('abc:def'), false);

    // 2. Oversized client-log rejected with 413
    const huge = await req('/api/system/client-log', {
      method: 'POST',
      body: { message: 'x'.repeat(20000) }
    });
    assert.equal(huge.status, 413);

    // 3. Employee blocked from diagnostic-report and logs/recent (403)
    const empDiag = await req('/api/system/diagnostic-report', { token: empToken });
    assert.equal(empDiag.status, 403);
    const empLogs = await req('/api/system/logs/recent', { token: empToken });
    assert.equal(empLogs.status, 403);

    // 4. Owner can fetch recent events & download sanitized diagnostic .txt
    const recent = await req('/api/system/logs/recent', { token: ownerToken });
    assert.equal(recent.status, 200);
    assert.ok(recent.data.events.some((e) => e.ref === clPre.data.ref));

    const diagRes = await fetch(`${baseUrl}/api/system/diagnostic-report`, {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(diagRes.status, 200);
    assert.ok((diagRes.headers.get('content-type') || '').includes('text/plain'));
    const diagText = await diagRes.text();
    assert.ok(diagText.includes('REPORTE DE DIAGNÓSTICO'));
    assert.ok(diagText.includes('Esquema (user_version): v4'));
    assert.ok(diagText.includes('Integridad FK (foreign_key_check): OK'));
    assert.ok(diagText.includes('Cobrar $16.800'));
    assert.equal(diagText.includes(ownerToken), false);
    assert.equal(diagText.includes('MY_SECRET_TOKEN_XYZ'), false);
    assert.equal(diagText.includes('abc:def'), false);
    assert.equal(diagText.includes('7766'), false);

    // 5. Rate limit client-log flood (max 20 per minute)
    let got429 = false;
    for (let i = 0; i < 25; i++) {
      const r = await req('/api/system/client-log', { method: 'POST', body: { message: `flood-${i}` } });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'client-log must rate-limit floods with 429');
  } finally {
    await close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
