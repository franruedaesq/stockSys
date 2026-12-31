import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const activeSessions = new Map();

export function applyOwnerPinRescue(db, userDataDir) {
  const rescuePinFile = path.join(userDataDir, 'reset-owner-pin.txt');
  if (!fs.existsSync(rescuePinFile)) return { rescued: false, changes: 0 };
  const res = db.prepare("UPDATE users SET pin_hash = ? WHERE role = 'owner' AND active = 1").run(hashPin('1234'));
  fs.unlinkSync(rescuePinFile);
  return { rescued: true, changes: Number(res?.changes) || 0, filePath: rescuePinFile };
}

export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPin(pin, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, hexHash] = storedHash.split(':');
  if (!salt || !hexHash) return false;
  const derived = crypto.scryptSync(String(pin), salt, 64);
  const storedBuf = Buffer.from(hexHash, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function createSession(user) {
  const token = crypto.randomBytes(24).toString('hex');
  activeSessions.set(token, {
    userId: user.id,
    createdAt: Date.now()
  });
  return token;
}

export function deleteSession(token) {
  if (token) activeSessions.delete(token);
}

export function clearAllSessions() {
  activeSessions.clear();
}

export function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    canManageStock: Boolean(row.can_manage_stock),
    canCancelOrders: Boolean(row.can_cancel_orders),
    canConfigurePos: row.role === 'owner' || Boolean(row.can_configure_pos),
    canApplyDiscounts: row.role === 'owner' || Boolean(row.can_apply_discounts),
    active: Boolean(row.active),
    createdAt: row.created_at
  };
}

export function extractToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return '';
}

export function resolveUserFromRequest(db, req) {
  const token = extractToken(req);
  if (!token) return null;
  const session = activeSessions.get(token);
  if (!session) return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(session.userId);
  if (!user) return null;
  return sanitizeUser(user);
}

export function requireAuth(db) {
  return (req, res, next) => {
    const token = extractToken(req);
    const session = token ? activeSessions.get(token) : null;
    if (!session) {
      return res.status(401).json({ error: 'Sesión requerida. Ingresá tu PIN.' });
    }
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(session.userId);
    if (!user) {
      activeSessions.delete(token);
      return res.status(401).json({ error: 'Usuario inactivo o no encontrado.' });
    }
    req.user = sanitizeUser(user);
    req.token = token;
    return next();
  };
}

export function requireOwner(req, res, next) {
  if (!req.user || req.user.role !== 'owner') {
    return res.status(403).json({ error: 'Solo el Dueño puede realizar esta acción.' });
  }
  return next();
}

export function requireStockAccess(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Sesión requerida.' });
  }
  if (req.user.role === 'owner' || req.user.canManageStock) {
    return next();
  }
  return res.status(403).json({ error: 'No tenés permiso para modificar el stock.' });
}

export function requirePosConfigAccess(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Sesión requerida.' });
  }
  if (req.user.role === 'owner' || req.user.canConfigurePos) {
    return next();
  }
  return res.status(403).json({ error: 'Solo el Dueño (o un usuario autorizado) puede configurar el Mostrador.' });
}

export function requireDiscountAccess(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Sesión requerida.' });
  }
  if (req.user.role === 'owner' || req.user.canApplyDiscounts) {
    return next();
  }
  return res.status(403).json({ error: 'No tenés permiso para aplicar descuentos manuales ni salidas sin venta.' });
}
