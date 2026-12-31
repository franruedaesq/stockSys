import { getSetting, setSetting } from '../db/database.js';

export const SENSITIVE_FIELD_RE = /(pin|hash|secret|token|password|apikey|api_key|authorization)/i;

const IGNORED_DIFF_KEYS = new Set(['updated_at', 'created_at', 'updatedAt', 'createdAt']);

function formatDiffValue(val) {
  if (val === undefined || val === null || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'Sí' : 'No';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '—';
  if (typeof val === 'string') return val.length > 140 ? `${val.slice(0, 140)}…` : val;
  try {
    const s = JSON.stringify(val);
    return s.length > 160 ? `${s.slice(0, 160)}…` : s;
  } catch {
    return String(val);
  }
}

function valuesEqual(a, b) {
  if (a === b) return true;
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  if (typeof a === 'object' || typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

export function computeFieldDiff(beforeObj, afterObj, fieldLabels = {}) {
  const before = beforeObj && typeof beforeObj === 'object' ? beforeObj : {};
  const after = afterObj && typeof afterObj === 'object' ? afterObj : {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const diffs = [];

  for (const field of keys) {
    if (IGNORED_DIFF_KEYS.has(field)) continue;
    const bVal = before[field];
    const aVal = after[field];
    if (valuesEqual(bVal, aVal)) continue;

    const label = fieldLabels[field] || field;
    if (SENSITIVE_FIELD_RE.test(field)) {
      diffs.push({
        field,
        label,
        before: '••••',
        after: aVal ? '(modificado)' : '(quitado)'
      });
    } else {
      diffs.push({
        field,
        label,
        before: formatDiffValue(bVal),
        after: formatDiffValue(aVal)
      });
    }
  }

  return diffs;
}

export function resolveAuditOrigin(req, explicitOrigin = '') {
  if (explicitOrigin) return explicitOrigin;
  if (req?.remoteContext?.mode === 'support') return 'remote_support';
  if (req?.remoteContext?.mode === 'owner') return 'remote_owner';
  return 'local';
}

export function recordAudit(db, opts = {}) {
  try {
    const {
      req = null,
      user = req?.user || null,
      origin: explicitOrigin = '',
      entityType = 'system',
      entityId = '',
      entityLabel = '',
      action = 'update',
      before = null,
      after = null,
      fieldLabels = {},
      changes: explicitChanges = null,
      summary = ''
    } = opts;

    const changes = Array.isArray(explicitChanges)
      ? explicitChanges
      : (before || after ? computeFieldDiff(before, after, fieldLabels) : []);

    if (action === 'update' && changes.length === 0 && !summary) {
      return null;
    }

    const origin = resolveAuditOrigin(req, explicitOrigin);
    let userName = user?.name || 'Sistema';
    let userRole = user?.role || 'system';
    if (req?.remoteContext?.mode === 'support') {
      userName = req.remoteContext.actorName || 'Soporte Técnico';
      userRole = 'owner';
    } else if (req?.remoteContext?.mode === 'owner') {
      userName = req.remoteContext.actorName || user?.name || 'Dueño (Web)';
      userRole = 'owner';
    }

    const cleanChanges = changes.map((c) => {
      const f = String(c?.field || '');
      const l = String(c?.label || f);
      if (SENSITIVE_FIELD_RE.test(f) || SENSITIVE_FIELD_RE.test(l)) {
        return { field: f, label: l, before: '••••', after: '(modificado)' };
      }
      return {
        field: f,
        label: l,
        before: formatDiffValue(c?.before),
        after: formatDiffValue(c?.after)
      };
    });

    const autoSummary = summary || (cleanChanges.length > 0
      ? cleanChanges.slice(0, 4).map((c) => `${c.label}: ${c.before} → ${c.after}`).join(' · ')
      : '');

    const res = db.prepare(`
      INSERT INTO audit_logs (
        user_id, user_name, user_role, origin,
        entity_type, entity_id, entity_label, action, changes_json, summary
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      user?.id || null,
      String(userName).slice(0, 80),
      String(userRole).slice(0, 24),
      String(origin).slice(0, 32),
      String(entityType).slice(0, 40),
      String(entityId ?? '').slice(0, 40),
      String(entityLabel || '').slice(0, 120),
      String(action).slice(0, 32),
      JSON.stringify(cleanChanges),
      String(autoSummary).slice(0, 400)
    );

    // Lightweight auto-prune: keep last 5000 rows
    const countRow = db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get();
    if (countRow && Number(countRow.c) > 5000) {
      db.prepare(`
        DELETE FROM audit_logs
        WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY id DESC LIMIT 5000)
      `).run();
    }

    return { id: Number(res.lastInsertRowid), origin, changes: cleanChanges };
  } catch (err) {
    console.error('[StockSys Audit Error]', err?.message || err);
    return null;
  }
}

export function queryAuditLogs(db, filters = {}) {
  const {
    entityType = '',
    origin = '',
    search = '',
    from = '',
    to = '',
    limit = 100,
    offset = 0
  } = filters;

  const where = [];
  const params = [];

  if (entityType && entityType !== 'all') {
    where.push('entity_type = ?');
    params.push(String(entityType));
  }
  if (origin && origin !== 'all') {
    where.push('origin = ?');
    params.push(String(origin));
  }
  if (from) {
    where.push('created_at >= ?');
    params.push(String(from).length === 10 ? `${from} 00:00:00` : String(from));
  }
  if (to) {
    where.push('created_at <= ?');
    params.push(String(to).length === 10 ? `${to} 23:59:59` : String(to));
  }
  if (search && String(search).trim()) {
    const q = `%${String(search).trim()}%`;
    where.push('(entity_label LIKE ? OR user_name LIKE ? OR summary LIKE ? OR changes_json LIKE ? OR action LIKE ?)');
    params.push(q, q, q, q, q);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const total = Number(db.prepare(`SELECT COUNT(*) AS c FROM audit_logs ${whereSql}`).get(...params)?.c) || 0;

  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)));
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));

  const rows = db.prepare(`
    SELECT * FROM audit_logs
    ${whereSql}
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(...params, safeLimit, safeOffset);

  const items = rows.map((r) => {
    let changes = [];
    try { changes = JSON.parse(r.changes_json || '[]'); } catch { changes = []; }
    return {
      id: r.id,
      createdAt: r.created_at,
      userId: r.user_id,
      userName: r.user_name,
      userRole: r.user_role,
      origin: r.origin,
      entityType: r.entity_type,
      entityId: r.entity_id,
      entityLabel: r.entity_label,
      action: r.action,
      changes,
      summary: r.summary
    };
  });

  return { total, items };
}

export function getCatalogVersion(db) {
  return Number(getSetting(db, 'catalog_version', 1)) || 1;
}

export function bumpCatalogVersion(db) {
  const next = getCatalogVersion(db) + 1;
  setSetting(db, 'catalog_version', next);
  return next;
}
