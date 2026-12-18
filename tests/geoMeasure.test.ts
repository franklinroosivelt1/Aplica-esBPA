import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  geodesicDistanceKm, polylineDistanceKm, polygonAreaHectares,
  moveMeasurePoint, compassHeadingDeg, smoothHeadingDeg,
} from '../src/utils/geoMeasure';

const close = (actual: number, expected: number, tol: number) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${actual} ≈ ${expected} (±${tol})`);

test('distância: 1 grau de latitude ≈ 111,19 km', () => {
  close(geodesicDistanceKm({ lat: -9, lng: -67 }, { lat: -8, lng: -67 }), 111.19, 0.05);
});

test('distância: 1 grau de longitude no equador ≈ 111,19 km e encolhe com a latitude', () => {
  close(geodesicDistanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }), 111.19, 0.05);
  // Em Rio Branco (~-9,97°) o grau de longitude é um pouco menor
  const rb = geodesicDistanceKm({ lat: -9.97, lng: -67.81 }, { lat: -9.97, lng: -66.81 });
  close(rb, 109.51, 0.1);
});

test('distância conhecida: Rio Branco → Sena Madureira em linha reta ≈ 145 km', () => {
  const d = geodesicDistanceKm(
    { lat: -9.97499, lng: -67.8243 },
    { lat: -9.0658, lng: -68.6569 },
  );
  close(d, 137.5, 3);
});

test('distância zero, simetria e antípodas sem NaN', () => {
  assert.equal(geodesicDistanceKm({ lat: -9, lng: -67 }, { lat: -9, lng: -67 }), 0);
  const a = { lat: -9.97, lng: -67.81 };
  const b = { lat: -7.63, lng: -72.67 };
  close(geodesicDistanceKm(a, b), geodesicDistanceKm(b, a), 1e-9);
  close(geodesicDistanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 180 }), 20015, 5);
});

test('total acumulado soma os trechos', () => {
  const pts = [
    { lat: -9, lng: -67 }, { lat: -8, lng: -67 }, { lat: -8, lng: -66 },
  ];
  close(polylineDistanceKm(pts),
    geodesicDistanceKm(pts[0], pts[1]) + geodesicDistanceKm(pts[1], pts[2]), 1e-9);
  assert.equal(polylineDistanceKm([]), 0);
  assert.equal(polylineDistanceKm([pts[0]]), 0);
});

test('área: quadrado de ~1 km × 1 km no Acre ≈ 100 ha', () => {
  // 0,009° de latitude ≈ 1,0 km; longitude corrigida por cos(lat)
  const dLat = 0.008993;
  const dLng = dLat / Math.cos((-9.97 * Math.PI) / 180);
  const sq = [
    { lat: -9.97, lng: -67.81 },
    { lat: -9.97, lng: -67.81 + dLng },
    { lat: -9.97 + dLat, lng: -67.81 + dLng },
    { lat: -9.97 + dLat, lng: -67.81 },
  ];
  close(polygonAreaHectares(sq), 100, 2);
  assert.equal(polygonAreaHectares(sq.slice(0, 2)), 0);
});

test('arrastar marcador recalcula distância e área', () => {
  const line = [{ lat: -9, lng: -67 }, { lat: -8, lng: -67 }];
  const before = polylineDistanceKm(line);
  const moved = moveMeasurePoint(line, 1, { lat: -7, lng: -67 });
  close(polylineDistanceKm(moved), before * 2, 0.1);
  assert.deepEqual(line[1], { lat: -8, lng: -67 }); // sem mutar
  assert.equal(moveMeasurePoint(line, 9, { lat: 0, lng: 0 }), line);

  const tri = [{ lat: -9, lng: -67 }, { lat: -9, lng: -66.99 }, { lat: -8.99, lng: -67 }];
  const areaBefore = polygonAreaHectares(tri);
  const triMoved = moveMeasurePoint(tri, 2, { lat: -8.98, lng: -67 });
  assert.ok(polygonAreaHectares(triMoved) > areaBefore * 1.8);
});

test('bússola: webkitCompassHeading e alpha absoluto viram rumo do topo', () => {
  assert.equal(compassHeadingDeg({ webkitCompassHeading: 90 }), 90);
  assert.equal(compassHeadingDeg({ alpha: 270, absolute: true }), 90);
  assert.equal(compassHeadingDeg({ alpha: 0, absolute: true }), 0);
  assert.equal(compassHeadingDeg({ alpha: null }), null);
  assert.equal(compassHeadingDeg({}), null);
  // paisagem: compensa o ângulo da tela
  assert.equal(compassHeadingDeg({ webkitCompassHeading: 0 }, 90), 90);
});

test('suavização do rumo sem salto 359→0', () => {
  const next = smoothHeadingDeg(359, 1, 0.5);
  assert.ok(next > 359 && next < 361, `esperado ~360, veio ${next}`);
  assert.equal(smoothHeadingDeg(90, 90.2), 90); // tremida ignorada
  close(smoothHeadingDeg(0, 90, 0.25), 22.5, 1e-9);
});
