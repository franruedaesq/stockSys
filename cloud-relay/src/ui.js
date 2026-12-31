function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const BASE_CSS = `
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #F5F2EC; color: #1C1917; min-height: 100vh;
  }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    border-radius: 10px; border: 1px solid #E4DDD3; background: #FFF; color: #1C1917;
    padding: 8px 13px; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none;
    transition: background .15s, border-color .15s;
  }
  .btn:hover { background: #FAF8F5; border-color: #C7BEB1; }
  .btn-primary { background: #D95D39; border-color: #D95D39; color: #FFF; }
  .btn-primary:hover { background: #C24D2B; border-color: #C24D2B; }
  .btn-dark { background: #292524; border-color: #292524; color: #FFF; }
  .btn-dark:hover { background: #1C1917; }
  .btn-danger { background: #FEF2F2; border-color: #FECACA; color: #B91C1C; }
  .btn-danger:hover { background: #FEE2E2; }
  .btn-sm { padding: 5px 10px; font-size: 12px; border-radius: 8px; }
  .input {
    width: 100%; border: 1px solid #D6CFC5; border-radius: 10px; padding: 9px 12px;
    font-size: 14px; background: #FFF; color: #1C1917; outline: none;
  }
  .input:focus { border-color: #D95D39; box-shadow: 0 0 0 3px rgba(217,93,57,.12); }
  .card {
    background: #FFF; border: 1px solid #E4DDD3; border-radius: 16px;
    box-shadow: 0 1px 3px rgba(28,25,23,.04);
  }
  .badge {
    display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px;
    border-radius: 999px; font-size: 11px; font-weight: 600; white-space: nowrap;
  }
  .b-ok { background: #DCFCE7; color: #15803D; }
  .b-warn { background: #FEF3C7; color: #92400E; }
  .b-err { background: #FEE2E2; color: #B91C1C; }
  .b-off { background: #EFEAE2; color: #57534E; }
`;

export function renderOwnerLoginPage({ error = '' } = {}) {
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>StockSys Web — Ingresar</title>
  <style>${BASE_CSS}</style>
</head>
<body style="display:flex;align-items:center;justify-content:center;padding:20px;">
  <div class="card" style="width:100%;max-width:380px;padding:28px;">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:18px;">
      <div style="width:38px;height:38px;border-radius:11px;background:#D95D39;color:#FFF;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:18px;">S</div>
      <div>
        <div style="font-weight:700;font-size:17px;">StockSys Web</div>
        <div style="font-size:12px;color:#78716C;">Acceso remoto a tu local</div>
      </div>
    </div>
    ${error ? `<div style="margin-bottom:14px;padding:10px 12px;border-radius:10px;background:#FEF2F2;border:1px solid #FECACA;color:#B91C1C;font-size:13px;">${esc(error)}</div>` : ''}
    <form method="POST" action="/web-auth/login" style="display:flex;flex-direction:column;gap:12px;">
      <div>
        <label style="display:block;font-size:12px;font-weight:600;color:#57534E;margin-bottom:4px;">Usuario</label>
        <input class="input" name="username" type="text" autocomplete="username" required placeholder="tu.local" />
      </div>
      <div>
        <label style="display:block;font-size:12px;font-weight:600;color:#57534E;margin-bottom:4px;">Contraseña</label>
        <input class="input" name="password" type="password" autocomplete="current-password" required placeholder="••••••••" />
      </div>
      <button class="btn btn-primary" type="submit" style="margin-top:6px;padding:11px;">Entrar al local</button>
    </form>
  </div>
</body>
</html>`;
}

export function renderAdminLoginPage({ error = '' } = {}) {
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>StockSys — Panel de Flota</title>
  <style>${BASE_CSS}</style>
</head>
<body style="display:flex;align-items:center;justify-content:center;padding:20px;">
  <div class="card" style="width:100%;max-width:380px;padding:28px;">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:18px;">
      <div style="width:38px;height:38px;border-radius:11px;background:#292524;color:#FFF;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:16px;">SF</div>
      <div>
        <div style="font-weight:700;font-size:17px;">Panel de Flota</div>
        <div style="font-size:12px;color:#78716C;">Soporte técnico StockSys</div>
      </div>
    </div>
    ${error ? `<div style="margin-bottom:14px;padding:10px 12px;border-radius:10px;background:#FEF2F2;border:1px solid #FECACA;color:#B91C1C;font-size:13px;">${esc(error)}</div>` : ''}
    <form method="POST" action="/admin/login" style="display:flex;flex-direction:column;gap:12px;">
      <div>
        <label style="display:block;font-size:12px;font-weight:600;color:#57534E;margin-bottom:4px;">Contraseña maestra</label>
        <input class="input" name="password" type="password" autocomplete="current-password" required autofocus placeholder="••••••••••••" />
      </div>
      <button class="btn btn-dark" type="submit" style="margin-top:6px;padding:11px;">Ingresar al Panel</button>
    </form>
  </div>
</body>
</html>`;
}

export function renderOfflinePage({ shopName = 'Local', isAdmin = false } = {}) {
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${esc(shopName)} — Sin conexión</title>
  <style>${BASE_CSS}</style>
</head>
<body style="display:flex;align-items:center;justify-content:center;padding:20px;">
  <div class="card" style="width:100%;max-width:440px;padding:28px;text-align:center;">
    <div style="font-size:32px;margin-bottom:8px;">📡</div>
    <h1 style="margin:0 0 8px;font-size:18px;">${esc(shopName)} está sin conexión</h1>
    <p style="margin:0 0 18px;font-size:13px;color:#57534E;line-height:1.5;">
      La computadora del local parece estar apagada, con StockSys cerrado o sin internet en este momento.
    </p>
    <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
      <button class="btn btn-primary" onclick="location.reload()">Reintentar</button>
      ${isAdmin ? '<a class="btn" href="/__remote/exit-shop">Volver al Panel de Flota</a>' : '<a class="btn" href="/__remote/logout">Cerrar sesión</a>'}
    </div>
  </div>
</body>
</html>`;
}

export function renderAdminDashboardPage() {
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>StockSys — Panel de Flota</title>
  <style>
    ${BASE_CSS}
    .wrap { max-width: 1220px; margin: 0 auto; padding: 18px 16px 40px; }
    .topbar { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:18px; }
    .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:10px; margin-bottom:16px; }
    .stat { padding:14px 16px; }
    .stat-v { font-size:24px; font-weight:700; margin-top:2px; }
    .stat-l { font-size:12px; color:#78716C; font-weight:500; }
    .shop-card { padding:14px 16px; margin-bottom:10px; display:flex; flex-direction:column; gap:10px; }
    .shop-row { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap; }
    .meta { font-size:12px; color:#57534E; display:flex; gap:12px; flex-wrap:wrap; }
    .modal-bg { position:fixed; inset:0; background:rgba(28,25,23,.45); display:none; align-items:center; justify-content:center; padding:16px; z-index:50; }
    .modal-bg.open { display:flex; }
    .modal { width:100%; max-width:540px; max-height:90vh; overflow:auto; padding:20px; }
    .chat-box { max-height:280px; overflow-y:auto; display:flex; flex-direction:column; gap:8px; padding:10px; background:#FAF8F5; border:1px solid #E4DDD3; border-radius:12px; margin:10px 0; }
    .msg { max-width:82%; padding:7px 11px; border-radius:12px; font-size:13px; line-height:1.4; }
    .msg-admin { align-self:flex-end; background:#292524; color:#FFF; }
    .msg-client { align-self:flex-start; background:#FFF; border:1px solid #E4DDD3; color:#1C1917; }
    .toast { position:fixed; bottom:18px; right:18px; background:#292524; color:#FFF; padding:10px 14px; border-radius:10px; font-size:13px; display:none; z-index:80; }
    .toast.show { display:block; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="topbar">
      <div style="display:flex;align-items:center;gap:10px;">
        <div style="width:34px;height:34px;border-radius:10px;background:#292524;color:#FFF;display:flex;align-items:center;justify-content:center;font-weight:700;">SF</div>
        <div>
          <div style="font-weight:700;font-size:18px;">StockSys · Panel de Flota</div>
          <div style="font-size:12px;color:#78716C;">Soporte remoto, backups R2 y accesos web</div>
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <button class="btn btn-sm" onclick="loadShops()">↻ Actualizar</button>
        <a class="btn btn-sm" href="/admin/logout">Cerrar sesión</a>
      </div>
    </div>

    <div class="stats" id="stats"></div>

    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
      <input class="input" id="search" placeholder="Buscar por nombre, alias o ID..." style="max-width:340px;" oninput="render()" />
      <select class="input" id="filterStatus" style="max-width:190px;" onchange="render()">
        <option value="all">Todos los locales</option>
        <option value="online">Solo en línea</option>
        <option value="offline">Solo sin conexión</option>
        <option value="alerts">Con alertas</option>
      </select>
    </div>

    <div id="list"><div class="card" style="padding:26px;text-align:center;color:#78716C;font-size:13px;">Cargando locales...</div></div>
  </div>

  <!-- Modal -->
  <div class="modal-bg" id="modalBg" onclick="if(event.target===this)closeModal()">
    <div class="card modal" id="modalBody"></div>
  </div>
  <div class="toast" id="toast"></div>

  <script>
    let shops = [];
    let latestVersion = '';
    let chatPoll = null;
    let activeChatId = null;

    function esc(s) {
      return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }
    function toast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.classList.add('show');
      setTimeout(() => el.classList.remove('show'), 2800);
    }
    function fmtAgo(iso) {
      if (!iso) return '—';
      const ms = Date.now() - new Date(iso).getTime();
      if (!Number.isFinite(ms) || ms < 0) return 'ahora';
      const min = Math.floor(ms / 60000);
      if (min < 1) return 'hace instantes';
      if (min < 60) return 'hace ' + min + 'm';
      const h = Math.floor(min / 60);
      if (h < 48) return 'hace ' + h + 'h';
      return 'hace ' + Math.floor(h / 24) + 'd';
    }
    function alertsFor(s) {
      const out = [];
      if (s.clockDriftMs && Math.abs(s.clockDriftMs) > 300000) out.push({ label: 'Reloj desfasado', cls: 'b-err' });
      const bMs = s.lastBackupAt ? Date.now() - new Date(s.lastBackupAt).getTime() : Infinity;
      if (!s.lastBackupAt || bMs > 3 * 86400000) out.push({ label: 'Sin backup >3d', cls: 'b-warn' });
      if ((s.stats?.recentErrorsCount || 0) > 0) out.push({ label: s.stats.recentErrorsCount + ' error(es)', cls: 'b-err' });
      if (latestVersion && s.appVersion && s.appVersion !== latestVersion) out.push({ label: 'Versión vieja (v' + s.appVersion + ')', cls: 'b-warn' });
      return out;
    }

    async function loadShops() {
      const res = await fetch('/admin/api/shops');
      if (res.status === 401) { location.href = '/admin'; return; }
      const data = await res.json();
      shops = data.shops || [];
      latestVersion = data.latestVersion || '';
      render();
    }

    function render() {
      const q = (document.getElementById('search').value || '').toLowerCase().trim();
      const f = document.getElementById('filterStatus').value;
      const onlineCount = shops.filter(s => s.online).length;
      const alertCount = shops.filter(s => alertsFor(s).length > 0).length;
      const backupToday = shops.filter(s => s.lastBackupAt && (Date.now() - new Date(s.lastBackupAt).getTime()) < 86400000).length;

      document.getElementById('stats').innerHTML =
        '<div class="card stat"><div class="stat-l">Total locales</div><div class="stat-v">' + shops.length + '</div></div>' +
        '<div class="card stat"><div class="stat-l">En línea ahora</div><div class="stat-v" style="color:#15803D;">' + onlineCount + '</div></div>' +
        '<div class="card stat"><div class="stat-l">Con alertas</div><div class="stat-v" style="color:' + (alertCount > 0 ? '#B45309' : '#1C1917') + ';">' + alertCount + '</div></div>' +
        '<div class="card stat"><div class="stat-l">Backup &lt;24h</div><div class="stat-v">' + backupToday + '</div></div>';

      const filtered = shops.filter(s => {
        if (f === 'online' && !s.online) return false;
        if (f === 'offline' && s.online) return false;
        if (f === 'alerts' && alertsFor(s).length === 0) return false;
        if (!q) return true;
        return [s.shopName, s.alias, s.installId, s.phone, s.webUsername].join(' ').toLowerCase().includes(q);
      });

      const listEl = document.getElementById('list');
      if (filtered.length === 0) {
        listEl.innerHTML = '<div class="card" style="padding:26px;text-align:center;color:#78716C;font-size:13px;">No hay locales registrados que coincidan con el filtro.</div>';
        return;
      }

      listEl.innerHTML = filtered.map(s => {
        const displayName = s.alias ? s.alias + ' (' + s.shopName + ')' : s.shopName;
        const alerts = alertsFor(s).map(a => '<span class="badge ' + a.cls + '">' + esc(a.label) + '</span>').join('');
        const planBadge = s.commercialStatus === 'paused'
          ? '<span class="badge b-off">Pausado</span>'
          : s.commercialStatus === 'pilot'
            ? '<span class="badge b-warn">Piloto</span>'
            : '<span class="badge b-ok">Activo</span>';
        const webBadge = s.webEnabled
          ? '<span class="badge b-ok">Web: ' + esc(s.webUsername) + (s.webReadOnly ? ' (Lectura)' : '') + '</span>'
          : '<span class="badge b-off">Web off</span>';

        return '<div class="card shop-card">' +
          '<div class="shop-row">' +
            '<div style="min-width:220px;">' +
              '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
                '<span class="badge ' + (s.online ? 'b-ok' : 'b-off') + '">' + (s.online ? '● En línea' : '○ Offline') + '</span>' +
                '<strong style="font-size:15px;">' + esc(displayName) + '</strong>' +
                planBadge + webBadge + alerts +
              '</div>' +
              '<div class="meta" style="margin-top:6px;">' +
                '<span>ID: <code>' + esc(s.installId.slice(0, 8)) + '…</code></span>' +
                '<span>v' + esc(s.appVersion || '?') + ' · ' + esc(s.platform || '?') + '</span>' +
                '<span>Visto: ' + fmtAgo(s.lastSeenAt) + '</span>' +
                '<span>Backup: ' + fmtAgo(s.lastBackupAt) + '</span>' +
                '<span>Ventas hoy: <strong>' + (s.stats?.ordersToday ?? 0) + '</strong></span>' +
                (s.phone ? '<span>Tel: ' + esc(s.phone) + '</span>' : '') +
              '</div>' +
              (s.notes ? '<div style="font-size:12px;color:#78716C;margin-top:4px;">Nota: ' + esc(s.notes) + '</div>' : '') +
            '</div>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
              '<button class="btn btn-primary btn-sm" ' + (s.online ? '' : 'disabled style="opacity:.45;" ') + 'onclick="enterShop(\\'' + esc(s.installId) + '\\')">Entrar al sistema</button>' +
              '<button class="btn btn-sm" onclick="openChat(\\'' + esc(s.installId) + '\\')">Chat</button>' +
              '<button class="btn btn-sm" onclick="openBackups(\\'' + esc(s.installId) + '\\')">Backups R2</button>' +
              '<button class="btn btn-sm" onclick="openWebAccess(\\'' + esc(s.installId) + '\\')">Acceso web</button>' +
              '<button class="btn btn-sm" onclick="openEdit(\\'' + esc(s.installId) + '\\')">Editar</button>' +
              '<button class="btn btn-danger btn-sm" onclick="deleteShop(\\'' + esc(s.installId) + '\\', \\'' + esc(displayName.replace(/\\'/g, '')) + '\\')">Borrar</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    function openModal(html) {
      document.getElementById('modalBody').innerHTML = html;
      document.getElementById('modalBg').classList.add('open');
    }
    function closeModal() {
      document.getElementById('modalBg').classList.remove('open');
      if (chatPoll) { clearInterval(chatPoll); chatPoll = null; }
      activeChatId = null;
    }

    async function enterShop(id) {
      const res = await fetch('/admin/api/enter/' + encodeURIComponent(id), { method: 'POST' });
      const data = await res.json();
      if (!res.ok) { toast(data.error || 'Error'); return; }
      location.href = '/';
    }

    function openEdit(id) {
      const s = shops.find(x => x.installId === id);
      if (!s) return;
      openModal(
        '<h3 style="margin:0 0 12px;">Editar ficha</h3>' +
        '<div style="display:flex;flex-direction:column;gap:10px;font-size:13px;">' +
          '<label>Alias visible<input class="input" id="fAlias" value="' + esc(s.alias || '') + '" placeholder="Ej: María — Nueva Córdoba" /></label>' +
          '<label>Teléfono / WhatsApp<input class="input" id="fPhone" value="' + esc(s.phone || '') + '" /></label>' +
          '<label>Estado comercial<select class="input" id="fStatus">' +
            '<option value="pilot"' + (s.commercialStatus==='pilot'?' selected':'') + '>Piloto</option>' +
            '<option value="active"' + (s.commercialStatus==='active'?' selected':'') + '>Activo</option>' +
            '<option value="paused"' + (s.commercialStatus==='paused'?' selected':'') + '>Pausado</option>' +
          '</select></label>' +
          '<label>Notas internas<textarea class="input" id="fNotes" rows="3">' + esc(s.notes || '') + '</textarea></label>' +
          '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">' +
            '<button class="btn" onclick="closeModal()">Cancelar</button>' +
            '<button class="btn btn-primary" onclick="saveEdit(\\'' + esc(id) + '\\')">Guardar</button>' +
          '</div>' +
        '</div>'
      );
    }

    async function saveEdit(id) {
      const res = await fetch('/admin/api/shops/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          alias: document.getElementById('fAlias').value,
          phone: document.getElementById('fPhone').value,
          commercialStatus: document.getElementById('fStatus').value,
          notes: document.getElementById('fNotes').value
        })
      });
      if (!res.ok) { const d = await res.json(); toast(d.error || 'Error'); return; }
      toast('Ficha actualizada');
      closeModal();
      loadShops();
    }

    function openWebAccess(id) {
      const s = shops.find(x => x.installId === id);
      if (!s) return;
      openModal(
        '<h3 style="margin:0 0 6px;">Acceso Web para Dueño</h3>' +
        '<p style="margin:0 0 12px;font-size:12px;color:#78716C;">El dueño entra en <code>https://' + location.host + '</code> con este usuario y contraseña (separado de su PIN local).</p>' +
        '<div style="display:flex;flex-direction:column;gap:10px;font-size:13px;">' +
          '<label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="wEnabled" ' + (s.webEnabled?'checked':'') + ' /> Habilitar acceso web para este local</label>' +
          '<label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="wReadOnly" ' + (s.webReadOnly?'checked':'') + ' /> Modo solo lectura (no permite editar ni cobrar desde la web)</label>' +
          '<label>Usuario<input class="input" id="wUser" value="' + esc(s.webUsername || '') + '" placeholder="ej: maria.empanadas" /></label>' +
          '<label>Nueva contraseña (mín. 8 caracteres; dejar vacía para conservar)<input class="input" id="wPass" type="password" placeholder="••••••••" /></label>' +
          '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">' +
            '<button class="btn" onclick="closeModal()">Cancelar</button>' +
            '<button class="btn btn-primary" onclick="saveWebAccess(\\'' + esc(id) + '\\')">Guardar acceso</button>' +
          '</div>' +
        '</div>'
      );
    }

    async function saveWebAccess(id) {
      const res = await fetch('/admin/api/shops/' + encodeURIComponent(id) + '/web-access', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: document.getElementById('wEnabled').checked,
          readOnly: document.getElementById('wReadOnly').checked,
          username: document.getElementById('wUser').value,
          password: document.getElementById('wPass').value
        })
      });
      const d = await res.json();
      if (!res.ok) { toast(d.error || 'Error'); return; }
      toast('Acceso web guardado');
      closeModal();
      loadShops();
    }

    async function openBackups(id) {
      const s = shops.find(x => x.installId === id);
      openModal('<h3 style="margin:0 0 10px;">Backups R2 · ' + esc(s?.alias || s?.shopName || id) + '</h3><div style="font-size:13px;color:#78716C;">Cargando copias...</div>');
      const res = await fetch('/admin/api/shops/' + encodeURIComponent(id) + '/backups');
      const data = await res.json();
      const items = data.backups || [];
      openModal(
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;">' +
          '<h3 style="margin:0;">Backups R2 · ' + esc(s?.alias || s?.shopName || '') + '</h3>' +
          '<button class="btn btn-primary btn-sm" ' + (s?.online ? '' : 'disabled style="opacity:.45;" ') + 'onclick="triggerBackup(\\'' + esc(id) + '\\')">+ Crear ahora</button>' +
        '</div>' +
        (items.length === 0
          ? '<div style="padding:18px;text-align:center;font-size:13px;color:#78716C;">Todavía no hay backups en R2 para este local.</div>'
          : '<div style="display:flex;flex-direction:column;gap:8px;">' +
              items.map(b =>
                '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:9px 11px;border:1px solid #E4DDD3;border-radius:10px;font-size:12px;">' +
                  '<div><strong>' + esc(b.fileName) + '</strong><div style="color:#78716C;">' + Math.round((b.size || 0) / 1024) + ' KB · ' + new Date(b.uploaded).toLocaleString('es-AR') + '</div></div>' +
                  '<a class="btn btn-sm" href="/admin/api/shops/' + encodeURIComponent(id) + '/backups/download?key=' + encodeURIComponent(b.key) + '">Descargar .db</a>' +
                '</div>'
              ).join('') +
            '</div>') +
        '<div style="display:flex;justify-content:flex-end;margin-top:14px;"><button class="btn" onclick="closeModal()">Cerrar</button></div>'
      );
    }

    async function triggerBackup(id) {
      toast('Solicitando backup al local...');
      const res = await fetch('/admin/api/shops/' + encodeURIComponent(id) + '/backups/trigger', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) { toast(data.error || 'No se pudo generar'); return; }
      toast('Backup subido a R2');
      openBackups(id);
      loadShops();
    }

    async function openChat(id) {
      activeChatId = id;
      const s = shops.find(x => x.installId === id);
      const renderChat = (state) => {
        const msgs = state.messages || [];
        openModal(
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
            '<h3 style="margin:0;">Chat · ' + esc(s?.alias || s?.shopName || '') + '</h3>' +
            '<span class="badge ' + (state.open ? 'b-ok' : 'b-off') + '">' + (state.open ? 'Burbuja activa' : 'Burbuja cerrada') + '</span>' +
          '</div>' +
          '<div class="chat-box" id="chatBox">' +
            (msgs.length === 0 ? '<div style="font-size:12px;color:#78716C;text-align:center;margin:20px 0;">Sin mensajes todavía. Al enviar o abrir chat, aparece un circulito discreto en la esquina del local.</div>' :
              msgs.map(m => '<div class="msg ' + (m.sender==='admin'?'msg-admin':'msg-client') + '">' + esc(m.text) + '<div style="font-size:10px;opacity:.65;margin-top:2px;">' + new Date(m.ts).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'}) + '</div></div>').join('')) +
          '</div>' +
          '<div style="display:flex;gap:8px;">' +
            '<input class="input" id="chatInput" placeholder="Escribí un mensaje..." onkeydown="if(event.key===\\'Enter\\')sendChat()" />' +
            '<button class="btn btn-primary" onclick="sendChat()">Enviar</button>' +
          '</div>' +
          '<div style="display:flex;justify-content:space-between;gap:8px;margin-top:12px;">' +
            '<div style="display:flex;gap:6px;">' +
              (!state.open ? '<button class="btn btn-sm" onclick="chatAction(\\'open\\')">Abrir burbuja</button>' : '<button class="btn btn-danger btn-sm" onclick="chatAction(\\'close\\')">Cerrar chat y quitar burbuja</button>') +
            '</div>' +
            '<button class="btn btn-sm" onclick="closeModal()">Salir</button>' +
          '</div>'
        );
        const box = document.getElementById('chatBox');
        if (box) box.scrollTop = box.scrollHeight;
      };

      const refresh = async () => {
        if (activeChatId !== id) return;
        const r = await fetch('/admin/api/shops/' + encodeURIComponent(id) + '/chat');
        if (r.ok) {
          const d = await r.json();
          const prevVal = document.getElementById('chatInput')?.value || '';
          renderChat(d);
          const inp = document.getElementById('chatInput');
          if (inp && prevVal) { inp.value = prevVal; inp.focus(); }
        }
      };
      await refresh();
      if (chatPoll) clearInterval(chatPoll);
      chatPoll = setInterval(refresh, 4000);
    }

    async function chatAction(action) {
      if (!activeChatId) return;
      await fetch('/admin/api/shops/' + encodeURIComponent(activeChatId) + '/chat/' + action, { method: 'POST' });
      toast(action === 'open' ? 'Burbuja habilitada en el local' : 'Chat cerrado');
      openChat(activeChatId);
    }

    async function sendChat() {
      const inp = document.getElementById('chatInput');
      const text = (inp?.value || '').trim();
      if (!text || !activeChatId) return;
      inp.value = '';
      const r = await fetch('/admin/api/shops/' + encodeURIComponent(activeChatId) + '/chat/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text })
      });
      if (!r.ok) { toast('Error enviando mensaje'); return; }
      openChat(activeChatId);
    }

    async function deleteShop(id, label) {
      if (!confirm('¿Quitar "' + label + '" del panel de flota? (No borra nada en la PC del cliente)')) return;
      const res = await fetch('/admin/api/shops/' + encodeURIComponent(id), { method: 'DELETE' });
      if (res.ok) { toast('Local quitado'); loadShops(); }
    }

    loadShops();
    setInterval(loadShops, 15000);
  </script>
</body>
</html>`;
}
