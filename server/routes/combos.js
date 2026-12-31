import { Router } from 'express';
import { roundQty, runInTransaction } from '../db/database.js';
import { requireAuth, requireOwner } from '../middleware/auth.js';
import { bumpCatalogVersion, recordAudit } from '../services/audit.js';

function hydrateCombos(db, includeInactive = false) {
  const rows = db.prepare(
    includeInactive
      ? 'SELECT * FROM combos ORDER BY id ASC'
      : 'SELECT * FROM combos WHERE active = 1 ORDER BY id ASC'
  ).all();
  if (rows.length === 0) return [];
  const items = db.prepare(`
    SELECT ci.*, p.code AS product_code, p.name AS product_name, p.price AS product_price, p.active AS product_active
    FROM combo_items ci
    LEFT JOIN products p ON p.id = ci.product_id
    ORDER BY ci.id ASC
  `).all();
  const byCombo = new Map();
  for (const it of items) {
    if (!byCombo.has(it.combo_id)) byCombo.set(it.combo_id, []);
    byCombo.get(it.combo_id).push({
      productId: it.product_id,
      productCode: it.product_code || '',
      productName: it.product_name || '',
      productPrice: Number(it.product_price) || 0,
      qty: roundQty(it.qty)
    });
  }
  return rows.map((r) => {
    const list = byCombo.get(r.id) || [];
    const regularTotal = list.reduce((acc, i) => acc + Math.round(i.productPrice * i.qty), 0);
    return {
      id: r.id,
      name: r.name,
      code: r.code,
      price: Number(r.price) || 0,
      regularTotal,
      discountAmount: Math.max(0, regularTotal - (Number(r.price) || 0)),
      description: r.description || '',
      specialSurcharge: Number(r.special_surcharge) || 0,
      active: Boolean(r.active),
      items: list
    };
  });
}

export function createCombosRouter(db) {
  const router = Router();
  const auth = requireAuth(db);

  router.get('/combos', auth, (req, res) => {
    const includeInactive = req.query.includeInactive === 'true';
    res.json(hydrateCombos(db, includeInactive));
  });

  router.post('/combos', auth, requireOwner, (req, res) => {
    const { name, code, price, description = '', specialSurcharge = 0, items = [] } = req.body || {};
    const cleanName = String(name || '').trim();
    const cleanCode = String(code || cleanName.replace(/[^a-zA-Z0-9]/g, '')).trim().toUpperCase().slice(0, 12);
    if (!cleanName || !cleanCode) {
      return res.status(400).json({ error: 'Nombre y código del combo son obligatorios.' });
    }
    const validItems = (Array.isArray(items) ? items : []).filter((i) => Number(i.productId) > 0 && Number(i.qty) > 0);
    if (validItems.length === 0) {
      return res.status(400).json({ error: 'Agregá al menos un producto al combo.' });
    }

    try {
      const createdId = runInTransaction(db, () => {
        const resIns = db.prepare(`
          INSERT INTO combos (name, code, price, description, special_surcharge, active)
          VALUES (?, ?, ?, ?, ?, 1)
        `).run(
          cleanName,
          cleanCode,
          Math.max(0, Math.round(Number(price) || 0)),
          String(description || '').trim(),
          Math.max(0, Math.round(Number(specialSurcharge) || 0))
        );
        const comboId = Number(resIns.lastInsertRowid);
        const insItem = db.prepare('INSERT INTO combo_items (combo_id, product_id, qty) VALUES (?, ?, ?)');
        for (const it of validItems) {
          insItem.run(comboId, Number(it.productId), roundQty(it.qty));
        }
        return comboId;
      });
      const created = hydrateCombos(db, true).find((c) => c.id === createdId);
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'combo',
        entityId: created.id,
        entityLabel: created.name,
        action: 'create',
        summary: `Combo creado ($${created.price})`
      });
      res.status(201).json(created);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: `Ya existe un combo con el código ${cleanCode}.` });
      }
      throw err;
    }
  });

  router.patch('/combos/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM combos WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Combo no encontrado.' });
    const { name, code, price, description, specialSurcharge, active, items } = req.body || {};
    const cleanCode = code !== undefined
      ? String(code).trim().toUpperCase().slice(0, 12) || existing.code
      : existing.code;

    try {
      runInTransaction(db, () => {
        db.prepare(`
          UPDATE combos
          SET name = ?, code = ?, price = ?, description = ?, special_surcharge = ?, active = ?
          WHERE id = ?
        `).run(
          name !== undefined ? String(name || '').trim() || existing.name : existing.name,
          cleanCode,
          price !== undefined ? Math.max(0, Math.round(Number(price) || 0)) : existing.price,
          description !== undefined ? String(description || '').trim() : existing.description,
          specialSurcharge !== undefined ? Math.max(0, Math.round(Number(specialSurcharge) || 0)) : existing.special_surcharge,
          active !== undefined ? (active ? 1 : 0) : existing.active,
          id
        );
        if (Array.isArray(items)) {
          const validItems = items.filter((i) => Number(i.productId) > 0 && Number(i.qty) > 0);
          db.prepare('DELETE FROM combo_items WHERE combo_id = ?').run(id);
          const insItem = db.prepare('INSERT INTO combo_items (combo_id, product_id, qty) VALUES (?, ?, ?)');
          for (const it of validItems) {
            insItem.run(id, Number(it.productId), roundQty(it.qty));
          }
        }
      });
      const updated = hydrateCombos(db, true).find((c) => c.id === id);
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'combo',
        entityId: id,
        entityLabel: updated.name,
        action: 'update',
        before: { name: existing.name, price: existing.price, active: Boolean(existing.active) },
        after: { name: updated.name, price: updated.price, active: updated.active },
        fieldLabels: { name: 'Nombre', price: 'Precio', active: 'Activo' }
      });
      res.json(updated);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: `Ya existe un combo con el código ${cleanCode}.` });
      }
      throw err;
    }
  });

  router.delete('/combos/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT id, name FROM combos WHERE id = ?').get(id);
    db.prepare('DELETE FROM combos WHERE id = ?').run(id);
    if (existing) {
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'combo',
        entityId: id,
        entityLabel: existing.name,
        action: 'delete',
        summary: 'Combo eliminado'
      });
    }
    res.json({ ok: true });
  });

  return router;
}
