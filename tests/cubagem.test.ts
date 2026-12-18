import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDecimalInput,
  validateCubagemField,
  validateCubagemFields,
  calculateToraVolume,
  calculateBlocoVolume,
  toraMeanDiameters,
  volumeWithDiscount,
  maskMeasureInput,
  buildCubagemCsv,
} from '../src/utils/cubagem';

test('Smalian: tora 5,40 m com D 40/42/55/57 cm = 1,0215 m³', () => {
  const volume = calculateToraVolume(5.4, 40, 42, 55, 57);
  assert.equal(Number(volume.toFixed(4)), 1.0215);
});

test('diâmetros médios de topo e base', () => {
  assert.deepEqual(toraMeanDiameters(40, 42, 55, 57), { dTop: 41, dBase: 56 });
});

test('bloco: 4,00 × 0,30 × 0,25 m = 0,3000 m³', () => {
  assert.equal(Number(calculateBlocoVolume(4, 0.3, 0.25).toFixed(4)), 0.3);
});

test('descontos de 10% e 30% sobre o total', () => {
  assert.equal(Number(volumeWithDiscount(2.5, 10).toFixed(4)), 2.25);
  assert.equal(Number(volumeWithDiscount(2.5, 30).toFixed(4)), 1.75);
  assert.equal(volumeWithDiscount(2, 0), 2);
});

test('parse aceita vírgula, ponto, milhar pt-BR e espaços', () => {
  assert.equal(parseDecimalInput('5,40'), 5.4);
  assert.equal(parseDecimalInput('5.40'), 5.4);
  assert.equal(parseDecimalInput('1.234,5'), 1234.5);
  assert.equal(parseDecimalInput('  42  '), 42);
  assert.equal(parseDecimalInput(',5'), 0.5);
});

test('parse rejeita vazio e texto que não é número', () => {
  assert.equal(parseDecimalInput(''), null);
  assert.equal(parseDecimalInput('   '), null);
  assert.equal(parseDecimalInput('abc'), null);
  assert.equal(parseDecimalInput('1,2,3'), null);
  assert.equal(parseDecimalInput('5a'), null);
});

test('validação: campo vazio pede a medida com unidade', () => {
  const result = validateCubagemField('', { label: 'Comprimento da tora', kind: 'comprimentoM' });
  assert.equal(result.value, null);
  assert.match(result.error ?? '', /Informe comprimento da tora \(em m\)/);
});

test('validação: zero e negativo são recusados com mensagem clara', () => {
  const zero = validateCubagemField('0', { label: 'Diâmetro D1 (topo)', kind: 'diametroCm' });
  assert.match(zero.error ?? '', /não pode ser zero/);
  const negative = validateCubagemField('-3', { label: 'Comprimento da tora', kind: 'comprimentoM' });
  assert.match(negative.error ?? '', /não pode ser negativo/);
});

test('validação: texto inválido explica o formato esperado', () => {
  const result = validateCubagemField('cinco', { label: 'Comprimento da tora', kind: 'comprimentoM' });
  assert.match(result.error ?? '', /não é um número válido/);
});

test('validação: comprimento em cm digitado no campo em m é sinalizado', () => {
  const result = validateCubagemField('540', { label: 'Comprimento da tora', kind: 'comprimentoM' });
  assert.equal(result.value, null);
  assert.match(result.error ?? '', /fora da faixa plausível/);
  assert.match(result.error ?? '', /centímetros/);
});

test('validação: diâmetro em m digitado no campo em cm é sinalizado', () => {
  const result = validateCubagemField('0,41', { label: 'Diâmetro D1 (topo)', kind: 'diametroCm' });
  assert.equal(result.value, null);
  assert.match(result.error ?? '', /metros/);
});

test('validação: valores plausíveis com vírgula passam', () => {
  assert.deepEqual(
    validateCubagemField('5,40', { label: 'Comprimento da tora', kind: 'comprimentoM' }),
    { value: 5.4, error: null },
  );
  assert.deepEqual(
    validateCubagemField('41', { label: 'Diâmetro D1 (topo)', kind: 'diametroCm' }),
    { value: 41, error: null },
  );
});

test('validateCubagemFields separa valores e erros por campo', () => {
  const check = validateCubagemFields({
    length: { raw: '5,40', spec: { label: 'Comprimento da tora', kind: 'comprimentoM' } },
    d1: { raw: '', spec: { label: 'Diâmetro D1 (topo)', kind: 'diametroCm' } },
  });
  assert.equal(check.isValid, false);
  assert.equal(check.values.length, 5.4);
  assert.match(check.errors.d1 ?? '', /Informe/);

  const ok = validateCubagemFields({
    length: { raw: '4,00', spec: { label: 'Comprimento do bloco', kind: 'comprimentoM' } },
    width: { raw: '0,30', spec: { label: 'Largura do bloco', kind: 'dimensaoBlocoM' } },
  });
  assert.equal(ok.isValid, true);
  assert.deepEqual(ok.errors, {});
});

test('máscara das medidas: só dígitos e um separador decimal', () => {
  assert.equal(maskMeasureInput('45'), '45');
  assert.equal(maskMeasureInput('45,5'), '45,5');
  assert.equal(maskMeasureInput('5.40'), '5.40');
  assert.equal(maskMeasureInput('4a5cm'), '45');
  assert.equal(maskMeasureInput('1,2,3'), '1,23');
  assert.equal(maskMeasureInput(''), '');
});

test('CSV Exportar Medidas inclui todas as medidas de tora e bloco', () => {
  const csv = buildCubagemCsv([
    {
      type: 'tora', species: 'Ipê; roxo', createdAt: new Date(2026, 11, 18, 10, 30, 0).getTime(),
      selected: true, length: 5.4, d1: 40, d2: 42, d3: 55, d4: 57,
      volume: 1.0215, details: '5.4m | Topo: 41.0cm | Base: 56.0cm',
    },
    {
      type: 'bloco', species: 'Cedro', createdAt: new Date(2026, 11, 18, 11, 0, 0).getTime(),
      selected: false, length: 4, width: 0.3, height: 0.25, volume: 0.3, details: '4m x 0.3m x 0.25m',
    },
    // registro antigo sem medidas: células vazias, sem quebrar
    { type: 'tora', species: 'Antiga', volume: 0.5 },
  ]);
  const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
  const header = lines[0].split(';');
  for (const col of ['Comprimento (m)', 'D1 - Topo (cm)', 'D2 - Topo (cm)', 'D3 - Base (cm)',
    'D4 - Base (cm)', 'Largura do bloco (m)', 'Altura do bloco (m)', 'Volume (m³)']) {
    assert.ok(header.includes(col), `falta coluna ${col}`);
  }
  const tora = lines[1].split(';');
  assert.equal(tora[header.indexOf('Tipo')], 'Tora');
  assert.ok(csv.includes('"Ipê; roxo"')); // espécie com ; vai entre aspas
  assert.ok(lines[1].includes(';5,40;40,0;42,0;55,0;57,0;41,0;56,0;'));
          const bloco = lines[2].split(';');
  assert.equal(bloco[header.indexOf('Largura do bloco (m)')], '0,30');
  assert.equal(bloco[header.indexOf('Altura do bloco (m)')], '0,25');
  assert.equal(bloco[header.indexOf('D1 - Topo (cm)')], '');
  assert.ok(csv.includes('Total selecionado (m³);1,5215'));
});
