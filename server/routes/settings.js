import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { createBackupSnapshot, DEFAULT_DB_PATH, getSetting, localDateString, runInTransaction, setSetting } from '../db/database.js';
import { DEFAULT_POS_SETTINGS, DEFAULT_PRINTER_SETTINGS, DEFAULT_SHOP_SETTINGS, DEFAULT_SYSTEM_SETTINGS } from '../db/seed.js';
import { requireAuth, requireOwner, requirePosConfigAccess, verifyPin } from '../middleware/auth.js';
import { defaultFiscalProvider } from '../services/fiscalProvider.js';
import { createMercadoPagoProvider } from '../services/mercadopagoProvider.js';

export function createSettingsRouter(db, runtime = {}) {
  const router = Router();
  const auth = requireAuth(db);
  const backupsDir = runtime.backupsDir || path.join(path.dirname(DEFAULT_DB_PATH), 'backups');

  // Public shop name for PIN login screen
  router.get('/shop/public', (req, res) => {
    const shop = getSetting(db, 'shop', DEFAULT_SHOP_SETTINGS);
    res.json({ name: shop.name || DEFAULT_SHOP_SETTINGS.name });
  });

  router.get('/settings', auth, (req, res) => {
    res.json({
      shop: { ...DEFAULT_SHOP_SETTINGS, ...(getSetting(db, 'shop', {}) || {}) },
      pos: { ...DEFAULT_POS_SETTINGS, ...(getSetting(db, 'pos', {}) || {}) },
      printer: { ...DEFAULT_PRINTER_SETTINGS, ...(getSetting(db, 'printer', {}) || {}) },
      system: { ...DEFAULT_SYSTEM_SETTINGS, ...(getSetting(db, 'system', {}) || {}) },
      proProviders: {
        fiscal: defaultFiscalProvider.getStatus(),
        mercadopago: createMercadoPagoProvider(db).getStatus()
      }
    });
  });

  router.put('/settings/system', auth, requireOwner, (req, res) => {
    const current = { ...DEFAULT_SYSTEM_SETTINGS, ...(getSetting(db, 'system', {}) || {}) };
    const body = req.body || {};
    const next = {
      mirrorBackupDir: body.mirrorBackupDir !== undefined ? String(body.mirrorBackupDir || '').trim() : current.mirrorBackupDir
    };
    setSetting(db, 'system', next);
    res.json(next);
  });

  router.get('/system/lan-urls', auth, (req, res) => {
    const port = Number(process.env.PORT) || 3456;
    const ifaces = os.networkInterfaces();
    const ips = [];
    for (const entries of Object.values(ifaces)) {
      for (const info of entries || []) {
        if (info.family === 'IPv4' && !info.internal && info.address) {
          ips.push(info.address);
        }
      }
    }
    const urls = ips.map((ip) => `http://${ip}:${port}/turnero`);
    if (urls.length === 0) urls.push(`http://localhost:${port}/turnero`);
    res.json({ port, ips, urls });
  });

  router.post('/system/test-mirror', auth, requireOwner, (req, res) => {
    const rawDir = String(
      req.body?.mirrorBackupDir !== undefined
        ? req.body.mirrorBackupDir
        : (getSetting(db, 'system', {})?.mirrorBackupDir || '')
    ).trim();
    if (!rawDir) {
      return res.status(400).json({ error: 'Ingresá la ruta de la carpeta espejo.' });
    }
    try {
      fs.mkdirSync(rawDir, { recursive: true });
      const probe = path.join(rawDir, `.stocksys-probe-${Date.now()}.tmp`);
      fs.writeFileSync(probe, 'ok', 'utf8');
      fs.unlinkSync(probe);
      return res.json({ ok: true, message: `Escritura verificada en "${rawDir}".` });
    } catch (err) {
      return res.status(400).json({ error: `No se pudo escribir en la carpeta espejo: ${err.message}` });
    }
  });

  router.put('/settings/shop', auth, requireOwner, (req, res) => {
    const current = getSetting(db, 'shop', DEFAULT_SHOP_SETTINGS);
    const body = req.body || {};
    const next = {
      name: body.name !== undefined ? String(body.name).trim() || current.name : current.name,
      headerText: body.headerText !== undefined ? String(body.headerText).replace(/\r\n/g, '\n').trim() : (current.headerText || ''),
      address: body.address !== undefined ? String(body.address).trim() : current.address,
      phone: body.phone !== undefined ? String(body.phone).trim() : current.phone,
      instagram: body.instagram !== undefined ? String(body.instagram).trim() : current.instagram,
      footerMessage: body.footerMessage !== undefined ? String(body.footerMessage).replace(/\r\n/g, '\n').trim() : current.footerMessage
    };
    setSetting(db, 'shop', next);
    res.json(next);
  });

  router.put('/settings/pos', auth, requirePosConfigAccess, (req, res) => {
    const current = getSetting(db, 'pos', DEFAULT_POS_SETTINGS);
    const body = req.body || {};
    const next = {
      showKeyboardBlock: body.showKeyboardBlock !== undefined ? Boolean(body.showKeyboardBlock) : current.showKeyboardBlock,
      showCardsBlock: body.showCardsBlock !== undefined ? Boolean(body.showCardsBlock) : current.showCardsBlock,
      showCodeGuideBlock: body.showCodeGuideBlock !== undefined ? Boolean(body.showCodeGuideBlock) : current.showCodeGuideBlock,
      showOvenPanel: body.showOvenPanel !== undefined ? Boolean(body.showOvenPanel) : current.showOvenPanel,
      showOvenStrip: body.showOvenStrip !== undefined ? Boolean(body.showOvenStrip) : (current.showOvenStrip !== false),
      showOvenInEmptyCart: body.showOvenInEmptyCart !== undefined ? Boolean(body.showOvenInEmptyCart) : (current.showOvenInEmptyCart !== false),
      showCookingToggle: body.showCookingToggle !== undefined ? Boolean(body.showCookingToggle) : (current.showCookingToggle !== false),
      cardDensity: body.cardDensity === 'compact' || body.cardDensity === 'comfortable' ? body.cardDensity : (current.cardDensity || 'compact'),
      cardInputMode: body.cardInputMode === 'click' || body.cardInputMode === 'input' ? body.cardInputMode : (current.cardInputMode || 'click'),
      qtyRepeatMode: body.qtyRepeatMode === 'replace' || body.qtyRepeatMode === 'sum' ? body.qtyRepeatMode : current.qtyRepeatMode,
      confirmHighQtyEnabled: body.confirmHighQtyEnabled !== undefined ? Boolean(body.confirmHighQtyEnabled) : current.confirmHighQtyEnabled,
      confirmHighQtyThreshold: body.confirmHighQtyThreshold !== undefined
        ? Math.max(1, Math.min(999, Math.floor(Number(body.confirmHighQtyThreshold) || 12)))
        : current.confirmHighQtyThreshold,
      consignmentMode: body.consignmentMode !== undefined ? Boolean(body.consignmentMode) : (current.consignmentMode !== false),
      allowNegativeStock: body.allowNegativeStock !== undefined ? Boolean(body.allowNegativeStock) : (current.allowNegativeStock !== false),
      blindCashClose: body.blindCashClose !== undefined ? Boolean(body.blindCashClose) : Boolean(current.blindCashClose),
      enableMultiAccounts: req.user.role === 'owner' && body.enableMultiAccounts !== undefined
        ? Boolean(body.enableMultiAccounts)
        : Boolean(current.enableMultiAccounts),
      enableBarcodeScanner: req.user.role === 'owner' && body.enableBarcodeScanner !== undefined
        ? Boolean(body.enableBarcodeScanner)
        : Boolean(current.enableBarcodeScanner),
      enableSalesChannels: req.user.role === 'owner' && body.enableSalesChannels !== undefined
        ? Boolean(body.enableSalesChannels)
        : Boolean(current.enableSalesChannels),
      enableDecimalQty: req.user.role === 'owner' && body.enableDecimalQty !== undefined
        ? Boolean(body.enableDecimalQty)
        : Boolean(current.enableDecimalQty),
      enableWhatsappSummary: req.user.role === 'owner' && body.enableWhatsappSummary !== undefined
        ? Boolean(body.enableWhatsappSummary)
        : Boolean(current.enableWhatsappSummary),
      enableQuickNotes: req.user.role === 'owner' && body.enableQuickNotes !== undefined
        ? Boolean(body.enableQuickNotes)
        : Boolean(current.enableQuickNotes),
      quickNoteChips: req.user.role === 'owner' && Array.isArray(body.quickNoteChips)
        ? body.quickNoteChips.map((s) => String(s || '').trim().slice(0, 48)).filter(Boolean).slice(0, 20)
        : (Array.isArray(current.quickNoteChips) ? current.quickNoteChips : DEFAULT_POS_SETTINGS.quickNoteChips),
      enableScheduledOrders: req.user.role === 'owner' && body.enableScheduledOrders !== undefined
        ? Boolean(body.enableScheduledOrders)
        : Boolean(current.enableScheduledOrders),
      enableCustomerDisplay: req.user.role === 'owner' && body.enableCustomerDisplay !== undefined
        ? Boolean(body.enableCustomerDisplay)
        : Boolean(current.enableCustomerDisplay),
      enableCustomers: req.user.role === 'owner' && body.enableCustomers !== undefined
        ? Boolean(body.enableCustomers)
        : Boolean(current.enableCustomers),
      enableSupplierLedger: req.user.role === 'owner' && body.enableSupplierLedger !== undefined
        ? Boolean(body.enableSupplierLedger)
        : Boolean(current.enableSupplierLedger),
      enableCombos: req.user.role === 'owner' && body.enableCombos !== undefined
        ? Boolean(body.enableCombos)
        : Boolean(current.enableCombos),
      showOnboardingWizard: body.showOnboardingWizard !== undefined
        ? Boolean(body.showOnboardingWizard)
        : Boolean(current.showOnboardingWizard),
      // Phase Pro providers stay disabled until certificates/tokens are configured in future release
      enableFiscalArca: false,
      enableMercadoPagoQr: false
    };
    if (!next.showKeyboardBlock && !next.showCardsBlock) {
      return res.status(400).json({ error: 'Debe quedar visible al menos Teclado Rápido o Tarjetas por color.' });
    }
    setSetting(db, 'pos', next);
    res.json(next);
  });

  // Consistent SQLite backup download
  router.get('/backup/download', auth, requireOwner, (req, res) => {
    const tmpFile = path.join(os.tmpdir(), `stocksys-backup-${Date.now()}.db`);
    const safeTmp = tmpFile.replace(/'/g, "''");
    try {
      db.exec(`VACUUM INTO '${safeTmp}';`);
      const fileName = `stocksys-backup-${localDateString()}.db`;
      res.download(tmpFile, fileName, () => {
        try {
          if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
        } catch {
          // Ignore cleanup errors
        }
      });
    } catch (err) {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        // Ignore cleanup errors
      }
      return res.status(500).json({ error: `No se pudo generar el backup: ${err.message}` });
    }
  });

  // System info, automatic backups & Electron auto-updater
  router.get('/system/info', auth, (req, res) => {
    const pkgVersion = runtime.appVersion || '1.0.0';
    const updater = typeof runtime.getUpdateStatus === 'function'
      ? runtime.getUpdateStatus()
      : { status: 'web', message: 'Ejecutando en modo web local.' };

    res.json({
      isDesktop: Boolean(runtime.isDesktop),
      version: pkgVersion,
      platform: process.platform,
      dbPath: runtime.dbPath || DEFAULT_DB_PATH,
      backupsDir,
      updater
    });
  });

  router.post('/system/backup-now', auth, requireOwner, (req, res) => {
    try {
      const mirrorDir = getSetting(db, 'system', {})?.mirrorBackupDir || '';
      const snap = createBackupSnapshot(db, backupsDir, 'manual', 10, mirrorDir);
      res.status(201).json({ ok: true, ...snap });
    } catch (err) {
      res.status(500).json({ error: `No se pudo crear el backup: ${err.message}` });
    }
  });

  router.post('/system/check-updates', auth, requireOwner, async (req, res, next) => {
    try {
      if (typeof runtime.checkForUpdates !== 'function') {
        return res.json({
          ok: true,
          updater: { status: 'web', message: 'La actualización automática funciona en la app instalada (.exe / Electron).' }
        });
      }
      const updater = await runtime.checkForUpdates();
      return res.json({ ok: true, updater });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/system/install-update', auth, requireOwner, (req, res) => {
    if (typeof runtime.installUpdateNow !== 'function') {
      return res.status(400).json({ error: 'Disponible solo en la app de escritorio instalada.' });
    }
    try {
      const result = runtime.installUpdateNow();
      return res.json({ ok: true, ...result });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/system/open-data-folder', auth, requireOwner, async (req, res, next) => {
    try {
      if (typeof runtime.openDataFolder !== 'function') {
        return res.status(400).json({ error: 'Disponible solo en la app de escritorio instalada.' });
      }
      const result = await runtime.openDataFolder();
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  });

  router.post('/system/reset', auth, requireOwner, (req, res, next) => {
    try {
      const { mode, pin } = req.body || {};
      if (mode !== 'day0' && mode !== 'empty_catalog') {
        return res.status(400).json({ error: 'Modo de reinicio inválido.' });
      }
      const ownerRow = db.prepare('SELECT pin_hash FROM users WHERE id = ?').get(req.user.id);
      if (!ownerRow || !verifyPin(String(pin || ''), ownerRow.pin_hash)) {
        return res.status(401).json({ error: 'PIN de Dueño incorrecto.' });
      }

      const dbListRow = db.prepare('PRAGMA database_list;').get();
      const dbFile = dbListRow?.file || '';
      const isMemory = runtime.dbPath === ':memory:' || !dbFile;

      let backupFileName = null;
      if (!isMemory) {
        const snap = createBackupSnapshot(db, backupsDir, `pre-reset-${mode}`, 10);
        backupFileName = snap.fileName;
      }

      runInTransaction(db, () => {
        db.exec('DELETE FROM order_items;');
        db.exec('DELETE FROM orders;');
        db.exec('DELETE FROM cash_expenses;');
        db.exec('DELETE FROM cash_sessions;');
        db.exec('DELETE FROM stock_movements;');

        const resetTables = ['order_items', 'orders', 'cash_expenses', 'cash_sessions', 'stock_movements'];

        if (mode === 'day0') {
          db.exec("UPDATE products SET stock = 0, updated_at = datetime('now', 'localtime');");
        } else {
          db.exec('DELETE FROM box_template_items;');
          db.exec('DELETE FROM box_templates;');
          db.exec('DELETE FROM promo_rules;');
          db.exec('DELETE FROM products;');
          db.exec('DELETE FROM categories;');
          resetTables.push('box_template_items', 'box_templates', 'promo_rules', 'products', 'categories');
        }

        const seqExists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").get();
        if (seqExists) {
          const delSeq = db.prepare('DELETE FROM sqlite_sequence WHERE name = ?');
          for (const tbl of resetTables) {
            delSeq.run(tbl);
          }
        }

        setSetting(db, 'seeded', true);
      });

      return res.json({ ok: true, mode, backupFileName });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
