import { test } from 'node:test';
import assert from 'node:assert/strict';
import proj4 from 'proj4';
import {
  parseEpsgCode,
  normalizeFeaturesToWgs84,
  isDemonstrativeLayerName,
  displayLayerName,
  getPreloadedAcreBase,
  DEMONSTRATIVE_LAYER_NAME,
  DEMONSTRATIVE_FILE_NAME,
  DEMONSTRATIVE_DISPLAY_NAME,
} from '../src/utils/sicarEngine';

// Rio Branco-AC em UTM 19S (EPSG:32719), via proj4 como referência.
proj4.defs('EPSG:32719', '+proj=utm +zone=19 +south +datum=WGS84 +units=m +no_defs');
proj4.defs('EPSG:31989', '+proj=utm +zone=19 +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');
const RB_LNG = -67.8243;
const RB_LAT = -9.97499;

function polygonFeature(coords: number[][]) {
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [coords] },
  };
}

test('parseEpsgCode aceita número, "EPSG:32719", URN e texto puro', () => {
  assert.equal(parseEpsgCode(32719), 32719);
  assert.equal(parseEpsgCode('EPSG:32719'), 32719);
  assert.equal(parseEpsgCode('urn:ogc:def:crs:EPSG::31989'), 31989);
  assert.equal(parseEpsgCode(' 4674 '), 4674);
  assert.equal(parseEpsgCode('sem sistema'), null);
  assert.equal(parseEpsgCode(null), null);
  assert.equal(parseEpsgCode(undefined), null);
});

test('reprojeção UTM 19S (EPSG:32719) volta para lng/lat de Rio Branco', () => {
  const [e, n] = proj4('EPSG:4326', 'EPSG:32719', [RB_LNG, RB_LAT]);
  const feature = polygonFeature([[e, n], [e + 100, n], [e + 100, n + 100], [e, n]]);
  const { features, reprojectedFrom } = normalizeFeaturesToWgs84([feature], 32719, 'teste.geojson');
  assert.equal(reprojectedFrom, 32719);
  const [lng, lat] = features[0].geometry.coordinates[0][0];
  assert.ok(Math.abs(lng - RB_LNG) < 1e-6, `lng ${lng}`);
  assert.ok(Math.abs(lat - RB_LAT) < 1e-6, `lat ${lat}`);
});

test('reprojeção UTM 19S SIRGAS 2000 (EPSG:31989) também funciona', () => {
  const [e, n] = proj4('EPSG:4326', 'EPSG:31989', [RB_LNG, RB_LAT]);
  const feature = polygonFeature([[e, n], [e + 100, n], [e + 100, n + 100], [e, n]]);
  const { features, reprojectedFrom } = normalizeFeaturesToWgs84([feature], 31989, 'teste.gpkg');
  assert.equal(reprojectedFrom, 31989);
  const [lng, lat] = features[0].geometry.coordinates[0][0];
  assert.ok(Math.abs(lng - RB_LNG) < 1e-5, `lng ${lng}`);
  assert.ok(Math.abs(lat - RB_LAT) < 1e-5, `lat ${lat}`);
});

test('CRS projetado desconhecido é bloqueado com erro claro (nada é salvo)', () => {
  const feature = polygonFeature([[628870, 8897124], [628970, 8897124], [628970, 8897224], [628870, 8897124]]);
  assert.throws(
    () => normalizeFeaturesToWgs84([feature], 9999, 'base-desconhecida.geojson'),
    /importação foi cancelada/,
  );
});

test('coordenadas projetadas sem CRS identificado também são bloqueadas', () => {
  const feature = polygonFeature([[628870, 8897124], [628970, 8897124], [628970, 8897224], [628870, 8897124]]);
  assert.throws(
    () => normalizeFeaturesToWgs84([feature], null, 'sem-prj.shp'),
    /não identificado/,
  );
});

test('coordenadas já em lng/lat passam intactas', () => {
  const feature = polygonFeature([[RB_LNG, RB_LAT], [RB_LNG + 0.01, RB_LAT], [RB_LNG, RB_LAT + 0.01], [RB_LNG, RB_LAT]]);
  const { features, reprojectedFrom } = normalizeFeaturesToWgs84([feature], 4674, 'car.geojson');
  assert.equal(reprojectedFrom, null);
  assert.deepEqual(features[0].geometry.coordinates, feature.geometry.coordinates);
});

test('etapa 1: base demonstrativa é identificada como NÃO OFICIAL', () => {
  assert.match(DEMONSTRATIVE_LAYER_NAME, /DEMONSTRATIVO_NAO_OFICIAL/);
  assert.match(DEMONSTRATIVE_FILE_NAME, /DEMONSTRATIVA_NAO_OFICIAL/);
  assert.match(DEMONSTRATIVE_DISPLAY_NAME, /NÃO OFICIAL/);

  const demo = getPreloadedAcreBase();
  assert.equal(demo.info.demonstrativo, true);
  assert.ok(demo.properties.length > 0);
  assert.ok(demo.properties.every((property) => property.demonstrativo === true));
});

test('etapa 1: camadas demo antigas com nome "oficial" são exibidas como demonstrativas', () => {
  assert.equal(isDemonstrativeLayerName('SEMA_AC_IMOVEIS_SICAR_OFICIAL'), true);
  assert.equal(isDemonstrativeLayerName('Base_SICAR_Acre_Oficial.zip'), true);
  assert.equal(displayLayerName('SEMA_AC_IMOVEIS_SICAR_OFICIAL'), DEMONSTRATIVE_DISPLAY_NAME);
  assert.equal(isDemonstrativeLayerName('CAR_Rio_Branco_2026'), false);
  assert.equal(displayLayerName('CAR_Rio_Branco_2026'), 'CAR_Rio_Branco_2026');
});
