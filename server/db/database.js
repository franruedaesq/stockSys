import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..', '..');
export const DEFAULT_DB_PATH = path.join(ROOT_DIR, 'data', 'stocksys.db');

export const CURRENT_SCHEMA_VERSION = 2;

export function getSchemaVersion(db) {
  const row = db.prepare('PRAGMA user_version;').get();
  return row ? Number(row.user_version) : 0;
}

export function openDatabase(dbPath = process.env.STOCKSYS_DB_PATH || DEFAULT_DB_PATH) {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
  }

  migrate(db, dbPath);
  return db;
}

export function migrate(db, dbPath = ':memory:') {
  const isMemory = !dbPath || dbPath === ':memory:';
  const existingTables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
  );
  const hadData = existingTables.has('products') && (
    db.prepare('SELECT COUNT(*) AS c FROM products').get().c > 0
    || db.prepare('SELECT COUNT(*) AS c FROM orders').get().c > 0
  );

  // Version 1: Base schema (idempotent CREATE TABLE IF NOT EXISTS)
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'employee')),
      pin_hash TEXT NOT NULL,
      can_manage_stock INTEGER NOT NULL DEFAULT 1,
      can_cancel_orders INTEGER NOT NULL DEFAULT 0,
      can_configure_pos INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      color_hex TEXT NOT NULL DEFAULT '#DC2626',
      bg_hex TEXT NOT NULL DEFAULT '#FEF2F2',
      border_hex TEXT NOT NULL DEFAULT '#FECACA',
      sort_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER NOT NULL,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL CHECK (price >= 0),
      stock INTEGER NOT NULL DEFAULT 0,
      low_stock_threshold INTEGER NOT NULL DEFAULT 5,
      track_stock INTEGER NOT NULL DEFAULT 1,
      is_best_seller INTEGER NOT NULL DEFAULT 0,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (category_id) REFERENCES categories(id)
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      user_id INTEGER,
      order_id INTEGER,
      type TEXT NOT NULL CHECK (type IN ('in', 'sale', 'waste', 'adjustment', 'cancel_return')),
      qty_delta INTEGER NOT NULL,
      unit_mode TEXT NOT NULL DEFAULT 'unit' CHECK (unit_mode IN ('unit', 'dozen')),
      raw_qty INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      stock_after INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (product_id) REFERENCES products(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS cash_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      opened_by INTEGER NOT NULL,
      closed_by INTEGER,
      opened_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      closed_at TEXT,
      opening_cash INTEGER NOT NULL DEFAULT 0,
      expected_cash INTEGER,
      counted_cash INTEGER,
      difference INTEGER,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
      notes TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (opened_by) REFERENCES users(id),
      FOREIGN KEY (closed_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS cash_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      amount INTEGER NOT NULL CHECK (amount > 0),
      category TEXT NOT NULL CHECK (category IN ('proveedor', 'insumos', 'retiro', 'delivery', 'otro')),
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (session_id) REFERENCES cash_sessions(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number INTEGER NOT NULL UNIQUE,
      session_id INTEGER,
      user_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'in_oven' CHECK (status IN ('in_oven', 'delivered', 'cancelled')),
      cooking TEXT NOT NULL DEFAULT 'Horneadas' CHECK (cooking IN ('Horneadas', 'Crudas')),
      customer_name TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      subtotal INTEGER NOT NULL DEFAULT 0,
      discount INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('Efectivo', 'Transferencia / QR', 'Tarjeta', 'Mixto')),
      payment_breakdown_json TEXT NOT NULL DEFAULT '{}',
      cash_paid INTEGER NOT NULL DEFAULT 0,
      change_amount INTEGER NOT NULL DEFAULT 0,
      cancel_reason TEXT NOT NULL DEFAULT '',
      cancelled_by INTEGER,
      cancelled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      delivered_at TEXT,
      FOREIGN KEY (session_id) REFERENCES cash_sessions(id),
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (cancelled_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      product_name TEXT NOT NULL,
      product_code TEXT NOT NULL,
      unit_price INTEGER NOT NULL,
      qty INTEGER NOT NULL CHECK (qty > 0),
      subtotal INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id)
    );

    CREATE TABLE IF NOT EXISTS promo_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category_id INTEGER,
      min_qty INTEGER NOT NULL CHECK (min_qty >= 2),
      discount_type TEXT NOT NULL CHECK (discount_type IN ('fixed_total', 'percent', 'per_unit')),
      discount_value INTEGER NOT NULL CHECK (discount_value >= 0),
      active INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (category_id) REFERENCES categories(id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_product_date ON stock_movements(product_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
    CREATE INDEX IF NOT EXISTS idx_orders_session ON orders(session_id);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
    CREATE INDEX IF NOT EXISTS idx_cash_expenses_session ON cash_expenses(session_id);
  `);

  // Idempotent migration for existing databases missing users.can_configure_pos
  const userCols = db.prepare('PRAGMA table_info(users)').all();
  if (!userCols.some((c) => c.name === 'can_configure_pos')) {
    db.exec("ALTER TABLE users ADD COLUMN can_configure_pos INTEGER NOT NULL DEFAULT 0;");
    db.exec("UPDATE users SET can_configure_pos = 1 WHERE role = 'owner';");
  }

  let version = getSchemaVersion(db);
  if (version < 1) {
    db.exec('PRAGMA user_version = 1;');
    version = 1;
  }

  // Version 2: Multi-local, boxes, consignment cost snapshot, freezer tracking, box templates
  if (version < 2) {
    if (!isMemory && hadData) {
      createBackupSnapshot(db, path.join(path.dirname(dbPath), 'backups'), 'pre-migrate-v2', 10);
    }

    const prevFk = db.prepare('PRAGMA foreign_keys;').get();
    const fkOn = prevFk ? Number(prevFk.foreign_keys) === 1 : true;
    if (fkOn) db.exec('PRAGMA foreign_keys = OFF;');

    try {
      runInTransaction(db, () => {
        // Categories: default_units_per_box
        const catCols = db.prepare('PRAGMA table_info(categories)').all();
        if (!catCols.some((c) => c.name === 'default_units_per_box')) {
          db.exec('ALTER TABLE categories ADD COLUMN default_units_per_box INTEGER NOT NULL DEFAULT 48;');
          db.exec("UPDATE categories SET default_units_per_box = 10 WHERE LOWER(slug) = 'pizzas';");
          db.exec("UPDATE categories SET default_units_per_box = 6 WHERE LOWER(slug) = 'bebidas';");
        }

        // Products: units_per_box, franchise_cost, target_stock, is_consignment, uses_freezer, barcode
        const prodCols = db.prepare('PRAGMA table_info(products)').all();
        const prodNames = new Set(prodCols.map((c) => c.name));
        if (!prodNames.has('units_per_box')) {
          db.exec('ALTER TABLE products ADD COLUMN units_per_box INTEGER;');
        }
        if (!prodNames.has('franchise_cost')) {
          db.exec('ALTER TABLE products ADD COLUMN franchise_cost INTEGER NOT NULL DEFAULT 0;');
        }
        if (!prodNames.has('target_stock')) {
          db.exec('ALTER TABLE products ADD COLUMN target_stock INTEGER NOT NULL DEFAULT 0;');
        }
        if (!prodNames.has('is_consignment')) {
          db.exec('ALTER TABLE products ADD COLUMN is_consignment INTEGER NOT NULL DEFAULT 1;');
          db.exec(`
            UPDATE products
            SET is_consignment = 0
            WHERE category_id IN (SELECT id FROM categories WHERE LOWER(slug) = 'bebidas');
          `);
        }
        if (!prodNames.has('uses_freezer')) {
          db.exec('ALTER TABLE products ADD COLUMN uses_freezer INTEGER NOT NULL DEFAULT 1;');
          db.exec(`
            UPDATE products
            SET uses_freezer = 0
            WHERE category_id IN (SELECT id FROM categories WHERE LOWER(slug) = 'bebidas');
          `);
        }
        if (!prodNames.has('barcode')) {
          db.exec("ALTER TABLE products ADD COLUMN barcode TEXT NOT NULL DEFAULT '';");
        }

        // Order items: historical unit_cost snapshot
        const oiCols = db.prepare('PRAGMA table_info(order_items)').all();
        if (!oiCols.some((c) => c.name === 'unit_cost')) {
          db.exec('ALTER TABLE order_items ADD COLUMN unit_cost INTEGER NOT NULL DEFAULT 0;');
        }

        // Stock movements: expand unit_mode CHECK to include 'box' and add units_per_box_used
        const smSqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'stock_movements'").get();
        const smCols = db.prepare('PRAGMA table_info(stock_movements)').all();
        const needsSmRebuild = !smCols.some((c) => c.name === 'units_per_box_used')
          || !(smSqlRow?.sql || '').includes("'box'");
        if (needsSmRebuild) {
          db.exec(`
            CREATE TABLE stock_movements_v2 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              product_id INTEGER NOT NULL,
              user_id INTEGER,
              order_id INTEGER,
              type TEXT NOT NULL CHECK (type IN ('in', 'sale', 'waste', 'adjustment', 'cancel_return')),
              qty_delta INTEGER NOT NULL,
              unit_mode TEXT NOT NULL DEFAULT 'unit' CHECK (unit_mode IN ('unit', 'dozen', 'box')),
              raw_qty INTEGER NOT NULL DEFAULT 0,
              units_per_box_used INTEGER NOT NULL DEFAULT 1,
              reason TEXT NOT NULL DEFAULT '',
              note TEXT NOT NULL DEFAULT '',
              stock_after INTEGER NOT NULL,
              created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
              FOREIGN KEY (product_id) REFERENCES products(id),
              FOREIGN KEY (user_id) REFERENCES users(id)
            );
          `);
          const hasUpb = smCols.some((c) => c.name === 'units_per_box_used');
          db.exec(`
            INSERT INTO stock_movements_v2 (
              id, product_id, user_id, order_id, type, qty_delta,
              unit_mode, raw_qty, units_per_box_used, reason, note, stock_after, created_at
            )
            SELECT
              id, product_id, user_id, order_id, type, qty_delta,
              unit_mode, raw_qty, ${hasUpb ? 'units_per_box_used' : '1'}, reason, note, stock_after, created_at
            FROM stock_movements;
          `);
          db.exec('DROP TABLE stock_movements;');
          db.exec('ALTER TABLE stock_movements_v2 RENAME TO stock_movements;');
          db.exec('CREATE INDEX IF NOT EXISTS idx_stock_movements_product_date ON stock_movements(product_id, created_at);');
        }

        // Box templates (Caja Surtida)
        db.exec(`
          CREATE TABLE IF NOT EXISTS box_templates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            code TEXT NOT NULL UNIQUE,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
          );

          CREATE TABLE IF NOT EXISTS box_template_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            template_id INTEGER NOT NULL,
            product_id INTEGER NOT NULL,
            qty INTEGER NOT NULL CHECK (qty > 0),
            FOREIGN KEY (template_id) REFERENCES box_templates(id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
          );

          CREATE INDEX IF NOT EXISTS idx_box_template_items_tpl ON box_template_items(template_id);
        `);

        db.exec('PRAGMA user_version = 2;');
      });
    } finally {
      if (fkOn) db.exec('PRAGMA foreign_keys = ON;');
    }
  }
}

export function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if connection already reset
    }
    throw err;
  }
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json);
  } catch {
    return fallback;
  }
}

export function setSetting(db, key, value) {
  const json = JSON.stringify(value);
  db.prepare(`
    INSERT INTO settings (key, value_json, updated_at)
    VALUES (?, ?, datetime('now', 'localtime'))
    ON CONFLICT(key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at
  `).run(key, json);
  return value;
}

export function localDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function localTimestamp(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${localDateString(date)} ${hh}:${mm}:${ss}`;
}

export function createBackupSnapshot(db, backupsDir, reason = 'manual', maxKeep = 10) {
  fs.mkdirSync(backupsDir, { recursive: true });
  const now = new Date();
  const stamp = `${localDateString(now)}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}-${String(now.getSeconds()).padStart(2, '0')}`;
  const safeReason = String(reason || 'manual').replace(/[^a-zA-Z0-9_-]/g, '');
  const fileName = `stocksys-${safeReason}-${stamp}-${String(now.getMilliseconds()).padStart(3, '0')}.db`;
  const filePath = path.join(backupsDir, fileName);
  const safePath = filePath.replace(/'/g, "''");

  db.exec(`VACUUM INTO '${safePath}';`);
  const bytes = fs.statSync(filePath).size;

  // Rotate older backups for the same reason prefix to keep disk tidy
  const prefix = `stocksys-${safeReason}-`;
  const matching = fs.readdirSync(backupsDir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.db'))
    .sort()
    .reverse();

  for (const oldFile of matching.slice(maxKeep)) {
    try {
      fs.unlinkSync(path.join(backupsDir, oldFile));
    } catch {
      // Ignore cleanup errors
    }
  }

  return { filePath, fileName, bytes };
}
