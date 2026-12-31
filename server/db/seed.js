import crypto from 'node:crypto';
import { hashPin } from '../middleware/auth.js';
import { getSetting, runInTransaction, setSetting } from './database.js';

export const DEFAULT_SHOP_SETTINGS = {
  name: 'La Casa de la Empanada',
  headerText: '',
  address: '',
  phone: '',
  instagram: '',
  footerMessage: '¡Gracias por su compra!'
};

export const DEFAULT_POS_SETTINGS = {
  showKeyboardBlock: true,
  showCardsBlock: true,
  showCodeGuideBlock: false,
  showOvenPanel: true,
  showOvenStrip: true,
  showOvenInEmptyCart: false,
  showCookingToggle: false,
  visiblePaymentMethods: ['Efectivo', 'Transferencia / QR', 'Tarjeta', 'Mixto'],
  cardDensity: 'compact',
  cardInputMode: 'click',
  qtyRepeatMode: 'sum',
  confirmHighQtyEnabled: true,
  confirmHighQtyThreshold: 12,
  consignmentMode: true,
  allowNegativeStock: true,
  blindCashClose: false,
  enableIntelligence: false,
  enableMultiAccounts: false,
  enableBarcodeScanner: false,
  enableSalesChannels: false,
  enableDecimalQty: false,
  enableWhatsappSummary: false,
  enableQuickNotes: false,
  quickNoteChips: ['Bien doradas', 'Poco picante', 'Sin servilletas', 'Separar en 2 bolsas'],
  enableScheduledOrders: false,
  enableCustomerDisplay: false,
  enableCustomers: false,
  enableSupplierLedger: false,
  enableCombos: false,
  showOnboardingWizard: false,
  enableFiscalArca: false,
  enableMercadoPagoQr: false
};

export const DEFAULT_SYSTEM_SETTINGS = {
  mirrorBackupDir: '',
  remoteSupportEnabled: true,
  cloudRelayUrl: 'https://app.stocksys.workers.dev',
  cloudBackupEnabled: true
};

export const DEFAULT_AI_SETTINGS = {
  enabled: false,
  provider: 'openai',
  model: 'gpt-5.4-mini',
  apiKey: '',
  doubleVerify: true
};

export const DEFAULT_PRINTER_SETTINGS = {
  mode: 'preview',
  lanIp: '192.168.1.50',
  lanPort: 9100,
  usbPrinterName: '',
  paperWidth: 80,
  columns: 48,
  codePage: 'cp858',
  cutMode: 'gs_v_66',
  allowSilentFallback: true,
  autoCut: true,
  autoPrintKitchen: false,
  autoPrintCustomer: true,
  kitchenCopies: 1,
  customerCopies: 1,
  kitchenOptions: {
    showShopName: false,
    largeFont: true,
    showPrices: false,
    showNotes: true,
    showCustomer: true,
    showTime: true
  },
  customerOptions: {
    showShopInfo: true,
    showHeader: true,
    showOrderNumber: true,
    showPayment: true,
    showChange: true,
    showFooter: true
  }
};

const SEED_CATEGORIES = [
  { name: 'Carnes', slug: 'carnes', color_hex: '#DC2626', bg_hex: '#FEF2F2', border_hex: '#FECACA', sort_order: 1, default_units_per_box: 48 },
  { name: 'Quesos', slug: 'quesos', color_hex: '#D97706', bg_hex: '#FFFBEB', border_hex: '#FDE68A', sort_order: 2, default_units_per_box: 48 },
  { name: 'Verduras', slug: 'verduras', color_hex: '#16A34A', bg_hex: '#F0FDF4', border_hex: '#BBF7D0', sort_order: 3, default_units_per_box: 48 },
  { name: 'Especiales', slug: 'especiales', color_hex: '#7C3AED', bg_hex: '#F5F3FF', border_hex: '#DDD6FE', sort_order: 4, default_units_per_box: 48 },
  { name: 'Pasteles', slug: 'pasteles', color_hex: '#EA580C', bg_hex: '#FFF7ED', border_hex: '#FED7AA', sort_order: 5, default_units_per_box: 48 },
  { name: 'Pizzas', slug: 'pizzas', color_hex: '#BE123C', bg_hex: '#FFF1F2', border_hex: '#FECDD3', sort_order: 6, default_units_per_box: 10 },
  { name: 'Bebidas', slug: 'bebidas', color_hex: '#0284C7', bg_hex: '#F0F9FF', border_hex: '#BAE6FD', sort_order: 7, default_units_per_box: 6 }
];

const SEED_PRODUCTS = [
  { cat: 'carnes', code: 'CR', name: 'Carne Criolla', desc: 'Carne y cebolla.', price: 2800, stock: 24, best: 1, aliases: ['comun', 'criolla'] },
  { cat: 'carnes', code: 'SA', name: 'Carne Salteña', desc: 'Papas, carne, cebolla de verdeo, huevo y picante.', price: 2800, stock: 24, best: 1, aliases: ['picante', 'saltena'] },
  { cat: 'carnes', code: 'PO', name: 'Pollo', desc: 'Empanada de pollo.', price: 2800, stock: 24, best: 1, aliases: [] },
  { cat: 'carnes', code: 'LC', name: 'Lomito de Cerdo', desc: 'Lomo de cerdo, morrón, cebolla, tomate y huevo.', price: 2800, stock: 12, best: 0, aliases: ['cerdo', 'lomo', 'lomito'] },
  { cat: 'carnes', code: 'PA', name: 'Panceta', desc: 'Muzzarella y panceta ahumada.', price: 2800, stock: 24, best: 1, aliases: ['ahumada'] },
  { cat: 'carnes', code: 'BO', name: 'Bondiola', desc: 'Bondiola y muzzarella.', price: 2800, stock: 12, best: 0, aliases: [] },
  { cat: 'carnes', code: 'CB', name: 'Calabresa', desc: 'Salame y queso.', price: 2800, stock: 12, best: 0, aliases: ['salame'] },
  { cat: 'carnes', code: 'PN', name: 'Panchitas', desc: 'Salchicha y muzzarella.', price: 2800, stock: 12, best: 0, aliases: ['salchicha', 'panchita'] },
  { cat: 'quesos', code: 'RQ', name: 'Roquefort', desc: 'Roquefort y muzzarella suave.', price: 2800, stock: 12, best: 0, aliases: ['roque', 'azul'] },
  { cat: 'quesos', code: 'FU', name: 'Fugazzeta', desc: 'Muzzarella y cebolla.', price: 2800, stock: 12, best: 0, aliases: ['fuga', 'cebolla'] },
  { cat: 'quesos', code: 'NA', name: 'Napolitana', desc: 'Muzzarella, tomate, albahaca y oliva.', price: 2800, stock: 12, best: 0, aliases: ['napo'] },
  { cat: 'quesos', code: 'PR', name: 'Provoleta', desc: 'Provoleta y muzzarella.', price: 2800, stock: 12, best: 0, aliases: ['provo'] },
  { cat: 'verduras', code: 'HU', name: 'Humita', desc: 'Humita.', price: 2800, stock: 24, best: 1, aliases: [] },
  { cat: 'verduras', code: 'ES', name: 'Espinaca', desc: 'Espinaca, salsa blanca y queso.', price: 2800, stock: 24, best: 1, aliases: ['verdura'] },
  { cat: 'verduras', code: 'CH', name: 'Choclo', desc: 'Choclo, salsa blanca y salsa de morrones.', price: 2800, stock: 12, best: 0, aliases: [] },
  { cat: 'verduras', code: 'BE', name: 'Berenjena', desc: 'Berenjena, tomate, cebolla, huevo y queso.', price: 2800, stock: 12, best: 0, aliases: [] },
  { cat: 'verduras', code: 'ZA', name: 'Zapallo', desc: 'Zapallo, muzzarella y pimientos morrones.', price: 2800, stock: 12, best: 0, aliases: ['calabaza'] },
  { cat: 'verduras', code: 'CM', name: 'Champignon', desc: 'Champignones, muzzarella y tomate.', price: 2800, stock: 12, best: 0, aliases: ['champi', 'hongos'] },
  { cat: 'especiales', code: 'AR', name: 'Árabe', desc: 'Carne, cebolla, limón y tomate.', price: 3500, stock: 12, best: 0, aliases: ['limon'] },
  { cat: 'especiales', code: 'AT', name: 'Atún', desc: 'Atún, salsa de morrón y cebolla.', price: 3500, stock: 12, best: 0, aliases: ['pescado'] },
  { cat: 'especiales', code: 'CL', name: 'Calamar', desc: 'Calamar, salsa de morrón y cebolla.', price: 3500, stock: 12, best: 0, aliases: ['marisco'] },
  { cat: 'pasteles', code: 'PS', name: 'Pastel', desc: 'Membrillo, muzzarella. Son horneados.', price: 2800, stock: 12, best: 0, aliases: ['membrillo', 'dulce'] }
];

export function seedDatabase(db) {
  runInTransaction(db, () => {
    const alreadySeeded = Boolean(getSetting(db, 'seeded', false));

    const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
    if (userCount === 0) {
      const insertUser = db.prepare(`
        INSERT INTO users (name, role, pin_hash, can_manage_stock, can_cancel_orders, can_configure_pos, can_apply_discounts, active)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      `);
      insertUser.run('Dueño', 'owner', hashPin('1234'), 1, 1, 1, 1);
      insertUser.run('Empleado', 'employee', hashPin('0000'), 1, 0, 0, 0);
    }

    if (!alreadySeeded) {
      const catCount = db.prepare('SELECT COUNT(*) AS c FROM categories').get().c;
      if (catCount === 0) {
        const insertCat = db.prepare(`
          INSERT INTO categories (name, slug, color_hex, bg_hex, border_hex, sort_order, default_units_per_box, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1)
        `);
        for (const c of SEED_CATEGORIES) {
          insertCat.run(c.name, c.slug, c.color_hex, c.bg_hex, c.border_hex, c.sort_order, c.default_units_per_box);
        }
      }

      const prodCount = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
      if (prodCount === 0) {
        const owner = db.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get();
        const catRows = db.prepare('SELECT id, slug FROM categories').all();
        const catMap = Object.fromEntries(catRows.map((r) => [r.slug, r.id]));

        const insertProd = db.prepare(`
          INSERT INTO products (
            category_id, code, name, description, price, stock,
            low_stock_threshold, track_stock, is_best_seller, aliases_json, sort_order, active
          ) VALUES (?, ?, ?, ?, ?, ?, 5, 1, ?, ?, ?, 1)
        `);

        const insertMov = db.prepare(`
          INSERT INTO stock_movements (
            product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty, reason, note, stock_after
          ) VALUES (?, ?, NULL, 'in', ?, 'unit', ?, 'Stock inicial', 'Carga inicial del sistema', ?)
        `);

        SEED_PRODUCTS.forEach((p, idx) => {
          const res = insertProd.run(
            catMap[p.cat],
            p.code,
            p.name,
            p.desc,
            p.price,
            p.stock,
            p.best,
            JSON.stringify(p.aliases),
            idx + 1
          );
          if (p.stock > 0) {
            insertMov.run(Number(res.lastInsertRowid), owner ? owner.id : null, p.stock, p.stock, p.stock);
          }
        });
      }

      const promoCount = db.prepare('SELECT COUNT(*) AS c FROM promo_rules').get().c;
      if (promoCount === 0) {
        db.prepare(`
          INSERT INTO promo_rules (name, category_id, min_qty, discount_type, discount_value, active)
          VALUES ('Docena Empanadas (ejemplo)', NULL, 12, 'percent', 10, 0)
        `).run();
      }

      const tplCount = db.prepare('SELECT COUNT(*) AS c FROM box_templates').get().c;
      if (tplCount === 0) {
        const classicCodes = ['CR', 'SA', 'PO', 'HU'];
        const prods = db.prepare(`SELECT id, code FROM products WHERE code IN ('CR','SA','PO','HU')`).all();
        if (prods.length === classicCodes.length) {
          const res = db.prepare(`
            INSERT INTO box_templates (name, code, active)
            VALUES ('Caja Surtida Clásica (48 u.)', 'SURTIDA', 1)
          `).run();
          const tplId = Number(res.lastInsertRowid);
          const insItem = db.prepare('INSERT INTO box_template_items (template_id, product_id, qty) VALUES (?, ?, 12)');
          for (const p of prods) {
            insItem.run(tplId, p.id);
          }
        }
      }
    }

    // Default sales channels (idempotent for both fresh and migrated v2->v3 databases)
    const channelCount = db.prepare('SELECT COUNT(*) AS c FROM sales_channels').get().c;
    if (channelCount === 0) {
      const insChannel = db.prepare('INSERT INTO sales_channels (name, adjustment_percent, sort_order, active) VALUES (?, ?, ?, 1)');
      insChannel.run('Mostrador', 0, 1);
      insChannel.run('WhatsApp', 0, 2);
      insChannel.run('PedidosYa', 0, 3);
    }

    if (!getSetting(db, 'shop')) setSetting(db, 'shop', DEFAULT_SHOP_SETTINGS);
    if (!getSetting(db, 'pos')) setSetting(db, 'pos', DEFAULT_POS_SETTINGS);
    if (!getSetting(db, 'printer')) setSetting(db, 'printer', DEFAULT_PRINTER_SETTINGS);
    if (!getSetting(db, 'system')) setSetting(db, 'system', DEFAULT_SYSTEM_SETTINGS);
    if (!getSetting(db, 'ai')) setSetting(db, 'ai', DEFAULT_AI_SETTINGS);
    if (getSetting(db, 'catalog_version') === null) setSetting(db, 'catalog_version', 1);
    if (!getSetting(db, 'remote_identity')) {
      setSetting(db, 'remote_identity', {
        installId: crypto.randomUUID(),
        installSecret: crypto.randomBytes(24).toString('hex')
      });
    }
    setSetting(db, 'seeded', true);
  });
}
