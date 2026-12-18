// Medição geodésica (esfera WGS84 média) para Medir Distância/Calcular
// Área: distância haversine entre coordenadas — nunca escala de tela/
// projeção — e área esférica do polígono. Funções puras, testáveis.

export interface LatLng { lat: number; lng: number }

/** Raio médio da Terra (km) usado no haversine. */
export const EARTH_RADIUS_KM = 6371;

const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Distância geodésica entre dois pontos, em km (haversine). */
export function geodesicDistanceKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat
    + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  // clamp: erro de ponto flutuante pode passar de 1 em antípodas
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Distância total acumulada de uma polilinha, em km. */
export function polylineDistanceKm(points: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += geodesicDistanceKm(points[i - 1], points[i]);
  }
  return total;
}

/**
 * Área esférica do polígono (fórmula de Chamberlain–Duquette, a mesma do
 * Google Maps geometry), em hectares. Independe do centro/zoom do mapa.
 */
export function polygonAreaHectares(points: LatLng[]): number {
  if (points.length < 3) return 0;
  const R = EARTH_RADIUS_KM * 1000;
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];
    total += toRad(p2.lng - p1.lng)
      * (2 + Math.sin(toRad(p1.lat)) + Math.sin(toRad(p2.lat)));
  }
  const areaM2 = Math.abs((total * R * R) / 2);
  return areaM2 / 10000;
}

/** Move um ponto da medição (arrasto do marcador) sem mutar a lista. */
export function moveMeasurePoint<T extends LatLng>(points: T[], index: number, next: LatLng): T[] {
  if (index < 0 || index >= points.length) return points;
  return points.map((p, i) => (i === index ? { ...p, lat: next.lat, lng: next.lng } : p));
}

/**
 * Rumo da bússola (graus a partir do norte, sentido horário) a partir do
 * evento de orientação: webkitCompassHeading (iOS) já é o rumo do topo
 * do aparelho; alpha (Android, evento absoluto) gira ao contrário.
 * screenAngle compensa a rotação da tela (paisagem). null = sem bússola.
 */
export function compassHeadingDeg(
  event: { webkitCompassHeading?: number | null; alpha?: number | null; absolute?: boolean },
  screenAngle = 0,
): number | null {
  let heading: number | null = null;
  if (typeof event.webkitCompassHeading === 'number' && Number.isFinite(event.webkitCompassHeading)) {
    heading = event.webkitCompassHeading;
  } else if (typeof event.alpha === 'number' && Number.isFinite(event.alpha)) {
    heading = 360 - event.alpha;
  }
  if (heading === null) return null;
  return ((heading + screenAngle) % 360 + 360) % 360;
}

/**
 * Suavização circular do rumo: aproxima o valor exibido (contínuo, pode
 * passar de 360) do rumo alvo pelo caminho curto, sem salto 359→0 e sem
 * tremida de sensor. factor 0..1 (menor = mais suave).
 */
export function smoothHeadingDeg(current: number, target: number, factor = 0.25): number {
  let diff = target - (((current % 360) + 360) % 360);
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  if (Math.abs(diff) < 0.4) return current;
  return current + diff * factor;
}
