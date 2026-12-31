import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { ROOT_DIR } from './db/database.js';
import { resolveUserFromRequest } from './middleware/auth.js';
import { createLogger, sanitizeString } from './services/logger.js';
import { createAuthRouter } from './routes/auth.js';
import { createProductsRouter } from './routes/products.js';
import { createStockRouter } from './routes/stock.js';
import { createOrdersRouter } from './routes/orders.js';
import { createCashRouter } from './routes/cash.js';
import { createReportsRouter } from './routes/reports.js';
import { createPrinterRouter } from './routes/printer.js';
import { createSettingsRouter } from './routes/settings.js';
import { createPaymentAccountsRouter } from './routes/paymentAccounts.js';
import { createSalesChannelsRouter } from './routes/salesChannels.js';
import { createScheduledOrdersRouter } from './routes/scheduledOrders.js';
import { createCustomersRouter } from './routes/customers.js';
import { createCombosRouter } from './routes/combos.js';
import { createAiRouter } from './routes/ai.js';

export function createApp(db, runtime = {}) {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  const resolvedLogsDir = runtime.logsDir !== undefined
    ? runtime.logsDir
    : (runtime.dbPath && runtime.dbPath !== ':memory:'
      ? path.join(path.dirname(runtime.dbPath), 'logs')
      : null);
  const logger = runtime.logger || createLogger({ logsDir: resolvedLogsDir });
  const appRuntime = { ...runtime, logger, logsDir: logger.logsDir };
  app.locals.logger = logger;

  // Measure slow API requests (> 1500ms)
  app.use('/api', (req, res, next) => {
    const startNs = process.hrtime.bigint();
    req._startNs = startNs;
    res.on('finish', () => {
      const durationMs = Math.round(Number(process.hrtime.bigint() - startNs) / 1e6);
      if (durationMs > 1500 && req.path !== '/system/client-log') {
        const user = req.user || resolveUserFromRequest(db, req);
        logger.warn('server', `Solicitud lenta: ${req.method} ${sanitizeString(req.originalUrl)} → ${res.statusCode} (${durationMs}ms)`, {
          user,
          meta: { method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, durationMs }
        });
      }
    });
    next();
  });

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      service: 'stocksys',
      node: process.version,
      desktop: Boolean(appRuntime.isDesktop),
      version: appRuntime.appVersion || '1.0.0'
    });
  });

  app.use('/api', createAuthRouter(db));
  app.use('/api', createProductsRouter(db));
  app.use('/api', createStockRouter(db, appRuntime));
  app.use('/api', createOrdersRouter(db, appRuntime));
  app.use('/api', createCashRouter(db, appRuntime));
  app.use('/api', createReportsRouter(db));
  app.use('/api', createPrinterRouter(db, appRuntime));
  app.use('/api', createSettingsRouter(db, appRuntime));
  app.use('/api', createPaymentAccountsRouter(db));
  app.use('/api', createSalesChannelsRouter(db));
  app.use('/api', createScheduledOrdersRouter(db));
  app.use('/api', createCustomersRouter(db));
  app.use('/api', createCombosRouter(db));
  app.use('/api', createAiRouter(db, appRuntime));

  // Unknown API route handler
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Endpoint no encontrado.' });
  });

  // Serve built React app in production
  const distDir = path.join(ROOT_DIR, 'client', 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Central error handler
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    const durationMs = req._startNs ? Math.round(Number(process.hrtime.bigint() - req._startNs) / 1e6) : 0;
    let ref = null;
    if (status >= 500) {
      const user = req.user || resolveUserFromRequest(db, req);
      const logged = logger.error('server', `${req.method} ${sanitizeString(req.originalUrl)} → ${status}: ${err.message || 'Error interno'}`, {
        user,
        stack: err.stack,
        meta: { method: req.method, path: req.originalUrl.split('?')[0], status, durationMs }
      });
      ref = logged.ref;
      console.error(`[StockSys Error ${ref}]`, err);
    }
    res.status(status).json({
      error: err.message || 'Error interno del servidor.',
      ...(ref ? { ref } : {})
    });
  });

  return app;
}
