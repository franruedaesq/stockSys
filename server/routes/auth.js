import { Router } from 'express';
import {
  createSession,
  deleteSession,
  hashPin,
  requireAuth,
  requireOwner,
  sanitizeUser,
  verifyPin
} from '../middleware/auth.js';
import { recordAudit } from '../services/audit.js';

export function createAuthRouter(db) {
  const router = Router();

  // Public list for PIN login selector (name + role only)
  router.get('/auth/users', (req, res) => {
    const rows = db.prepare(`
      SELECT id, name, role, can_manage_stock, can_cancel_orders, can_configure_pos, can_apply_discounts, active, created_at
      FROM users WHERE active = 1 ORDER BY role DESC, id ASC
    `).all();
    res.json(rows.map(sanitizeUser));
  });

  router.post('/auth/login', (req, res) => {
    const { userId, pin } = req.body || {};
    if (!pin || String(pin).length < 4) {
      return res.status(400).json({ error: 'Ingresá un PIN de al menos 4 dígitos.' });
    }

    let user = null;
    if (userId) {
      user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(Number(userId));
      if (!user || !verifyPin(String(pin), user.pin_hash)) {
        return res.status(401).json({ error: 'PIN incorrecto.' });
      }
    } else {
      const candidates = db.prepare('SELECT * FROM users WHERE active = 1').all();
      user = candidates.find((u) => verifyPin(String(pin), u.pin_hash)) || null;
      if (!user) {
        return res.status(401).json({ error: 'PIN incorrecto.' });
      }
    }

    const token = createSession(user);
    return res.json({ token, user: sanitizeUser(user) });
  });

  router.post('/auth/logout', requireAuth(db), (req, res) => {
    deleteSession(req.token);
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth(db), (req, res) => {
    res.json({ user: req.user });
  });

  // Owner user management
  router.get('/users', requireAuth(db), requireOwner, (req, res) => {
    const rows = db.prepare('SELECT * FROM users ORDER BY id ASC').all();
    res.json(rows.map(sanitizeUser));
  });

  router.post('/users', requireAuth(db), requireOwner, (req, res) => {
    const {
      name,
      role = 'employee',
      pin,
      canManageStock = true,
      canCancelOrders = false,
      canConfigurePos = false,
      canApplyDiscounts = false
    } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'El nombre es obligatorio.' });
    }
    if (!/^\d{4,6}$/.test(String(pin || ''))) {
      return res.status(400).json({ error: 'El PIN debe tener entre 4 y 6 dígitos.' });
    }
    if (!['owner', 'employee'].includes(role)) {
      return res.status(400).json({ error: 'Rol inválido.' });
    }

    try {
      const result = db.prepare(`
        INSERT INTO users (name, role, pin_hash, can_manage_stock, can_cancel_orders, can_configure_pos, can_apply_discounts, active)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
        String(name).trim(),
        role,
        hashPin(String(pin)),
        canManageStock ? 1 : 0,
        canCancelOrders ? 1 : 0,
        role === 'owner' || canConfigurePos ? 1 : 0,
        role === 'owner' || canApplyDiscounts ? 1 : 0
      );
      const created = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(result.lastInsertRowid));
      recordAudit(db, {
        req,
        entityType: 'user',
        entityId: created.id,
        entityLabel: created.name,
        action: 'create',
        summary: `Usuario creado (${created.role === 'owner' ? 'Dueño' : 'Empleado'})`
      });
      return res.status(201).json(sanitizeUser(created));
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: 'Ya existe un usuario con ese nombre.' });
      }
      throw err;
    }
  });

  router.patch('/users/:id', requireAuth(db), requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Usuario no encontrado.' });

    const { name, role, pin, canManageStock, canCancelOrders, canConfigurePos, canApplyDiscounts, active } = req.body || {};
    if (pin !== undefined && pin !== '' && !/^\d{4,6}$/.test(String(pin))) {
      return res.status(400).json({ error: 'El PIN debe tener entre 4 y 6 dígitos.' });
    }

    const nextRole = role && ['owner', 'employee'].includes(role) ? role : existing.role;
    const nextActive = active !== undefined ? (active ? 1 : 0) : existing.active;

    if (existing.role === 'owner' && (nextRole !== 'owner' || nextActive === 0)) {
      const activeOwners = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'owner' AND active = 1").get().c;
      if (activeOwners <= 1) {
        return res.status(400).json({ error: 'Debe quedar al menos un Dueño activo.' });
      }
    }

    db.prepare(`
      UPDATE users
      SET name = ?,
          role = ?,
          pin_hash = ?,
          can_manage_stock = ?,
          can_cancel_orders = ?,
          can_configure_pos = ?,
          can_apply_discounts = ?,
          active = ?
      WHERE id = ?
    `).run(
      name !== undefined ? String(name).trim() || existing.name : existing.name,
      nextRole,
      pin !== undefined && pin !== '' ? hashPin(String(pin)) : existing.pin_hash,
      canManageStock !== undefined ? (canManageStock ? 1 : 0) : existing.can_manage_stock,
      canCancelOrders !== undefined ? (canCancelOrders ? 1 : 0) : existing.can_cancel_orders,
      nextRole === 'owner' ? 1 : (canConfigurePos !== undefined ? (canConfigurePos ? 1 : 0) : existing.can_configure_pos),
      nextRole === 'owner' ? 1 : (canApplyDiscounts !== undefined ? (canApplyDiscounts ? 1 : 0) : existing.can_apply_discounts),
      nextActive,
      id
    );

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const changesBefore = {
      name: existing.name,
      role: existing.role,
      canManageStock: Boolean(existing.can_manage_stock),
      canCancelOrders: Boolean(existing.can_cancel_orders),
      canConfigurePos: Boolean(existing.can_configure_pos),
      canApplyDiscounts: Boolean(existing.can_apply_discounts),
      active: Boolean(existing.active)
    };
    const changesAfter = {
      name: updated.name,
      role: updated.role,
      canManageStock: Boolean(updated.can_manage_stock),
      canCancelOrders: Boolean(updated.can_cancel_orders),
      canConfigurePos: Boolean(updated.can_configure_pos),
      canApplyDiscounts: Boolean(updated.can_apply_discounts),
      active: Boolean(updated.active)
    };
    if (pin !== undefined && pin !== '') {
      changesBefore.pin = '••••';
      changesAfter.pin = '(cambiado)';
    }
    recordAudit(db, {
      req,
      entityType: 'user',
      entityId: id,
      entityLabel: updated.name,
      action: 'update',
      before: changesBefore,
      after: changesAfter,
      fieldLabels: {
        name: 'Nombre',
        role: 'Rol',
        pin: 'PIN',
        canManageStock: 'Stock',
        canCancelOrders: 'Anular/Corregir pagos',
        canConfigurePos: 'Config Mostrador',
        canApplyDiscounts: 'Descuentos/Salidas',
        active: 'Activo'
      }
    });
    res.json(sanitizeUser(updated));
  });

  return router;
}
