import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSavedItems, filterSavedItems, countSavedItemsByKind,
  formatSavedItemDate, SAVED_ITEM_KIND_LABEL,
} from '../src/utils/savedItems';
import type { SavedArea, SavedDistance, SavedPoint } from '../src/utils/mapTypes';

const ponto: SavedPoint = {
  id: '1', name: 'Ponto A', lat: -9.97, lng: -67.81, createdAt: 1000,
};
const trilha: SavedPoint = {
  id: '2', name: 'Trilha B', lat: -9.98, lng: -67.82, createdAt: 4000,
  isTrack: true,
  points: [{ lat: -9.98, lng: -67.82 }, { lat: -9.99, lng: -67.83 }],
  distance: 1500, duration: 600,
};
const distancia: SavedDistance = {
  id: '1', name: 'Distância C', createdAt: 3000, distance: 2.5,
  points: [{ lat: -9.9, lng: -67.8 }, { lat: -9.91, lng: -67.81 }],
};
const area: SavedArea = {
  id: '9', name: 'Área D', createdAt: 2000, area: 12.34,
  points: [
    { lat: -9.9, lng: -67.8 }, { lat: -9.91, lng: -67.8 },
    { lat: -9.91, lng: -67.81 },
  ],
};

test('reúne os 4 tipos numa lista única, mais recentes primeiro', () => {
  const entries = buildSavedItems([ponto, trilha], [distancia], [area]);
  assert.deepEqual(
    entries.map(e => e.kind),
    ['trilha', 'distancia', 'area', 'ponto'],
  );
  assert.deepEqual(
    entries.map(e => SAVED_ITEM_KIND_LABEL[e.kind]),
    ['Trilha', 'Distância', 'Área', 'Ponto'],
  );
  // referencia os objetos originais, sem duplicar dados
  assert.equal(entries[0].item, trilha);
  assert.equal(entries[3].item, ponto);
});

test('chave inclui o tipo: ids iguais em fontes diferentes não colidem', () => {
  const entries = buildSavedItems([ponto], [distancia], []);
  assert.deepEqual(entries.map(e => e.key), ['distancia:1', 'ponto:1']);
});

test('filtro por tipo e contagens', () => {
  const entries = buildSavedItems([ponto, trilha], [distancia], [area]);
  assert.equal(filterSavedItems(entries, 'todos').length, 4);
  assert.deepEqual(
    filterSavedItems(entries, 'area').map(e => e.name), ['Área D'],
  );
  assert.deepEqual(countSavedItemsByKind(entries), {
    todos: 4, ponto: 1, distancia: 1, area: 1, trilha: 1,
  });
});

test('listas vazias e item sem data não quebram nem somem', () => {
  assert.deepEqual(buildSavedItems([], [], []), []);
  const semData = { ...ponto, id: 'x', createdAt: undefined } as unknown as SavedPoint;
  const entries = buildSavedItems([semData, ponto], [], []);
  assert.deepEqual(entries.map(e => e.key), ['ponto:1', 'ponto:x']);
  assert.equal(formatSavedItemDate(entries[1].createdAt), '');
});

test('formata a data em pt-BR', () => {
  const ts = new Date(2026, 11, 18, 15, 22).getTime();
  assert.equal(formatSavedItemDate(ts), '18/12/2026 15:22');
  assert.equal(formatSavedItemDate(0), '');
});
