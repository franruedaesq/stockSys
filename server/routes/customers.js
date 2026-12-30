import { Router } from 'express';
import { requireAuth, requireOwner } from '../middleware/auth.js';

function mapCustomer(r) {
  return {
    id: r.id,
    name: r.name,
    phone: r.phone || '',
    address: r.address || '',
    notes: r.notes || '',
    stampsCount: Number(r.stamps_count) || 0,
    active: Boolean(r.active),
    createdAt: r.created_at
  };
}

export function createCustomersRouter(db) {
  const router = Router();
  const auth = requireAuth(db);

  router.get('/customers', auth, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const includeInactive = req.query.includeInactive === 'true';
    const rows = db.prepare(
      includeInactive
        ? 'SELECT * FROM customers ORDER BY stamps_count DESC, name ASC'
        : 'SELECT * FROM customers WHERE active = 1 ORDER BY stamps_count DESC, name ASC'
    ).all();
    const filtered = q
      ? rows.filter((r) => `${r.name} ${r.phone} ${r.address}`.toLowerCase().includes(q))
      : rows;
    res.json(filtered.map(mapCustomer));
  });

  router.post('/customers', auth, (req, res) => {
    const { name, phone = '', address = '', notes = '' } = req.body || {};
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return res.status(400).json({ error: 'El nombre del cliente es obligatorio.' });
    }
    const result = db.prepare(`
      INSERT INTO customers (name, phone, address, notes, stamps_count, active)
      VALUES (?, ?, ?, ?, 0, 1)
    `).run(cleanName, String(phone || '').trim(), String(address || '').trim(), String(notes || '').trim());
    const created = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(result.lastInsertRowid));
    res.status(201).json(mapCustomer(created));
  });

  router.patch('/customers/:id', auth, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Cliente no encontrado.' });
    const { name, phone, address, notes, stampsCount, active } = req.body || {};
    db.prepare(`
      UPDATE customers
      SET name = ?, phone = ?, address = ?, notes = ?, stamps_count = ?, active = ?
      WHERE id = ?
    `).run(
      name !== undefined ? String(name || '').trim() || existing.name : existing.name,
      phone !== undefined ? String(phone || '').trim() : existing.phone,
      address !== undefined ? String(address || '').trim() : existing.address,
      notes !== undefined ? String(notes || '').trim() : existing.notes,
      stampsCount !== undefined ? Math.max(0, Math.floor(Number(stampsCount) || 0)) : existing.stamps_count,
      active !== undefined ? (active ? 1 : 0) : existing.active,
      id
    );
    res.json(mapCustomer(db.prepare('SELECT * FROM customers WHERE id = ?').get(id)));
  });

  router.delete('/customers/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const used = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE customer_id = ?').get(id).c;
    if (used > 0) {
      db.prepare('UPDATE customers SET active = 0 WHERE id = ?').run(id);
      return res.json({ ok: true, deactivated: true });
    }
    db.prepare('DELETE FROM customers WHERE id = ?').run(id);
    res.json({ ok: true, deleted: true });
  });

  router.get('/customers/:id/last-order', auth, (req, res) => {
    const id = Number(req.params.id);
    const last = db.prepare(`
      SELECT id, order_number, created_at, cooking, note
      FROM orders
      WHERE customer_id = ? AND status != 'cancelled'
      ORDER BY id DESC
      LIMIT 1
    `).get(id);
    if (!last) return res.json({ order: null, items: [] });
    const items = db.prepare(`
      SELECT oi.product_id AS productId, oi.product_name AS productName, oi.qty, oi.unit_type AS unitType
      FROM order_items oi
      JOIN products p ON p.id = oi.product_id AND p.active = 1
      WHERE oi.order_id = ?
      ORDER BY oi.id ASC
    `).all(last.id);
    res.json({ order: last, items });
  });

  return router;
}
