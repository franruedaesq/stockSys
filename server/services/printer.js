import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function sendLanRaw(ip, port = 9100, buffer, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    if (!ip || !String(ip).trim()) {
      return reject(new Error('Falta configurar la IP de la impresora LAN.'));
    }
    const socket = new net.Socket();
    let settled = false;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // Ignore destroy errors
      }
      if (err) reject(err);
      else resolve({ sent: true, mode: 'lan', target: `${ip}:${port}`, bytes: buffer.length });
    };

    socket.setTimeout(timeoutMs);
    socket.once('error', (err) => finish(new Error(`Error de conexión con ${ip}:${port}: ${err.message}`)));
    socket.once('timeout', () => finish(new Error(`Tiempo de espera agotado conectando a ${ip}:${port}.`)));

    socket.connect(Number(port) || 9100, String(ip).trim(), () => {
      socket.write(buffer, (writeErr) => {
        if (writeErr) return finish(new Error(`No se pudo enviar datos a la impresora: ${writeErr.message}`));
        socket.end();
        setTimeout(() => finish(null), 150);
      });
    });
  });
}

function getLocalIpv4Subnets() {
  const ifaces = os.networkInterfaces();
  const prefixes = new Set();
  for (const entries of Object.values(ifaces)) {
    for (const info of entries || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const parts = String(info.address || '').split('.');
      if (parts.length !== 4) continue;
      const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
      const isPrivate =
        parts[0] === '192' && parts[1] === '168' ||
        parts[0] === '10' ||
        (parts[0] === '172' && Number(parts[1]) >= 16 && Number(parts[1]) <= 31);
      if (isPrivate) prefixes.add(prefix);
    }
  }
  return Array.from(prefixes).slice(0, 2);
}

function probeTcpPort(ip, port, timeoutMs) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    let done = false;

    const finish = (open) => {
      if (done) return;
      done = true;
      try {
        socket.destroy();
      } catch {
        // Ignore
      }
      resolve(open ? { ip, port, latencyMs: Date.now() - start } : null);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
    socket.connect(port, ip);
  });
}

export async function scanLanPrinters(port = 9100, timeoutMs = 350) {
  const subnets = getLocalIpv4Subnets();
  const found = [];
  const targets = [];

  for (const prefix of subnets) {
    for (let i = 1; i <= 254; i++) {
      targets.push(`${prefix}.${i}`);
    }
  }

  const batchSize = 32;
  for (let i = 0; i < targets.length; i += batchSize) {
    const batch = targets.slice(i, i + batchSize);
    const results = await Promise.all(batch.map((ip) => probeTcpPort(ip, port, timeoutMs)));
    for (const r of results) {
      if (r) found.push(r);
    }
  }

  found.sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
  return { subnets, found };
}

export async function inspectWindowsUsbPrinters() {
  if (process.platform !== 'win32') {
    return { platform: process.platform, installed: [], unassignedUsbDevices: [] };
  }

  const psScript = `
$printers = @(Get-Printer -ErrorAction SilentlyContinue | Select-Object Name, PortName, DriverName, PrinterStatus, Shared)
$usb = @(Get-PnpDevice -Class USBPrint,Printer -Status OK -ErrorAction SilentlyContinue | Select-Object FriendlyName, InstanceId, Status)
@{ printers = $printers; usb = $usb } | ConvertTo-Json -Depth 4 -Compress
`;
  try {
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-Command',
      psScript
    ], { timeout: 8000 });
    const trimmed = stdout.trim();
    if (!trimmed) return { platform: 'win32', installed: [], unassignedUsbDevices: [] };
    const parsed = JSON.parse(trimmed);
    const installed = (Array.isArray(parsed.printers) ? parsed.printers : parsed.printers ? [parsed.printers] : []).map((p) => ({
      name: p.Name,
      port: p.PortName || '',
      driver: p.DriverName || '',
      status: String(p.PrinterStatus || 'Unknown'),
      isUsb: /^USB/i.test(String(p.PortName || ''))
    }));

    const usbRaw = Array.isArray(parsed.usb) ? parsed.usb : parsed.usb ? [parsed.usb] : [];
    const hasUsbPrinter = installed.some((p) => p.isUsb);
    const unassignedUsbDevices = !hasUsbPrinter
      ? usbRaw
          .map((d) => ({ name: d.FriendlyName || 'Dispositivo USB de impresión', id: d.InstanceId || '' }))
          .filter((d) => !installed.some((p) => p.name && d.name && p.name.toLowerCase() === d.name.toLowerCase()))
      : [];

    return { platform: 'win32', installed, unassignedUsbDevices };
  } catch {
    return { platform: 'win32', installed: [], unassignedUsbDevices: [] };
  }
}

export async function listWindowsPrinters() {
  const info = await inspectWindowsUsbPrinters();
  return info.installed.map((p) => p.name);
}

export async function discoverPrinters({ port = 9100 } = {}) {
  const [lanRes, usbRes] = await Promise.all([
    scanLanPrinters(port, 350).catch(() => ({ subnets: [], found: [] })),
    inspectWindowsUsbPrinters().catch(() => ({ platform: process.platform, installed: [], unassignedUsbDevices: [] }))
  ]);

  let diagnosis = 'none';
  if (lanRes.found.length > 0 || usbRes.installed.length > 0) {
    diagnosis = 'ready';
  } else if (usbRes.unassignedUsbDevices.length > 0) {
    diagnosis = 'usb_needs_driver';
  }

  return {
    platform: process.platform,
    subnets: lanRes.subnets,
    lan: lanRes.found,
    usb: usbRes,
    diagnosis
  };
}

export async function sendWindowsUsbRaw(printerName, buffer) {
  if (process.platform !== 'win32') {
    throw new Error('El modo USB RAW solo funciona ejecutando StockSys en Windows.');
  }
  if (!printerName || !String(printerName).trim()) {
    throw new Error('Elegí el nombre de la impresora instalada en Windows.');
  }

  const tmpFile = path.join(os.tmpdir(), `stocksys-raw-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
  fs.writeFileSync(tmpFile, buffer);

  const safePrinter = String(printerName).replace(/'/g, "''");
  const safePath = tmpFile.replace(/'/g, "''");

  // Uses OpenPrinterW / StartDocPrinterW (Unicode) so printer names with spaces or accents work cleanly
  const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
public class RawPrinterHelperW {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class DOCINFOW {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.Drv", EntryPoint="OpenPrinterW", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);
  [DllImport("winspool.Drv", EntryPoint="ClosePrinter", SetLastError=true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint="StartDocPrinterW", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In] DOCINFOW di);
  [DllImport("winspool.Drv", EntryPoint="EndDocPrinter", SetLastError=true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint="StartPagePrinter", SetLastError=true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint="EndPagePrinter", SetLastError=true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint="WritePrinter", SetLastError=true)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);
  public static bool SendFile(string printerName, string filePath) {
    byte[] bytes = File.ReadAllBytes(filePath);
    IntPtr hPrinter = IntPtr.Zero;
    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) return false;
    try {
      DOCINFOW di = new DOCINFOW { pDocName = "StockSys", pDataType = "RAW" };
      if (!StartDocPrinter(hPrinter, 1, di)) return false;
      try {
        if (!StartPagePrinter(hPrinter)) return false;
        IntPtr pBytes = Marshal.AllocCoTaskMem(bytes.Length);
        Marshal.Copy(bytes, 0, pBytes, bytes.Length);
        int written = 0;
        bool ok = WritePrinter(hPrinter, pBytes, bytes.Length, out written);
        Marshal.FreeCoTaskMem(pBytes);
        EndPagePrinter(hPrinter);
        return ok && written == bytes.Length;
      } finally {
        EndDocPrinter(hPrinter);
      }
    } finally {
      ClosePrinter(hPrinter);
    }
  }
}
"@
$ok = [RawPrinterHelperW]::SendFile('${safePrinter}', '${safePath}')
if (-not $ok) { throw "No se pudo imprimir en '${safePrinter}'" }
`;

  try {
    await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psScript], { timeout: 10000 });
    return { sent: true, mode: 'usb', target: printerName, bytes: buffer.length };
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // Ignore cleanup errors
    }
  }
}

export async function printBuffer(buffer, printerConfig = {}) {
  const mode = printerConfig.mode || 'preview';
  if (mode === 'preview') {
    return { sent: false, mode: 'preview', message: 'Modo Vista Previa activo.', bytes: buffer.length };
  }
  if (mode === 'lan') {
    return sendLanRaw(printerConfig.lanIp, printerConfig.lanPort || 9100, buffer);
  }
  if (mode === 'usb') {
    return sendWindowsUsbRaw(printerConfig.usbPrinterName, buffer);
  }
  throw new Error(`Modo de impresora no compatible con RAW: ${mode}`);
}

export async function printDocument({ printerConfig = {}, rawBuffer, html, runtime = {} }) {
  const mode = printerConfig.mode || 'preview';
  const logger = runtime?.logger || null;

  if (mode === 'preview') {
    return { sent: false, mode: 'preview', message: 'Modo Vista Previa activo (no se envió a impresora física).' };
  }

  try {
    if (mode === 'lan') {
      return await sendLanRaw(printerConfig.lanIp, printerConfig.lanPort || 9100, rawBuffer);
    }

    if (mode === 'electron_silent') {
      if (typeof runtime.printHtmlSilent !== 'function') {
        throw new Error('El modo Driver Windows (silencioso) solo está disponible dentro de la app de escritorio instalada (.exe / Electron).');
      }
      return await runtime.printHtmlSilent(html, printerConfig.usbPrinterName);
    }

    if (mode === 'usb') {
      try {
        return await sendWindowsUsbRaw(printerConfig.usbPrinterName, rawBuffer);
      } catch (usbErr) {
        if (printerConfig.allowSilentFallback !== false && typeof runtime.printHtmlSilent === 'function' && html) {
          logger?.warn('printer', 'USB RAW bloqueado; fallback automático a Driver Windows', {
            meta: { printer: printerConfig.usbPrinterName || '', reason: usbErr.message }
          });
          const fallbackRes = await runtime.printHtmlSilent(html, printerConfig.usbPrinterName);
          return {
            ...fallbackRes,
            fallbackFrom: 'usb',
            fallbackReason: usbErr.message,
            message: 'Windows/antivirus bloqueó el modo USB directo; se imprimió con Driver silencioso de Windows.'
          };
        }
        throw usbErr;
      }
    }

    throw new Error(`Modo de impresora desconocido: ${mode}`);
  } catch (err) {
    logger?.error('printer', `Error de impresión (${mode}): ${err.message}`, {
      stack: err.stack,
      meta: { mode, target: printerConfig.lanIp || printerConfig.usbPrinterName || '' }
    });
    throw err;
  }
}
