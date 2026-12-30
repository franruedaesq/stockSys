import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { createBackupSnapshot, DEFAULT_DB_PATH, getSetting, localDateString, runInTransaction, setSetting } from '../db/database.js';
import { DEFAULT_POS_SETTINGS, DEFAULT_PRINTER_SETTINGS, DEFAULT_SHOP_SETTINGS } from '../db/seed.js';
import { requireAuth, requireOwner, requirePosConfigAccess, verifyPin } from '../middleware/auth.js';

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
      printer: { ...DEFAULT_PRINTER_SETTINGS, ...(getSetting(db, 'printer', {}) || {}) }
    });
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
        : Boolean(current.enableDecimalQty)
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
      const snap = createBackupSnapshot(db, backupsDir, 'manual', 10);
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
