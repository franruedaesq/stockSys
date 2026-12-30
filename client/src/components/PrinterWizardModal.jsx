import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Printer, RefreshCw, Search, Wifi } from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { Modal } from './ui.jsx';

const CUT_SEQUENCE = ['gs_v_66', 'gs_v_1', 'esc_i'];
const CUT_LABELS = {
  gs_v_66: 'GS V 66 0 (estándar)',
  gs_v_1: 'GS V 1 (parcial)',
  esc_i: 'ESC i (legacy)',
  none: 'Sin corte'
};

export default function PrinterWizardModal({ open, initialConfig, onClose, onSave }) {
  const [step, setStep] = useState(1);
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [showDriverGuide, setShowDriverGuide] = useState(false);

  const [draft, setDraft] = useState({
    mode: initialConfig?.mode || 'lan',
    lanIp: initialConfig?.lanIp || '',
    lanPort: initialConfig?.lanPort || 9100,
    usbPrinterName: initialConfig?.usbPrinterName || '',
    columns: Number(initialConfig?.columns) === 42 ? 42 : 48,
    codePage: initialConfig?.codePage || 'cp858',
    cutMode: initialConfig?.cutMode || 'gs_v_66',
    autoCut: initialConfig?.autoCut !== false
  });

  const [sending, setSending] = useState(false);
  const [sendMsg, setSendMsg] = useState('');
  const [sendErr, setSendErr] = useState('');
  const [fellBackToSilent, setFellBackToSilent] = useState(false);
  const [testingCut, setTestingCut] = useState(false);

  const runScan = useCallback(async () => {
    setScanning(true);
    setScanResult(null);
    try {
      const res = await apiFetch('/api/printer/discover', { method: 'POST', body: { port: 9100 } });
      setScanResult(res);
      if (res.diagnosis === 'usb_needs_driver') {
        setShowDriverGuide(true);
      }
    } catch (err) {
      setSendErr(err.message);
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setStep(1);
      setSendMsg('');
      setSendErr('');
      setFellBackToSilent(false);
      setShowDriverGuide(false);
      setDraft({
        mode: initialConfig?.mode || 'lan',
        lanIp: initialConfig?.lanIp || '',
        lanPort: initialConfig?.lanPort || 9100,
        usbPrinterName: initialConfig?.usbPrinterName || '',
        columns: Number(initialConfig?.columns) === 42 ? 42 : 48,
        codePage: initialConfig?.codePage || 'cp858',
        cutMode: initialConfig?.cutMode || 'gs_v_66',
        autoCut: initialConfig?.autoCut !== false
      });
      runScan();
    }
  }, [open, initialConfig, runScan]);

  function selectLan(ip, port = 9100) {
    setDraft((d) => ({ ...d, mode: 'lan', lanIp: ip, lanPort: port }));
    setSendMsg('');
    setSendErr('');
    setFellBackToSilent(false);
    setStep(2);
  }

  function selectUsb(name) {
    setDraft((d) => ({ ...d, mode: 'usb', usbPrinterName: name }));
    setSendMsg('');
    setSendErr('');
    setFellBackToSilent(false);
    setStep(2);
  }

  async function sendCalibration(overrideConfig = null) {
    const cfg = overrideConfig || draft;
    setSending(true);
    setSendErr('');
    setSendMsg('');
    setFellBackToSilent(false);
    try {
      const res = await apiFetch('/api/printer/calibrate', { method: 'POST', body: cfg });
      if (res.result?.fallbackFrom === 'usb') {
        setDraft((d) => ({ ...d, mode: 'electron_silent' }));
        setFellBackToSilent(true);
        setSendMsg(res.result.message || 'Windows/antivirus bloqueó el modo USB directo; se imprimió con Driver silencioso de Windows.');
      } else if (res.result?.sent) {
        setSendMsg(`Ticket enviado (${res.result.target}). Revisá el papel y pasá al paso 3.`);
      } else {
        setSendMsg(res.result?.message || 'Listo.');
      }
    } catch (err) {
      setSendErr(err.message);
    } finally {
      setSending(false);
    }
  }

  async function switchToSilentAndTest() {
    const next = { ...draft, mode: 'electron_silent' };
    setDraft(next);
    await sendCalibration(next);
  }

  async function tryNextCutMode() {
    const curIdx = CUT_SEQUENCE.indexOf(draft.cutMode);
    const nextMode = CUT_SEQUENCE[(curIdx + 1) % CUT_SEQUENCE.length];
    setDraft((d) => ({ ...d, cutMode: nextMode, autoCut: true }));
    setTestingCut(true);
    setSendErr('');
    try {
      await apiFetch('/api/printer/test-cut', { method: 'POST', body: { ...draft, cutMode: nextMode, autoCut: true } });
      setSendMsg(`Corte probado: ${CUT_LABELS[nextMode]}`);
    } catch (err) {
      setSendErr(err.message);
    } finally {
      setTestingCut(false);
    }
  }

  async function handleFinish() {
    await onSave(draft);
    onClose();
  }

  const isEscPos = draft.mode === 'lan' || draft.mode === 'usb';
  const hasSilent = Boolean(scanResult?.hasSilentPrint);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Asistente de conexión"
      subtitle={`Paso ${step} de 3`}
      maxWidth="max-w-lg"
    >
      <div className="space-y-4 text-xs">
        {/* Stepper dots */}
        <div className="grid grid-cols-3 gap-1.5">
          {[
            { n: 1, label: '1. Buscar' },
            { n: 2, label: '2. Probar' },
            { n: 3, label: '3. Calibrar' }
          ].map((s) => (
            <button
              key={s.n}
              type="button"
              onClick={() => setStep(s.n)}
              className={`py-1.5 rounded-lg font-medium border cursor-pointer transition ${
                step === s.n
                  ? 'bg-[#292524] text-white border-[#292524]'
                  : step > s.n
                    ? 'bg-[#DCFCE7] text-[#15803D] border-[#BBF7D0]'
                    : 'bg-[#FAF8F5] text-[#78716C] border-[#E4DDD3]'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* STEP 1: DISCOVER */}
        {step === 1 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[#57534E]">
                {scanning ? 'Escaneando red local (:9100) y USB...' : 'Elegí la impresora detectada o cargala manual'}
              </span>
              <button
                type="button"
                onClick={runScan}
                disabled={scanning}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E4DDD3] bg-white hover:bg-[#FAF8F5] font-medium cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
                {scanning ? 'Buscando...' : 'Re-escanear'}
              </button>
            </div>

            {scanning && (
              <div className="py-6 text-center text-[#78716C] flex items-center justify-center gap-2 bg-[#FAF8F5] rounded-xl border border-[#EFEAE2]">
                <Search className="w-4 h-4 animate-pulse" /> Buscando impresoras térmicas...
              </div>
            )}

            {!scanning && scanResult && (
              <div className="space-y-2.5">
                {/* LAN results */}
                {scanResult.lan?.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-[#57534E] flex items-center gap-1">
                      <Wifi className="w-3.5 h-3.5" /> Red (cable)
                    </div>
                    {scanResult.lan.map((d) => (
                      <button
                        key={d.ip}
                        type="button"
                        onClick={() => selectLan(d.ip, d.port)}
                        className="w-full p-2.5 rounded-xl border border-[#E4DDD3] bg-white hover:border-[#D95D39] flex items-center justify-between cursor-pointer text-left"
                      >
                        <div>
                          <div className="font-semibold text-[#1C1917] font-mono">{d.ip}:{d.port}</div>
                          <div className="text-[#78716C]">Sin drivers · {d.latencyMs} ms</div>
                        </div>
                        <span className="px-2.5 py-1 rounded-lg bg-[#D95D39] text-white font-medium">Usar</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Windows USB installed */}
                {scanResult.usb?.installed?.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-[#57534E] flex items-center gap-1">
                      <Printer className="w-3.5 h-3.5" /> Impresoras en Windows
                    </div>
                    {scanResult.usb.installed.map((p) => (
                      <button
                        key={p.name}
                        type="button"
                        onClick={() => selectUsb(p.name)}
                        className="w-full p-2.5 rounded-xl border border-[#E4DDD3] bg-white hover:border-[#D95D39] flex items-center justify-between cursor-pointer text-left"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[#1C1917] truncate">{p.name}</div>
                          <div className="text-[#78716C] truncate">{p.port} · {p.driver} · {p.status}</div>
                        </div>
                        <span className="px-2.5 py-1 rounded-lg bg-[#292524] text-white font-medium shrink-0 ml-2">Usar</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Unassigned USB device warning */}
                {scanResult.diagnosis === 'usb_needs_driver' && (
                  <div className="p-3 rounded-xl bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      Cable USB detectado, pero falta crear la impresora en Windows
                    </div>
                    <div className="opacity-90">
                      {scanResult.usb.unassignedUsbDevices.map((d) => d.name).join(', ')}
                    </div>
                  </div>
                )}

                {/* None found */}
                {scanResult.diagnosis === 'none' && (
                  <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#E4DDD3] text-[#57534E]">
                    No se detectaron impresoras automáticas
                    {scanResult.platform !== 'win32' ? ' (USB solo se detecta en Windows).' : '. Revisá corriente/cable o ingresá la IP manualmente.'}
                  </div>
                )}
              </div>
            )}

            {/* Collapsible Windows Generic/Text Only guide */}
            <div className="pt-1 border-t border-[#EFEAE2]">
              <button
                type="button"
                onClick={() => setShowDriverGuide((v) => !v)}
                className="flex items-center gap-1 text-[#78716C] hover:text-[#1C1917] font-medium cursor-pointer"
              >
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showDriverGuide ? 'rotate-180' : ''}`} />
                Guía USB Windows (Generic / Text Only)
              </button>
              {showDriverGuide && (
                <ol className="mt-2 p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] space-y-1 list-decimal list-inside text-[#44403C]">
                  <li>Abrí <strong>Panel de control → Dispositivos e impresoras → Agregar impresora</strong>.</li>
                  <li>Elegí <strong>"La impresora deseada no está en la lista" → Impresora local</strong>.</li>
                  <li>Seleccioná el puerto <strong>USB001</strong> (o el puerto virtual USB disponible).</li>
                  <li>En fabricante elegí <strong>Generic → Generic / Text Only</strong>, nombrala <strong>POS80</strong> y tocá <strong>Re-escanear</strong>.</li>
                </ol>
              )}
            </div>

            {/* Manual IP shortcut */}
            <div className="pt-2 border-t border-[#EFEAE2] flex gap-2">
              <input
                type="text"
                placeholder="O ingresá IP LAN (ej: 192.168.1.50)"
                value={draft.lanIp}
                onChange={(e) => setDraft((d) => ({ ...d, mode: 'lan', lanIp: e.target.value }))}
                className="flex-1 px-2.5 py-1.5 rounded-lg border border-[#E4DDD3] font-mono"
              />
              <button
                type="button"
                disabled={!draft.lanIp.trim()}
                onClick={() => selectLan(draft.lanIp.trim(), 9100)}
                className="px-3 py-1.5 rounded-lg bg-[#292524] text-white font-medium disabled:opacity-40 cursor-pointer"
              >
                Continuar
              </button>
            </div>
          </div>
        )}

        {/* STEP 2: SEND CALIBRATION TICKET */}
        {step === 2 && (
          <div className="space-y-3.5">
            <div className="p-3 rounded-xl bg-[#FAF8F5] border border-[#EFEAE2] flex items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-[#1C1917]">
                  {draft.mode === 'lan' ? `Red (cable) ${draft.lanIp}:${draft.lanPort}` :
                   draft.mode === 'usb' ? `USB directo · ${draft.usbPrinterName}` :
                   draft.mode === 'electron_silent' ? `Driver Windows · ${draft.usbPrinterName || 'Predeterminada'}` :
                   'Vista Previa'}
                </div>
                <div className="text-[#78716C]">Envía un único ticket corto con tildes, ancho y corte</div>
              </div>
              <button type="button" onClick={() => setStep(1)} className="text-[#78716C] hover:text-[#1C1917] underline cursor-pointer">
                Cambiar
              </button>
            </div>

            {sendMsg && (
              <div className={`p-2.5 rounded-xl border font-medium space-y-2 ${
                fellBackToSilent ? 'bg-[#FEF3C7] border-[#FCD34D] text-[#92400E]' : 'bg-[#DCFCE7] border-[#BBF7D0] text-[#15803D]'
              }`}>
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{sendMsg}</span>
                </div>
                {fellBackToSilent && (
                  <button
                    type="button"
                    onClick={async () => {
                      await onSave({ ...draft, mode: 'electron_silent' });
                      onClose();
                    }}
                    className="w-full py-2 px-3 rounded-lg bg-[#292524] hover:bg-[#1C1917] text-white font-semibold cursor-pointer"
                  >
                    Guardar Driver Windows como predeterminado
                  </button>
                )}
              </div>
            )}
            {sendErr && (
              <div className="p-2.5 rounded-xl bg-[#FEE2E2] border border-[#FECACA] text-[#B91C1C] font-medium">
                {sendErr}
              </div>
            )}

            <button
              type="button"
              onClick={() => sendCalibration()}
              disabled={sending}
              className="w-full py-2.5 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {sending ? 'Imprimiendo...' : 'Imprimir ticket de calibración'}
            </button>

            {draft.mode === 'usb' && (
              <button
                type="button"
                onClick={switchToSilentAndTest}
                disabled={sending}
                className="w-full py-2 rounded-xl border border-[#FCD34D] bg-[#FEF3C7] text-[#92400E] hover:bg-[#FDE68A] font-medium cursor-pointer"
              >
                ¿Salió basura o símbolos raros? Probar modo Driver Windows
              </button>
            )}
            {!hasSilent && draft.mode === 'usb' && (
              <p className="text-[#78716C] text-center">
                (El modo Driver Windows silencioso se activa dentro de la app instalada `.exe`.)
              </p>
            )}

            <div className="flex justify-between pt-2 border-t border-[#EFEAE2]">
              <button type="button" onClick={() => setStep(1)} className="px-3 py-1.5 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
                Volver
              </button>
              <button type="button" onClick={() => setStep(3)} className="px-4 py-1.5 rounded-lg bg-[#292524] text-white font-semibold cursor-pointer">
                Siguiente: Calibrar
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: 3 QUICK QUESTIONS */}
        {step === 3 && (
          <div className="space-y-3.5">
            {isEscPos ? (
              <>
                {/* Q1: CodePage */}
                <div className="space-y-1.5">
                  <div className="font-semibold text-[#1C1917]">1. ¿Qué línea de tildes salió bien?</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                    {[
                      { id: 'cp858', label: '1) CP858' },
                      { id: 'cp850', label: '2) CP850' },
                      { id: 'wpc1252', label: '3) WPC1252' },
                      { id: 'ascii', label: 'Sin tildes' }
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDraft((d) => ({ ...d, codePage: opt.id }))}
                        className={`py-2 px-2 rounded-lg border font-medium cursor-pointer ${
                          draft.codePage === opt.id ? 'bg-[#292524] text-white border-[#292524]' : 'bg-[#FAF8F5] border-[#E4DDD3] text-[#44403C]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Q2: Width */}
                <div className="space-y-1.5">
                  <div className="font-semibold text-[#1C1917]">2. ¿La línea de 48 entró en 1 renglón?</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, columns: 48 }))}
                      className={`py-2 rounded-lg border font-medium cursor-pointer ${
                        draft.columns === 48 ? 'bg-[#292524] text-white border-[#292524]' : 'bg-[#FAF8F5] border-[#E4DDD3] text-[#44403C]'
                      }`}
                    >
                      Sí (48 columnas)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, columns: 42 }))}
                      className={`py-2 rounded-lg border font-medium cursor-pointer ${
                        draft.columns === 42 ? 'bg-[#292524] text-white border-[#292524]' : 'bg-[#FAF8F5] border-[#E4DDD3] text-[#44403C]'
                      }`}
                    >
                      No, se partió (42)
                    </button>
                  </div>
                </div>

                {/* Q3: Cut */}
                <div className="space-y-1.5">
                  <div className="font-semibold text-[#1C1917]">3. ¿Cortó el papel?</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, autoCut: true }))}
                      className={`py-2 rounded-lg border font-medium cursor-pointer ${
                        draft.autoCut && draft.cutMode !== 'none' ? 'bg-[#292524] text-white border-[#292524]' : 'bg-[#FAF8F5] border-[#E4DDD3] text-[#44403C]'
                      }`}
                    >
                      Sí ({CUT_LABELS[draft.cutMode]?.split(' ')[0] || 'OK'})
                    </button>
                    <button
                      type="button"
                      onClick={tryNextCutMode}
                      disabled={testingCut}
                      className="py-2 rounded-lg border border-[#D95D39] bg-[#FFF3EC] text-[#B84323] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {testingCut ? '...' : 'Probar otro corte'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraft((d) => ({ ...d, autoCut: false, cutMode: 'none' }))}
                      className={`py-2 rounded-lg border font-medium cursor-pointer ${
                        !draft.autoCut || draft.cutMode === 'none' ? 'bg-[#292524] text-white border-[#292524]' : 'bg-[#FAF8F5] border-[#E4DDD3] text-[#44403C]'
                      }`}
                    >
                      Sin corte
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="p-3.5 rounded-xl bg-[#DCFCE7] border border-[#BBF7D0] text-[#166534] space-y-1">
                <div className="font-semibold">Modo Driver Windows (UTF-8 nativo)</div>
                <p>No requiere calibrar CodePage ni ancho. Si el ticket salió legible, ya podés guardar.</p>
              </div>
            )}

            {sendMsg && <div className="text-[#15803D] font-medium">{sendMsg}</div>}
            {sendErr && <div className="text-[#B91C1C] font-medium">{sendErr}</div>}

            <div className="flex justify-between pt-2 border-t border-[#EFEAE2]">
              <button type="button" onClick={() => setStep(2)} className="px-3 py-2 rounded-lg border border-[#E4DDD3] font-medium cursor-pointer">
                Volver
              </button>
              <button
                type="button"
                onClick={handleFinish}
                className="px-4 py-2 rounded-xl bg-[#D95D39] hover:bg-[#C24D2B] text-white font-semibold cursor-pointer"
              >
                Guardar configuración
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
