import { Router } from 'express';
import { runInTransaction } from '../db/database.js';
import { requireAuth, requireOwner } from '../middleware/auth.js';
import { bumpCatalogVersion, recordAudit } from '../services/audit.js';

function mapChannel(r) {
  return {
    id: r.id,
    name: r.name,
    adjustmentPercent: Math.round(Number(r.adjustment_percent || 0) * 100) / 100,
    sortOrder: Number(r.sort_order) || 0,
    active: Boolean(r.active)
  };
}

export function createSalesChannelsRouter(db) {
  const router = Router();
  const auth = requireAuth(db);

  router.get('/sales-channels', auth, (req, res) => {
    const includeInactive = req.query.includeInactive === 'true';
    const sql = `
      SELECT * FROM sales_channels
      ${includeInactive ? '' : 'WHERE active = 1'}
      ORDER BY sort_order ASC, id ASC
    `;
    res.json(db.prepare(sql).all().map(mapChannel));
  });

  router.post('/sales-channels', auth, requireOwner, (req, res) => {
    const { name, adjustmentPercent = 0, sortOrder, active = true } = req.body || {};
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return res.status(400).json({ error: 'El nombre del canal es obligatorio.' });
    }
    const adj = Math.max(-100, Math.min(200, Math.round(Number(adjustmentPercent || 0) * 100) / 100));
    const nextOrder = sortOrder !== undefined
      ? Number(sortOrder) || 0
      : db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM sales_channels').get().m + 1;

    try {
      const result = db.prepare(`
        INSERT INTO sales_channels (name, adjustment_percent, sort_order, active)
        VALUES (?, ?, ?, ?)
      `).run(cleanName, adj, nextOrder, active ? 1 : 0);
      const created = db.prepare('SELECT * FROM sales_channels WHERE id = ?').get(Number(result.lastInsertRowid));
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'sales_channel',
        entityId: created.id,
        entityLabel: created.name,
        action: 'create',
        summary: `Canal creado (ajuste ${adj}%)`
      });
      res.status(201).json(mapChannel(created));
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: `Ya existe un canal llamado "${cleanName}".` });
      }
      throw err;
    }
  });

  router.patch('/sales-channels/reorder', auth, requireOwner, (req, res) => {
    const { orderedIds } = req.body || {};
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      return res.status(400).json({ error: 'Se esperaba una lista de IDs.' });
    }
    runInTransaction(db, () => {
      const stmt = db.prepare('UPDATE sales_channels SET sort_order = ? WHERE id = ?');
      orderedIds.forEach((id, idx) => stmt.run(idx + 1, Number(id)));
    });
    res.json({ ok: true });
  });

  router.patch('/sales-channels/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM sales_channels WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Canal no encontrado.' });

    const { name, adjustmentPercent, sortOrder, active } = req.body || {};
    if (active === false && existing.active) {
      const activeCount = db.prepare('SELECT COUNT(*) AS c FROM sales_channels WHERE active = 1').get().c;
      if (activeCount <= 1) {
        return res.status(400).json({ error: 'Debe quedar al menos un canal activo.' });
      }
    }

    const cleanName = name !== undefined ? String(name || '').trim() || existing.name : existing.name;
    const adj = adjustmentPercent !== undefined
      ? Math.max(-100, Math.min(200, Math.round(Number(adjustmentPercent || 0) * 100) / 100))
      : existing.adjustment_percent;

    try {
      db.prepare(`
        UPDATE sales_channels
        SET name = ?, adjustment_percent = ?, sort_order = ?, active = ?
        WHERE id = ?
      `).run(
        cleanName,
        adj,
        sortOrder !== undefined ? Number(sortOrder) || 0 : existing.sort_order,
        active !== undefined ? (active ? 1 : 0) : existing.active,
        id
      );
      const updated = db.prepare('SELECT * FROM sales_channels WHERE id = ?').get(id);
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'sales_channel',
        entityId: id,
        entityLabel: updated.name,
        action: 'update',
        before: { name: existing.name, adjustmentPercent: existing.adjustment_percent, active: Boolean(existing.active) },
        after: { name: updated.name, adjustmentPercent: updated.adjustment_percent, active: Boolean(updated.active) },
        fieldLabels: { name: 'Nombre', adjustmentPercent: 'Ajuste %', active: 'Activo' }
      });
      res.json(mapChannel(updated));
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: `Ya existe un canal llamado "${cleanName}".` });
      }
      throw err;
    }
  });

  router.delete('/sales-channels/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM sales_channels WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Canal no encontrado.' });

    if (String(existing.name).toLowerCase() === 'mostrador') {
      return res.status(400).json({ error: 'No se puede eliminar el canal Mostrador.' });
    }
    const activeCount = db.prepare('SELECT COUNT(*) AS c FROM sales_channels WHERE active = 1').get().c;
    if (existing.active && activeCount <= 1) {
      return res.status(400).json({ error: 'Debe quedar al menos un canal activo.' });
    }

    const usedCount = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE channel_id = ?').get(id).c;
    if (usedCount > 0) {
      db.prepare('UPDATE sales_channels SET active = 0 WHERE id = ?').run(id);
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'sales_channel',
        entityId: id,
        entityLabel: existing.name,
        action: 'update',
        summary: 'Canal desactivado (conserva historial)'
      });
      return res.json({ ok: true, deactivated: true, message: 'Tiene ventas registradas: se desactivó para conservar el historial.' });
    }

    db.prepare('DELETE FROM sales_channels WHERE id = ?').run(id);
    bumpCatalogVersion(db);
    recordAudit(db, {
      req,
      entityType: 'sales_channel',
      entityId: id,
      entityLabel: existing.name,
      action: 'delete',
      summary: 'Canal eliminado'
    });
    res.json({ ok: true, deleted: true });
  });

  return router;
}
