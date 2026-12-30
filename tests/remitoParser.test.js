import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAiSkillPrompt, parseRemitoDraft } from '../server/services/remitoParser.js';

const CATALOG = [
  { id: 1, code: 'CR', name: 'Carne Criolla', effectiveUnitsPerBox: 48, aliases: ['comun', 'criolla'], barcode: '7790001001', active: true },
  { id: 2, code: 'SA', name: 'Carne Salteña', effectiveUnitsPerBox: 48, aliases: ['picante', 'saltena'], barcode: '7790001002', active: true },
  { id: 3, code: 'PO', name: 'Pollo', effectiveUnitsPerBox: 48, aliases: [], barcode: '7790001003', active: true },
  { id: 4, code: 'HU', name: 'Humita', effectiveUnitsPerBox: 48, aliases: [], barcode: '', active: true },
  { id: 5, code: 'CB', name: 'Calabresa', effectiveUnitsPerBox: 48, aliases: ['salame'], barcode: '', active: true },
  { id: 6, code: 'CL', name: 'Calamar', effectiveUnitsPerBox: 48, aliases: [], barcode: '', active: true }
];

test('parseRemitoDraft parses JSON markdown fences, unitModes, barcode match, and audit boxes/loose', () => {
  const intake = parseRemitoDraft({
    text: `Aquí tenés el borrador:\n\`\`\`json\n{"items":[
      {"code":"CR","qty":2,"unitMode":"box"},
      {"code":"HU","qty":3,"unitMode":"dozen"},
      {"barcode":"7790001003","qty":10,"unitMode":"unit"}
    ]}\n\`\`\``,
    products: CATALOG
  });
  assert.equal(intake.format, 'json');
  assert.equal(intake.lines.length, 3);
  assert.equal(intake.lines[0].productCode, 'CR');
  assert.equal(intake.lines[0].totalUnits, 96);
  assert.equal(intake.lines[0].confidence, 'high');
  assert.equal(intake.lines[1].productCode, 'HU');
  assert.equal(intake.lines[1].totalUnits, 36);
  assert.equal(intake.lines[2].productCode, 'PO');
  assert.equal(intake.lines[2].totalUnits, 10);
  assert.equal(intake.lines[2].confidence, 'high');

  const audit = parseRemitoDraft({
    text: '{"items":[{"code":"CR","boxes":2,"loose":10}]}',
    products: CATALOG
  });
  assert.equal(audit.format, 'json');
  assert.equal(audit.lines.length, 1);
  assert.equal(audit.lines[0].boxes, 2);
  assert.equal(audit.lines[0].loose, 10);
  assert.equal(audit.lines[0].totalUnits, 106);
});

test('parseRemitoDraft parses CSV with semicolons, commas, accents, quotes, and flags invalid quantities', () => {
  const semi = parseRemitoDraft({
    text: 'Código;Producto;Cantidad;Unidad\nCR;"Carne Criolla";2;caja\nPO;Pollo;3;docena\nHU;Humita;0;unidad',
    products: CATALOG
  });
  assert.equal(semi.format, 'csv');
  assert.equal(semi.lines.length, 3);
  assert.equal(semi.lines[0].totalUnits, 96);
  assert.equal(semi.lines[0].confidence, 'high');
  assert.equal(semi.lines[1].totalUnits, 36);
  assert.equal(semi.lines[2].confidence, 'review'); // qty 0 -> review

  const comma = parseRemitoDraft({
    text: 'code,qty,unit\nSA,1,box\nCR,12,unit',
    products: CATALOG
  });
  assert.equal(comma.format, 'csv');
  assert.equal(comma.lines.length, 2);
  assert.equal(comma.lines[0].productCode, 'SA');
  assert.equal(comma.lines[0].totalUnits, 48);
  assert.equal(comma.lines[1].productCode, 'CR');
  assert.equal(comma.lines[1].totalUnits, 12);
});

test('parseRemitoDraft parses messy PDF/WhatsApp free text, skips noise, and flags ambiguous/unmatched lines', () => {
  const text = `
    REMITO N° 0012-000045
    FECHA: 30/12/2026
    2c cri
    3 docenas humita
    Pollo x 2 cajas
    2c cala
    1c dragonfruit
    SUBTOTAL $100000
    TOTAL $100000
  `;
  const res = parseRemitoDraft({ text, products: CATALOG, defaultUnitMode: 'box' });
  assert.equal(res.format, 'text');
  assert.ok(res.lines.some((l) => l.productCode === 'CR' && l.totalUnits === 96 && l.confidence === 'high'));
  assert.ok(res.lines.some((l) => l.productCode === 'HU' && l.totalUnits === 36 && l.confidence === 'high'));
  assert.ok(res.lines.some((l) => l.productCode === 'PO' && l.totalUnits === 96 && l.confidence === 'high'));
  assert.ok(res.lines.some((l) => l.query.toLowerCase().includes('cala') && l.confidence === 'review'));
  assert.ok(res.lines.some((l) => l.query.toLowerCase().includes('dragonfruit') && l.confidence === 'unmatched'));
  assert.ok(!res.lines.some((l) => /SUBTOTAL|TOTAL|REMITO|FECHA/i.test(l.rawLine)));
});

test('parseRemitoDraft handles empty input safely', () => {
  const empty = parseRemitoDraft({ text: '   ', products: CATALOG });
  assert.deepEqual(empty.lines, []);
});

test('buildAiSkillPrompt generates intake and audit prompts with live catalog codes and box sizes', () => {
  const intake = buildAiSkillPrompt('La Paisanita', CATALOG, 'intake');
  assert.ok(intake.includes('La Paisanita'));
  assert.ok(intake.includes('CR | Carne Criolla | 48 u./caja'));
  assert.ok(intake.includes('"unitMode"'));

  const audit = buildAiSkillPrompt('La Paisanita', CATALOG, 'audit');
  assert.ok(audit.includes('La Paisanita'));
  assert.ok(audit.includes('"boxes"'));
  assert.ok(audit.includes('"loose"'));
});
