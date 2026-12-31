// Shared smart promo calculation engine (used identically on server and client)

function parseJsonArray(val, fallback = []) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export function getIsoWeekday(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const jsDay = d.getDay(); // 0 = Sun .. 6 = Sat
  return jsDay === 0 ? 7 : jsDay; // 1 = Mon .. 7 = Sun
}

export function normalizePromoRule(raw) {
  if (!raw) return null;
  const tiersRaw = parseJsonArray(raw.tiers ?? raw.tiers_json, []);
  const tiers = tiersRaw
    .map((t) => ({
      qty: Math.max(2, Math.floor(Number(t?.qty) || 0)),
      price: Math.max(0, Math.round(Number(t?.price) || 0))
    }))
    .filter((t) => Number.isFinite(t.qty) && t.qty >= 2)
    .sort((a, b) => a.qty - b.qty);

  const bundleRaw = parseJsonArray(raw.bundleItems ?? raw.bundle_items_json, []);
  const bundleItems = bundleRaw
    .map((slot) => ({
      label: String(slot?.label || '').trim(),
      qty: Math.max(1, Math.floor(Number(slot?.qty) || 1)),
      productIds: parseJsonArray(slot?.productIds, [])
        .map((id) => Number(id))
        .filter((id) => Number.isFinite(id) && id > 0),
      categoryId: slot?.categoryId ? Number(slot.categoryId) : null
    }))
    .filter((slot) => slot.productIds.length > 0 || (slot.categoryId && Number.isFinite(slot.categoryId)));

  const productIds = parseJsonArray(raw.productIds ?? raw.product_ids_json, [])
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id) && id > 0);

  const categoryIds = parseJsonArray(raw.categoryIds ?? raw.category_ids_json, [])
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id) && id > 0);

  const legacyCategoryId = raw.categoryId ?? raw.category_id ?? null;
  const categoryId = legacyCategoryId ? Number(legacyCategoryId) : null;

  const daysOfWeek = parseJsonArray(raw.daysOfWeek ?? raw.days_of_week_json, [])
    .map((d) => Number(d))
    .filter((d) => Number.isInteger(d) && d >= 1 && d <= 7);

  const discountType = raw.discountType ?? raw.discount_type ?? 'percent';
  const rawKind = raw.promoKind ?? raw.promo_kind;
  let promoKind = ['pack', 'bundle', 'product', 'payment'].includes(rawKind) ? rawKind : 'product';
  if (!rawKind) {
    if (bundleItems.length >= 2) promoKind = 'bundle';
    else if (discountType === 'pack_tiers' || tiers.length > 0) promoKind = 'pack';
  }

  return {
    id: raw.id,
    name: String(raw.name || '').trim(),
    promoKind,
    categoryId,
    categoryIds,
    productIds,
    bundleItems,
    tiers,
    minQty: Math.max(1, Math.floor(Number(raw.minQty ?? raw.min_qty) || (promoKind === 'payment' ? 1 : 2))),
    discountType,
    discountValue: Math.max(0, Math.round(Number(raw.discountValue ?? raw.discount_value) || 0)),
    daysOfWeek,
    paymentMethod: String(raw.paymentMethod ?? raw.payment_method ?? '').trim(),
    active: Boolean(raw.active)
  };
}

export function computeOptimalPacks(totalQty, avgUnitPrice, tiers = []) {
  const intQty = Math.floor(Number(totalQty) || 0);
  const unitPrice = Number(avgUnitPrice) || 0;
  if (intQty <= 0 || unitPrice <= 0 || !Array.isArray(tiers) || tiers.length === 0) {
    return { discount: 0, packTotal: Math.round(totalQty * unitPrice), tierBreakdown: [], looseQty: intQty };
  }

  // Deduplicate tiers by qty keeping best (lowest) price, and ignore tiers worse than unit price
  const byQty = new Map();
  for (const t of tiers) {
    const q = Math.floor(Number(t.qty) || 0);
    const p = Math.round(Number(t.price) || 0);
    if (q < 2 || p < 0) continue;
    if (p >= q * unitPrice) continue;
    if (!byQty.has(q) || p < byQty.get(q)) {
      byQty.set(q, p);
    }
  }
  const usable = Array.from(byQty.entries())
    .map(([qty, price]) => ({ qty, price }))
    .sort((a, b) => b.qty - a.qty);

  if (usable.length === 0) {
    return { discount: 0, packTotal: Math.round(totalQty * unitPrice), tierBreakdown: [], looseQty: intQty };
  }

  // Fast greedy reduction for huge quantities (> 400) keeping DP window >= 200
  let preCount = 0;
  let preTier = null;
  let remQty = intQty;
  if (remQty > 400) {
    preTier = usable.reduce((best, cur) => (cur.price / cur.qty < best.price / best.qty ? cur : best), usable[0]);
    const chunks = Math.floor((remQty - 200) / preTier.qty);
    if (chunks > 0) {
      preCount = chunks;
      remQty -= chunks * preTier.qty;
    }
  }

  const dp = new Array(remQty + 1).fill(Infinity);
  const choice = new Array(remQty + 1).fill(null);
  dp[0] = 0;

  for (let q = 1; q <= remQty; q++) {
    dp[q] = dp[q - 1] + unitPrice;
    choice[q] = null;

    for (const t of usable) {
      if (t.qty <= q) {
        const cand = dp[q - t.qty] + t.price;
        if (cand < dp[q] - 1e-6) {
          dp[q] = cand;
          choice[q] = t;
        }
      }
    }
  }

  const countsMap = new Map();
  if (preTier && preCount > 0) {
    countsMap.set(preTier.qty, preCount);
  }
  let cur = remQty;
  let looseQty = 0;
  while (cur > 0) {
    const picked = choice[cur];
    if (picked) {
      countsMap.set(picked.qty, (countsMap.get(picked.qty) || 0) + 1);
      cur -= picked.qty;
    } else {
      looseQty += 1;
      cur -= 1;
    }
  }

  const fracQty = Math.max(0, totalQty - intQty);
  const optimalTotal = (preTier ? preCount * preTier.price : 0) + dp[remQty] + fracQty * unitPrice;
  const regularTotal = totalQty * unitPrice;
  const discount = Math.max(0, Math.round(regularTotal - optimalTotal));

  const tierBreakdown = Array.from(countsMap.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([qty, count]) => ({ qty, count }));

  return {
    discount,
    packTotal: Math.round(optimalTotal),
    tierBreakdown,
    looseQty
  };
}

function getEligibleItems(rule, items) {
  if (rule.productIds.length > 0) {
    const set = new Set(rule.productIds);
    return items.filter((i) => set.has(i.productId));
  }
  if (rule.categoryIds.length > 0) {
    const set = new Set(rule.categoryIds);
    return items.filter((i) => set.has(i.categoryId));
  }
  if (rule.categoryId) {
    return items.filter((i) => i.categoryId === rule.categoryId);
  }
  return items;
}

function slotMatchesItem(slot, item) {
  if (slot.productIds && slot.productIds.length > 0) {
    return slot.productIds.includes(item.productId);
  }
  if (slot.categoryId) {
    return item.categoryId === slot.categoryId;
  }
  return false;
}

function evaluateBundleRule(rule, normItems) {
  const slots = rule.bundleItems || [];
  if (slots.length < 2) {
    return { discount: 0, bundlesCount: 0, consumedByProduct: new Map(), coveredIds: new Set(), label: rule.name };
  }

  const rem = new Map();
  const itemById = new Map();
  for (const it of normItems) {
    const available = Math.floor(it.qty);
    if (available <= 0) continue;
    rem.set(it.productId, (rem.get(it.productId) || 0) + available);
    itemById.set(it.productId, it);
  }

  const allItems = Array.from(itemById.values());
  let totalDiscount = 0;
  let bundlesCount = 0;
  const consumedByProduct = new Map();
  const coveredIds = new Set();

  while (bundlesCount < 500) {
    // Sort most-constrained slots first to avoid starving specific slots
    const orderedSlots = [...slots].map((slot) => {
      let avail = 0;
      for (const it of allItems) {
        if (slotMatchesItem(slot, it)) avail += rem.get(it.productId) || 0;
      }
      return { slot, avail };
    }).sort((a, b) => {
      const aRatio = a.avail / a.slot.qty;
      const bRatio = b.avail / b.slot.qty;
      if (aRatio !== bRatio) return aRatio - bRatio;
      const aSpec = a.slot.productIds.length > 0 ? 0 : 1;
      const bSpec = b.slot.productIds.length > 0 ? 0 : 1;
      return aSpec - bSpec;
    });

    const tempRem = new Map(rem);
    const iterConsumed = new Map();
    let bundleRegularPrice = 0;
    let satisfied = true;

    for (const { slot } of orderedSlots) {
      let need = slot.qty;
      const matching = allItems
        .filter((it) => slotMatchesItem(slot, it) && (tempRem.get(it.productId) || 0) > 0)
        .sort((a, b) => b.unitPrice - a.unitPrice || a.productId - b.productId);

      for (const it of matching) {
        if (need <= 0) break;
        const avail = tempRem.get(it.productId) || 0;
        const take = Math.min(avail, need);
        if (take > 0) {
          tempRem.set(it.productId, avail - take);
          iterConsumed.set(it.productId, (iterConsumed.get(it.productId) || 0) + take);
          bundleRegularPrice += Math.round(it.unitPrice * take);
          need -= take;
        }
      }

      if (need > 0) {
        satisfied = false;
        break;
      }
    }

    if (!satisfied || bundleRegularPrice <= 0) break;

    let singleDiscount = 0;
    if (rule.discountType === 'fixed_total') {
      singleDiscount = Math.max(0, Math.round(bundleRegularPrice - rule.discountValue));
    } else if (rule.discountType === 'fixed_discount') {
      singleDiscount = Math.min(bundleRegularPrice, rule.discountValue);
    } else if (rule.discountType === 'percent') {
      singleDiscount = Math.round((bundleRegularPrice * rule.discountValue) / 100);
    }

    if (singleDiscount <= 0) break;

    // Commit allocation
    for (const [pid, newVal] of tempRem.entries()) {
      rem.set(pid, newVal);
    }
    for (const [pid, take] of iterConsumed.entries()) {
      consumedByProduct.set(pid, (consumedByProduct.get(pid) || 0) + take);
      coveredIds.add(pid);
    }
    totalDiscount += singleDiscount;
    bundlesCount += 1;
  }

  return {
    rule,
    discount: totalDiscount,
    bundlesCount,
    consumedByProduct,
    coveredIds,
    label: bundlesCount > 1 ? `${rule.name} (${bundlesCount}×)` : rule.name
  };
}

function subtractConsumed(normItems, consumedByProduct) {
  if (!consumedByProduct || consumedByProduct.size === 0) return normItems;
  const leftover = [];
  for (const it of normItems) {
    const used = consumedByProduct.get(it.productId) || 0;
    const remQty = Math.round((it.qty - used) * 1000) / 1000;
    if (remQty > 0) {
      leftover.push({
        ...it,
        qty: remQty,
        subtotal: Math.round(it.unitPrice * remQty)
      });
    }
  }
  return leftover;
}

function setsIntersect(a, b) {
  for (const x of a) {
    if (b.has(x)) return true;
  }
  return false;
}

function pickBestNonOverlapping(candidates) {
  if (candidates.length === 0) return [];
  if (candidates.length === 1) return [candidates[0]];

  // If <= 22 candidates, exact max-weight independent set search
  if (candidates.length <= 22) {
    let bestScore = 0;
    let bestSet = [];

    const conflicts = candidates.map((c, i) => {
      let mask = 0;
      for (let j = 0; j < candidates.length; j++) {
        if (i !== j && setsIntersect(c.coveredIds, candidates[j].coveredIds)) {
          mask |= (1 << j);
        }
      }
      return mask;
    });

    const suffixSum = new Array(candidates.length + 1).fill(0);
    for (let i = candidates.length - 1; i >= 0; i--) {
      suffixSum[i] = suffixSum[i + 1] + candidates[i].discount;
    }

    const chosen = [];
    function dfs(idx, usedMask, curScore) {
      if (curScore > bestScore) {
        bestScore = curScore;
        bestSet = chosen.slice();
      }
      if (idx >= candidates.length) return;
      if (curScore + suffixSum[idx] <= bestScore) return;

      if ((usedMask & (1 << idx)) === 0) {
        chosen.push(candidates[idx]);
        dfs(idx + 1, usedMask | conflicts[idx] | (1 << idx), curScore + candidates[idx].discount);
        chosen.pop();
      }
      dfs(idx + 1, usedMask, curScore);
    }

    dfs(0, 0, 0);
    return bestSet;
  }

  // Fallback greedy for > 22 simultaneous active matching rules
  const sorted = [...candidates].sort((a, b) => b.discount - a.discount);
  const picked = [];
  for (const cand of sorted) {
    if (!picked.some((p) => setsIntersect(p.coveredIds, cand.coveredIds))) {
      picked.push(cand);
    }
  }
  return picked;
}

function evaluateProductRules(productRules, items) {
  const candidates = [];
  for (const rule of productRules) {
    const eligible = getEligibleItems(rule, items);
    if (eligible.length === 0) continue;

    const totalQty = eligible.reduce((acc, i) => acc + i.qty, 0);
    const eligibleSubtotal = eligible.reduce((acc, i) => acc + i.subtotal, 0);
    if (totalQty <= 0 || eligibleSubtotal <= 0) continue;

    let discount = 0;
    let detailLabel = rule.name;

    if (rule.promoKind === 'pack' || rule.discountType === 'pack_tiers') {
      const avgUnit = eligibleSubtotal / totalQty;
      const packRes = computeOptimalPacks(totalQty, avgUnit, rule.tiers);
      discount = packRes.discount;
      if (discount > 0 && packRes.tierBreakdown.length > 0) {
        const packDesc = packRes.tierBreakdown.map((t) => `${t.count}×${t.qty}`).join(' + ');
        detailLabel = `${rule.name} (${packDesc})`;
      }
    } else {
      if (totalQty < rule.minQty) continue;
      if (rule.discountType === 'percent') {
        discount = Math.round((eligibleSubtotal * rule.discountValue) / 100);
      } else if (rule.discountType === 'per_unit') {
        const packs = Math.floor(totalQty / rule.minQty);
        discount = Math.min(eligibleSubtotal, packs * rule.minQty * rule.discountValue);
      } else if (rule.discountType === 'fixed_total') {
        const packs = Math.floor(totalQty / rule.minQty);
        const avgUnit = eligibleSubtotal / totalQty;
        const regularPack = avgUnit * rule.minQty;
        discount = Math.max(0, Math.round(packs * (regularPack - rule.discountValue)));
      }
    }

    if (discount > 0) {
      candidates.push({
        rule,
        discount: Math.min(eligibleSubtotal, discount),
        label: detailLabel,
        coveredIds: new Set(eligible.map((i) => i.productId))
      });
    }
  }
  return pickBestNonOverlapping(candidates);
}

/**
 * Calculate automatic promo discounts for a cart/order.
 */
export function calculatePromos({ items = [], rules = [], paymentMethod = 'Efectivo', now = new Date() } = {}) {
  const normItems = (items || [])
    .map((i) => ({
      productId: Number(i.productId ?? i.product?.id),
      categoryId: Number(i.categoryId ?? i.product?.categoryId ?? i.product?.category_id),
      qty: Number(i.qty) || 0,
      unitPrice: Number(i.unitPrice ?? i.product?.price) || 0,
      subtotal: Number(i.subtotal) || 0
    }))
    .filter((i) => i.productId > 0 && i.qty > 0);

  const subtotal = normItems.reduce((acc, i) => acc + i.subtotal, 0);
  if (normItems.length === 0 || subtotal <= 0) {
    return {
      promoDiscount: 0,
      productPromoDiscount: 0,
      paymentPromoDiscount: 0,
      appliedPromos: [],
      promoLabel: ''
    };
  }

  const weekday = getIsoWeekday(now);
  const activeRules = (rules || [])
    .map(normalizePromoRule)
    .filter((r) => {
      if (!r || !r.active) return false;
      if (r.daysOfWeek.length > 0 && !r.daysOfWeek.includes(weekday)) return false;
      if (r.paymentMethod && r.paymentMethod !== paymentMethod) return false;
      return true;
    });

  const nonBundleProductRules = activeRules.filter((r) => r.promoKind !== 'payment' && r.promoKind !== 'bundle');
  const bundleRules = activeRules.filter((r) => r.promoKind === 'bundle');

  // Plan 1: Pure product/pack rules (no bundles)
  let bestPlan = evaluateProductRules(nonBundleProductRules, normItems);
  let bestPlanScore = bestPlan.reduce((acc, p) => acc + p.discount, 0);

  // Plan 2: Single bundle-first plans + leftover product/pack rules
  const bundleCandidates = [];
  for (const bRule of bundleRules) {
    const bRes = evaluateBundleRule(bRule, normItems);
    if (bRes.discount <= 0) continue;
    bundleCandidates.push(bRes);

    const leftover = subtractConsumed(normItems, bRes.consumedByProduct);
    const leftoverPlan = evaluateProductRules(nonBundleProductRules, leftover);
    const combined = [bRes, ...leftoverPlan];
    const combinedScore = combined.reduce((acc, p) => acc + p.discount, 0);
    if (combinedScore > bestPlanScore) {
      bestPlan = combined;
      bestPlanScore = combinedScore;
    }
  }

  // Plan 3: Multiple non-overlapping bundles together + leftover product/pack rules
  if (bundleCandidates.length > 1) {
    const chosenBundles = pickBestNonOverlapping(bundleCandidates);
    if (chosenBundles.length > 1) {
      const mergedConsumed = new Map();
      for (const b of chosenBundles) {
        for (const [pid, qty] of b.consumedByProduct.entries()) {
          mergedConsumed.set(pid, (mergedConsumed.get(pid) || 0) + qty);
        }
      }
      const leftover = subtractConsumed(normItems, mergedConsumed);
      const leftoverPlan = evaluateProductRules(nonBundleProductRules, leftover);
      const combined = [...chosenBundles, ...leftoverPlan];
      const combinedScore = combined.reduce((acc, p) => acc + p.discount, 0);
      if (combinedScore > bestPlanScore) {
        bestPlan = combined;
        bestPlanScore = combinedScore;
      }
    }
  }

  const productPromoDiscount = Math.min(subtotal, bestPlanScore);

  // Group B: Payment-method promos on top of resulting total
  const afterProductTotal = Math.max(0, subtotal - productPromoDiscount);
  let bestPaymentPromo = null;

  if (afterProductTotal > 0) {
    for (const rule of activeRules) {
      if (rule.promoKind !== 'payment') continue;
      let discount = 0;
      if (rule.discountType === 'percent') {
        discount = Math.round((afterProductTotal * rule.discountValue) / 100);
      } else {
        // Supports both 'fixed_discount' and legacy 'fixed_total'
        discount = Math.min(afterProductTotal, rule.discountValue);
      }
      if (discount > 0 && (!bestPaymentPromo || discount > bestPaymentPromo.discount)) {
        bestPaymentPromo = {
          rule,
          discount: Math.min(afterProductTotal, discount),
          label: rule.name
        };
      }
    }
  }

  const paymentPromoDiscount = bestPaymentPromo ? bestPaymentPromo.discount : 0;
  const promoDiscount = Math.min(subtotal, productPromoDiscount + paymentPromoDiscount);

  const appliedPromos = [
    ...bestPlan.map((p) => ({ id: p.rule.id, name: p.rule.name, label: p.label, kind: p.rule.promoKind, discount: p.discount })),
    ...(bestPaymentPromo ? [{ id: bestPaymentPromo.rule.id, name: bestPaymentPromo.rule.name, label: bestPaymentPromo.label, kind: 'payment', discount: bestPaymentPromo.discount }] : [])
  ];

  const promoLabel = appliedPromos.map((p) => p.label).join(' + ');

  return {
    promoDiscount,
    productPromoDiscount,
    paymentPromoDiscount,
    appliedPromos,
    promoLabel
  };
}
