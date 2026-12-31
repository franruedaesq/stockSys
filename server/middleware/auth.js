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

function enrichWithRemoteContext(userObj, remoteContext) {
  if (!userObj || !remoteContext?.isRemote) return userObj;
  return {
    ...userObj,
    isRemote: true,
    remoteMode: remoteContext.mode || 'owner',
    remoteReadOnly: Boolean(remoteContext.readOnly),
    remoteActorName: remoteContext.actorName || '',
    remoteShopLabel: remoteContext.shopLabel || ''
  };
}

export function buildRemoteUser(db, remoteContext) {
  const owner = db.prepare("SELECT * FROM users WHERE role = 'owner' AND active = 1 ORDER BY id ASC LIMIT 1").get();
  if (!owner) return null;
  const base = sanitizeUser(owner);
  if (remoteContext?.mode === 'support') {
    base.name = remoteContext.actorName || 'Soporte Técnico';
  }
  return enrichWithRemoteContext(base, remoteContext);
}

export function resolveUserFromRequest(db, req) {
  const token = extractToken(req);
  if (token) {
    const session = activeSessions.get(token);
    if (session) {
      const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(session.userId);
      if (user) return enrichWithRemoteContext(sanitizeUser(user), req?.remoteContext);
    }
  }
  if (req?.remoteContext?.isRemote) {
    return buildRemoteUser(db, req.remoteContext);
  }
  return null;
}

export function requireAuth(db) {
  return (req, res, next) => {
    const token = extractToken(req);
    const session = token ? activeSessions.get(token) : null;
    if (session) {
      const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(session.userId);
      if (user) {
        req.user = enrichWithRemoteContext(sanitizeUser(user), req.remoteContext);
        req.token = token;
        return next();
      }
      activeSessions.delete(token);
    }
    if (req.remoteContext?.isRemote) {
      const remoteUser = buildRemoteUser(db, req.remoteContext);
      if (remoteUser) {
        req.user = remoteUser;
        req.token = '';
        return next();
      }
    }
    return res.status(401).json({ error: 'Sesión requerida. Ingresá tu PIN.' });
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
