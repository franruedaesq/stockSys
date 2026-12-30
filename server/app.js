import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { ROOT_DIR } from './db/database.js';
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

export function createApp(db, runtime = {}) {
  const app = express();
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      service: 'stocksys',
      node: process.version,
      desktop: Boolean(runtime.isDesktop),
      version: runtime.appVersion || '1.0.0'
    });
  });

  app.use('/api', createAuthRouter(db));
  app.use('/api', createProductsRouter(db));
  app.use('/api', createStockRouter(db));
  app.use('/api', createOrdersRouter(db, runtime));
  app.use('/api', createCashRouter(db, runtime));
  app.use('/api', createReportsRouter(db));
  app.use('/api', createPrinterRouter(db, runtime));
  app.use('/api', createSettingsRouter(db, runtime));
  app.use('/api', createPaymentAccountsRouter(db));
  app.use('/api', createSalesChannelsRouter(db));
  app.use('/api', createScheduledOrdersRouter(db));
  app.use('/api', createCustomersRouter(db));
  app.use('/api', createCombosRouter(db));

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
    if (status >= 500) {
      console.error('[StockSys Error]', err);
    }
    res.status(status).json({ error: err.message || 'Error interno del servidor.' });
  });

  return app;
}
