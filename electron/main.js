import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, Menu, powerMonitor, shell } from 'electron';
import updaterPkg from 'electron-updater';
import { applyPendingRestoreIfPresent, createBackupSnapshot, getSchemaVersion, getSetting, localDateString, openDatabase, setDbLogger, setSetting } from '../server/db/database.js';
import { applyOwnerPinRescue } from '../server/middleware/auth.js';
import { seedDatabase } from '../server/db/seed.js';
import { createLogger } from '../server/services/logger.js';
import { createRemoteSupportClient } from '../server/services/remoteSupport.js';
import { createApp } from '../server/app.js';

const { autoUpdater } = updaterPkg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isSmoke = process.env.STOCKSYS_ELECTRON_SMOKE === '1';

// Ensure Node's experimental built-in SQLite flag is enabled when required
app.commandLine.appendSwitch('js-flags', '--experimental-sqlite');

let mainWindow = null;
let server = null;
let db = null;
let dbPath = '';
let backupsDir = '';
let logsDir = '';
let logger = null;
let remoteSupport = null;
let localServerPort = 0;
let resourcesClosed = false;
let updateCheckInterval = null;

function appendCrashLog(detail) {
  try {
    const logPath = path.join(app.getPath('userData'), 'crash.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `\n[${new Date().toISOString()}]\n${detail}\n`, 'utf8');
  } catch {
    // Ignore log write failures
  }
}

function closeResources() {
  if (resourcesClosed) return;
  resourcesClosed = true;
  logger?.info('electron', `StockSys v${app.getVersion()} cerrándose`);
  if (remoteSupport) {
    try { remoteSupport.stop(); } catch { /* ignore */ }
    remoteSupport = null;
  }
  if (updateCheckInterval) {
    clearInterval(updateCheckInterval);
    updateCheckInterval = null;
  }
  if (server) {
    try { server.close(); } catch { /* ignore */ }
    server = null;
  }
  if (db) {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore */ }
    try { db.close(); } catch { /* ignore */ }
    db = null;
  }
}

let updaterState = {
  status: app.isPackaged ? 'idle' : 'dev',
  version: app.getVersion(),
  availableVersion: null,
  percent: 0,
  message: app.isPackaged
    ? 'Listo para buscar actualizaciones.'
    : 'Modo desarrollo (las actualizaciones automáticas se activan en el instalador .exe).'
};

function updateState(patch) {
  updaterState = { ...updaterState, ...patch };
}

function safePreUpdateBackup(reason = 'pre-update') {
  if (!db || !backupsDir) return null;
  try {
    return createBackupSnapshot(db, backupsDir, reason, 10);
  } catch (err) {
    logger?.error('electron', `Backup automático fallido (${reason}): ${err.message}`, { stack: err.stack });
    console.error('[StockSys Backup Error]', err);
    return null;
  }
}

function configureAutoUpdater() {
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    updateState({ status: 'checking', message: 'Buscando nuevas versiones...' });
  });

  autoUpdater.on('update-available', (info) => {
    updateState({
      status: 'downloading',
      availableVersion: info?.version || null,
      percent: 0,
      message: `Descargando versión v${info?.version || ''} en segundo plano...`
    });
  });

  autoUpdater.on('update-not-available', () => {
    updateState({
      status: 'up-to-date',
      availableVersion: null,
      percent: 0,
      message: `Tenés la última versión (v${app.getVersion()}).`
    });
  });

  autoUpdater.on('download-progress', (progress) => {
    const pct = Math.round(progress?.percent || 0);
    updateState({
      status: 'downloading',
      percent: pct,
      message: `Descargando v${updaterState.availableVersion || ''} (${pct}%)...`
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    // Always take a fresh SQLite snapshot before applying any update
    const snap = safePreUpdateBackup('pre-update');
    const suffix = snap ? ' Backup automático creado.' : '';
    updateState({
      status: 'downloaded',
      availableVersion: info?.version || updaterState.availableVersion,
      percent: 100,
      message: `Versión v${info?.version || ''} lista. Se instalará al cerrar StockSys.${suffix}`
    });
  });

  autoUpdater.on('error', (err) => {
    logger?.warn('electron', `Error en autoUpdater: ${err?.message || 'Sin conexión.'}`, { stack: err?.stack });
    updateState({
      status: 'error',
      message: `No se pudo verificar actualizaciones: ${err?.message || 'Sin conexión.'}`
    });
  });

  // Check quietly 15s after launch so startup stays instant even offline, then every 30 minutes
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 15000);
  updateCheckInterval = setInterval(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 30 * 60 * 1000);
  if (typeof updateCheckInterval.unref === 'function') {
    updateCheckInterval.unref();
  }
}

async function checkForUpdates() {
  if (!app.isPackaged) {
    updateState({
      status: 'dev',
      message: 'Modo desarrollo: compilá e instalá el .exe desde GitHub Releases para probar auto-actualizaciones.'
    });
    return updaterState;
  }
  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    updateState({ status: 'error', message: err?.message || 'No se pudo conectar con GitHub.' });
  }
  return updaterState;
}

function installUpdateNow() {
  if (updaterState.status !== 'downloaded') {
    throw new Error('Todavía no hay ninguna actualización descargada.');
  }
  safePreUpdateBackup('pre-update');
  setImmediate(() => {
    closeResources();
    autoUpdater.quitAndInstall(false, true);
  });
  return { installing: true };
}

function listenOnPreferredPort(expressApp, preferredPort = 3456) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(expressApp);
    srv.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && preferredPort !== 0) {
        const fallbackSrv = http.createServer(expressApp);
        fallbackSrv.once('error', reject);
        fallbackSrv.listen(0, '127.0.0.1', () => resolve(fallbackSrv));
      } else {
        reject(err);
      }
    });
    srv.listen(preferredPort, '127.0.0.1', () => resolve(srv));
  });
}

function printHtmlSilent(html, deviceName = '') {
  return new Promise((resolve, reject) => {
    const printWin = new BrowserWindow({
      show: false,
      width: 340,
      height: 600,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false
      }
    });

    let settled = false;
    const done = (err, result) => {
      if (settled) return;
      settled = true;
      try {
        if (!printWin.isDestroyed()) printWin.destroy();
      } catch {
        // Ignore cleanup errors
      }
      if (err) reject(err);
      else resolve(result);
    };

    const timer = setTimeout(() => done(new Error('Tiempo de espera agotado imprimiendo con driver de Windows.')), 15000);

    printWin.webContents.once('did-finish-load', () => {
      printWin.webContents.print(
        {
          silent: true,
          printBackground: true,
          deviceName: deviceName ? String(deviceName).trim() : '',
          margins: { marginType: 'none' }
        },
        (success, failureReason) => {
          clearTimeout(timer);
          if (success) {
            done(null, { sent: true, mode: 'electron_silent', target: deviceName || 'Impresora predeterminada' });
          } else {
            done(new Error(`No se pudo imprimir en modo Driver Windows: ${failureReason || 'desconocido'}`));
          }
        }
      );
    });

    printWin.webContents.once('did-fail-load', (_, __, desc) => {
      clearTimeout(timer);
      done(new Error(`Error preparando ticket para imprimir: ${desc}`));
    });

    printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });
}

function createWindow(port) {
  const iconPath = path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 840,
    minWidth: 960,
    minHeight: 620,
    title: 'StockSys',
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (process.platform === 'win32') {
    Menu.setApplicationMenu(null);
  }

  mainWindow.webContents.on('render-process-gone', (_, details) => {
    logger?.fatal('electron', `Renderer finalizado inesperadamente: ${details?.reason || 'unknown'}`, {
      meta: { reason: details?.reason, exitCode: details?.exitCode }
    });
    if (!isSmoke && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    }
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function boot() {
  const userDataDir = isSmoke
    ? (process.env.STOCKSYS_SMOKE_USER_DATA || path.join(app.getPath('temp'), `stocksys-electron-smoke-${Date.now()}`))
    : app.getPath('userData');

  dbPath = path.join(userDataDir, 'stocksys.db');
  backupsDir = path.join(userDataDir, 'backups');
  logsDir = path.join(userDataDir, 'logs');
  logger = createLogger({ logsDir });
  setDbLogger(logger);

  // Apply any validated pending DB restore before opening SQLite
  try {
    const restored = applyPendingRestoreIfPresent(dbPath, backupsDir);
    if (restored.restored) {
      logger.warn('electron', `Restauración de backup aplicada al iniciar (copia previa: ${restored.backupFileName || 'n/a'})`);
    }
  } catch (err) {
    logger.error('electron', `No se pudo aplicar pending-restore.db: ${err.message}`, { stack: err.stack });
  }

  db = openDatabase(dbPath);
  seedDatabase(db);

  logger.info('electron', `StockSys v${app.getVersion()} iniciado`, {
    meta: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      electron: process.versions.electron,
      schemaVersion: getSchemaVersion(db),
      isPackaged: app.isPackaged
    }
  });

  // Remote-support owner PIN rescue: if %APPDATA%\StockSys\reset-owner-pin.txt exists, reset active owners to 1234 and remove file
  try {
    const rescue = applyOwnerPinRescue(db, userDataDir);
    if (rescue.rescued) {
      logger.warn('electron', `Rescate de PIN de Dueño ejecutado (${rescue.changes} usuario(s) restablecidos)`);
      console.log(`[StockSys PIN Rescue] Restablecidos ${rescue.changes} usuario(s) Dueño al PIN 1234 y eliminado ${rescue.filePath}.`);
    }
  } catch (err) {
    logger.error('electron', `Error en rescate de PIN de Dueño: ${err.message}`, { stack: err.stack });
    console.error('[StockSys PIN Rescue Error]', err);
  }

  // Daily automatic backup on startup (max 7 kept)
  if (!isSmoke) {
    try {
      const todayPrefix = `stocksys-daily-${localDateString()}`;
      const existing = fs.existsSync(backupsDir)
        ? fs.readdirSync(backupsDir).some((f) => f.startsWith(todayPrefix) && f.endsWith('.db'))
        : false;
      if (!existing) {
        const mirrorDir = getSetting(db, 'system', {})?.mirrorBackupDir || '';
        createBackupSnapshot(db, backupsDir, 'daily', 7, mirrorDir);
      }
    } catch (err) {
      logger.error('electron', `Error en backup diario: ${err.message}`, { stack: err.stack });
      console.error('[StockSys Daily Backup Error]', err);
    }
  }

  // Automatic backup whenever app version changes after an update
  const currentVersion = app.getVersion();
  const lastVersion = getSetting(db, 'last_app_version', null);
  if (lastVersion && lastVersion !== currentVersion) {
    safePreUpdateBackup(`from-${lastVersion}`);
  }
  setSetting(db, 'last_app_version', currentVersion);

  const internalProxySecret = crypto.randomBytes(24).toString('hex');
  if (!isSmoke) {
    remoteSupport = createRemoteSupportClient({
      db,
      getLocalPort: () => localServerPort,
      internalProxySecret,
      backupsDir,
      logger,
      appVersion: currentVersion,
      enrollSecret: process.env.STOCKSYS_ENROLL_SECRET || 'stocksys-enroll-cd2104ac6b37febe1a4f1249ef954ae7'
    });
  }

  const expressApp = createApp(db, {
    isDesktop: true,
    appVersion: currentVersion,
    dbPath,
    backupsDir,
    logsDir,
    userDataDir,
    logger,
    internalProxySecret,
    getUpdateStatus: () => updaterState,
    checkForUpdates,
    installUpdateNow,
    printHtmlSilent,
    getRemoteStatus: () => remoteSupport?.getStatus() || { enabled: false, connected: false, chat: { open: false, messages: [], unreadCount: 0 } },
    uploadCloudBackup: (reason) => remoteSupport?.uploadCloudBackup(reason) || Promise.resolve({ ok: false, error: 'Soporte remoto no disponible.' }),
    onSystemSettingsChanged: (nextSys) => remoteSupport?.applySystemSettings(nextSys),
    onCashClosed: () => remoteSupport?.uploadCloudBackup('cash-close'),
    sendSupportChatMessage: (text, user) => remoteSupport?.sendSupportChatMessage(text, user) || { ok: false, error: 'Chat no disponible.' },
    markSupportChatRead: () => remoteSupport?.markSupportChatRead() || { open: false, messages: [], unreadCount: 0 },
    applyPendingRestoreAndRelaunch: () => {
      closeResources();
      applyPendingRestoreIfPresent(dbPath, backupsDir);
      app.relaunch();
      app.exit(0);
    },
    openDataFolder: async () => {
      const errMsg = await shell.openPath(userDataDir);
      if (errMsg) throw new Error(errMsg);
      return { ok: true, path: userDataDir };
    }
  });

  server = await listenOnPreferredPort(expressApp, isSmoke ? 0 : 3456);
  const { port } = server.address();
  localServerPort = port;

  if (!isSmoke && remoteSupport) {
    remoteSupport.start();
    try {
      powerMonitor.on('resume', () => remoteSupport?.triggerReconnect());
    } catch {
      // ignore if powerMonitor unavailable
    }
  }

  if (isSmoke) {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    const data = await res.json();
    const snap = safePreUpdateBackup('smoke');
    console.log('ELECTRON_SMOKE_OK', JSON.stringify({ health: data, dbPath, backupBytes: snap?.bytes || 0 }));
    if (!data.ok || !data.desktop || !snap?.bytes) {
      throw new Error('Smoke check failed inside Electron');
    }
    closeResources();
    app.quit();
    return;
  }

  createWindow(port);
  configureAutoUpdater();
}

const gotLock = isSmoke ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  process.on('uncaughtException', (err) => {
    const detail = err?.stack || err?.message || String(err);
    logger?.fatal('electron', `uncaughtException: ${err?.message || String(err)}`, { stack: detail });
    appendCrashLog(detail);
  });

  process.on('unhandledRejection', (reason) => {
    const detail = reason?.stack || reason?.message || String(reason);
    logger?.fatal('electron', `unhandledRejection: ${reason?.message || String(reason)}`, { stack: detail });
    appendCrashLog(detail);
  });

  app.whenReady().then(() => {
    boot().catch((err) => {
      console.error('[StockSys Electron Boot Error]', err);
      const detail = err?.stack || err?.message || String(err);
      logger?.fatal('electron', `Error en boot(): ${err?.message || String(err)}`, { stack: detail });
      appendCrashLog(detail);
      if (!isSmoke) {
        try {
          dialog.showErrorBox(
            'Error al iniciar StockSys',
            `${err?.message || 'Ocurrió un error inesperado al iniciar.'}\n\nSe guardó el detalle técnico en:\n${path.join(app.getPath('userData'), 'crash.log')}`
          );
        } catch {
          // Ignore dialog errors
        }
      }
      app.exit(1);
    });
  });

  app.on('before-quit', () => {
    closeResources();
  });

  app.on('window-all-closed', () => {
    closeResources();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
