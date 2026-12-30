import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCmdMatches,
  getRepeatedDigitSuggestion,
  needsHighQtyConfirm,
  parseCommand
} from '../client/src/lib/smartMatch.js';

const PRODUCTS = [
  { id: 1, code: 'CR', name: 'Carne Criolla', price: 2800, stock: 24, trackStock: true, isBestSeller: true, aliases: ['comun', 'criolla'], description: 'Carne y cebolla.' },
  { id: 2, code: 'SA', name: 'Carne Salteña', price: 2800, stock: 5, trackStock: true, isBestSeller: true, aliases: ['picante', 'saltena'], description: 'Papas, carne y picante.' },
  { id: 3, code: 'PO', name: 'Pollo', price: 2800, stock: 24, trackStock: true, isBestSeller: true, aliases: [], description: 'Empanada de pollo.' },
  { id: 4, code: 'LC', name: 'Lomito de Cerdo', price: 2800, stock: 12, trackStock: true, isBestSeller: false, aliases: ['cerdo', 'lomo'], description: 'Lomo de cerdo.' },
  { id: 5, code: 'PA', name: 'Panceta', price: 2800, stock: 24, trackStock: true, isBestSeller: true, aliases: ['ahumada'], description: 'Panceta ahumada.' },
  { id: 7, code: 'CB', name: 'Calabresa', price: 2800, stock: 12, trackStock: true, isBestSeller: false, aliases: ['salame'], description: 'Salame y queso.' },
  { id: 8, code: 'PN', name: 'Panchitas', price: 2800, stock: 12, trackStock: true, isBestSeller: false, aliases: ['salchicha'], description: 'Salchicha y muzzarella.' },
  { id: 9, code: 'RQ', name: 'Roquefort', price: 2800, stock: 12, trackStock: true, isBestSeller: false, aliases: ['roque'], description: 'Roquefort y muzzarella.' },
  { id: 10, code: 'FU', name: 'Fugazzeta', price: 2800, stock: 0, trackStock: true, isBestSeller: false, aliases: ['fuga'], description: 'Muzzarella y cebolla.' },
  { id: 16, code: 'BE', name: 'Berenjena', price: 2800, stock: 12, trackStock: true, isBestSeller: false, aliases: [], description: 'Berenjena y queso.' },
  { id: 18, code: 'CM', name: 'Champignon', price: 2800, stock: 12, trackStock: true, isBestSeller: false, aliases: ['champi'], description: 'Champignones.' },
  { id: 19, code: 'AR', name: 'Árabe', price: 3500, stock: 12, trackStock: true, isBestSeller: false, aliases: ['limon'], description: 'Carne, limón.' },
  { id: 20, code: 'AT', name: 'Atún', price: 3500, stock: 12, trackStock: true, isBestSeller: false, aliases: ['pescado'], description: 'Atún.' },
  { id: 21, code: 'CL', name: 'Calamar', price: 3500, stock: 4, trackStock: true, isBestSeller: false, aliases: ['marisco'], description: 'Calamar.' },
  { id: 22, code: 'PS', name: 'Pastel', price: 2800, stock: 12, trackStock: true, isBestSeller: false, aliases: ['membrillo'], description: 'Membrillo y muzzarella.' }
];

test('parseCommand handles qty+text, text+qty, compact, negative, pendingQty, and default qty', () => {
  assert.deepEqual(parseCommand('3 cri'), { qty: 3, query: 'cri', valid: true, pendingQty: false, isDecimal: false });
  assert.deepEqual(parseCommand('cri 3'), { qty: 3, query: 'cri', valid: true, pendingQty: false, isDecimal: false });
  assert.deepEqual(parseCommand('3cri'), { qty: 3, query: 'cri', valid: true, pendingQty: false, isDecimal: false });
  assert.deepEqual(parseCommand('-1 po'), { qty: -1, query: 'po', valid: true, pendingQty: false, isDecimal: false });
  assert.deepEqual(parseCommand('arabe'), { qty: 1, query: 'arabe', valid: true, pendingQty: false, isDecimal: false });
  assert.deepEqual(parseCommand('4'), { qty: 4, query: '', valid: false, pendingQty: true, isDecimal: false });
  assert.deepEqual(parseCommand('-'), { qty: -1, query: '', valid: false, pendingQty: true, isDecimal: false });
});

test('parseCommand handles decimal quantities only when allowDecimals is enabled', () => {
  assert.deepEqual(parseCommand('0.5 cri', { allowDecimals: true }), { qty: 0.5, query: 'cri', valid: true, pendingQty: false, isDecimal: true });
  assert.deepEqual(parseCommand('0,75 cri', { allowDecimals: true }), { qty: 0.75, query: 'cri', valid: true, pendingQty: false, isDecimal: true });
  assert.deepEqual(parseCommand('cri 1.25', { allowDecimals: true }), { qty: 1.25, query: 'cri', valid: true, pendingQty: false, isDecimal: true });
  assert.deepEqual(parseCommand('0.5', { allowDecimals: true }), { qty: 0.5, query: '', valid: false, pendingQty: true, isDecimal: true });
  assert.deepEqual(parseCommand('0.', { allowDecimals: true }), { qty: 0, query: '', valid: false, pendingQty: true, isDecimal: true });
  assert.deepEqual(parseCommand('2 cri', { allowDecimals: true }), { qty: 2, query: 'cri', valid: true, pendingQty: false, isDecimal: false });
  // When allowDecimals is false, decimals do NOT parse as decimal quantities
  assert.equal(parseCommand('0.5 cri', { allowDecimals: false }).isDecimal, false);
});

test('smartMatch resolves subsequence abbreviations, fuzzy typos, and aliases', () => {
  const cases = [
    ['4 calm', 'Calamar', 'subseq', false],
    ['3 calb', 'Calabresa', 'subseq', false],
    ['2 rqf', 'Roquefort', 'subseq', false],
    ['2 fgz', 'Fugazzeta', 'subseq', false],
    ['3 chmp', 'Champignon', 'subseq', false],
    ['2 brj', 'Berenjena', 'subseq', false],
    ['4 polol', 'Pollo', 'fuzzy', false],
    ['2 atnu', 'Atún', 'fuzzy', false],
    ['2 cerdo', 'Lomito de Cerdo', 'exact', false],
    ['2 membrillo', 'Pastel', 'exact', false]
  ];

  for (const [input, expName, expType, expAmbig] of cases) {
    const parsed = parseCommand(input);
    const res = getCmdMatches(parsed.query, PRODUCTS);
    assert.equal(res.items[0].p.name, expName, `Input "${input}" top match`);
    assert.equal(res.items[0].matchType, expType, `Input "${input}" matchType`);
    assert.equal(res.ambiguous, expAmbig, `Input "${input}" ambiguity`);
  }
});

test('smartMatch flags ambiguous prefixes accurately', () => {
  for (const [input, expectedPair] of [
    ['4 cala', ['Calabresa', 'Calamar']],
    ['3 panc', ['Panceta', 'Panchitas']],
    ['3 carne', ['Carne Criolla', 'Carne Salteña']]
  ]) {
    const parsed = parseCommand(input);
    const res = getCmdMatches(parsed.query, PRODUCTS);
    assert.equal(res.ambiguous, true, `"${input}" should be ambiguous`);
    const names = res.items.slice(0, 2).map((x) => x.p.name).sort();
    assert.deepEqual(names, expectedPair.sort());
  }
});

test('high quantity confirmation threshold and repeated digit suggestion', () => {
  assert.equal(needsHighQtyConfirm(33, { confirmHighQtyEnabled: true, confirmHighQtyThreshold: 12 }), true);
  assert.equal(needsHighQtyConfirm(12, { confirmHighQtyEnabled: true, confirmHighQtyThreshold: 12 }), false);
  assert.equal(needsHighQtyConfirm(8, { confirmHighQtyEnabled: true, confirmHighQtyThreshold: 6 }), true);
  assert.equal(needsHighQtyConfirm(33, { confirmHighQtyEnabled: false, confirmHighQtyThreshold: 12 }), false);

  assert.equal(getRepeatedDigitSuggestion(33), 3);
  assert.equal(getRepeatedDigitSuggestion(44), 4);
  assert.equal(getRepeatedDigitSuggestion(15), null);
  assert.equal(getRepeatedDigitSuggestion(111), null);
});
