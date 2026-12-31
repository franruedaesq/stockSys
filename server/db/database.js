import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..', '..');
export const DEFAULT_DB_PATH = path.join(ROOT_DIR, 'data', 'stocksys.db');

export const CURRENT_SCHEMA_VERSION = 6;

let dbLogger = null;
export function setDbLogger(logger) {
  dbLogger = logger || null;
}

export function roundQty(n) {
  return Math.round(Number(n || 0) * 1000) / 1000;
}

export function getSchemaVersion(db) {
  const row = db.prepare('PRAGMA user_version;').get();
  return row ? Number(row.user_version) : 0;
}

export function applyPendingRestoreIfPresent(dbPath, backupsDir) {
  if (!dbPath || dbPath === ':memory:') return { restored: false };
  const dir = path.dirname(dbPath);
  const pendingPath = path.join(dir, 'pending-restore.db');
  if (!fs.existsSync(pendingPath)) return { restored: false };

  let backupFileName = null;
  if (fs.existsSync(dbPath)) {
    fs.mkdirSync(backupsDir, { recursive: true });
    const now = new Date();
    const stamp = `${localDateString(now)}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}-${String(now.getSeconds()).padStart(2, '0')}`;
    backupFileName = `stocksys-pre-restore-${stamp}-${String(now.getMilliseconds()).padStart(3, '0')}.db`;
    fs.copyFileSync(dbPath, path.join(backupsDir, backupFileName));
  }

  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${dbPath}${suffix}`;
    if (fs.existsSync(sidecar)) {
      try { fs.unlinkSync(sidecar); } catch { /* ignore */ }
    }
  }

  fs.renameSync(pendingPath, dbPath);
  return { restored: true, backupFileName };
}

export function openDatabase(dbPath = process.env.STOCKSYS_DB_PATH || DEFAULT_DB_PATH) {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    applyPendingRestoreIfPresent(dbPath, path.join(path.dirname(dbPath), 'backups'));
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
  const startVersion = version;
  if (version < 1) {
    db.exec('PRAGMA user_version = 1;');
    version = 1;
  }

  // Version 2: Multi-local, boxes, consignment cost snapshot, freezer tracking, box templates
  if (version < 2) {
    if (!isMemory && hadData) {
      try {
        createBackupSnapshot(db, path.join(path.dirname(dbPath), 'backups'), 'pre-migrate-v2', 10);
      } catch (err) {
        dbLogger?.error('db', `Falló backup pre-migrate-v2: ${err.message}`, { stack: err.stack });
        throw err;
      }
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
        version = 2;
      });
    } finally {
      if (fkOn) db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  // Version 3: REAL quantities/stock, unit_type, remito metadata, payment_accounts, sales_channels, optional module flags
  if (version < 3) {
    if (!isMemory && hadData) {
      createBackupSnapshot(db, path.join(path.dirname(dbPath), 'backups'), 'pre-migrate-v3', 10);
    }

    const prevFk = db.prepare('PRAGMA foreign_keys;').get();
    const fkOn = prevFk ? Number(prevFk.foreign_keys) === 1 : true;
    if (fkOn) db.exec('PRAGMA foreign_keys = OFF;');

    try {
      runInTransaction(db, () => {
        // Rebuild products: stock, low_stock_threshold, target_stock -> REAL + unit_type
        const prodCols = new Set(db.prepare('PRAGMA table_info(products)').all().map((c) => c.name));
        db.exec(`
          CREATE TABLE products_v3 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            category_id INTEGER NOT NULL,
            code TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            price INTEGER NOT NULL CHECK (price >= 0),
            franchise_cost INTEGER NOT NULL DEFAULT 0,
            target_stock REAL NOT NULL DEFAULT 0,
            units_per_box INTEGER,
            is_consignment INTEGER NOT NULL DEFAULT 1,
            uses_freezer INTEGER NOT NULL DEFAULT 1,
            barcode TEXT NOT NULL DEFAULT '',
            unit_type TEXT NOT NULL DEFAULT 'unit' CHECK (unit_type IN ('unit', 'kg')),
            stock REAL NOT NULL DEFAULT 0,
            low_stock_threshold REAL NOT NULL DEFAULT 5,
            track_stock INTEGER NOT NULL DEFAULT 1,
            is_best_seller INTEGER NOT NULL DEFAULT 0,
            aliases_json TEXT NOT NULL DEFAULT '[]',
            sort_order INTEGER NOT NULL DEFAULT 0,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (category_id) REFERENCES categories(id)
          );
        `);
        db.exec(`
          INSERT INTO products_v3 (
            id, category_id, code, name, description, price, franchise_cost, target_stock,
            units_per_box, is_consignment, uses_freezer, barcode, unit_type, stock,
            low_stock_threshold, track_stock, is_best_seller, aliases_json, sort_order, active,
            created_at, updated_at
          )
          SELECT
            id, category_id, code, name, description, price,
            ${prodCols.has('franchise_cost') ? 'franchise_cost' : '0'},
            ${prodCols.has('target_stock') ? 'target_stock' : '0'},
            ${prodCols.has('units_per_box') ? 'units_per_box' : 'NULL'},
            ${prodCols.has('is_consignment') ? 'is_consignment' : '1'},
            ${prodCols.has('uses_freezer') ? 'uses_freezer' : '1'},
            ${prodCols.has('barcode') ? 'barcode' : "''"},
            ${prodCols.has('unit_type') ? 'unit_type' : "'unit'"},
            stock, low_stock_threshold, track_stock, is_best_seller, aliases_json, sort_order, active,
            created_at, updated_at
          FROM products;
        `);
        db.exec('DROP TABLE products;');
        db.exec('ALTER TABLE products_v3 RENAME TO products;');
        db.exec('CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);');

        // Rebuild stock_movements: qty_delta, raw_qty, stock_after -> REAL + remito metadata
        const smCols = new Set(db.prepare('PRAGMA table_info(stock_movements)').all().map((c) => c.name));
        db.exec(`
          CREATE TABLE stock_movements_v3 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id INTEGER NOT NULL,
            user_id INTEGER,
            order_id INTEGER,
            type TEXT NOT NULL CHECK (type IN ('in', 'sale', 'waste', 'adjustment', 'cancel_return')),
            qty_delta REAL NOT NULL,
            unit_mode TEXT NOT NULL DEFAULT 'unit' CHECK (unit_mode IN ('unit', 'dozen', 'box')),
            raw_qty REAL NOT NULL DEFAULT 0,
            units_per_box_used INTEGER NOT NULL DEFAULT 1,
            remito_number TEXT NOT NULL DEFAULT '',
            supplier TEXT NOT NULL DEFAULT '',
            remito_date TEXT NOT NULL DEFAULT '',
            reason TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            stock_after REAL NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (product_id) REFERENCES products(id),
            FOREIGN KEY (user_id) REFERENCES users(id)
          );
        `);
        db.exec(`
          INSERT INTO stock_movements_v3 (
            id, product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty,
            units_per_box_used, remito_number, supplier, remito_date, reason, note, stock_after, created_at
          )
          SELECT
            id, product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty,
            ${smCols.has('units_per_box_used') ? 'units_per_box_used' : '1'},
            ${smCols.has('remito_number') ? 'remito_number' : "''"},
            ${smCols.has('supplier') ? 'supplier' : "''"},
            ${smCols.has('remito_date') ? 'remito_date' : "''"},
            reason, note, stock_after, created_at
          FROM stock_movements;
        `);
        db.exec('DROP TABLE stock_movements;');
        db.exec('ALTER TABLE stock_movements_v3 RENAME TO stock_movements;');
        db.exec('CREATE INDEX IF NOT EXISTS idx_stock_movements_product_date ON stock_movements(product_id, created_at);');

        // Rebuild order_items: qty -> REAL + unit_type
        const oiCols = new Set(db.prepare('PRAGMA table_info(order_items)').all().map((c) => c.name));
        db.exec(`
          CREATE TABLE order_items_v3 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL,
            product_id INTEGER NOT NULL,
            product_name TEXT NOT NULL,
            product_code TEXT NOT NULL,
            unit_price INTEGER NOT NULL,
            unit_cost INTEGER NOT NULL DEFAULT 0,
            qty REAL NOT NULL CHECK (qty > 0),
            unit_type TEXT NOT NULL DEFAULT 'unit',
            subtotal INTEGER NOT NULL,
            FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products(id)
          );
        `);
        db.exec(`
          INSERT INTO order_items_v3 (
            id, order_id, product_id, product_name, product_code, unit_price, unit_cost, qty, unit_type, subtotal
          )
          SELECT
            id, order_id, product_id, product_name, product_code, unit_price,
            ${oiCols.has('unit_cost') ? 'unit_cost' : '0'},
            qty,
            ${oiCols.has('unit_type') ? 'unit_type' : "'unit'"},
            subtotal
          FROM order_items;
        `);
        db.exec('DROP TABLE order_items;');
        db.exec('ALTER TABLE order_items_v3 RENAME TO order_items;');
        db.exec('CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);');

        // Rebuild box_template_items: qty -> REAL
        db.exec(`
          CREATE TABLE box_template_items_v3 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            template_id INTEGER NOT NULL,
            product_id INTEGER NOT NULL,
            qty REAL NOT NULL CHECK (qty > 0),
            FOREIGN KEY (template_id) REFERENCES box_templates(id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
          );
        `);
        db.exec(`
          INSERT INTO box_template_items_v3 (id, template_id, product_id, qty)
          SELECT id, template_id, product_id, qty FROM box_template_items;
        `);
        db.exec('DROP TABLE box_template_items;');
        db.exec('ALTER TABLE box_template_items_v3 RENAME TO box_template_items;');
        db.exec('CREATE INDEX IF NOT EXISTS idx_box_template_items_tpl ON box_template_items(template_id);');

        // Multi-account transfer table (free mode now, provider/config_json prepared for future MP)
        db.exec(`
          CREATE TABLE IF NOT EXISTS payment_accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            alias TEXT NOT NULL DEFAULT '',
            cbu TEXT NOT NULL DEFAULT '',
            monthly_limit INTEGER NOT NULL DEFAULT 0,
            static_qr TEXT NOT NULL DEFAULT '',
            provider TEXT NOT NULL DEFAULT 'manual_transfer' CHECK (provider IN ('manual_transfer', 'mercadopago')),
            config_json TEXT NOT NULL DEFAULT '{}',
            sort_order INTEGER NOT NULL DEFAULT 0,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
          );
        `);

        // Sales channels table
        db.exec(`
          CREATE TABLE IF NOT EXISTS sales_channels (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            adjustment_percent REAL NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
          );
        `);

        // Orders: payment account snapshot + sales channel snapshot
        const ordCols = new Set(db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name));
        const ordAdditions = [
          ['payment_account_id', 'INTEGER'],
          ['payment_account_name', "TEXT NOT NULL DEFAULT ''"],
          ['payment_account_alias', "TEXT NOT NULL DEFAULT ''"],
          ['payment_account_cbu', "TEXT NOT NULL DEFAULT ''"],
          ['payment_account_qr', "TEXT NOT NULL DEFAULT ''"],
          ['payment_account_amount', 'INTEGER NOT NULL DEFAULT 0'],
          ['channel_id', 'INTEGER'],
          ['channel_name', "TEXT NOT NULL DEFAULT 'Mostrador'"],
          ['channel_adjustment_percent', 'REAL NOT NULL DEFAULT 0'],
          ['channel_adjustment_amount', 'INTEGER NOT NULL DEFAULT 0']
        ];
        for (const [col, def] of ordAdditions) {
          if (!ordCols.has(col)) {
            db.exec(`ALTER TABLE orders ADD COLUMN ${col} ${def};`);
          }
        }
        db.exec('CREATE INDEX IF NOT EXISTS idx_orders_payment_account ON orders(payment_account_id, created_at);');

        // Enable allowNegativeStock: true on existing DBs and default the 4 new optional modules to false
        const posRow = db.prepare("SELECT value_json FROM settings WHERE key = 'pos'").get();
        if (posRow) {
          try {
            const posCfg = JSON.parse(posRow.value_json || '{}');
            const updatedPos = {
              ...posCfg,
              allowNegativeStock: true,
              enableMultiAccounts: posCfg.enableMultiAccounts === true ? true : false,
              enableBarcodeScanner: posCfg.enableBarcodeScanner === true ? true : false,
              enableSalesChannels: posCfg.enableSalesChannels === true ? true : false,
              enableDecimalQty: posCfg.enableDecimalQty === true ? true : false
            };
            db.prepare("UPDATE settings SET value_json = ?, updated_at = datetime('now', 'localtime') WHERE key = 'pos'")
              .run(JSON.stringify(updatedPos));
          } catch {
            // Keep existing value if unparseable
          }
        }

        db.exec('PRAGMA user_version = 3;');
        version = 3;
      });
    } finally {
      if (fkOn) db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  // Version 4: scheduled_orders, day_events, customers, stock_receipts, combos, fiscal_invoices
  if (version < 4) {
    if (!isMemory && hadData) {
      try {
        createBackupSnapshot(db, path.join(path.dirname(dbPath), 'backups'), 'pre-migrate-v4', 10);
      } catch (err) {
        dbLogger?.error('db', `Falló backup pre-migrate-v4: ${err.message}`, { stack: err.stack });
        throw err;
      }
    }

    runInTransaction(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS scheduled_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_name TEXT NOT NULL DEFAULT '',
          customer_phone TEXT NOT NULL DEFAULT '',
          pickup_date TEXT NOT NULL,
          pickup_time TEXT NOT NULL,
          cooking TEXT NOT NULL DEFAULT 'Horneadas' CHECK (cooking IN ('Horneadas', 'Crudas')),
          note TEXT NOT NULL DEFAULT '',
          items_json TEXT NOT NULL DEFAULT '[]',
          total INTEGER NOT NULL DEFAULT 0,
          payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('paid', 'pending')),
          payment_method TEXT NOT NULL DEFAULT 'Efectivo',
          status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'sent_to_oven', 'cancelled')),
          order_id INTEGER,
          user_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );

        CREATE TABLE IF NOT EXISTS day_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_date TEXT NOT NULL,
          tag TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          user_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
          UNIQUE(event_date, tag)
        );

        CREATE TABLE IF NOT EXISTS customers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          phone TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          stamps_count INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );

        CREATE TABLE IF NOT EXISTS stock_receipts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          remito_number TEXT NOT NULL DEFAULT '',
          supplier TEXT NOT NULL DEFAULT '',
          remito_date TEXT NOT NULL DEFAULT '',
          total_amount INTEGER NOT NULL DEFAULT 0,
          payment_status TEXT NOT NULL DEFAULT 'paid' CHECK (payment_status IN ('paid', 'pending')),
          paid_at TEXT,
          note TEXT NOT NULL DEFAULT '',
          user_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );

        CREATE TABLE IF NOT EXISTS combos (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          code TEXT NOT NULL UNIQUE,
          price INTEGER NOT NULL CHECK (price >= 0),
          description TEXT NOT NULL DEFAULT '',
          special_surcharge INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
        );

        CREATE TABLE IF NOT EXISTS combo_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          combo_id INTEGER NOT NULL,
          product_id INTEGER,
          category_id INTEGER,
          qty REAL NOT NULL CHECK (qty > 0),
          FOREIGN KEY (combo_id) REFERENCES combos(id) ON DELETE CASCADE,
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS fiscal_invoices (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_id INTEGER NOT NULL,
          invoice_type TEXT NOT NULL DEFAULT 'C',
          point_of_sale INTEGER NOT NULL DEFAULT 1,
          invoice_number INTEGER NOT NULL DEFAULT 0,
          customer_doc_type TEXT NOT NULL DEFAULT 'CF',
          customer_doc_number TEXT NOT NULL DEFAULT '',
          cae TEXT NOT NULL DEFAULT '',
          cae_due_date TEXT NOT NULL DEFAULT '',
          qr_payload TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending',
          raw_response_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
          FOREIGN KEY (order_id) REFERENCES orders(id)
        );
      `);

      const ordCols = new Set(db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name));
      if (!ordCols.has('customer_id')) {
        db.exec('ALTER TABLE orders ADD COLUMN customer_id INTEGER;');
      }

      const smCols = new Set(db.prepare('PRAGMA table_info(stock_movements)').all().map((c) => c.name));
      if (!smCols.has('receipt_id')) {
        db.exec('ALTER TABLE stock_movements ADD COLUMN receipt_id INTEGER;');
      }

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_scheduled_orders_date ON scheduled_orders(status, pickup_date, pickup_time);
        CREATE INDEX IF NOT EXISTS idx_day_events_date ON day_events(event_date);
        CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
        CREATE INDEX IF NOT EXISTS idx_stock_receipts_status ON stock_receipts(payment_status, supplier);
        CREATE INDEX IF NOT EXISTS idx_fiscal_invoices_order ON fiscal_invoices(order_id);
        CREATE INDEX IF NOT EXISTS idx_combo_items_combo ON combo_items(combo_id);
      `);

      db.exec('PRAGMA user_version = 4;');
      version = 4;
    });
  }

  // Version 5: Smart promos (packs, product groups, weekdays, payment filter), separate promo/manual discounts,
  // employee discount/outflow permission (can_apply_discounts)
  if (version < 5) {
    if (!isMemory && hadData) {
      try {
        createBackupSnapshot(db, path.join(path.dirname(dbPath), 'backups'), 'pre-migrate-v5', 10);
      } catch (err) {
        dbLogger?.error('db', `Falló backup pre-migrate-v5: ${err.message}`, { stack: err.stack });
        throw err;
      }
    }

    const prevFk = db.prepare('PRAGMA foreign_keys;').get();
    const fkOn = prevFk ? Number(prevFk.foreign_keys) === 1 : true;
    if (fkOn) db.exec('PRAGMA foreign_keys = OFF;');

    try {
      runInTransaction(db, () => {
        // 1. Users: can_apply_discounts permission (always 1 for owner, 0 by default for employee)
        const uCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
        if (!uCols.has('can_apply_discounts')) {
          db.exec('ALTER TABLE users ADD COLUMN can_apply_discounts INTEGER NOT NULL DEFAULT 0;');
          db.exec("UPDATE users SET can_apply_discounts = 1 WHERE role = 'owner';");
        }

        // 2. Orders: separate automatic promo discount vs manual discount + reason/label
        const ordCols = new Set(db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name));
        const ordAdditions = [
          ['promo_discount', 'INTEGER NOT NULL DEFAULT 0'],
          ['promo_label', "TEXT NOT NULL DEFAULT ''"],
          ['manual_discount', 'INTEGER NOT NULL DEFAULT 0'],
          ['manual_discount_type', "TEXT NOT NULL DEFAULT ''"],
          ['manual_discount_value', 'REAL NOT NULL DEFAULT 0'],
          ['manual_discount_reason', "TEXT NOT NULL DEFAULT ''"]
        ];
        for (const [col, def] of ordAdditions) {
          if (!ordCols.has(col)) {
            db.exec(`ALTER TABLE orders ADD COLUMN ${col} ${def};`);
          }
        }
        // Preserve historical pre-v5 promo/combo discounts in promo_discount so Cash/Reports totals stay consistent
        db.exec('UPDATE orders SET promo_discount = discount WHERE discount > 0 AND promo_discount = 0 AND manual_discount = 0;');

        // 3. Rebuild promo_rules with smart pack tiers, bundle combos, product/category groups, weekday & payment filters
        const prCols = new Set(db.prepare('PRAGMA table_info(promo_rules)').all().map((c) => c.name));
        const needsPrRebuild = !prCols.has('promo_kind') || !prCols.has('tiers_json') || !prCols.has('days_of_week_json') || !prCols.has('bundle_items_json');
        if (needsPrRebuild) {
          db.exec(`
            CREATE TABLE promo_rules_v5 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              name TEXT NOT NULL,
              promo_kind TEXT NOT NULL DEFAULT 'product' CHECK (promo_kind IN ('pack', 'bundle', 'product', 'payment')),
              category_id INTEGER,
              category_ids_json TEXT NOT NULL DEFAULT '[]',
              product_ids_json TEXT NOT NULL DEFAULT '[]',
              bundle_items_json TEXT NOT NULL DEFAULT '[]',
              tiers_json TEXT NOT NULL DEFAULT '[]',
              min_qty INTEGER NOT NULL DEFAULT 1 CHECK (min_qty >= 1),
              discount_type TEXT NOT NULL DEFAULT 'percent' CHECK (discount_type IN ('fixed_total', 'percent', 'per_unit', 'pack_tiers', 'fixed_discount')),
              discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
              days_of_week_json TEXT NOT NULL DEFAULT '[]',
              payment_method TEXT NOT NULL DEFAULT '',
              active INTEGER NOT NULL DEFAULT 0,
              FOREIGN KEY (category_id) REFERENCES categories(id)
            );
          `);
          db.exec(`
            INSERT INTO promo_rules_v5 (
              id, name, promo_kind, category_id, category_ids_json, product_ids_json,
              bundle_items_json, tiers_json, min_qty, discount_type, discount_value, days_of_week_json, payment_method, active
            )
            SELECT
              id, name,
              ${prCols.has('promo_kind') ? 'promo_kind' : "'product'"},
              category_id,
              ${prCols.has('category_ids_json') ? 'category_ids_json' : "'[]'"},
              ${prCols.has('product_ids_json') ? 'product_ids_json' : "'[]'"},
              ${prCols.has('bundle_items_json') ? 'bundle_items_json' : "'[]'"},
              ${prCols.has('tiers_json') ? 'tiers_json' : "'[]'"},
              min_qty, discount_type, discount_value,
              ${prCols.has('days_of_week_json') ? 'days_of_week_json' : "'[]'"},
              ${prCols.has('payment_method') ? 'payment_method' : "''"},
              active
            FROM promo_rules;
          `);
          db.exec('DROP TABLE promo_rules;');
          db.exec('ALTER TABLE promo_rules_v5 RENAME TO promo_rules;');
        }

        db.exec('PRAGMA user_version = 5;');
        version = 5;
      });
    } finally {
      if (fkOn) db.exec('PRAGMA foreign_keys = ON;');
    }

    const fkIssues = db.prepare('PRAGMA foreign_key_check').all();
    if (fkIssues.length > 0) {
      dbLogger?.error('db', `PRAGMA foreign_key_check falló luego de v5 (${fkIssues.length} error/es)`);
      throw new Error(`Integridad referencial fallida tras migración v5 (${fkIssues.length} errores).`);
    }
  }

  // Idempotent repair for existing v5 dev DBs created before bundle_items_json was added
  {
    const prCols = new Set(db.prepare('PRAGMA table_info(promo_rules)').all().map((c) => c.name));
    if (!prCols.has('bundle_items_json')) {
      const fkOn = Boolean(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys);
      if (fkOn) db.exec('PRAGMA foreign_keys = OFF;');
      try {
        runInTransaction(db, () => {
          db.exec(`
            CREATE TABLE promo_rules_v5 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              name TEXT NOT NULL,
              promo_kind TEXT NOT NULL DEFAULT 'product' CHECK (promo_kind IN ('pack', 'bundle', 'product', 'payment')),
              category_id INTEGER,
              category_ids_json TEXT NOT NULL DEFAULT '[]',
              product_ids_json TEXT NOT NULL DEFAULT '[]',
              bundle_items_json TEXT NOT NULL DEFAULT '[]',
              tiers_json TEXT NOT NULL DEFAULT '[]',
              min_qty INTEGER NOT NULL DEFAULT 1 CHECK (min_qty >= 1),
              discount_type TEXT NOT NULL DEFAULT 'percent' CHECK (discount_type IN ('fixed_total', 'percent', 'per_unit', 'pack_tiers', 'fixed_discount')),
              discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
              days_of_week_json TEXT NOT NULL DEFAULT '[]',
              payment_method TEXT NOT NULL DEFAULT '',
              active INTEGER NOT NULL DEFAULT 0,
              FOREIGN KEY (category_id) REFERENCES categories(id)
            );
          `);
          db.exec(`
            INSERT INTO promo_rules_v5 (
              id, name, promo_kind, category_id, category_ids_json, product_ids_json,
              bundle_items_json, tiers_json, min_qty, discount_type, discount_value, days_of_week_json, payment_method, active
            )
            SELECT
              id, name,
              ${prCols.has('promo_kind') ? 'promo_kind' : "'product'"},
              category_id,
              ${prCols.has('category_ids_json') ? 'category_ids_json' : "'[]'"},
              ${prCols.has('product_ids_json') ? 'product_ids_json' : "'[]'"},
              '[]',
              ${prCols.has('tiers_json') ? 'tiers_json' : "'[]'"},
              min_qty, discount_type, discount_value,
              ${prCols.has('days_of_week_json') ? 'days_of_week_json' : "'[]'"},
              ${prCols.has('payment_method') ? 'payment_method' : "''"},
              active
            FROM promo_rules;
          `);
          db.exec('DROP TABLE promo_rules;');
          db.exec('ALTER TABLE promo_rules_v5 RENAME TO promo_rules;');
        });
      } finally {
        if (fkOn) db.exec('PRAGMA foreign_keys = ON;');
      }

      const fkIssues = db.prepare('PRAGMA foreign_key_check').all();
      if (fkIssues.length > 0) {
        dbLogger?.error('db', `PRAGMA foreign_key_check falló luego de repair bundle (${fkIssues.length} error/es)`);
        throw new Error(`Integridad referencial fallida tras actualización de promos (${fkIssues.length} errores).`);
      }
      dbLogger?.info('db', 'Tabla promo_rules actualizada con soporte de combos automáticos (bundle_items_json).');
    }
  }

  // Version 6: Audit logs table (Antes -> Después)
  if (version < 6) {
    if (!isMemory && hadData) {
      try {
        createBackupSnapshot(db, path.join(path.dirname(dbPath), 'backups'), 'pre-migrate-v6', 10);
      } catch (err) {
        dbLogger?.error('db', `Falló backup pre-migrate-v6: ${err.message}`, { stack: err.stack });
        throw err;
      }
    }

    runInTransaction(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
          user_id INTEGER,
          user_name TEXT NOT NULL DEFAULT 'Sistema',
          user_role TEXT NOT NULL DEFAULT 'system',
          origin TEXT NOT NULL DEFAULT 'local',
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL DEFAULT '',
          entity_label TEXT NOT NULL DEFAULT '',
          action TEXT NOT NULL,
          changes_json TEXT NOT NULL DEFAULT '[]',
          summary TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, created_at DESC);
      `);
      db.exec('PRAGMA user_version = 6;');
      version = 6;
    });

    const fkIssues = db.prepare('PRAGMA foreign_key_check').all();
    if (fkIssues.length > 0) {
      dbLogger?.error('db', `PRAGMA foreign_key_check falló luego de v6 (${fkIssues.length} error/es)`);
      throw new Error(`Integridad referencial fallida tras migración v6 (${fkIssues.length} errores).`);
    }
  }

  if (startVersion !== version) {
    dbLogger?.info('db', `Migración de esquema SQLite completada: v${startVersion} → v${version}`, {
      meta: { dbPath: isMemory ? ':memory:' : dbPath }
    });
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

export function copyBackupToMirror(filePath, mirrorDir, maxKeep = 14) {
  const cleanDir = String(mirrorDir || '').trim();
  if (!cleanDir || !filePath || !fs.existsSync(filePath)) {
    return { mirrored: false, mirrorPath: '' };
  }
  try {
    fs.mkdirSync(cleanDir, { recursive: true });
    const baseName = path.basename(filePath);
    const destPath = path.join(cleanDir, baseName);
    fs.copyFileSync(filePath, destPath);

    // Rotate mirror files sharing the same reason prefix (stocksys-<reason>-)
    const m = baseName.match(/^(stocksys-[a-zA-Z0-9_-]+-)/);
    if (m) {
      const prefix = m[1];
      const matching = fs.readdirSync(cleanDir)
        .filter((f) => f.startsWith(prefix) && f.endsWith('.db'))
        .sort()
        .reverse();
      for (const oldFile of matching.slice(maxKeep)) {
        try { fs.unlinkSync(path.join(cleanDir, oldFile)); } catch { /* ignore */ }
      }
    }
    return { mirrored: true, mirrorPath: destPath };
  } catch (err) {
    console.error('[StockSys Mirror Backup Error]', err.message);
    return { mirrored: false, mirrorPath: '', mirrorError: err.message };
  }
}

export function createBackupSnapshot(db, backupsDir, reason = 'manual', maxKeep = 10, mirrorDir = '') {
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

  let mirrored = false;
  let mirrorPath = '';
  let mirrorError = '';
  if (mirrorDir) {
    const res = copyBackupToMirror(filePath, mirrorDir, Math.max(maxKeep, 14));
    mirrored = res.mirrored;
    mirrorPath = res.mirrorPath || '';
    mirrorError = res.mirrorError || '';
  }

  return { filePath, fileName, bytes, mirrored, mirrorPath, ...(mirrorError ? { mirrorError } : {}) };
}
