import fs from 'node:fs';
import path from 'node:path';
import { getSchemaVersion, openDatabase, ROOT_DIR, setDbLogger } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { createLogger } from './services/logger.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT) || 3456;
const HOST = process.env.HOST || '0.0.0.0';

let appVersion = '1.0.0';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  appVersion = pkg.version || appVersion;
} catch {
  // ignore
}

const logsDir = path.join(ROOT_DIR, 'data', 'logs');
const logger = createLogger({ logsDir });
setDbLogger(logger);

const db = openDatabase();
seedDatabase(db);

const app = createApp(db, { logger, logsDir, appVersion, userDataDir: path.join(ROOT_DIR, 'data') });

const srv = app.listen(PORT, HOST, () => {
  logger.info('server', `StockSys v${appVersion} iniciado en modo web local`, {
    meta: { port: PORT, platform: process.platform, node: process.version, schemaVersion: getSchemaVersion(db) }
  });
  console.log(`\n  StockSys corriendo en http://localhost:${PORT}`);
  console.log(`  PIN inicial Dueño: 1234  |  Empleado: 0000\n`);
});

function gracefulShutdown(signal) {
  logger.info('server', `StockSys cerrándose (${signal})`);
  srv.close(() => {
    try { db.close(); } catch { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
