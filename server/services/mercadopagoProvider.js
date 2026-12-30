// Clean architectural stub for future Mercado Pago Dynamic QR integration
// Connects to the existing payment_accounts schema (provider = 'mercadopago', config_json)
// without performing any external API calls.

export class MercadoPagoStubProvider {
  constructor(db) {
    this.db = db;
  }

  getConfiguredAccounts() {
    if (!this.db) return [];
    try {
      return this.db.prepare(
        "SELECT id, name, alias, active, config_json FROM payment_accounts WHERE provider = 'mercadopago' ORDER BY sort_order ASC, id ASC"
      ).all().map((r) => {
        let config = {};
        try { config = JSON.parse(r.config_json || '{}'); } catch { config = {}; }
        return { id: r.id, name: r.name, alias: r.alias, active: Boolean(r.active), hasToken: Boolean(config.accessToken) };
      });
    } catch {
      return [];
    }
  }

  getStatus() {
    return {
      ready: false,
      provider: 'mercadopago',
      accounts: this.getConfiguredAccounts().length,
      message: 'Próximamente (requiere Access Token MP).'
    };
  }

  async createDynamicQrOrder(/* { accountId, order } */) {
    return {
      ok: false,
      error: 'Mercado Pago QR Dinámico no activado (requiere Access Token MP).'
    };
  }
}

export function createMercadoPagoProvider(db) {
  return new MercadoPagoStubProvider(db);
}
