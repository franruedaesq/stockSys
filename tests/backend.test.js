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
import { createLogger, redactSensitive, sanitizeString } from '../server/services/logger.js';
import { parseArsAmount, reconcileAuditPasses } from '../server/services/aiProvider.js';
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

test('SQLite migration v1 -> v5 preserves existing data, creates backups, and sets user_version = 5', () => {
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

    // Open with openDatabase -> triggers v1 -> v2 -> v3 -> v4 -> v5 -> v6 migration + backups
    const migrated = openDatabase(dbFile);
    assert.equal(getSchemaVersion(migrated), 6);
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
    const backupsV5 = fs.readdirSync(path.join(tmpDir, 'backups')).filter((f) => f.includes('pre-migrate-v5'));
    assert.equal(backupsV5.length, 1);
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

    // productIds: [] must update 0 products (never mutate all products)
    const emptyBulk = await req('/api/products/bulk-price', {
      method: 'POST',
      token: ownerToken,
      body: { targetField: 'price', productIds: [], mode: 'delta', value: 500 }
    });
    assert.equal(emptyBulk.status, 200);
    assert.equal(emptyBulk.data.count, 0);

    // Selective productIds: raise only 2 specific products sharing the same price by +$300
    const allBeforeBulk = (await req('/api/products', { token: ownerToken })).data;
    const samePriceProds = allBeforeBulk.filter((p) => p.price === 2800);
    assert.ok(samePriceProds.length >= 3);
    const [selA, selB, untouched] = samePriceProds;
    const drySel = await req('/api/products/bulk-price', {
      method: 'POST',
      token: ownerToken,
      body: { targetField: 'price', productIds: [selA.id, selB.id], mode: 'delta', value: 300, dryRun: true }
    });
    assert.equal(drySel.status, 200);
    assert.equal(drySel.data.count, 2);
    assert.equal(drySel.data.items[0].newPrice, 3100);
    const applySel = await req('/api/products/bulk-price', {
      method: 'POST',
      token: ownerToken,
      body: { targetField: 'price', productIds: [selA.id, selB.id], mode: 'delta', value: 300, dryRun: false }
    });
    assert.equal(applySel.status, 200);
    assert.equal(applySel.data.count, 2);
    const allAfterBulk = (await req('/api/products', { token: ownerToken })).data;
    assert.equal(allAfterBulk.find((p) => p.id === selA.id).price, 3100);
    assert.equal(allAfterBulk.find((p) => p.id === selB.id).price, 3100);
    assert.equal(allAfterBulk.find((p) => p.id === untouched.id).price, 2800, 'Unselected product with same price must stay untouched');
    // Restore original prices on selA and selB so subsequent assertions keep expecting 2800
    await req('/api/products/bulk-price', {
      method: 'POST',
      token: ownerToken,
      body: { targetField: 'price', productIds: [selA.id, selB.id], mode: 'fixed', value: 2800, dryRun: false }
    });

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
    assert.ok(diagText.includes('Esquema (user_version): v6'));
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

test('v1.2.0 SQLite migration v4 -> v5 creates pre-migrate-v5 backup, preserves data, and passes foreign_key_check', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocksys-mig-v5-'));
  const dbFile = path.join(tmpDir, 'v4.db');
  try {
    // Build a realistic v4 database
    const dbV4 = openDatabase(dbFile);
    seedDatabase(dbV4);
    // Simulate a v4 state: insert a pre-v5 order with discount=1200 (promo_discount=0) and downgrade user_version to 4
    const ownerRowV4 = dbV4.prepare("SELECT id FROM users WHERE role = 'owner'").get();
    dbV4.prepare(`
      INSERT INTO orders (order_number, user_id, subtotal, discount, promo_discount, manual_discount, total, payment_method)
      VALUES (999, ?, 13200, 1200, 0, 0, 12000, 'Efectivo')
    `).run(ownerRowV4.id);
    dbV4.exec('PRAGMA foreign_keys = OFF;');
    dbV4.exec(`
      CREATE TABLE promo_rules_old (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        category_id INTEGER,
        min_qty INTEGER NOT NULL CHECK (min_qty >= 2),
        discount_type TEXT NOT NULL CHECK (discount_type IN ('fixed_total', 'percent', 'per_unit')),
        discount_value INTEGER NOT NULL CHECK (discount_value >= 0),
        active INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (category_id) REFERENCES categories(id)
      );
      INSERT INTO promo_rules_old (id, name, category_id, min_qty, discount_type, discount_value, active)
      SELECT id, name, category_id, min_qty, discount_type, discount_value, active FROM promo_rules;
      DROP TABLE promo_rules;
      ALTER TABLE promo_rules_old RENAME TO promo_rules;
      PRAGMA user_version = 4;
    `);
    dbV4.exec('PRAGMA foreign_keys = ON;');
    dbV4.close();

    // Re-open to trigger v4 -> v5 -> v6 migration
    const dbV5 = openDatabase(dbFile);
    assert.equal(getSchemaVersion(dbV5), 6);
    assert.deepEqual(dbV5.prepare('PRAGMA foreign_key_check').all(), []);

    const backupsV5 = fs.readdirSync(path.join(tmpDir, 'backups')).filter((f) => f.includes('pre-migrate-v5'));
    assert.equal(backupsV5.length, 1);

    const owner = dbV5.prepare("SELECT can_apply_discounts FROM users WHERE role = 'owner'").get();
    const emp = dbV5.prepare("SELECT can_apply_discounts FROM users WHERE role = 'employee'").get();
    assert.equal(owner.can_apply_discounts, 1);
    assert.equal(emp.can_apply_discounts, 0);

    const prCols = new Set(dbV5.prepare('PRAGMA table_info(promo_rules)').all().map((c) => c.name));
    assert.ok(prCols.has('promo_kind'));
    assert.ok(prCols.has('tiers_json'));
    assert.ok(prCols.has('product_ids_json'));
    assert.ok(prCols.has('days_of_week_json'));
    assert.ok(prCols.has('payment_method'));

    const ordCols = new Set(dbV5.prepare('PRAGMA table_info(orders)').all().map((c) => c.name));
    assert.ok(ordCols.has('promo_discount'));
    assert.ok(ordCols.has('promo_label'));
    assert.ok(ordCols.has('manual_discount'));
    assert.ok(ordCols.has('manual_discount_reason'));

    const promosCount = dbV5.prepare('SELECT COUNT(*) AS c FROM promo_rules').get().c;
    assert.ok(promosCount >= 1);

    // Pre-v5 order with discount=1200 must have promo_discount backfilled to 1200
    const migratedOrd = dbV5.prepare('SELECT discount, promo_discount, manual_discount FROM orders WHERE order_number = 999').get();
    assert.equal(migratedOrd.discount, 1200);
    assert.equal(migratedOrd.promo_discount, 1200);
    assert.equal(migratedOrd.manual_discount, 0);
    dbV5.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.2.0 Smart Promos: separate packs (8, 14, 18, 10+2, 6+6, excl. bebidas/pizzas), weekday filter, payment filter, and overlap rule', async () => {
  let fakeNow = new Date('2026-12-29T12:00:00'); // 2026-12-29 is Tuesday (ISO weekday 2)
  const { req, close } = await startTestServer({ now: () => fakeNow });
  try {
    const ownerToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } })).data.token;
    const cats = (await req('/api/categories', { token: ownerToken })).data;
    const bebidasCat = cats.find((c) => c.slug === 'bebidas');
    const pizzasCat = cats.find((c) => c.slug === 'pizzas');

    // Create Beverage ($2.000) and Pizza ($12.000)
    const coca = (await req('/api/products', {
      method: 'POST',
      token: ownerToken,
      body: { categoryId: bebidasCat.id, code: 'CC', name: 'Coca 500', price: 2000, stock: 20, trackStock: true }
    })).data;
    const muzza = (await req('/api/products', {
      method: 'POST',
      token: ownerToken,
      body: { categoryId: pizzasCat.id, code: 'MZ', name: 'Pizza Muzzarella', price: 12000, stock: 10, trackStock: true }
    })).data;

    // Set Comunes to $2.200 and Especiales to $2.700
    const allProds = (await req('/api/products', { token: ownerToken })).data;
    const comunes = allProds.filter((p) => ['carnes', 'quesos', 'verduras', 'pasteles'].includes(p.categorySlug));
    const especiales = allProds.filter((p) => p.categorySlug === 'especiales');
    for (const p of comunes) {
      await req(`/api/products/${p.id}`, { method: 'PATCH', token: ownerToken, body: { price: 2200 } });
    }
    for (const p of especiales) {
      await req(`/api/products/${p.id}`, { method: 'PATCH', token: ownerToken, body: { price: 2700 } });
    }

    const cri = comunes.find((p) => p.code === 'CR');
    const po = comunes.find((p) => p.code === 'PO');
    const ar = especiales.find((p) => p.code === 'AR');
    const cl = especiales.find((p) => p.code === 'CL');

    // Create Pack Comunes (6=$12.000, 12=$23.000) and Pack Especiales (6=$16.000, 12=$32.000)
    const packCom = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Pack Comunes',
        promoKind: 'pack',
        productIds: comunes.map((p) => p.id),
        tiers: [{ qty: 6, price: 12000 }, { qty: 12, price: 23000 }],
        active: true
      }
    });
    assert.equal(packCom.status, 201);

    const packEsp = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Pack Especiales',
        promoKind: 'pack',
        productIds: especiales.map((p) => p.id),
        tiers: [{ qty: 6, price: 16000 }, { qty: 12, price: 32000 }],
        active: true
      }
    });
    assert.equal(packEsp.status, 201);

    const createOrd = async (items, paymentMethod = 'Tarjeta') => {
      const r = await req('/api/orders', {
        method: 'POST',
        token: ownerToken,
        body: { items, paymentMethod, skipPrint: true }
      });
      assert.equal(r.status, 201);
      return r.data.order;
    };

    // 8 comunes = 1x6 ($12.000) + 2x$2.200 ($4.400) = $16.400
    const o8 = await createOrd([{ productId: cri.id, qty: 5 }, { productId: po.id, qty: 3 }]);
    assert.equal(o8.subtotal, 17600);
    assert.equal(o8.promo_discount, 1200);
    assert.equal(o8.total, 16400);

    // 14 comunes = 1x12 ($23.000) + 2x$2.200 ($4.400) = $27.400
    const o14 = await createOrd([{ productId: cri.id, qty: 14 }]);
    assert.equal(o14.total, 27400);
    assert.equal(o14.promo_discount, 3400);

    // 18 comunes = 1x12 ($23.000) + 1x6 ($12.000) = $35.000
    const o18 = await createOrd([{ productId: cri.id, qty: 10 }, { productId: po.id, qty: 8 }]);
    assert.equal(o18.total, 35000);
    assert.equal(o18.promo_discount, 4600);

    // 10 comunes + 2 especiales = ($12.000 + 4*$2.200) + (2*$2.700) = $20.800 + $5.400 = $26.200
    const o10_2 = await createOrd([{ productId: cri.id, qty: 10 }, { productId: ar.id, qty: 2 }]);
    assert.equal(o10_2.total, 26200);

    // 6 comunes + 6 especiales = $12.000 + $16.000 = $28.000 (separate groups both apply)
    const o6_6 = await createOrd([
      { productId: cri.id, qty: 6 },
      { productId: ar.id, qty: 3 },
      { productId: cl.id, qty: 3 }
    ]);
    assert.equal(o6_6.total, 28000);
    assert.equal(o6_6.promo_discount, 1400);

    // Client audio examples:
    // 12 comunes variadas across categories = $23.000
    const hu = comunes.find((p) => p.code === 'HU');
    const es = comunes.find((p) => p.code === 'ES');
    const o12Var = await createOrd([
      { productId: cri.id, qty: 4 },
      { productId: po.id, qty: 3 },
      { productId: hu.id, qty: 3 },
      { productId: es.id, qty: 2 }
    ]);
    assert.equal(o12Var.subtotal, 26400);
    assert.equal(o12Var.promo_discount, 3400);
    assert.equal(o12Var.total, 23000);

    // 9 comunes + 3 especiales = $12.000 + 3×$2.200 + 3×$2.700 = $26.700
    const o9_3 = await createOrd([
      { productId: cri.id, qty: 5 },
      { productId: po.id, qty: 4 },
      { productId: ar.id, qty: 2 },
      { productId: cl.id, qty: 1 }
    ]);
    assert.equal(o9_3.subtotal, 27900);
    assert.equal(o9_3.promo_discount, 1200);
    assert.equal(o9_3.total, 26700);

    // 2 comunes + 2 especiales = 2×$2.200 + 2×$2.700 = $9.800 (no promo)
    const o2_2 = await createOrd([
      { productId: cri.id, qty: 2 },
      { productId: ar.id, qty: 2 }
    ]);
    assert.equal(o2_2.promo_discount, 0);
    assert.equal(o2_2.total, 9800);

    // Bundle ("Llevando X + Y") validation: < 2 slots or discountValue <= 0 rejected with 400
    const badBundleSlots = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Combo inválido',
        promoKind: 'bundle',
        bundleItems: [{ label: 'Comunes', qty: 6, productIds: comunes.map((p) => p.id) }],
        discountType: 'fixed_total',
        discountValue: 14000,
        active: true
      }
    });
    assert.equal(badBundleSlots.status, 400);

    const badBundlePrice = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Combo sin valor',
        promoKind: 'bundle',
        bundleItems: [
          { label: 'Comunes', qty: 6, productIds: comunes.map((p) => p.id) },
          { label: 'Bebida', qty: 1, productIds: [coca.id] }
        ],
        discountType: 'fixed_total',
        discountValue: 0,
        active: true
      }
    });
    assert.equal(badBundlePrice.status, 400);

    // Bundle promo with fixed_total: 6 Comunes + 1 Coca ($3.000) -> $14.000
    await req(`/api/products/${coca.id}`, { method: 'PATCH', token: ownerToken, body: { price: 3000 } });
    const bundleCoca = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Combo 6 + Coca',
        promoKind: 'bundle',
        bundleItems: [
          { label: 'Comunes', qty: 6, productIds: comunes.map((p) => p.id) },
          { label: 'Coca 500', qty: 1, productIds: [coca.id] }
        ],
        discountType: 'fixed_total',
        discountValue: 14000,
        active: true
      }
    });
    assert.equal(bundleCoca.status, 201);

    // 6 comunes + 1 Coca = $14.000 (regular $16.200 -> saves $2.200)
    const ob1 = await createOrd([{ productId: cri.id, qty: 6 }, { productId: coca.id, qty: 1 }]);
    assert.equal(ob1.subtotal, 16200);
    assert.equal(ob1.promo_discount, 2200);
    assert.equal(ob1.total, 14000);

    // 8 comunes + 1 Coca = $14.000 + 2×$2.200 = $18.400
    const ob2 = await createOrd([{ productId: cri.id, qty: 8 }, { productId: coca.id, qty: 1 }]);
    assert.equal(ob2.subtotal, 20600);
    assert.equal(ob2.promo_discount, 2200);
    assert.equal(ob2.total, 18400);

    // 12 comunes + 2 Cocas = 2 × $14.000 = $28.000 (saves $4.400)
    const ob3 = await createOrd([{ productId: cri.id, qty: 12 }, { productId: coca.id, qty: 2 }]);
    assert.equal(ob3.subtotal, 32400);
    assert.equal(ob3.promo_discount, 4400);
    assert.equal(ob3.total, 28000);

    // 18 comunes + 1 Coca = 1 bundle ($14.000) + 1 pack de 12 ($23.000) = $37.000 (saves $5.600)
    const ob4 = await createOrd([{ productId: cri.id, qty: 18 }, { productId: coca.id, qty: 1 }]);
    assert.equal(ob4.subtotal, 42600);
    assert.equal(ob4.promo_discount, 5600);
    assert.equal(ob4.total, 37000);

    // Bundle promo with percent: 1 Pizza ($12.000) + 2 Comunes ($4.400) -> 15% OFF ($2.460)
    const bundlePizza = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Pizza + 2 Comunes',
        promoKind: 'bundle',
        bundleItems: [
          { label: 'Pizzas', qty: 1, categoryId: pizzasCat.id },
          { label: 'Comunes', qty: 2, productIds: comunes.map((p) => p.id) }
        ],
        discountType: 'percent',
        discountValue: 15,
        active: true
      }
    });
    assert.equal(bundlePizza.status, 201);
    const obPizza = await createOrd([{ productId: muzza.id, qty: 1 }, { productId: cri.id, qty: 2 }]);
    assert.equal(obPizza.subtotal, 16400);
    assert.equal(obPizza.promo_discount, 2460);
    assert.equal(obPizza.total, 13940);

    // Deactivate bundles & restore Coca price to $2.000 for the rest of the test assertions
    await req(`/api/promos/${bundleCoca.data.id}`, { method: 'PATCH', token: ownerToken, body: { active: false } });
    await req(`/api/promos/${bundlePizza.data.id}`, { method: 'PATCH', token: ownerToken, body: { active: false } });
    await req(`/api/products/${coca.id}`, { method: 'PATCH', token: ownerToken, body: { price: 2000 } });

    // 6 comunes + Coca ($2.000) + Pizza ($12.000) = $12.000 + $2.000 + $12.000 = $26.000
    const oWithExtras = await createOrd([
      { productId: cri.id, qty: 6 },
      { productId: coca.id, qty: 1 },
      { productId: muzza.id, qty: 1 }
    ]);
    assert.equal(oWithExtras.total, 26000);
    assert.equal(oWithExtras.promo_discount, 1200);

    // Overlap rule: add 5% OFF Comunes (would be $660 on 6 comunes vs $1.200 pack) -> must NOT stack; Pack ($1.200) wins!
    const overlapPromo = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: '5% Comunes',
        promoKind: 'product',
        productIds: comunes.map((p) => p.id),
        minQty: 2,
        discountType: 'percent',
        discountValue: 5,
        active: true
      }
    });
    assert.equal(overlapPromo.status, 201);
    const oOverlap = await createOrd([{ productId: cri.id, qty: 6 }]);
    assert.equal(oOverlap.promo_discount, 1200, 'Overlapping product promos must NOT stack');
    assert.equal(oOverlap.total, 12000);

    // Payment method promo: 10% OFF Efectivo stacks on top of pack total ($12.000 - 10% = $10.800)
    // With weekday filter: Tuesday only (day 2)
    const cashPromo = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Martes 10% Efectivo',
        promoKind: 'payment',
        paymentMethod: 'Efectivo',
        discountType: 'percent',
        discountValue: 10,
        daysOfWeek: [2],
        active: true
      }
    });
    assert.equal(cashPromo.status, 201);

    // Tuesday + Efectivo -> Pack ($12.000) + 10% OFF ($1.200) = $10.800
    const oTueCash = await createOrd([{ productId: cri.id, qty: 6 }], 'Efectivo');
    assert.equal(oTueCash.promo_discount, 2400);
    assert.equal(oTueCash.total, 10800);

    // Tuesday + Tarjeta -> Only Pack ($12.000)
    const oTueCard = await createOrd([{ productId: cri.id, qty: 6 }], 'Tarjeta');
    assert.equal(oTueCard.promo_discount, 1200);
    assert.equal(oTueCard.total, 12000);

    // Switch clock to Wednesday (2026-12-30, ISO weekday 3) + Efectivo -> Tuesday promo does NOT apply!
    fakeNow = new Date('2026-12-30T12:00:00');
    const oWedCash = await createOrd([{ productId: cri.id, qty: 6 }], 'Efectivo');
    assert.equal(oWedCash.promo_discount, 1200);
    assert.equal(oWedCash.total, 12000);

    // fixed_discount payment promo ($1.500 OFF paying with Transferencia / QR)
    const trfFixedPromo = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: '$1.500 OFF Transf.',
        promoKind: 'payment',
        paymentMethod: 'Transferencia / QR',
        discountType: 'fixed_discount',
        discountValue: 1500,
        active: true
      }
    });
    assert.equal(trfFixedPromo.status, 201);
    const oWedTrf = await createOrd([{ productId: cri.id, qty: 6 }], 'Transferencia / QR');
    assert.equal(oWedTrf.promo_discount, 2700, 'Pack ($1.200) + Transferencia fixed_discount ($1.500)');
    assert.equal(oWedTrf.total, 10500);

    // Pack tier validation: blank or 0 price must be rejected; percent capped at 100
    const badPack = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Pack Gratis', promoKind: 'pack', tiers: [{ qty: 6, price: '' }, { qty: 12, price: 0 }], active: true }
    });
    assert.equal(badPack.status, 400);

    const cappedPct = await req('/api/promos', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Exceso %', promoKind: 'payment', paymentMethod: 'Tarjeta', discountType: 'percent', discountValue: 150, active: false }
    });
    assert.equal(cappedPct.status, 201);
    assert.equal(cappedPct.data.discountValue, 100);

    // Scheduled orders (Encargos) must also apply active smart pack promos (12 comunes = $23.000, not $26.400)
    const schCreate = await req('/api/scheduled-orders', {
      method: 'POST',
      token: ownerToken,
      body: {
        customerName: 'Laura',
        pickupDate: '2026-12-30',
        pickupTime: '21:00',
        items: [{ productId: cri.id, qty: 12 }]
      }
    });
    assert.equal(schCreate.status, 201);
    assert.equal(schCreate.data.total, 23000, 'Scheduled order total must include active pack promo');

    const schSend = await req(`/api/scheduled-orders/${schCreate.data.id}/send-to-oven`, {
      method: 'POST',
      token: ownerToken,
      body: { paymentMethod: 'Tarjeta' }
    });
    assert.equal(schSend.status, 200);
    const schOrd = (await req(`/api/orders/${schSend.data.orderId}`, { token: ownerToken })).data;
    assert.equal(schOrd.subtotal, 26400);
    assert.equal(schOrd.promo_discount, 3400);
    assert.equal(schOrd.total, 23000);

    // comboDiscount must be ignored when enableCombos is OFF
    const noComboOrd = await req('/api/orders', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: cri.id, qty: 1 }], comboDiscount: 2000, paymentMethod: 'Tarjeta', skipPrint: true }
    });
    assert.equal(noComboOrd.status, 201);
    assert.equal(noComboOrd.data.order.total, 2200, 'comboDiscount must be ignored when enableCombos is OFF');
  } finally {
    await close();
  }
});

test('v1.2.0 Manual discounts, employee 403 vs permitted, multi-item Salida sin venta ($0) + $0 ticket + Reports breakdown', async () => {
  const { baseUrl, req, close } = await startTestServer();
  try {
    const ownerToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } })).data.token;
    const empToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '0000' } })).data.token;
    const users = (await req('/api/users', { token: ownerToken })).data;
    const emp = users.find((u) => u.role === 'employee');
    assert.equal(emp.canApplyDiscounts, false);

    // Open cash session
    await req('/api/cash/open', { method: 'POST', token: ownerToken, body: { openingCash: 10000 } });

    const prods = (await req('/api/products', { token: ownerToken })).data;
    const cri = prods.find((p) => p.code === 'CR'); // $2.800, stock 24
    const po = prods.find((p) => p.code === 'PO');  // $2.800, stock 24
    await req(`/api/products/${cri.id}`, { method: 'PATCH', token: ownerToken, body: { franchiseCost: 1000, isConsignment: true } });

    // 1. Employee WITHOUT permission gets 403 on manual discount AND Salida sin venta
    const empDiscDenied = await req('/api/orders', {
      method: 'POST',
      token: empToken,
      body: {
        items: [{ productId: cri.id, qty: 2 }],
        paymentMethod: 'Efectivo',
        manualDiscountType: 'percent',
        manualDiscountValue: 10,
        manualDiscountReason: 'Cupón IG',
        skipPrint: true
      }
    });
    assert.equal(empDiscDenied.status, 403);

    const empOutflowDenied = await req('/api/stock/outflow', {
      method: 'POST',
      token: empToken,
      body: {
        items: [{ productId: cri.id, qty: 1 }],
        reason: 'Regalo / Cortesía',
        skipPrint: true
      }
    });
    assert.equal(empOutflowDenied.status, 403);

    // 2. Owner enables canApplyDiscounts for Employee
    const grantRes = await req(`/api/users/${emp.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { canApplyDiscounts: true }
    });
    assert.equal(grantRes.status, 200);
    assert.equal(grantRes.data.canApplyDiscounts, true);

    // 3. Employee WITH permission applies 15% manual discount with reason "Cupón IG"
    const empOrderRes = await req('/api/orders', {
      method: 'POST',
      token: empToken,
      body: {
        items: [{ productId: cri.id, qty: 2 }], // $5.600 -> -15% ($840) = $4.760
        paymentMethod: 'Efectivo',
        manualDiscountType: 'percent',
        manualDiscountValue: 15,
        manualDiscountReason: 'Cupón IG',
        skipPrint: true
      }
    });
    assert.equal(empOrderRes.status, 201);
    const ord = empOrderRes.data.order;
    assert.equal(ord.promo_discount, 0);
    assert.equal(ord.manual_discount, 840);
    assert.equal(ord.manual_discount_reason, 'Cupón IG');
    assert.equal(ord.total, 4760);

    // Verify customer ticket prints Subtotal, Descuento (Cupón IG), TOTAL
    const custEsc = buildCustomerTicket(ord, { name: 'Local Test' }, {});
    const custHtml = buildPrintableHtml(ord, { name: 'Local Test' }, {}, 'customer');
    assert.ok(custEsc.includes(Buffer.from('Descuento (Cup')));
    assert.ok(custHtml.includes('Descuento (Cupón IG)'));
    assert.ok(custHtml.includes('$4.760'));

    // 4. Multi-item Salida sin venta ($0) by permitted Employee + another by Owner
    const out1 = await req('/api/stock/outflow', {
      method: 'POST',
      token: empToken,
      body: {
        items: [
          { productId: cri.id, qty: 2 },
          { productId: po.id, qty: 1 }
        ],
        reason: 'Regalo / Cortesía',
        note: 'Cliente VIP',
        printTicket: true,
        skipPrint: true
      }
    });
    assert.equal(out1.status, 201);
    assert.equal(out1.data.totalUnits, 3);
    assert.equal(out1.data.regularValue, 8400);
    assert.equal(out1.data.ticketOrder.total, 0);
    assert.equal(out1.data.ticketOrder.subtotal, 8400);
    assert.equal(out1.data.ticketOrder.manual_discount, 8400);

    // Verify $0 ticket HTML & ESC/POS show regular prices - 100% discount = TOTAL $0
    const zeroHtml = buildPrintableHtml(out1.data.ticketOrder, { name: 'Local Test' }, {}, 'customer');
    const zeroEsc = buildCustomerTicket(out1.data.ticketOrder, { name: 'Local Test' }, {});
    assert.ok(zeroHtml.includes('SALIDA SIN VENTA'));
    assert.ok(zeroHtml.includes('Descuento 100% (Regalo / Cortesía)'));
    assert.ok(zeroHtml.includes('$0'));
    assert.ok(zeroEsc.includes(Buffer.from('SALIDA SIN VENTA')));
    assert.ok(zeroEsc.includes(Buffer.from('$0')));

    // Second outflow: Rota de fábrica + Quemada / Descarte
    const out2 = await req('/api/stock/outflow', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: cri.id, qty: 3 }], reason: 'Rota de fábrica', skipPrint: true }
    });
    assert.equal(out2.status, 201);

    const out3 = await req('/api/stock/outflow', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: po.id, qty: 2 }], reason: 'Quemada / Descarte', skipPrint: true }
    });
    assert.equal(out3.status, 201);

    // Verify stock deducted properly: cri 24 - 2 (sale) - 2 (cortesía) - 3 (rota) = 17; po 24 - 1 - 2 = 21
    const prodsAfter = (await req('/api/products', { token: ownerToken })).data;
    assert.equal(prodsAfter.find((p) => p.id === cri.id).stock, 17);
    assert.equal(prodsAfter.find((p) => p.id === po.id).stock, 21);

    // Verify Cash revenue & Reports: outflows did NOT add Cash revenue, skew average ticket, or count as consignment sales
    const cash = (await req('/api/cash/current', { token: ownerToken })).data.session;
    assert.equal(cash.totalSales, 4760);
    assert.equal(cash.validOrdersCount, 1);
    assert.equal(cash.manualDiscountTotal, 840);
    assert.equal(cash.promoDiscountTotal, 0);

    const today = localDateString();
    const rep = (await req(`/api/reports/overview?from=${today}&to=${today}`, { token: ownerToken })).data;
    assert.equal(rep.kpis.totalRevenue, 4760);
    assert.equal(rep.kpis.totalOrders, 1);
    assert.equal(rep.kpis.avgTicket, 4760);
    assert.equal(rep.kpis.manualDiscounts, 840);
    assert.equal(rep.kpis.promoDiscounts, 0);
    // Consignment netSoldUnits for cri = 2 (NOT 7!)
    const criCons = rep.consignment.items.find((i) => i.productId === cri.id);
    assert.equal(criCons.netSoldUnits, 2);
    assert.equal(criCons.wasteUnits, 5);

    // Fractional quantity on non-kg product in Salida sin venta must return 400
    const badOutflowQty = await req('/api/stock/outflow', {
      method: 'POST',
      token: ownerToken,
      body: { items: [{ productId: cri.id, qty: 1.5 }], reason: 'Rota de fábrica', skipPrint: true }
    });
    assert.equal(badOutflowQty.status, 400);

    // Reports sales CSV must include separated Promo and Descuento_Manual columns
    const salesCsvRes = await fetch(`${baseUrl}/api/reports/export/sales.csv?from=${today}&to=${today}`, {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(salesCsvRes.status, 200);
    const salesCsv = await salesCsvRes.text();
    assert.ok(salesCsv.includes('Promo;Descuento_Manual;Motivo_Descuento'));
    assert.ok(salesCsv.includes('Cupón IG'));

    // Reports outflows breakdown by reason
    assert.equal(rep.outflows.totalUnits, 8);
    const byReason = Object.fromEntries(rep.outflows.byReason.map((r) => [r.reason, r]));
    assert.equal(byReason['Regalo / Cortesía'].units, 3);
    assert.equal(byReason['Rota de fábrica'].units, 3);
    assert.equal(byReason['Quemada / Descarte'].units, 2);
  } finally {
    await close();
  }
});

test('v1.2.0 AI Assistant: all 5 endpoints via local mock OpenAI & Gemini server, double-verification, AI OFF rejection, employee 403, and strict API key redaction', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocksys-ai-test-'));
  const logsDir = path.join(tmpDir, 'logs');
  const logger = createLogger({ logsDir });

  let openaiCalls = 0;
  let geminiCalls = 0;
  let lastAuthHeader = '';
  let lastGeminiKeyHeader = '';

  const mockAiServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      res.setHeader('Content-Type', 'application/json');

      // OpenAI mock
      if (req.url.includes('/chat/completions')) {
        openaiCalls += 1;
        lastAuthHeader = req.headers.authorization || '';
        const userMsg = body.messages?.[1]?.content;
        const textPrompt = Array.isArray(userMsg)
          ? (userMsg.find((p) => p.type === 'text')?.text || '')
          : String(userMsg || '');
        const isSecondPass = textPrompt.includes('SEGUNDA LECTURA INDEPENDIENTE');

        let jsonOut = { ok: true };
        if (textPrompt.includes('remito de mercadería') || textPrompt.includes('fotos de remito')) {
          jsonOut = isSecondPass
            ? {
                remitoNumber: 'R-0099',
                supplier: 'Franquicia Central',
                remitoDate: '2026-12-30',
                receiptTotal: 180000,
                items: [
                  { code: 'CR', qty: 2, unitMode: 'box' },   // matches P1!
                  { code: 'PO', qty: 4, unitMode: 'box' }    // mismatch: P1=3 vs P2=4!
                ]
              }
            : {
                remitoNumber: 'R-0099',
                supplier: 'Franquicia Central',
                remitoDate: '2026-12-30',
                receiptTotal: 180000,
                items: [
                  { code: 'CR', qty: 2, unitMode: 'box' },
                  { code: 'PO', qty: 3, unitMode: 'box' }
                ]
              };
        } else if (textPrompt.includes('conteo de freezer')) {
          jsonOut = isSecondPass
            ? {
                items: [
                  { code: 'CR', boxes: 2, loose: 10 },  // matches P1!
                  { code: 'HU', boxes: 1, loose: 8 }    // mismatch: P1=5 vs P2=8!
                ]
              }
            : {
                items: [
                  { code: 'CR', boxes: 2, loose: 10 },
                  { code: 'HU', boxes: 1, loose: 5 }
                ]
              };
        } else if (textPrompt.includes('lista de precios')) {
          jsonOut = {
            items: [
              { code: 'CR', name: 'Carne Criolla', category: 'Carnes', price: 3100 },
              { code: '', name: 'Vacío y Provoleta', category: 'Especiales', price: 3800 }
            ]
          };
        } else if (textPrompt.includes('comprobante de gasto')) {
          jsonOut = {
            amount: 14500,
            description: 'Verdulería Don Pepe - cebollas',
            category: 'insumos',
            date: '2026-12-30'
          };
        }

        res.end(JSON.stringify({
          choices: [{ message: { content: JSON.stringify(jsonOut) } }]
        }));
        return;
      }

      // Gemini mock
      if (req.url.includes(':generateContent')) {
        geminiCalls += 1;
        lastGeminiKeyHeader = req.headers['x-goog-api-key'] || '';
        const textPrompt = body.contents?.[0]?.parts?.[0]?.text || '';
        let jsonOut = { ok: true };
        if (textPrompt.includes('pedido recibido por WhatsApp')) {
          jsonOut = {
            customerName: 'Marcos',
            customerPhone: '3515550000',
            cooking: 'Horneadas',
            note: 'Separar picantes',
            pickupDate: '2026-12-30',
            pickupTime: '21:30',
            items: [
              { code: 'CR', qty: 6 },
              { code: 'PO', qty: 4 },
              { code: '', name: 'Empanada Galáctica', qty: 2 }
            ]
          };
        }
        res.end(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(jsonOut) }] } }]
        }));
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });

  await new Promise((resolve) => mockAiServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockAiServer.address().port;
  const mockBase = `http://127.0.0.1:${mockPort}`;

  const { baseUrl, req, close } = await startTestServer({
    logsDir,
    logger,
    userDataDir: tmpDir,
    aiEndpoints: { openaiBaseUrl: mockBase, geminiBaseUrl: mockBase }
  });

  const FAKE_OPENAI_KEY = 'sk-proj-supersecretkey998877665544';
  const FAKE_GEMINI_KEY = 'AIzaSyFakeSecretGeminiKey9988776655';
  const FAKE_IMG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  try {
    const ownerToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '1234' } })).data.token;
    const empToken = (await req('/api/auth/login', { method: 'POST', body: { pin: '0000' } })).data.token;
    const users = (await req('/api/users', { token: ownerToken })).data;
    const emp = users.find((u) => u.role === 'employee');

    // 1. Default AI is OFF and endpoints reject with 400
    const initSettings = (await req('/api/settings', { token: ownerToken })).data;
    assert.equal(initSettings.ai.enabled, false);
    assert.equal(initSettings.ai.hasApiKey, false);
    assert.equal('apiKey' in initSettings.ai, false);

    const offReject = await req('/api/ai/parse-whatsapp-order', {
      method: 'POST',
      token: ownerToken,
      body: { text: '6 criollas' }
    });
    assert.equal(offReject.status, 400);

    // 2. Employee gets 403 on AI settings, test connection, and price-list
    assert.equal((await req('/api/settings/ai', { method: 'PUT', token: empToken, body: { enabled: true } })).status, 403);
    assert.equal((await req('/api/ai/test', { method: 'POST', token: empToken, body: {} })).status, 403);
    assert.equal((await req('/api/ai/parse-price-list', { method: 'POST', token: empToken, body: { images: [FAKE_IMG] } })).status, 403);

    // 3. Configure OpenAI + test connection + verify API key is NEVER returned in full
    const savedAi = await req('/api/settings/ai', {
      method: 'PUT',
      token: ownerToken,
      body: {
        enabled: true,
        provider: 'openai',
        model: 'gpt-5.4-mini',
        apiKey: FAKE_OPENAI_KEY,
        doubleVerify: true
      }
    });
    assert.equal(savedAi.status, 200);
    assert.equal(savedAi.data.enabled, true);
    assert.equal(savedAi.data.hasApiKey, true);
    assert.equal(savedAi.data.apiKeyMasked, '••••5544');
    assert.equal(JSON.stringify(savedAi.data).includes(FAKE_OPENAI_KEY), false);

    const checkSettings = (await req('/api/settings', { token: ownerToken })).data;
    assert.equal(JSON.stringify(checkSettings).includes(FAKE_OPENAI_KEY), false);

    const testOpenAi = await req('/api/ai/test', { method: 'POST', token: ownerToken, body: {} });
    assert.equal(testOpenAi.status, 200);
    assert.equal(testOpenAi.data.ok, true);
    assert.equal(lastAuthHeader, `Bearer ${FAKE_OPENAI_KEY}`);

    // 4. Endpoint 1: Foto de Remito (2-pass double verification: CR matches, PO mismatches)
    const remitoRes = await req('/api/ai/parse-remito', {
      method: 'POST',
      token: ownerToken,
      body: { images: [FAKE_IMG], defaultUnitMode: 'box' }
    });
    assert.equal(remitoRes.status, 200);
    assert.equal(remitoRes.data.doubleVerified, true);
    assert.equal(remitoRes.data.meta.remitoNumber, 'R-0099');
    assert.equal(remitoRes.data.meta.supplier, 'Franquicia Central');
    const crLine = remitoRes.data.lines.find((l) => l.productCode === 'CR');
    const poLine = remitoRes.data.lines.find((l) => l.productCode === 'PO');
    assert.equal(crLine.verifyStatus, 'verified');
    assert.equal(poLine.verifyStatus, 'mismatch');
    assert.ok(poLine.mismatchDetail.includes('P1: 3') && poLine.mismatchDetail.includes('P2: 4'));

    // 5. Endpoint 2: Foto de Conteo de Freezer (2-pass double verification: CR verified, HU mismatch)
    const auditRes = await req('/api/ai/parse-freezer-audit', {
      method: 'POST',
      token: ownerToken,
      body: { images: [FAKE_IMG] }
    });
    assert.equal(auditRes.status, 200);
    const crAudit = auditRes.data.items.find((i) => i.productCode === 'CR');
    const huAudit = auditRes.data.items.find((i) => i.productCode === 'HU');
    assert.equal(crAudit.verifyStatus, 'verified');
    assert.equal(crAudit.boxes, 2);
    assert.equal(crAudit.loose, 10);
    assert.equal(huAudit.verifyStatus, 'mismatch');
    assert.ok(huAudit.mismatchDetail.includes('P1:') && huAudit.mismatchDetail.includes('P2:'));

    // Employee without stock permission gets 403 on stock AI endpoints
    await req(`/api/users/${emp.id}`, { method: 'PATCH', token: ownerToken, body: { canManageStock: false } });
    assert.equal((await req('/api/ai/parse-remito', { method: 'POST', token: empToken, body: { images: [FAKE_IMG] } })).status, 403);
    assert.equal((await req('/api/ai/parse-freezer-audit', { method: 'POST', token: empToken, body: { images: [FAKE_IMG] } })).status, 403);

    // 6. Endpoint 3: Foto de Lista de Precios / Carta
    const priceRes = await req('/api/ai/parse-price-list', {
      method: 'POST',
      token: ownerToken,
      body: { images: [FAKE_IMG] }
    });
    assert.equal(priceRes.status, 200);
    assert.equal(priceRes.data.matched.length, 1);
    assert.equal(priceRes.data.matched[0].code, 'CR');
    assert.equal(priceRes.data.matched[0].currentPrice, 2800);
    assert.equal(priceRes.data.matched[0].newPrice, 3100);
    assert.equal(priceRes.data.newProducts.length, 1);
    assert.equal(priceRes.data.newProducts[0].name, 'Vacío y Provoleta');

    // 7. Endpoint 4: Foto de ticket de gasto
    const expRes = await req('/api/ai/parse-expense', {
      method: 'POST',
      token: ownerToken,
      body: { images: [FAKE_IMG] }
    });
    assert.equal(expRes.status, 200);
    assert.equal(expRes.data.amount, 14500);
    assert.equal(expRes.data.category, 'insumos');
    assert.ok(expRes.data.description.includes('Verdulería'));

    // 8. Switch to Google Gemini + test connection + Endpoint 5: Pegar pedido WhatsApp
    const savedGem = await req('/api/settings/ai', {
      method: 'PUT',
      token: ownerToken,
      body: {
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        apiKey: FAKE_GEMINI_KEY
      }
    });
    assert.equal(savedGem.status, 200);
    assert.equal(savedGem.data.provider, 'gemini');
    assert.equal(JSON.stringify(savedGem.data).includes(FAKE_GEMINI_KEY), false);

    const testGem = await req('/api/ai/test', { method: 'POST', token: ownerToken, body: {} });
    assert.equal(testGem.status, 200);
    assert.equal(lastGeminiKeyHeader, FAKE_GEMINI_KEY);

    const waRes = await req('/api/ai/parse-whatsapp-order', {
      method: 'POST',
      token: ownerToken,
      body: { text: 'Hola soy Marcos, 6 criollas, 4 pollo y 2 galácticas para las 21:30' }
    });
    assert.equal(waRes.status, 200);
    assert.equal(waRes.data.customerName, 'Marcos');
    assert.equal(waRes.data.pickupTime, '21:30');
    assert.equal(waRes.data.items.length, 2);
    assert.equal(waRes.data.unmatched.length, 1);

    // Screenshot-only WhatsApp order (no text) + empty validation
    const waImgRes = await req('/api/ai/parse-whatsapp-order', {
      method: 'POST',
      token: ownerToken,
      body: { text: '', images: [FAKE_IMG] }
    });
    assert.equal(waImgRes.status, 200);
    assert.equal(waImgRes.data.customerName, 'Marcos');
    assert.equal(waImgRes.data.items.length, 2);

    const waEmptyRes = await req('/api/ai/parse-whatsapp-order', {
      method: 'POST',
      token: ownerToken,
      body: { text: '', images: [] }
    });
    assert.equal(waEmptyRes.status, 400);

    // visiblePaymentMethods validation & persistence
    const emptyPm = await req('/api/settings/pos', {
      method: 'PUT',
      token: ownerToken,
      body: { visiblePaymentMethods: [] }
    });
    assert.equal(emptyPm.status, 400);

    const validPm = await req('/api/settings/pos', {
      method: 'PUT',
      token: ownerToken,
      body: { visiblePaymentMethods: ['Transferencia / QR', 'Efectivo'] }
    });
    assert.equal(validPm.status, 200);
    assert.deepEqual(validPm.data.visiblePaymentMethods, ['Efectivo', 'Transferencia / QR']);

    assert.ok(openaiCalls >= 5);
    assert.ok(geminiCalls >= 3);

    // 9. Strict API key redaction in logger & diagnostic report
    logger.error('ai', `Test leak ${FAKE_OPENAI_KEY} and ${FAKE_GEMINI_KEY}`, {
      meta: { apiKey: FAKE_OPENAI_KEY, x_goog_api_key: FAKE_GEMINI_KEY }
    });
    const today = localDateString();
    const logContent = fs.readFileSync(path.join(logsDir, `stocksys-${today}.log`), 'utf8');
    assert.equal(logContent.includes(FAKE_OPENAI_KEY), false);
    assert.equal(logContent.includes(FAKE_GEMINI_KEY), false);

    const diagRes = await fetch(`${baseUrl}/api/system/diagnostic-report`, {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    const diagText = await diagRes.text();
    assert.ok(diagText.includes('Lectura IA: enabled=true | provider=gemini'));
    assert.equal(diagText.includes(FAKE_OPENAI_KEY), false);
    assert.equal(diagText.includes(FAKE_GEMINI_KEY), false);

    // 10. Regression checks: parseArsAmount formats, multi-page audit duplicate sum, and env-var key redaction
    assert.equal(parseArsAmount(2200.5), 2201);
    assert.equal(parseArsAmount('2200.00'), 2200);
    assert.equal(parseArsAmount('$2.200,00'), 2200);
    assert.equal(parseArsAmount('$15.400'), 15400);
    assert.equal(parseArsAmount('15.400'), 15400);
    assert.equal(parseArsAmount('1,250,000.00'), 1250000);

    const mockProds = [{ id: 1, code: 'CR', name: 'Carne Criolla', aliases: [], unitType: 'unit' }];
    const mergedAudit = reconcileAuditPasses(
      { items: [{ code: 'CR', boxes: 2, loose: 5 }, { code: 'CR', boxes: 1, loose: 3 }] },
      { items: [{ code: 'CR', boxes: 3, loose: 8 }] },
      mockProds,
      true
    );
    assert.equal(mergedAudit.length, 1);
    assert.equal(mergedAudit[0].boxes, 3);
    assert.equal(mergedAudit[0].loose, 8);
    assert.equal(mergedAudit[0].verifyStatus, 'verified');

    const redactedEnv = sanitizeString('OPENAI_API_KEY=custom_secret_value_123 GEMINI_API_KEY=other_secret_456');
    assert.equal(redactedEnv.includes('custom_secret_value_123'), false);
    assert.equal(redactedEnv.includes('other_secret_value_456'), false);
  } finally {
    await close();
    await new Promise((resolve) => mockAiServer.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.3.0: migration v5->v6, audit logs redaction, remote proxy auth/readOnly, restore backup, and remoteSupport WS', async () => {
  const { default: crypto } = await import('node:crypto');
  const { createRemoteSupportClient } = await import('../server/services/remoteSupport.js');
  const { applyPendingRestoreIfPresent, getSchemaVersion } = await import('../server/db/database.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocksys-v130-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const backupsDir = path.join(tmpDir, 'backups');
  const db = openDatabase(dbPath);
  seedDatabase(db);

  // 1. Verify schema v6 & audit_logs table exist
  assert.equal(getSchemaVersion(db), 6);
  const fkIssues = db.prepare('PRAGMA foreign_key_check').all();
  assert.equal(fkIssues.length, 0);

  const proxySecret = 'test-internal-proxy-secret-v130';
  const expressApp = createApp(db, {
    isDesktop: true,
    appVersion: '1.3.0',
    dbPath,
    backupsDir,
    internalProxySecret: proxySecret
  });
  const server = http.createServer(expressApp);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Minimal RFC6455 mock WebSocket server + backup endpoint for remoteSupport tests
  let lastHello = null;
  let lastBackupUpload = null;
  let serverSocket = null;
  const wsServerFrames = [];
  let wsMsgWaiters = [];

  function encodeWsTextFrame(str) {
    const payload = Buffer.from(str, 'utf8');
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x81;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    return Buffer.concat([header, payload]);
  }

  const mockRelay = http.createServer((req, res) => {
    if (req.url === '/api/client/backup' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        lastBackupUpload = {
          bytes: Buffer.concat(chunks).length,
          reason: req.headers['x-backup-reason'],
          installId: req.headers['x-install-id']
        };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, key: 'mock/test.db.gz.enc' }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  mockRelay.on('upgrade', (req, socket) => {
    serverSocket = socket;
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        let len = buf[1] & 0x7f;
        const masked = Boolean(buf[1] & 0x80);
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        const mask = masked ? buf.subarray(offset, offset + 4) : null;
        offset += maskLen;
        const payload = Buffer.from(buf.subarray(offset, offset + len));
        if (masked) {
          for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        }
        buf = buf.subarray(offset + len);
        if (opcode === 0x08) { socket.end(); return; }
        if (opcode === 0x01) {
          const parsed = JSON.parse(payload.toString('utf8'));
          if (parsed.type === 'hello') {
            lastHello = parsed;
            // Send server time shifted +10 minutes to test clockDriftWarning
            socket.write(encodeWsTextFrame(JSON.stringify({ type: 'hello_ack', serverTimeMs: Date.now() + 10 * 60 * 1000 })));
          }
          wsServerFrames.push(parsed);
          wsMsgWaiters = wsMsgWaiters.filter((fn) => !fn(parsed));
        }
      }
    });
  });

  await new Promise((r) => mockRelay.listen(0, '127.0.0.1', r));
  const relayPort = mockRelay.address().port;
  const relayUrl = `http://127.0.0.1:${relayPort}`;

  const remoteClient = createRemoteSupportClient({
    db,
    getLocalPort: () => port,
    internalProxySecret: proxySecret,
    backupsDir,
    appVersion: '1.3.0',
    relayUrlOverride: relayUrl,
    enrollSecret: 'test-enroll'
  });

  try {
    const reqJson = async (p, { method = 'GET', token, body, headers = {} } = {}) => {
      const r = await fetch(`${baseUrl}${p}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...headers
        },
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      const ct = r.headers.get('content-type') || '';
      const data = ct.includes('application/json') ? await r.json() : await r.text();
      return { status: r.status, data };
    };

    const waitForFrame = (pred, timeoutMs = 4000) => new Promise((resolve, reject) => {
      const existing = wsServerFrames.find(pred);
      if (existing) return resolve(existing);
      const t = setTimeout(() => reject(new Error('Timeout waiting for WS frame')), timeoutMs);
      wsMsgWaiters.push((m) => {
        if (pred(m)) { clearTimeout(t); resolve(m); return true; }
        return false;
      });
    });

    const loginRes = await reqJson('/api/auth/login', { method: 'POST', body: { pin: '1234' } });
    const token = loginRes.data.token;

    // 2. Spoofed remote headers without internalProxySecret MUST be rejected
    const spoofed = await reqJson('/api/auth/me', {
      headers: {
        'x-stocksys-proxy-secret': 'wrong-secret',
        'x-stocksys-remote-mode': 'support'
      }
    });
    assert.equal(spoofed.status, 401);

    // 3. Valid remote support headers authenticate as owner without local PIN
    const supportMe = await reqJson('/api/auth/me', {
      headers: {
        'x-stocksys-proxy-secret': proxySecret,
        'x-stocksys-remote-mode': 'support',
        'x-stocksys-remote-actor': 'Soporte Técnico',
        'x-stocksys-remote-shop-label': 'Local Test'
      }
    });
    assert.equal(supportMe.status, 200);
    assert.equal(supportMe.data.user.isRemote, true);
    assert.equal(supportMe.data.user.remoteMode, 'support');

    // 4. Read-only owner session blocks mutations with 403
    const roWrite = await reqJson('/api/settings/shop', {
      method: 'PUT',
      headers: {
        'x-stocksys-proxy-secret': proxySecret,
        'x-stocksys-remote-mode': 'owner',
        'x-stocksys-remote-readonly': '1',
        'x-stocksys-remote-actor': 'maria (Web)'
      },
      body: { name: 'Intento Bloqueado' }
    });
    assert.equal(roWrite.status, 403);

    // 5. Audit logs + catalog_version bump + strict redaction of PIN & API key
    const meta0 = await reqJson('/api/pos/meta', { token });
    const prods = (await reqJson('/api/products', { token })).data;
    const criolla = prods.find((p) => p.code === 'CR');

    await reqJson(`/api/products/${criolla.id}`, {
      method: 'PATCH',
      headers: {
        'x-stocksys-proxy-secret': proxySecret,
        'x-stocksys-remote-mode': 'support',
        'x-stocksys-remote-actor': 'Soporte Técnico'
      },
      body: { price: 3100 }
    });
    const meta1 = await reqJson('/api/pos/meta', { token });
    assert.ok(meta1.data.catalogVersion > meta0.data.catalogVersion);

    // Change owner user PIN & AI apiKey — neither secret may appear in audit_logs or CSV
    const SECRET_AI_KEY = 'sk-proj-ULTRASECRET-AUDIT-99999';
    const SECRET_NEW_PIN = '654321';
    const users = (await reqJson('/api/users', { token })).data;
    const ownerUser = users.find((u) => u.role === 'owner');
    await reqJson(`/api/users/${ownerUser.id}`, {
      method: 'PATCH',
      token,
      body: { pin: SECRET_NEW_PIN }
    });
    await reqJson('/api/settings/ai', {
      method: 'PUT',
      token,
      body: { enabled: true, provider: 'openai', apiKey: SECRET_AI_KEY }
    });

    const auditRes = await reqJson('/api/audit-logs', { token });
    assert.ok(auditRes.data.total >= 3);
    const prodAudit = auditRes.data.items.find((i) => i.entityType === 'product' && i.origin === 'remote_support');
    assert.ok(prodAudit);
    assert.ok(prodAudit.changes.some((c) => c.label === 'Precio' && c.after === '3100'));

    const allAuditJson = JSON.stringify(auditRes.data);
    assert.equal(allAuditJson.includes(SECRET_AI_KEY), false);
    assert.equal(allAuditJson.includes(SECRET_NEW_PIN), false);

    const csvRes = await fetch(`${baseUrl}/api/audit-logs/export.csv`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const csvText = await csvRes.text();
    assert.equal(csvRes.status, 200);
    assert.ok(csvText.includes('Fecha;Usuario;Origen'));
    assert.equal(csvText.includes(SECRET_AI_KEY), false);
    assert.equal(csvText.includes(SECRET_NEW_PIN), false);

    // 6. Remote reset requires exact confirmShopName
    const badReset = await reqJson('/api/system/reset', {
      method: 'POST',
      headers: {
        'x-stocksys-proxy-secret': proxySecret,
        'x-stocksys-remote-mode': 'support'
      },
      body: { mode: 'day0', confirmShopName: 'Otro Local' }
    });
    assert.equal(badReset.status, 400);

    // 7. Restore backup: rejects corrupt bytes, accepts valid SQLite .db, swaps on reopen
    const badRestore = await reqJson('/api/system/restore-backup', {
      method: 'POST',
      token,
      body: { fileName: 'fake.db', base64: Buffer.from('not a sqlite file'.repeat(100)).toString('base64'), pin: SECRET_NEW_PIN }
    });
    assert.equal(badRestore.status, 400);

    const validSnapPath = path.join(tmpDir, 'valid-source.db');
    db.exec(`VACUUM INTO '${validSnapPath.replace(/'/g, "''")}';`);
    const validBase64 = fs.readFileSync(validSnapPath).toString('base64');
    const okRestore = await reqJson('/api/system/restore-backup', {
      method: 'POST',
      token,
      body: { fileName: 'valid-source.db', base64: validBase64, pin: SECRET_NEW_PIN }
    });
    assert.equal(okRestore.status, 200);
    assert.ok(fs.existsSync(path.join(tmpDir, 'pending-restore.db')));

    const swapDbPath = path.join(tmpDir, 'swap-target.db');
    fs.writeFileSync(swapDbPath, 'old-db-bytes');
    fs.copyFileSync(path.join(tmpDir, 'pending-restore.db'), path.join(tmpDir, 'pending-restore-copy.db'));
    // Test applyPendingRestoreIfPresent directly on temp dir
    const swapDir = path.join(tmpDir, 'swapdir');
    fs.mkdirSync(swapDir, { recursive: true });
    fs.writeFileSync(path.join(swapDir, 'stocksys.db'), 'old-db');
    fs.copyFileSync(validSnapPath, path.join(swapDir, 'pending-restore.db'));
    const swapped = applyPendingRestoreIfPresent(path.join(swapDir, 'stocksys.db'), path.join(swapDir, 'backups'));
    assert.equal(swapped.restored, true);
    assert.ok(swapped.backupFileName);
    assert.equal(fs.existsSync(path.join(swapDir, 'pending-restore.db')), false);

    // 8. remoteSupport WebSocket client: hello, clockDriftWarning, HTTP proxy, chat, cloud backup, disable
    remoteClient.start();
    await waitForFrame((m) => m.type === 'hello');
    assert.equal(lastHello.enrollSecret, 'test-enroll');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(remoteClient.getStatus().connected, true);
    assert.equal(remoteClient.getStatus().clockDriftWarning, true);

    // Proxy HTTP request over WS
    serverSocket.write(encodeWsTextFrame(JSON.stringify({
      type: 'http_req',
      reqId: 'r1',
      method: 'GET',
      path: '/api/health',
      remoteContext: { mode: 'support', actorName: 'Soporte Test' }
    })));
    const proxyResFrame = await waitForFrame((m) => m.type === 'http_res' && m.reqId === 'r1');
    assert.equal(proxyResFrame.status, 200);
    assert.equal(JSON.parse(Buffer.from(proxyResFrame.bodyBase64, 'base64').toString('utf8')).ok, true);
    assert.equal(remoteClient.getStatus().supportSessionActive, true);

    // Chat open -> admin msg -> client reply -> close
    serverSocket.write(encodeWsTextFrame(JSON.stringify({ type: 'chat_open', sessionId: 'c1', adminName: 'Fran' })));
    serverSocket.write(encodeWsTextFrame(JSON.stringify({ type: 'chat_msg', sessionId: 'c1', id: 'm1', sender: 'admin', text: 'Hola, te ayudo?', ts: Date.now() })));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(remoteClient.getStatus().chat.open, true);
    assert.equal(remoteClient.getStatus().chat.unreadCount, 1);
    const replyRes = remoteClient.sendSupportChatMessage('Sí gracias!', { name: 'María' });
    assert.equal(replyRes.ok, true);
    await waitForFrame((m) => m.type === 'chat_msg' && m.sender === 'client' && m.text === 'Sí gracias!');
    serverSocket.write(encodeWsTextFrame(JSON.stringify({ type: 'chat_close' })));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(remoteClient.getStatus().chat.open, false);

    // Cloud backup upload
    const bkRes = await remoteClient.uploadCloudBackup('manual');
    assert.equal(bkRes.ok, true);
    assert.ok(lastBackupUpload && lastBackupUpload.bytes > 500);
    assert.equal(lastBackupUpload.reason, 'manual');

    // Disabling remoteSupportEnabled disconnects immediately
    remoteClient.applySystemSettings({ remoteSupportEnabled: false });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(remoteClient.getStatus().connected, false);
  } finally {
    remoteClient.stop();
    await new Promise((r) => mockRelay.close(r));
    await new Promise((r) => server.close(r));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
