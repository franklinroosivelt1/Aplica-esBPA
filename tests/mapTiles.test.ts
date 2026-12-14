import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_TILE_ZOOM,
  latLngToTile,
  tileRangeForBounds,
  estimateTileCount,
  listTilesForBounds,
  boundsForView,
  tileUrlForType,
} from '../src/utils/mapTiles';
import { TILE_CACHE_MAX_ENTRIES, TILE_CACHE_MAX_BYTES } from '../src/utils/mapsDb';

// Rio Branco-AC
const RB = { lat: -9.97499, lng: -67.8243 };
const RB_BOUNDS = { north: -9.96, south: -9.99, east: -67.81, west: -67.84 };

test('tile conhecido de Rio Branco no zoom 12', () => {
  assert.deepEqual(latLngToTile(RB.lat, RB.lng, 12), { z: 12, x: 1276, y: 2162 });
});

test('zoom é limitado a 0..19', () => {
  assert.equal(latLngToTile(RB.lat, RB.lng, 25).z, MAX_TILE_ZOOM);
  assert.equal(latLngToTile(RB.lat, RB.lng, -3).z, 0);
});

test('faixa de tiles dos bounds e contagem', () => {
  const range = tileRangeForBounds(RB_BOUNDS, 14);
  assert.deepEqual(range, { z: 14, minX: 5104, maxX: 5105, minY: 8647, maxY: 8648, count: 4 });
});

test('bounds invertidos são normalizados', () => {
  const inverted = { north: RB_BOUNDS.south, south: RB_BOUNDS.north, east: RB_BOUNDS.west, west: RB_BOUNDS.east };
  assert.deepEqual(tileRangeForBounds(inverted, 14), tileRangeForBounds(RB_BOUNDS, 14));
});

test('estimativa soma os zooms e a lista bate com a estimativa', () => {
  const zooms = [13, 14, 15];
  assert.equal(estimateTileCount(RB_BOUNDS, zooms), 15);
  const tiles = listTilesForBounds(RB_BOUNDS, zooms);
  assert.equal(tiles.length, estimateTileCount(RB_BOUNDS, zooms));
  assert.ok(tiles.every((tile) => zooms.includes(tile.z)));
});

test('bounds da vista contêm o centro e têm norte > sul, leste > oeste', () => {
  const bounds = boundsForView(RB, 14, 800, 600);
  assert.ok(bounds.north > RB.lat && bounds.south < RB.lat);
  assert.ok(bounds.east > RB.lng && bounds.west < RB.lng);
});

test('URLs de tile são as mesmas que o mapa desenha (chave de cache)', () => {
  assert.equal(tileUrlForType('osm', 12, 1276, 2162), 'https://tile.openstreetmap.org/12/1276/2162.png');
  assert.equal(tileUrlForType('satellite', 12, 1276, 2162), 'https://mt1.google.com/vt/lyrs=s&x=1276&y=2162&z=12');
  assert.equal(tileUrlForType('hybrid', 12, 1276, 2162), 'https://mt1.google.com/vt/lyrs=y&x=1276&y=2162&z=12');
  assert.equal(tileUrlForType('none', 12, 1276, 2162), '');
});

test('cache automático de tiles: teto LRU sem expiração por idade', () => {
  // Retenção longa: só despejo dos mais antigos ao passar do teto.
  assert.equal(TILE_CACHE_MAX_ENTRIES, 12000);
  assert.equal(TILE_CACHE_MAX_BYTES, 300 * 1024 * 1024);
});
