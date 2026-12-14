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
