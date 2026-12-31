import { Router } from 'express';
import { roundQty, runInTransaction } from '../db/database.js';
import { requireAuth, requireOwner } from '../middleware/auth.js';
import { bumpCatalogVersion, recordAudit } from '../services/audit.js';

function csvCell(val) {
  const s = String(val ?? '');
  if (s.includes(';') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function parseCsvLine(line, delimiter = ';') {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseBoolCell(val, fallback = true) {
  const s = String(val ?? '').trim().toLowerCase();
  if (!s) return fallback;
  if (['0', 'false', 'no', 'n', 'off'].includes(s)) return false;
  if (['1', 'true', 'si', 'sí', 's', 'on', 'yes'].includes(s)) return true;
  return fallback;
}

function mapProduct(row) {
  let aliases = [];
  try {
    aliases = JSON.parse(row.aliases_json || '[]');
  } catch {
    aliases = [];
  }
  const catBox = Math.max(1, Number(row.default_units_per_box) || 48);
  const ownBox = row.units_per_box ? Math.max(1, Number(row.units_per_box)) : null;
  return {
    id: row.id,
    categoryId: row.category_id,
    categoryName: row.category_name,
    categorySlug: row.category_slug,
    categoryColor: row.color_hex,
    categoryBg: row.bg_hex,
    categoryBorder: row.border_hex,
    categoryUnitsPerBox: catBox,
    code: row.code,
    name: row.name,
    description: row.description,
    price: row.price,
    franchiseCost: Number(row.franchise_cost) || 0,
    targetStock: Number(row.target_stock) || 0,
    unitsPerBox: ownBox,
    effectiveUnitsPerBox: ownBox || catBox,
    isConsignment: row.is_consignment !== undefined ? Boolean(row.is_consignment) : true,
    usesFreezer: row.uses_freezer !== undefined ? Boolean(row.uses_freezer) : true,
    barcode: row.barcode || '',
    unitType: row.unit_type === 'kg' ? 'kg' : 'unit',
    stock: roundQty(row.stock),
    lowStockThreshold: roundQty(row.low_stock_threshold),
    trackStock: Boolean(row.track_stock),
    isBestSeller: Boolean(row.is_best_seller),
    aliases,
    sortOrder: row.sort_order,
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function hydrateBoxTemplates(db, includeInactive = false) {
  const tpls = db.prepare(
    includeInactive
      ? 'SELECT * FROM box_templates ORDER BY id ASC'
      : 'SELECT * FROM box_templates WHERE active = 1 ORDER BY id ASC'
  ).all();
  if (tpls.length === 0) return [];
  const items = db.prepare(`
    SELECT bti.template_id, bti.product_id, bti.qty, p.code, p.name, p.active AS product_active
    FROM box_template_items bti
    JOIN products p ON p.id = bti.product_id
    ORDER BY bti.id ASC
  `).all();
  const byTpl = new Map();
  for (const it of items) {
    if (!byTpl.has(it.template_id)) byTpl.set(it.template_id, []);
    byTpl.get(it.template_id).push({
      productId: it.product_id,
      code: it.code,
      name: it.name,
      qty: it.qty,
      productActive: Boolean(it.product_active)
    });
  }
  return tpls.map((t) => {
    const list = byTpl.get(t.id) || [];
    return {
      id: t.id,
      name: t.name,
      code: t.code,
      active: Boolean(t.active),
      totalUnits: list.reduce((acc, i) => acc + i.qty, 0),
      items: list
    };
  });
}

function mapCategory(row) {
  return {
    ...row,
    defaultUnitsPerBox: Math.max(1, Number(row.default_units_per_box) || 48)
  };
}

function slugify(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'cat-' + Date.now();
}

export function createProductsRouter(db) {
  const router = Router();
  const auth = requireAuth(db);

  // Categories
  router.get('/categories', auth, (req, res) => {
    const includeInactive = req.query.includeInactive === 'true';
    const sql = includeInactive
      ? 'SELECT * FROM categories ORDER BY sort_order ASC, id ASC'
      : 'SELECT * FROM categories WHERE active = 1 ORDER BY sort_order ASC, id ASC';
    res.json(db.prepare(sql).all().map(mapCategory));
  });

  router.post('/categories', auth, requireOwner, (req, res) => {
    const {
      name,
      color_hex = '#0284C7',
      bg_hex = '#F0F9FF',
      border_hex = '#BAE6FD',
      sort_order,
      defaultUnitsPerBox,
      default_units_per_box
    } = req.body || {};

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'El nombre de la categoría es obligatorio.' });
    }
    const slug = slugify(name);
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories').get().m;
    const upb = Math.max(1, Math.floor(Number(defaultUnitsPerBox ?? default_units_per_box) || 48));

    try {
      const result = db.prepare(`
        INSERT INTO categories (name, slug, color_hex, bg_hex, border_hex, sort_order, default_units_per_box, active)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      `).run(String(name).trim(), slug, color_hex, bg_hex, border_hex, sort_order ?? maxOrder + 1, upb);
      const created = db.prepare('SELECT * FROM categories WHERE id = ?').get(Number(result.lastInsertRowid));
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'category',
        entityId: created.id,
        entityLabel: created.name,
        action: 'create',
        summary: `Categoría creada (${upb} u./caja)`
      });
      res.status(201).json(mapCategory(created));
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: 'Ya existe una categoría con ese nombre.' });
      }
      throw err;
    }
  });

  router.patch('/categories/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Categoría no encontrada.' });

    const { name, color_hex, bg_hex, border_hex, sort_order, defaultUnitsPerBox, default_units_per_box, active } = req.body || {};
    const rawUpb = defaultUnitsPerBox ?? default_units_per_box;
    const nextUpb = rawUpb !== undefined
      ? Math.max(1, Math.floor(Number(rawUpb) || 1))
      : Math.max(1, Number(existing.default_units_per_box) || 48);

    db.prepare(`
      UPDATE categories
      SET name = ?, color_hex = ?, bg_hex = ?, border_hex = ?, sort_order = ?, default_units_per_box = ?, active = ?
      WHERE id = ?
    `).run(
      name !== undefined ? String(name).trim() || existing.name : existing.name,
      color_hex ?? existing.color_hex,
      bg_hex ?? existing.bg_hex,
      border_hex ?? existing.border_hex,
      sort_order !== undefined ? Number(sort_order) : existing.sort_order,
      nextUpb,
      active !== undefined ? (active ? 1 : 0) : existing.active,
      id
    );
    const updated = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    bumpCatalogVersion(db);
    recordAudit(db, {
      req,
      entityType: 'category',
      entityId: id,
      entityLabel: updated.name,
      action: 'update',
      before: { name: existing.name, defaultUnitsPerBox: existing.default_units_per_box, active: Boolean(existing.active) },
      after: { name: updated.name, defaultUnitsPerBox: updated.default_units_per_box, active: Boolean(updated.active) },
      fieldLabels: { name: 'Nombre', defaultUnitsPerBox: 'U. por caja', active: 'Activa' }
    });
    res.json(mapCategory(updated));
  });

  // Products
  router.get('/products', auth, (req, res) => {
    const includeInactive = req.query.includeInactive === 'true';
    const sql = `
      SELECT p.*, c.name AS category_name, c.slug AS category_slug,
             c.color_hex, c.bg_hex, c.border_hex, c.sort_order AS cat_sort_order,
             c.default_units_per_box
      FROM products p
      JOIN categories c ON c.id = p.category_id
      ${includeInactive ? '' : 'WHERE p.active = 1 AND c.active = 1'}
      ORDER BY p.sort_order ASC, p.id ASC
    `;
    res.json(db.prepare(sql).all().map(mapProduct));
  });

  router.post('/products', auth, requireOwner, (req, res) => {
    const {
      categoryId,
      code,
      name,
      description = '',
      price,
      franchiseCost = 0,
      targetStock = 0,
      unitsPerBox = null,
      isConsignment,
      usesFreezer,
      barcode = '',
      unitType = 'unit',
      stock = 0,
      lowStockThreshold = 5,
      trackStock = true,
      isBestSeller = false,
      aliases = []
    } = req.body || {};

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'El nombre del producto es obligatorio.' });
    }
    if (!code || !String(code).trim()) {
      return res.status(400).json({ error: 'El código corto es obligatorio.' });
    }
    if (!Number.isFinite(Number(price)) || Number(price) < 0) {
      return res.status(400).json({ error: 'El precio debe ser un número válido.' });
    }
    const cat = db.prepare('SELECT id, slug FROM categories WHERE id = ?').get(Number(categoryId));
    if (!cat) {
      return res.status(400).json({ error: 'Categoría inválida.' });
    }

    const isDrink = String(cat.slug || '').toLowerCase() === 'bebidas';
    const cleanCode = String(code).trim().toUpperCase().slice(0, 6);
    const cleanAliases = Array.isArray(aliases)
      ? aliases.map((a) => String(a).trim()).filter(Boolean)
      : String(aliases || '').split(',').map((a) => a.trim()).filter(Boolean);
    const cleanUnitType = unitType === 'kg' ? 'kg' : 'unit';
    const initStock = Math.max(0, cleanUnitType === 'kg' ? roundQty(stock) : Math.floor(Number(stock) || 0));
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM products').get().m;
    const cleanUpb = unitsPerBox !== null && unitsPerBox !== '' && Number(unitsPerBox) > 0
      ? Math.max(1, Math.floor(Number(unitsPerBox)))
      : null;

    try {
      const createdId = runInTransaction(db, () => {
        const result = db.prepare(`
          INSERT INTO products (
            category_id, code, name, description, price, franchise_cost, target_stock,
            units_per_box, is_consignment, uses_freezer, barcode, unit_type, stock,
            low_stock_threshold, track_stock, is_best_seller, aliases_json, sort_order, active
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(
          cat.id,
          cleanCode,
          String(name).trim(),
          String(description || '').trim(),
          Math.round(Number(price)),
          Math.max(0, Math.round(Number(franchiseCost) || 0)),
          Math.max(0, roundQty(targetStock)),
          cleanUpb,
          (isConsignment !== undefined ? Boolean(isConsignment) : !isDrink) ? 1 : 0,
          (usesFreezer !== undefined ? Boolean(usesFreezer) : !isDrink) ? 1 : 0,
          String(barcode || '').trim(),
          cleanUnitType,
          initStock,
          Math.max(0, roundQty(lowStockThreshold)),
          trackStock ? 1 : 0,
          isBestSeller ? 1 : 0,
          JSON.stringify(cleanAliases),
          maxOrder + 1
        );
        const id = Number(result.lastInsertRowid);
        if (trackStock && initStock > 0) {
          db.prepare(`
            INSERT INTO stock_movements (
              product_id, user_id, order_id, type, qty_delta, unit_mode, raw_qty, units_per_box_used, reason, note, stock_after
            ) VALUES (?, ?, NULL, 'in', ?, 'unit', ?, 1, 'Stock inicial', 'Alta de producto', ?)
          `).run(id, req.user.id, initStock, initStock, initStock);
        }
        return id;
      });

      const row = db.prepare(`
        SELECT p.*, c.name AS category_name, c.slug AS category_slug,
               c.color_hex, c.bg_hex, c.border_hex, c.default_units_per_box
        FROM products p JOIN categories c ON c.id = p.category_id
        WHERE p.id = ?
      `).get(createdId);
      const mapped = mapProduct(row);
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'product',
        entityId: mapped.id,
        entityLabel: `${mapped.name} (${mapped.code})`,
        action: 'create',
        summary: `Alta de producto · Precio: $${mapped.price}`
      });
      res.status(201).json(mapped);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: `Ya existe un producto con el código ${cleanCode}.` });
      }
      throw err;
    }
  });

  // Bulk reorder products (must come before :id)
  router.patch('/products/reorder', auth, requireOwner, (req, res) => {
    const { orderedIds } = req.body || {};
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      return res.status(400).json({ error: 'Se esperaba una lista de IDs.' });
    }
    runInTransaction(db, () => {
      const stmt = db.prepare("UPDATE products SET sort_order = ?, updated_at = datetime('now', 'localtime') WHERE id = ?");
      orderedIds.forEach((id, idx) => {
        stmt.run(idx + 1, Number(id));
      });
    });
    res.json({ ok: true });
  });

  // Bulk price or franchise cost update with optional dryRun preview
  router.post('/products/bulk-price', auth, requireOwner, (req, res) => {
    const {
      categoryId = null,
      onlyCurrentPrice = null,
      productIds = null,
      targetField = 'price', // 'price' | 'franchise_cost'
      mode = 'fixed', // 'fixed' | 'percent' | 'delta'
      value,
      roundTo = 100,
      dryRun = false
    } = req.body || {};

    const numVal = Number(value);
    if (!Number.isFinite(numVal)) {
      return res.status(400).json({ error: 'Ingresá un valor numérico válido.' });
    }

    const col = targetField === 'franchise_cost' ? 'franchise_cost' : 'price';
    const clauses = ['active = 1'];
    const params = [];
    if (Array.isArray(productIds)) {
      const cleanIds = Array.from(new Set(productIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)));
      if (cleanIds.length === 0) {
        return res.json({ count: 0, targetField: col, dryRun: Boolean(dryRun), items: [] });
      }
      clauses.push(`id IN (${cleanIds.map(() => '?').join(', ')})`);
      params.push(...cleanIds);
    }
    if (categoryId) {
      clauses.push('category_id = ?');
      params.push(Number(categoryId));
    }
    if (onlyCurrentPrice !== null && onlyCurrentPrice !== '' && Number.isFinite(Number(onlyCurrentPrice))) {
      clauses.push(`${col} = ?`);
      params.push(Number(onlyCurrentPrice));
    }

    const targets = db.prepare(`SELECT id, code, name, ${col} AS cur_val FROM products WHERE ${clauses.join(' AND ')} ORDER BY sort_order ASC`).all(...params);
    const step = Math.max(1, Number(roundTo) || 1);

    const preview = targets.map((p) => {
      let nextPrice = p.cur_val;
      if (mode === 'fixed') {
        nextPrice = Math.max(0, Math.round(numVal));
      } else if (mode === 'percent') {
        const raw = p.cur_val * (1 + numVal / 100);
        nextPrice = Math.max(0, Math.round(raw / step) * step);
      } else if (mode === 'delta') {
        nextPrice = Math.max(0, Math.round(p.cur_val + numVal));
      }
      return { id: p.id, code: p.code, name: p.name, oldPrice: p.cur_val, newPrice: nextPrice };
    });

    if (!dryRun && preview.length > 0) {
      runInTransaction(db, () => {
        const stmt = db.prepare(`UPDATE products SET ${col} = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`);
        for (const item of preview) {
          stmt.run(item.newPrice, item.id);
        }
      });
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'bulk_price',
        entityId: col,
        entityLabel: `${preview.length} producto(s) (${col === 'franchise_cost' ? 'Costo franquicia' : 'Precio'})`,
        action: 'bulk_update',
        changes: preview.slice(0, 25).map((item) => ({
          field: item.code,
          label: item.name,
          before: `$${item.oldPrice}`,
          after: `$${item.newPrice}`
        })),
        summary: `Actualización masiva (${mode} ${numVal}) en ${preview.length} producto(s)`
      });
    }

    res.json({ count: preview.length, targetField: col, dryRun: Boolean(dryRun), items: preview });
  });

  // Export / Import Catalog JSON (cloning carta between locations without wiping stock)
  router.get('/catalog/export', auth, requireOwner, (req, res) => {
    const categories = db.prepare('SELECT name, slug, color_hex, bg_hex, border_hex, sort_order, default_units_per_box, active FROM categories ORDER BY sort_order ASC, id ASC').all();
    const products = db.prepare(`
      SELECT p.code, p.name, p.description, p.price, p.franchise_cost, p.target_stock,
             p.units_per_box, p.is_consignment, p.uses_freezer, p.barcode,
             p.low_stock_threshold, p.track_stock, p.is_best_seller, p.aliases_json,
             p.sort_order, p.active, c.slug AS category_slug
      FROM products p
      JOIN categories c ON c.id = p.category_id
      ORDER BY p.sort_order ASC, p.id ASC
    `).all().map((p) => {
      let aliases = [];
      try { aliases = JSON.parse(p.aliases_json || '[]'); } catch { aliases = []; }
      return {
        code: p.code,
        name: p.name,
        description: p.description,
        categorySlug: p.category_slug,
        price: p.price,
        franchiseCost: p.franchise_cost,
        targetStock: p.target_stock,
        unitsPerBox: p.units_per_box,
        isConsignment: Boolean(p.is_consignment),
        usesFreezer: Boolean(p.uses_freezer),
        barcode: p.barcode || '',
        unitType: p.unit_type === 'kg' ? 'kg' : 'unit',
        lowStockThreshold: p.low_stock_threshold,
        trackStock: Boolean(p.track_stock),
        isBestSeller: Boolean(p.is_best_seller),
        aliases,
        sortOrder: p.sort_order,
        active: Boolean(p.active)
      };
    });

    const boxTemplates = hydrateBoxTemplates(db, true).map((t) => ({
      name: t.name,
      code: t.code,
      active: t.active,
      items: t.items.map((i) => ({ productCode: i.code, qty: i.qty }))
    }));

    res.json({
      format: 'stocksys-catalog-v3',
      exportedAt: new Date().toISOString(),
      categories: categories.map((c) => ({
        name: c.name,
        slug: c.slug,
        color_hex: c.color_hex,
        bg_hex: c.bg_hex,
        border_hex: c.border_hex,
        sort_order: c.sort_order,
        defaultUnitsPerBox: c.default_units_per_box,
        active: Boolean(c.active)
      })),
      products,
      boxTemplates
    });
  });

  router.post('/catalog/import', auth, requireOwner, (req, res) => {
    const payload = req.body || {};
    const categories = Array.isArray(payload.categories) ? payload.categories : [];
    const products = Array.isArray(payload.products) ? payload.products : [];
    const boxTemplates = Array.isArray(payload.boxTemplates) ? payload.boxTemplates : [];

    if (categories.length === 0 && products.length === 0) {
      return res.status(400).json({ error: 'El JSON no contiene categorías ni productos válidos.' });
    }

    const stats = runInTransaction(db, () => {
      let categoriesUpserted = 0;
      let productsCreated = 0;
      let productsUpdated = 0;
      let templatesUpserted = 0;

      for (const c of categories) {
        if (!c?.name) continue;
        const slug = String(c.slug || slugify(c.name)).trim().toLowerCase();
        const upb = Math.max(1, Math.floor(Number(c.defaultUnitsPerBox ?? c.default_units_per_box) || 48));
        const existing = db.prepare('SELECT id FROM categories WHERE slug = ?').get(slug);
        if (existing) {
          db.prepare(`
            UPDATE categories
            SET name = ?, color_hex = ?, bg_hex = ?, border_hex = ?, sort_order = ?, default_units_per_box = ?, active = ?
            WHERE id = ?
          `).run(
            String(c.name).trim(),
            c.color_hex || '#0284C7',
            c.bg_hex || '#F0F9FF',
            c.border_hex || '#BAE6FD',
            Number(c.sort_order ?? 0),
            upb,
            c.active === false ? 0 : 1,
            existing.id
          );
        } else {
          db.prepare(`
            INSERT INTO categories (name, slug, color_hex, bg_hex, border_hex, sort_order, default_units_per_box, active)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            String(c.name).trim(),
            slug,
            c.color_hex || '#0284C7',
            c.bg_hex || '#F0F9FF',
            c.border_hex || '#BAE6FD',
            Number(c.sort_order ?? 0),
            upb,
            c.active === false ? 0 : 1
          );
        }
        categoriesUpserted += 1;
      }

      const catRows = db.prepare('SELECT id, slug FROM categories').all();
      const catBySlug = Object.fromEntries(catRows.map((r) => [r.slug.toLowerCase(), r.id]));
      const fallbackCatId = catRows[0]?.id;

      for (const p of products) {
        if (!p?.code || !p?.name) continue;
        const cleanCode = String(p.code).trim().toUpperCase().slice(0, 6);
        const catId = catBySlug[String(p.categorySlug || '').toLowerCase()] || fallbackCatId;
        if (!catId) continue;

        const cleanAliases = Array.isArray(p.aliases) ? p.aliases.map((a) => String(a).trim()).filter(Boolean) : [];
        const cleanUpb = p.unitsPerBox !== null && p.unitsPerBox !== undefined && Number(p.unitsPerBox) > 0
          ? Math.max(1, Math.floor(Number(p.unitsPerBox)))
          : null;

        const existing = db.prepare('SELECT id FROM products WHERE UPPER(code) = ?').get(cleanCode);
        if (existing) {
          db.prepare(`
            UPDATE products
            SET category_id = ?, name = ?, description = ?, price = ?, franchise_cost = ?, target_stock = ?,
                units_per_box = ?, is_consignment = ?, uses_freezer = ?, barcode = ?, unit_type = ?,
                low_stock_threshold = ?, track_stock = ?, is_best_seller = ?, aliases_json = ?,
                sort_order = ?, active = ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(
            catId,
            String(p.name).trim(),
            String(p.description || '').trim(),
            Math.max(0, Math.round(Number(p.price) || 0)),
            Math.max(0, Math.round(Number(p.franchiseCost) || 0)),
            Math.max(0, roundQty(p.targetStock)),
            cleanUpb,
            p.isConsignment === false ? 0 : 1,
            p.usesFreezer === false ? 0 : 1,
            String(p.barcode || '').trim(),
            p.unitType === 'kg' ? 'kg' : 'unit',
            Math.max(0, roundQty(p.lowStockThreshold ?? 5)),
            p.trackStock === false ? 0 : 1,
            p.isBestSeller ? 1 : 0,
            JSON.stringify(cleanAliases),
            Number(p.sortOrder ?? 0),
            p.active === false ? 0 : 1,
            existing.id
          );
          productsUpdated += 1;
        } else {
          db.prepare(`
            INSERT INTO products (
              category_id, code, name, description, price, franchise_cost, target_stock,
              units_per_box, is_consignment, uses_freezer, barcode, unit_type, stock,
              low_stock_threshold, track_stock, is_best_seller, aliases_json, sort_order, active
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
          `).run(
            catId,
            cleanCode,
            String(p.name).trim(),
            String(p.description || '').trim(),
            Math.max(0, Math.round(Number(p.price) || 0)),
            Math.max(0, Math.round(Number(p.franchiseCost) || 0)),
            Math.max(0, roundQty(p.targetStock)),
            cleanUpb,
            p.isConsignment === false ? 0 : 1,
            p.usesFreezer === false ? 0 : 1,
            String(p.barcode || '').trim(),
            p.unitType === 'kg' ? 'kg' : 'unit',
            Math.max(0, roundQty(p.lowStockThreshold ?? 5)),
            p.trackStock === false ? 0 : 1,
            p.isBestSeller ? 1 : 0,
            JSON.stringify(cleanAliases),
            Number(p.sortOrder ?? 0),
            p.active === false ? 0 : 1
          );
          productsCreated += 1;
        }
      }

      const prodRows = db.prepare('SELECT id, code FROM products').all();
      const prodByCode = Object.fromEntries(prodRows.map((r) => [r.code.toUpperCase(), r.id]));

      for (const t of boxTemplates) {
        if (!t?.name || !t?.code || !Array.isArray(t.items)) continue;
        const cleanCode = String(t.code).trim().toUpperCase();
        const existing = db.prepare('SELECT id FROM box_templates WHERE UPPER(code) = ?').get(cleanCode);
        let tplId;
        if (existing) {
          db.prepare('UPDATE box_templates SET name = ?, active = ? WHERE id = ?')
            .run(String(t.name).trim(), t.active === false ? 0 : 1, existing.id);
          db.prepare('DELETE FROM box_template_items WHERE template_id = ?').run(existing.id);
          tplId = existing.id;
        } else {
          const ins = db.prepare('INSERT INTO box_templates (name, code, active) VALUES (?, ?, ?)')
            .run(String(t.name).trim(), cleanCode, t.active === false ? 0 : 1);
          tplId = Number(ins.lastInsertRowid);
        }
        const insItem = db.prepare('INSERT INTO box_template_items (template_id, product_id, qty) VALUES (?, ?, ?)');
        for (const it of t.items) {
          const pid = prodByCode[String(it.productCode || '').toUpperCase()];
          const qty = Math.floor(Number(it.qty));
          if (pid && qty > 0) insItem.run(tplId, pid, qty);
        }
        templatesUpserted += 1;
      }

      return { categoriesUpserted, productsCreated, productsUpdated, templatesUpserted };
    });

    bumpCatalogVersion(db);
    recordAudit(db, {
      req,
      entityType: 'catalog_import',
      entityId: 'json',
      entityLabel: 'Importación JSON de catálogo',
      action: 'import',
      summary: `${stats.productsCreated} creados, ${stats.productsUpdated} actualizados, ${stats.categoriesUpserted} categorías`
    });
    res.json({ ok: true, ...stats });
  });

  // Catalog CSV Export / Import
  router.get('/catalog/export.csv', auth, requireOwner, (req, res) => {
    const rows = db.prepare(`
      SELECT p.*, c.name AS category_name
      FROM products p
      JOIN categories c ON c.id = p.category_id
      ORDER BY p.sort_order ASC, p.id ASC
    `).all();
    const header = [
      'codigo', 'nombre', 'categoria', 'precio', 'costo_franquicia', 'stock_objetivo',
      'u_por_caja', 'consignacion', 'freezer', 'unidad', 'codigo_barras',
      'controla_stock', 'mas_vendido', 'alias', 'descripcion'
    ].join(';');
    const lines = rows.map((p) => {
      let aliases = [];
      try { aliases = JSON.parse(p.aliases_json || '[]'); } catch { aliases = []; }
      return [
        p.code,
        p.name,
        p.category_name,
        p.price,
        p.franchise_cost || 0,
        p.target_stock || 0,
        p.units_per_box ?? '',
        p.is_consignment ? 'si' : 'no',
        p.uses_freezer ? 'si' : 'no',
        p.unit_type === 'kg' ? 'kg' : 'unit',
        p.barcode || '',
        p.track_stock ? 'si' : 'no',
        p.is_best_seller ? 'si' : 'no',
        aliases.join('|'),
        p.description || ''
      ].map(csvCell).join(';');
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="stocksys-catalogo.csv"');
    res.send('\ufeff' + [header, ...lines].join('\n'));
  });

  router.post('/catalog/import-csv', auth, requireOwner, (req, res) => {
    const { csvText = '' } = req.body || {};
    const cleanText = String(csvText || '').replace(/^\ufeff/, '').replace(/\r\n/g, '\n').trim();
    if (!cleanText) {
      return res.status(400).json({ error: 'El archivo CSV está vacío.' });
    }
    const rawLines = cleanText.split('\n').filter((l) => l.trim());
    if (rawLines.length < 2) {
      return res.status(400).json({ error: 'El CSV debe tener encabezados y al menos una fila.' });
    }
    const delimiter = rawLines[0].includes(';') ? ';' : ',';
    const headers = parseCsvLine(rawLines[0], delimiter).map((h) => h.toLowerCase().trim());
    const idx = (names) => headers.findIndex((h) => names.includes(h));

    const cCode = idx(['codigo', 'code', 'cod']);
    const cName = idx(['nombre', 'name', 'producto']);
    const cCat = idx(['categoria', 'category', 'cat']);
    const cPrice = idx(['precio', 'price']);
    const cCost = idx(['costo_franquicia', 'costo', 'franchise_cost', 'franchisecost']);
    const cTarget = idx(['stock_objetivo', 'objetivo', 'target_stock', 'targetstock']);
    const cUpb = idx(['u_por_caja', 'units_per_box', 'caja']);
    const cCons = idx(['consignacion', 'is_consignment']);
    const cFreezer = idx(['freezer', 'uses_freezer']);
    const cUnit = idx(['unidad', 'unit_type', 'unittype']);
    const cBarcode = idx(['codigo_barras', 'barcode', 'ean']);
    const cTrack = idx(['controla_stock', 'track_stock']);
    const cBest = idx(['mas_vendido', 'is_best_seller', 'best_seller']);
    const cAlias = idx(['alias', 'aliases']);
    const cDesc = idx(['descripcion', 'description']);

    if (cCode === -1 || cName === -1) {
      return res.status(400).json({ error: 'El CSV requiere al menos las columnas "codigo" y "nombre".' });
    }

    const result = runInTransaction(db, () => {
      let created = 0;
      let updated = 0;
      let skipped = 0;
      const catCache = new Map(
        db.prepare('SELECT id, name, slug FROM categories').all().map((c) => [c.slug.toLowerCase(), c.id])
      );
      let maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM products').get().m;

      for (let i = 1; i < rawLines.length; i++) {
        const cols = parseCsvLine(rawLines[i], delimiter);
        const code = String(cols[cCode] || '').trim().toUpperCase().slice(0, 6);
        const name = String(cols[cName] || '').trim();
        if (!code || !name) {
          skipped += 1;
          continue;
        }
        const catName = cCat >= 0 && cols[cCat] ? cols[cCat].trim() : 'General';
        const catSlug = slugify(catName) || 'general';
        let catId = catCache.get(catSlug);
        if (!catId) {
          const existingCat = db.prepare('SELECT id FROM categories WHERE slug = ? OR LOWER(name) = LOWER(?)').get(catSlug, catName);
          if (existingCat) {
            catId = existingCat.id;
          } else {
            const catMax = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories').get().m;
            const ins = db.prepare(`
              INSERT INTO categories (name, slug, color_hex, bg_hex, border_hex, sort_order, default_units_per_box, active)
              VALUES (?, ?, '#0284C7', '#F0F9FF', '#BAE6FD', ?, 48, 1)
            `).run(catName, catSlug, catMax + 1);
            catId = Number(ins.lastInsertRowid);
          }
          catCache.set(catSlug, catId);
        }

        const price = cPrice >= 0 ? Math.max(0, Math.round(Number(String(cols[cPrice] || '0').replace(',', '.')) || 0)) : 0;
        const cost = cCost >= 0 ? Math.max(0, Math.round(Number(String(cols[cCost] || '0').replace(',', '.')) || 0)) : 0;
        const target = cTarget >= 0 ? Math.max(0, roundQty(String(cols[cTarget] || '0').replace(',', '.'))) : 0;
        const upbRaw = cUpb >= 0 ? Number(cols[cUpb]) : NaN;
        const upb = Number.isFinite(upbRaw) && upbRaw > 0 ? Math.max(1, Math.floor(upbRaw)) : null;
        const isCons = cCons >= 0 ? (parseBoolCell(cols[cCons], true) ? 1 : 0) : 1;
        const usesFrz = cFreezer >= 0 ? (parseBoolCell(cols[cFreezer], true) ? 1 : 0) : 1;
        const unitType = cUnit >= 0 && String(cols[cUnit] || '').trim().toLowerCase() === 'kg' ? 'kg' : 'unit';
        const barcode = cBarcode >= 0 ? String(cols[cBarcode] || '').trim() : '';
        const trackStock = cTrack >= 0 ? (parseBoolCell(cols[cTrack], true) ? 1 : 0) : 1;
        const isBest = cBest >= 0 ? (parseBoolCell(cols[cBest], false) ? 1 : 0) : 0;
        const aliases = cAlias >= 0 && cols[cAlias]
          ? String(cols[cAlias]).split(/[|,]/).map((a) => a.trim()).filter(Boolean)
          : [];
        const description = cDesc >= 0 ? String(cols[cDesc] || '').trim() : '';

        const existing = db.prepare('SELECT id FROM products WHERE UPPER(code) = ?').get(code);
        if (existing) {
          db.prepare(`
            UPDATE products
            SET category_id = ?, name = ?, description = ?, price = ?, franchise_cost = ?, target_stock = ?,
                units_per_box = ?, is_consignment = ?, uses_freezer = ?, barcode = ?, unit_type = ?,
                track_stock = ?, is_best_seller = ?, aliases_json = ?, updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(
            catId, name, description, price, cost, target,
            upb, isCons, usesFrz, barcode, unitType,
            trackStock, isBest, JSON.stringify(aliases), existing.id
          );
          updated += 1;
        } else {
          maxOrder += 1;
          db.prepare(`
            INSERT INTO products (
              category_id, code, name, description, price, franchise_cost, target_stock,
              units_per_box, is_consignment, uses_freezer, barcode, unit_type, stock,
              low_stock_threshold, track_stock, is_best_seller, aliases_json, sort_order, active
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 5, ?, ?, ?, ?, 1)
          `).run(
            catId, code, name, description, price, cost, target,
            upb, isCons, usesFrz, barcode, unitType,
            trackStock, isBest, JSON.stringify(aliases), maxOrder
          );
          created += 1;
        }
      }

      return { created, updated, skipped };
    });

    bumpCatalogVersion(db);
    recordAudit(db, {
      req,
      entityType: 'catalog_import',
      entityId: 'csv',
      entityLabel: 'Importación CSV de catálogo',
      action: 'import',
      summary: `${result.created} creados, ${result.updated} actualizados, ${result.skipped} omitidos`
    });
    res.json({ ok: true, ...result });
  });

  // Box Templates (Caja Surtida) CRUD
  router.get('/box-templates', auth, (req, res) => {
    const includeInactive = req.query.includeInactive === 'true';
    res.json(hydrateBoxTemplates(db, includeInactive));
  });

  router.post('/box-templates', auth, requireOwner, (req, res) => {
    const { name, code, items = [] } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'El nombre de la caja surtida es obligatorio.' });
    }
    const cleanCode = String(code || slugify(name)).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12) || `CAJA${Date.now()}`;
    const validItems = Array.isArray(items)
      ? items.filter((i) => Number(i.productId) > 0 && Math.floor(Number(i.qty)) > 0)
      : [];
    if (validItems.length === 0) {
      return res.status(400).json({ error: 'Agregá al menos un producto a la caja surtida.' });
    }

    try {
      const id = runInTransaction(db, () => {
        const resIns = db.prepare('INSERT INTO box_templates (name, code, active) VALUES (?, ?, 1)')
          .run(String(name).trim(), cleanCode);
        const tplId = Number(resIns.lastInsertRowid);
        const insItem = db.prepare('INSERT INTO box_template_items (template_id, product_id, qty) VALUES (?, ?, ?)');
        for (const it of validItems) {
          insItem.run(tplId, Number(it.productId), Math.floor(Number(it.qty)));
        }
        return tplId;
      });
      const created = hydrateBoxTemplates(db, true).find((t) => t.id === id);
      res.status(201).json(created);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: `Ya existe una caja surtida con el código ${cleanCode}.` });
      }
      throw err;
    }
  });

  router.patch('/box-templates/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM box_templates WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Plantilla no encontrada.' });

    const { name, code, active, items } = req.body || {};
    const cleanCode = code !== undefined
      ? String(code).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12) || existing.code
      : existing.code;

    try {
      runInTransaction(db, () => {
        db.prepare('UPDATE box_templates SET name = ?, code = ?, active = ? WHERE id = ?').run(
          name !== undefined ? String(name).trim() || existing.name : existing.name,
          cleanCode,
          active !== undefined ? (active ? 1 : 0) : existing.active,
          id
        );
        if (Array.isArray(items)) {
          const validItems = items.filter((i) => Number(i.productId) > 0 && Math.floor(Number(i.qty)) > 0);
          db.prepare('DELETE FROM box_template_items WHERE template_id = ?').run(id);
          const insItem = db.prepare('INSERT INTO box_template_items (template_id, product_id, qty) VALUES (?, ?, ?)');
          for (const it of validItems) {
            insItem.run(id, Number(it.productId), Math.floor(Number(it.qty)));
          }
        }
      });
      const updated = hydrateBoxTemplates(db, true).find((t) => t.id === id);
      res.json(updated);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: `Ya existe otra caja surtida con el código ${cleanCode}.` });
      }
      throw err;
    }
  });

  router.delete('/box-templates/:id', auth, requireOwner, (req, res) => {
    db.prepare('DELETE FROM box_templates WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  router.patch('/products/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Producto no encontrado.' });

    const {
      categoryId,
      code,
      name,
      description,
      price,
      franchiseCost,
      targetStock,
      unitsPerBox,
      isConsignment,
      usesFreezer,
      barcode,
      unitType,
      lowStockThreshold,
      trackStock,
      isBestSeller,
      aliases,
      sortOrder,
      active
    } = req.body || {};

    const cleanCode = code !== undefined ? String(code).trim().toUpperCase().slice(0, 6) : existing.code;
    const cleanAliases = aliases !== undefined
      ? (Array.isArray(aliases)
          ? aliases.map((a) => String(a).trim()).filter(Boolean)
          : String(aliases).split(',').map((a) => a.trim()).filter(Boolean))
      : JSON.parse(existing.aliases_json || '[]');
    const cleanUpb = unitsPerBox !== undefined
      ? (unitsPerBox !== null && unitsPerBox !== '' && Number(unitsPerBox) > 0
          ? Math.max(1, Math.floor(Number(unitsPerBox)))
          : null)
      : existing.units_per_box;

    try {
      db.prepare(`
        UPDATE products
        SET category_id = ?,
            code = ?,
            name = ?,
            description = ?,
            price = ?,
            franchise_cost = ?,
            target_stock = ?,
            units_per_box = ?,
            is_consignment = ?,
            uses_freezer = ?,
            barcode = ?,
            unit_type = ?,
            low_stock_threshold = ?,
            track_stock = ?,
            is_best_seller = ?,
            aliases_json = ?,
            sort_order = ?,
            active = ?,
            updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(
        categoryId !== undefined ? Number(categoryId) : existing.category_id,
        cleanCode || existing.code,
        name !== undefined ? String(name).trim() || existing.name : existing.name,
        description !== undefined ? String(description).trim() : existing.description,
        price !== undefined ? Math.max(0, Math.round(Number(price))) : existing.price,
        franchiseCost !== undefined ? Math.max(0, Math.round(Number(franchiseCost) || 0)) : (existing.franchise_cost || 0),
        targetStock !== undefined ? Math.max(0, roundQty(targetStock)) : (existing.target_stock || 0),
        cleanUpb,
        isConsignment !== undefined ? (isConsignment ? 1 : 0) : (existing.is_consignment ?? 1),
        usesFreezer !== undefined ? (usesFreezer ? 1 : 0) : (existing.uses_freezer ?? 1),
        barcode !== undefined ? String(barcode || '').trim() : (existing.barcode || ''),
        unitType !== undefined ? (unitType === 'kg' ? 'kg' : 'unit') : (existing.unit_type || 'unit'),
        lowStockThreshold !== undefined ? Math.max(0, roundQty(lowStockThreshold)) : existing.low_stock_threshold,
        trackStock !== undefined ? (trackStock ? 1 : 0) : existing.track_stock,
        isBestSeller !== undefined ? (isBestSeller ? 1 : 0) : existing.is_best_seller,
        JSON.stringify(cleanAliases),
        sortOrder !== undefined ? Number(sortOrder) : existing.sort_order,
        active !== undefined ? (active ? 1 : 0) : existing.active,
        id
      );

      const row = db.prepare(`
        SELECT p.*, c.name AS category_name, c.slug AS category_slug,
               c.color_hex, c.bg_hex, c.border_hex, c.default_units_per_box
        FROM products p JOIN categories c ON c.id = p.category_id
        WHERE p.id = ?
      `).get(id);
      const updated = mapProduct(row);
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'product',
        entityId: id,
        entityLabel: `${updated.name} (${updated.code})`,
        action: 'update',
        before: {
          name: existing.name,
          code: existing.code,
          price: existing.price,
          franchiseCost: existing.franchise_cost || 0,
          targetStock: existing.target_stock || 0,
          unitsPerBox: existing.units_per_box,
          isConsignment: Boolean(existing.is_consignment),
          usesFreezer: Boolean(existing.uses_freezer),
          trackStock: Boolean(existing.track_stock),
          active: Boolean(existing.active),
          barcode: existing.barcode || ''
        },
        after: {
          name: updated.name,
          code: updated.code,
          price: updated.price,
          franchiseCost: updated.franchiseCost,
          targetStock: updated.targetStock,
          unitsPerBox: updated.unitsPerBox,
          isConsignment: updated.isConsignment,
          usesFreezer: updated.usesFreezer,
          trackStock: updated.trackStock,
          active: updated.active,
          barcode: updated.barcode
        },
        fieldLabels: {
          name: 'Nombre',
          code: 'Código',
          price: 'Precio',
          franchiseCost: 'Costo franquicia',
          targetStock: 'Stock objetivo',
          unitsPerBox: 'U. por caja',
          isConsignment: 'Consignación',
          usesFreezer: 'Ocupa freezer',
          trackStock: 'Controla stock',
          active: 'Activo',
          barcode: 'Código barras'
        }
      });
      res.json(updated);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res.status(409).json({ error: `Ya existe otro producto con el código ${cleanCode}.` });
      }
      throw err;
    }
  });

  router.delete('/products/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT id, name FROM products WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Producto no encontrado.' });

    const salesCount = db.prepare('SELECT COUNT(*) AS c FROM order_items WHERE product_id = ?').get(id).c;
    if (salesCount > 0) {
      return res.status(409).json({
        error: 'Este producto ya tiene ventas registradas. Usá "Ocultar" para no alterar los reportes.'
      });
    }

    runInTransaction(db, () => {
      db.prepare('DELETE FROM stock_movements WHERE product_id = ?').run(id);
      db.prepare('DELETE FROM box_template_items WHERE product_id = ?').run(id);
      db.prepare('DELETE FROM products WHERE id = ?').run(id);
    });
    bumpCatalogVersion(db);
    recordAudit(db, {
      req,
      entityType: 'product',
      entityId: id,
      entityLabel: existing.name,
      action: 'delete',
      summary: 'Producto eliminado del catálogo'
    });
    res.json({ ok: true });
  });

  function mapPromoRow(r) {
    let categoryIds = [];
    let productIds = [];
    let bundleItems = [];
    let tiers = [];
    let daysOfWeek = [];
    try { categoryIds = JSON.parse(r.category_ids_json || '[]'); } catch { categoryIds = []; }
    try { productIds = JSON.parse(r.product_ids_json || '[]'); } catch { productIds = []; }
    try { bundleItems = JSON.parse(r.bundle_items_json || '[]'); } catch { bundleItems = []; }
    try { tiers = JSON.parse(r.tiers_json || '[]'); } catch { tiers = []; }
    try { daysOfWeek = JSON.parse(r.days_of_week_json || '[]'); } catch { daysOfWeek = []; }
    return {
      id: r.id,
      name: r.name,
      promoKind: ['pack', 'bundle', 'product', 'payment'].includes(r.promo_kind) ? r.promo_kind : 'product',
      categoryId: r.category_id,
      categoryName: r.category_name || 'Todas las categorías',
      categoryIds: Array.isArray(categoryIds) ? categoryIds.map(Number).filter((n) => n > 0) : [],
      productIds: Array.isArray(productIds) ? productIds.map(Number).filter((n) => n > 0) : [],
      bundleItems: Array.isArray(bundleItems) ? bundleItems : [],
      tiers: Array.isArray(tiers) ? tiers : [],
      minQty: r.min_qty,
      discountType: r.discount_type,
      discountValue: r.discount_value,
      daysOfWeek: Array.isArray(daysOfWeek) ? daysOfWeek.map(Number).filter((d) => d >= 1 && d <= 7) : [],
      paymentMethod: r.payment_method || '',
      active: Boolean(r.active)
    };
  }

  function sanitizePromoPayload(body = {}, existing = null) {
    const rawKind = body.promoKind !== undefined
      ? body.promoKind
      : (existing?.promo_kind || (Array.isArray(body.bundleItems) && body.bundleItems.length >= 2 ? 'bundle' : Array.isArray(body.tiers) && body.tiers.length > 0 ? 'pack' : 'product'));
    const promoKind = ['pack', 'bundle', 'product', 'payment'].includes(rawKind) ? rawKind : 'product';

    const cleanIntList = (arr) => (Array.isArray(arr) ? Array.from(new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n > 0))) : []);
    const cleanDays = (arr) => (Array.isArray(arr) ? Array.from(new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7))).sort((a, b) => a - b) : []);
    const cleanTiers = (arr) => {
      if (!Array.isArray(arr)) return [];
      const map = new Map();
      for (const t of arr) {
        if (t?.price === '' || t?.price === null || t?.price === undefined) continue;
        const qty = Math.floor(Number(t?.qty) || 0);
        const price = Math.round(Number(t?.price));
        if (qty >= 2 && Number.isFinite(price) && price > 0) map.set(qty, price);
      }
      return Array.from(map.entries()).map(([qty, price]) => ({ qty, price })).sort((a, b) => a.qty - b.qty);
    };
    const cleanBundleItems = (arr) => {
      if (!Array.isArray(arr)) return [];
      const out = [];
      for (const slot of arr) {
        const qty = Math.max(1, Math.floor(Number(slot?.qty) || 1));
        const productIds = cleanIntList(slot?.productIds);
        const categoryId = slot?.categoryId ? Number(slot.categoryId) : null;
        const validCat = categoryId && Number.isInteger(categoryId) && categoryId > 0 ? categoryId : null;
        if (productIds.length === 0 && !validCat) continue;
        out.push({
          label: String(slot?.label || '').trim(),
          qty,
          productIds,
          categoryId: validCat
        });
      }
      return out;
    };

    const existingCatIds = existing ? (() => { try { return JSON.parse(existing.category_ids_json || '[]'); } catch { return []; } })() : [];
    const existingProdIds = existing ? (() => { try { return JSON.parse(existing.product_ids_json || '[]'); } catch { return []; } })() : [];
    const existingBundleItems = existing ? (() => { try { return JSON.parse(existing.bundle_items_json || '[]'); } catch { return []; } })() : [];
    const existingTiers = existing ? (() => { try { return JSON.parse(existing.tiers_json || '[]'); } catch { return []; } })() : [];
    const existingDays = existing ? (() => { try { return JSON.parse(existing.days_of_week_json || '[]'); } catch { return []; } })() : [];

    const categoryIds = body.categoryIds !== undefined ? cleanIntList(body.categoryIds) : existingCatIds;
    const productIds = body.productIds !== undefined ? cleanIntList(body.productIds) : existingProdIds;
    const bundleItems = body.bundleItems !== undefined ? cleanBundleItems(body.bundleItems) : existingBundleItems;
    const tiers = body.tiers !== undefined ? cleanTiers(body.tiers) : existingTiers;
    const daysOfWeek = body.daysOfWeek !== undefined ? cleanDays(body.daysOfWeek) : existingDays;

    const validPayments = ['', 'Efectivo', 'Transferencia / QR', 'Tarjeta'];
    const rawPay = body.paymentMethod !== undefined ? String(body.paymentMethod || '').trim() : (existing?.payment_method || '');
    const paymentMethod = validPayments.includes(rawPay) ? rawPay : '';

    let discountType = body.discountType !== undefined
      ? body.discountType
      : (existing?.discount_type || (promoKind === 'pack' ? 'pack_tiers' : promoKind === 'bundle' ? 'fixed_total' : 'percent'));
    if (promoKind === 'pack') {
      discountType = 'pack_tiers';
    } else if (promoKind === 'bundle') {
      if (!['fixed_total', 'fixed_discount', 'percent'].includes(discountType)) {
        discountType = 'fixed_total';
      }
    } else if (promoKind === 'payment') {
      if (!['percent', 'fixed_discount', 'fixed_total'].includes(discountType)) {
        discountType = 'percent';
      }
    } else if (!['fixed_total', 'percent', 'per_unit', 'pack_tiers', 'fixed_discount'].includes(discountType)) {
      discountType = 'percent';
    }

    const minQtyDefault = promoKind === 'pack'
      ? (tiers[0]?.qty || 2)
      : promoKind === 'payment' || promoKind === 'bundle'
        ? 1
        : 1;
    const minQty = body.minQty !== undefined
      ? Math.max(1, Math.floor(Number(body.minQty) || minQtyDefault))
      : (existing ? existing.min_qty : minQtyDefault);

    const rawDiscountVal = body.discountValue !== undefined ? Math.max(0, Math.round(Number(body.discountValue) || 0)) : (existing?.discount_value ?? 0);
    const discountValue = discountType === 'percent' ? Math.min(100, rawDiscountVal) : rawDiscountVal;

    return {
      name: body.name !== undefined ? String(body.name).trim() || (existing?.name || '') : (existing?.name || ''),
      promoKind,
      categoryId: body.categoryId !== undefined ? (body.categoryId ? Number(body.categoryId) : null) : (existing?.category_id ?? null),
      categoryIds,
      productIds,
      bundleItems: promoKind === 'bundle' ? bundleItems : [],
      tiers: promoKind === 'pack' ? tiers : [],
      minQty,
      discountType,
      discountValue,
      daysOfWeek,
      paymentMethod,
      active: body.active !== undefined ? (body.active ? 1 : 0) : (existing ? existing.active : 0)
    };
  }

  // Smart promo rules (packs, bundles X+Y, product discounts, payment-method discounts)
  router.get('/promos', auth, (req, res) => {
    const rows = db.prepare(`
      SELECT pr.*, c.name AS category_name
      FROM promo_rules pr
      LEFT JOIN categories c ON c.id = pr.category_id
      ORDER BY pr.id ASC
    `).all();
    res.json(rows.map(mapPromoRow));
  });

  router.post('/promos', auth, requireOwner, (req, res) => {
    const p = sanitizePromoPayload(req.body || {}, null);
    if (!p.name) {
      return res.status(400).json({ error: 'El nombre de la promo es obligatorio.' });
    }
    if (p.promoKind === 'pack' && p.tiers.length === 0) {
      return res.status(400).json({ error: 'Agregá al menos una escala de pack (ej. 6 u. = $12.000).' });
    }
    if (p.promoKind === 'bundle') {
      if (p.bundleItems.length < 2) {
        return res.status(400).json({ error: 'Agregá al menos 2 bloques de productos para armar una promo "Llevando X + Y".' });
      }
      if (p.discountValue <= 0) {
        return res.status(400).json({ error: 'Ingresá un precio o descuento mayor a 0 para el combo.' });
      }
    }
    if (p.promoKind === 'payment' && !p.paymentMethod) {
      return res.status(400).json({ error: 'Elegí el medio de pago para esta promo.' });
    }
    const result = db.prepare(`
      INSERT INTO promo_rules (
        name, promo_kind, category_id, category_ids_json, product_ids_json, bundle_items_json,
        tiers_json, min_qty, discount_type, discount_value, days_of_week_json, payment_method, active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      p.name,
      p.promoKind,
      p.categoryId,
      JSON.stringify(p.categoryIds),
      JSON.stringify(p.productIds),
      JSON.stringify(p.bundleItems),
      JSON.stringify(p.tiers),
      p.minQty,
      p.discountType,
      p.discountValue,
      JSON.stringify(p.daysOfWeek),
      p.paymentMethod,
      p.active
    );
    const created = db.prepare(`
      SELECT pr.*, c.name AS category_name
      FROM promo_rules pr LEFT JOIN categories c ON c.id = pr.category_id
      WHERE pr.id = ?
    `).get(Number(result.lastInsertRowid));
    const mappedPromo = mapPromoRow(created);
    bumpCatalogVersion(db);
    recordAudit(db, {
      req,
      entityType: 'promo',
      entityId: mappedPromo.id,
      entityLabel: mappedPromo.name,
      action: 'create',
      summary: `Promo creada (${mappedPromo.promoKind} · ${mappedPromo.active ? 'Activa' : 'Inactiva'})`
    });
    res.status(201).json(mappedPromo);
  });

  router.patch('/promos/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM promo_rules WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Promo no encontrada.' });
    const p = sanitizePromoPayload(req.body || {}, existing);
    if (p.promoKind === 'pack' && p.tiers.length === 0) {
      return res.status(400).json({ error: 'Agregá al menos una escala de pack (ej. 6 u. = $12.000).' });
    }
    if (p.promoKind === 'bundle') {
      if (p.bundleItems.length < 2) {
        return res.status(400).json({ error: 'Agregá al menos 2 bloques de productos para armar una promo "Llevando X + Y".' });
      }
      if (p.discountValue <= 0) {
        return res.status(400).json({ error: 'Ingresá un precio o descuento mayor a 0 para el combo.' });
      }
    }
    if (p.promoKind === 'payment' && !p.paymentMethod) {
      return res.status(400).json({ error: 'Elegí el medio de pago para esta promo.' });
    }
    db.prepare(`
      UPDATE promo_rules
      SET name = ?, promo_kind = ?, category_id = ?, category_ids_json = ?, product_ids_json = ?,
          bundle_items_json = ?, tiers_json = ?, min_qty = ?, discount_type = ?, discount_value = ?,
          days_of_week_json = ?, payment_method = ?, active = ?
      WHERE id = ?
    `).run(
      p.name,
      p.promoKind,
      p.categoryId,
      JSON.stringify(p.categoryIds),
      JSON.stringify(p.productIds),
      JSON.stringify(p.bundleItems),
      JSON.stringify(p.tiers),
      p.minQty,
      p.discountType,
      p.discountValue,
      JSON.stringify(p.daysOfWeek),
      p.paymentMethod,
      p.active,
      id
    );
    const updated = db.prepare(`
      SELECT pr.*, c.name AS category_name
      FROM promo_rules pr LEFT JOIN categories c ON c.id = pr.category_id
      WHERE pr.id = ?
    `).get(id);
    const updatedPromo = mapPromoRow(updated);
    const prevPromo = mapPromoRow(existing);
    bumpCatalogVersion(db);
    recordAudit(db, {
      req,
      entityType: 'promo',
      entityId: id,
      entityLabel: updatedPromo.name,
      action: 'update',
      before: {
        name: prevPromo.name,
        promoKind: prevPromo.promoKind,
        active: prevPromo.active,
        discountType: prevPromo.discountType,
        discountValue: prevPromo.discountValue,
        paymentMethod: prevPromo.paymentMethod,
        tiers: prevPromo.tiers,
        productIds: prevPromo.productIds,
        bundleItems: prevPromo.bundleItems
      },
      after: {
        name: updatedPromo.name,
        promoKind: updatedPromo.promoKind,
        active: updatedPromo.active,
        discountType: updatedPromo.discountType,
        discountValue: updatedPromo.discountValue,
        paymentMethod: updatedPromo.paymentMethod,
        tiers: updatedPromo.tiers,
        productIds: updatedPromo.productIds,
        bundleItems: updatedPromo.bundleItems
      },
      fieldLabels: {
        name: 'Nombre',
        promoKind: 'Tipo',
        active: 'Activa',
        discountType: 'Tipo desc.',
        discountValue: 'Valor',
        paymentMethod: 'Medio de pago',
        tiers: 'Escalas',
        productIds: 'Productos',
        bundleItems: 'Combo X+Y'
      }
    });
    res.json(updatedPromo);
  });

  router.delete('/promos/:id', auth, requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT id, name FROM promo_rules WHERE id = ?').get(id);
    db.prepare('DELETE FROM promo_rules WHERE id = ?').run(id);
    if (existing) {
      bumpCatalogVersion(db);
      recordAudit(db, {
        req,
        entityType: 'promo',
        entityId: id,
        entityLabel: existing.name,
        action: 'delete',
        summary: 'Promo eliminada'
      });
    }
    res.json({ ok: true });
  });

  return router;
}
