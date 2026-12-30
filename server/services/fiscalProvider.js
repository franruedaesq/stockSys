// Clean architectural stub for future ARCA (ex-AFIP) electronic invoicing (Factura C)
// No external network calls or certificates are executed in local/free mode.

export function buildAfipQrUrl({
  ver = 1,
  fecha = '',
  cuit = 0,
  ptoVta = 1,
  tipoCmp = 11, // 11 = Factura C
  nroCmp = 0,
  importe = 0,
  moneda = 'PES',
  ctz = 1,
  tipoDocRec = 99,
  nroDocRec = 0,
  tipoCodAut = 'E',
  codAut = 0
} = {}) {
  const payload = {
    ver: Number(ver) || 1,
    fecha: String(fecha || ''),
    cuit: Number(cuit) || 0,
    ptoVta: Number(ptoVta) || 1,
    tipoCmp: Number(tipoCmp) || 11,
    nroCmp: Number(nroCmp) || 0,
    importe: Number(importe) || 0,
    moneda: String(moneda || 'PES'),
    ctz: Number(ctz) || 1,
    tipoDocRec: Number(tipoDocRec) || 99,
    nroDocRec: Number(nroDocRec) || 0,
    tipoCodAut: String(tipoCodAut || 'E'),
    codAut: Number(codAut) || 0
  };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  return `https://www.afip.gob.ar/fe/qr/?p=${encodeURIComponent(b64)}`;
}

export class ArcaStubProvider {
  getStatus() {
    return {
      ready: false,
      provider: 'arca',
      message: 'Próximamente (requiere certificado ARCA).'
    };
  }

  async emitInvoice(/* order, customer */) {
    return {
      ok: false,
      error: 'Facturación ARCA no activada (requiere certificado ARCA).'
    };
  }
}

export const defaultFiscalProvider = new ArcaStubProvider();
