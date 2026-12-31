import { Router } from 'express';
import { getSetting, setSetting } from '../db/database.js';
import { DEFAULT_POS_SETTINGS, DEFAULT_PRINTER_SETTINGS } from '../db/seed.js';
import { requireAuth, requireOwner } from '../middleware/auth.js';
import { recordAudit } from '../services/audit.js';
import { computeSessionSummary } from './cash.js';
import {
  buildCalibrationHtml,
  buildCalibrationTicket,
  buildCashCloseHtml,
  buildCashCloseTicket,
  buildCustomerTicket,
  buildCutTestTicket,
  buildKitchenTicket,
  buildPrintableHtml,
  buildTestTicket,
  CODE_PAGES,
  CUT_MODES
} from '../services/escpos.js';
import { discoverPrinters, listWindowsPrinters, printDocument } from '../services/printer.js';

function getOrderWithItems(db, orderId) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(orderId));
  if (!row) return null;
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC').all(row.id);
  let paymentBreakdown = {};
  try {
    paymentBreakdown = JSON.parse(row.payment_breakdown_json || '{}');
  } catch {
    paymentBreakdown = {};
  }
  return { ...row, payment_breakdown: paymentBreakdown, items };
}

function normalizePrinterConfig(current, body = {}) {
  const validModes = ['preview', 'lan', 'usb', 'electron_silent'];
  const validCodePages = Object.keys(CODE_PAGES);
  const validCutModes = Object.keys(CUT_MODES);

  return {
    ...current,
    mode: validModes.includes(body.mode) ? body.mode : current.mode,
    lanIp: body.lanIp !== undefined ? String(body.lanIp).trim() : current.lanIp,
    lanPort: body.lanPort !== undefined ? Math.max(1, Math.min(65535, Number(body.lanPort) || 9100)) : current.lanPort,
    usbPrinterName: body.usbPrinterName !== undefined ? String(body.usbPrinterName).trim() : current.usbPrinterName,
    paperWidth: body.paperWidth === 58 ? 58 : 80,
    columns: body.columns !== undefined ? (Number(body.columns) === 42 ? 42 : 48) : (Number(current.columns) === 42 ? 42 : 48),
    codePage: validCodePages.includes(body.codePage) ? body.codePage : (current.codePage || 'cp858'),
    cutMode: validCutModes.includes(body.cutMode) ? body.cutMode : (current.cutMode || 'gs_v_66'),
    allowSilentFallback: body.allowSilentFallback !== undefined ? Boolean(body.allowSilentFallback) : (current.allowSilentFallback !== false),
    autoCut: body.autoCut !== undefined ? Boolean(body.autoCut) : current.autoCut,
    autoPrintKitchen: body.autoPrintKitchen !== undefined ? Boolean(body.autoPrintKitchen) : current.autoPrintKitchen,
    autoPrintCustomer: body.autoPrintCustomer !== undefined ? Boolean(body.autoPrintCustomer) : current.autoPrintCustomer,
    kitchenCopies: Math.max(1, Math.min(5, Number(body.kitchenCopies ?? current.kitchenCopies) || 1)),
    customerCopies: Math.max(1, Math.min(5, Number(body.customerCopies ?? current.customerCopies) || 1)),
    kitchenOptions: {
      ...current.kitchenOptions,
      ...(body.kitchenOptions || {})
    },
    customerOptions: {
      ...current.customerOptions,
      ...(body.customerOptions || {})
    }
  };
}

export function createPrinterRouter(db, runtime = {}) {
  const router = Router();
  const auth = requireAuth(db);

  router.get('/printer/config', auth, (req, res) => {
    const cfg = getSetting(db, 'printer', DEFAULT_PRINTER_SETTINGS);
    res.json({
      ...cfg,
      platform: process.platform,
      hasSilentPrint: typeof runtime.printHtmlSilent === 'function'
    });
  });

  router.put('/printer/config', auth, requireOwner, (req, res) => {
    const current = getSetting(db, 'printer', DEFAULT_PRINTER_SETTINGS);
    const next = normalizePrinterConfig(current, req.body || {});
    setSetting(db, 'printer', next);
    recordAudit(db, {
      req,
      entityType: 'printer',
      entityId: 'printer',
      entityLabel: 'Impresora térmica',
      action: 'update',
      before: {
        mode: current.mode,
        lanIp: current.lanIp,
        lanPort: current.lanPort,
        usbPrinterName: current.usbPrinterName,
        columns: current.columns,
        codePage: current.codePage,
        cutMode: current.cutMode,
        autoPrintCustomer: Boolean(current.autoPrintCustomer),
        autoPrintKitchen: Boolean(current.autoPrintKitchen)
      },
      after: {
        mode: next.mode,
        lanIp: next.lanIp,
        lanPort: next.lanPort,
        usbPrinterName: next.usbPrinterName,
        columns: next.columns,
        codePage: next.codePage,
        cutMode: next.cutMode,
        autoPrintCustomer: Boolean(next.autoPrintCustomer),
        autoPrintKitchen: Boolean(next.autoPrintKitchen)
      },
      fieldLabels: {
        mode: 'Modo',
        lanIp: 'IP LAN',
        lanPort: 'Puerto LAN',
        usbPrinterName: 'Impresora USB',
        columns: 'Columnas',
        codePage: 'CodePage',
        cutMode: 'Corte',
        autoPrintCustomer: 'Auto ticket cliente',
        autoPrintKitchen: 'Auto comanda horno'
      }
    });
    res.json({
      ...next,
      platform: process.platform,
      hasSilentPrint: typeof runtime.printHtmlSilent === 'function'
    });
  });

  router.get('/printer/windows-printers', auth, requireOwner, async (req, res, next) => {
    try {
      const printers = await listWindowsPrinters();
      res.json({ platform: process.platform, printers });
    } catch (err) {
      return next(err);
    }
  });

  // Step 1: Parallel LAN :9100 scan + Windows USB diagnostics
  router.post('/printer/discover', auth, requireOwner, async (req, res, next) => {
    try {
      const port = Number(req.body?.port) || 9100;
      const result = await discoverPrinters({ port });
      res.json({
        ...result,
        hasSilentPrint: typeof runtime.printHtmlSilent === 'function'
      });
    } catch (err) {
      return next(err);
    }
  });

  // Step 2: Single calibration ticket (3 CodePages + 42/48 ruler + cut)
  router.post('/printer/calibrate', auth, requireOwner, async (req, res, next) => {
    try {
      const current = getSetting(db, 'printer', DEFAULT_PRINTER_SETTINGS);
      const printerCfg = normalizePrinterConfig(current, req.body || {});
      const shopCfg = getSetting(db, 'shop', {});
      const rawBuffer = buildCalibrationTicket(printerCfg);
      const html = buildCalibrationHtml(shopCfg);

      const result = await printDocument({ printerConfig: printerCfg, rawBuffer, html, runtime });
      res.json({ ok: true, result });
    } catch (err) {
      return next(err);
    }
  });

  // Step 3: Quick cut-mode test (minimal 2-line ticket)
  router.post('/printer/test-cut', auth, requireOwner, async (req, res, next) => {
    try {
      const current = getSetting(db, 'printer', DEFAULT_PRINTER_SETTINGS);
      const printerCfg = normalizePrinterConfig(current, req.body || {});
      const cutMode = req.body?.cutMode && Object.prototype.hasOwnProperty.call(CUT_MODES, req.body.cutMode)
        ? req.body.cutMode
        : printerCfg.cutMode;
      const rawBuffer = buildCutTestTicket(cutMode);
      const html = buildCalibrationHtml(getSetting(db, 'shop', {}));

      const result = await printDocument({ printerConfig: { ...printerCfg, allowSilentFallback: false }, rawBuffer, html, runtime });
      res.json({ ok: true, cutMode, result });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/printer/print', auth, async (req, res, next) => {
    try {
      const { orderId, outflowOrder = null, type = 'kitchen' } = req.body || {};
      const order = orderId
        ? getOrderWithItems(db, orderId)
        : (outflowOrder && outflowOrder.is_outflow && Array.isArray(outflowOrder.items) ? outflowOrder : null);
      if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });

      const printerCfg = getSetting(db, 'printer', DEFAULT_PRINTER_SETTINGS);
      const shopCfg = getSetting(db, 'shop', {});
      const rawBuffer = type === 'customer'
        ? buildCustomerTicket(order, shopCfg, printerCfg)
        : buildKitchenTicket(order, printerCfg, shopCfg);
      const html = buildPrintableHtml(order, shopCfg, printerCfg, type);

      const copies = Math.max(1, Number(type === 'customer' ? printerCfg.customerCopies : printerCfg.kitchenCopies) || 1);
      let lastResult = null;
      for (let i = 0; i < copies; i++) {
        lastResult = await printDocument({ printerConfig: printerCfg, rawBuffer, html, runtime });
      }
      res.json({ ok: true, type, copies, result: lastResult });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/printer/print-cash-close', auth, async (req, res, next) => {
    try {
      const posCfg = getSetting(db, 'pos', DEFAULT_POS_SETTINGS);
      if (posCfg.blindCashClose && req.user.role !== 'owner') {
        return res.status(403).json({ error: 'Con arqueo ciego activo, solo el Dueño puede imprimir el cierre de caja.' });
      }
      const { sessionId } = req.body || {};
      const row = sessionId
        ? db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(Number(sessionId))
        : db.prepare("SELECT * FROM cash_sessions ORDER BY id DESC LIMIT 1").get();
      if (!row) return res.status(404).json({ error: 'Caja no encontrada.' });

      const summary = computeSessionSummary(db, row);
      const printerCfg = getSetting(db, 'printer', DEFAULT_PRINTER_SETTINGS);
      const shopCfg = getSetting(db, 'shop', {});
      const rawBuffer = buildCashCloseTicket(summary, shopCfg, printerCfg);
      const html = buildCashCloseHtml(summary, shopCfg);

      const result = await printDocument({ printerConfig: printerCfg, rawBuffer, html, runtime });
      res.json({ ok: true, result, summary, html });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/printer/test', auth, requireOwner, async (req, res, next) => {
    try {
      const current = getSetting(db, 'printer', DEFAULT_PRINTER_SETTINGS);
      const printerCfg = normalizePrinterConfig(current, req.body || {});
      const shopCfg = getSetting(db, 'shop', {});
      const rawBuffer = buildTestTicket(shopCfg, printerCfg);
      const html = buildCalibrationHtml(shopCfg);
      const result = await printDocument({ printerConfig: printerCfg, rawBuffer, html, runtime });
      res.json({ ok: true, result });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
