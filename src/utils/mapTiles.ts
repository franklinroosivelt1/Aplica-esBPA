// Utilitários puros de Web Mercator / tiles do módulo Mapas.
// Sem acesso a DOM, rede ou armazenamento: tudo aqui é testável isolado.
// A matemática é a mesma que PresidentMaps usa para desenhar o mapa e
// para o cache automático da área visualizada.

import type { BaseMapType } from './mapTypes';

export const TILE_SIZE = 256;

/** Zoom máximo de tile desenhado/cacheado (acima disso o provedor não serve). */
export const MAX_TILE_ZOOM = 19;

export interface LatLng {
  lat: number;
  lng: number;
}

export interface LatLngBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export interface TileRange {
  z: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  count: number;
}

const clampLat = (lat: number): number => Math.max(-85.05112878, Math.min(85.05112878, lat));
const clampLng = (lng: number): number => Math.max(-180, Math.min(180, lng));

export function latLngToWorldPixel(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const numTiles = Math.pow(2, zoom);
  const x = ((lng + 180) / 360) * TILE_SIZE * numTiles;

  const latRad = (lat * Math.PI) / 180;
  const y = (1 - (Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI)) / 2 * TILE_SIZE * numTiles;

  return { x, y };
}

export function worldPixelToLatLng(x: number, y: number, zoom: number): LatLng {
  const numTiles = Math.pow(2, zoom);
  const lng = (x / (TILE_SIZE * numTiles)) * 360 - 180;

  const yNorm = 0.5 - (y / (TILE_SIZE * numTiles));
  const latRad = Math.atan(Math.sinh(yNorm * 2 * Math.PI));
  const lat = (latRad * 180) / Math.PI;

  return { lat, lng };
}

/** Tile (z/x/y) que contém a coordenada, já limitado ao mundo válido. */
export function latLngToTile(lat: number, lng: number, zoom: number): TileCoord {
  const z = Math.max(0, Math.min(MAX_TILE_ZOOM, Math.floor(zoom)));
  const numTiles = Math.pow(2, z);
  const pixel = latLngToWorldPixel(clampLat(lat), clampLng(lng), z);
  const x = Math.max(0, Math.min(numTiles - 1, Math.floor(pixel.x / TILE_SIZE)));
  const y = Math.max(0, Math.min(numTiles - 1, Math.floor(pixel.y / TILE_SIZE)));
  return { z, x, y };
}

/**
 * Faixa de tiles que cobre os bounds num zoom. Bounds invertidos são
 * normalizados; coordenadas fora do mundo são limitadas (sem wrap de
 * antimeridiano — a operação é no Acre, longe de ±180°).
 */
export function tileRangeForBounds(bounds: LatLngBounds, zoom: number): TileRange {
  const z = Math.max(0, Math.min(MAX_TILE_ZOOM, Math.floor(zoom)));
  const north = clampLat(Math.max(bounds.north, bounds.south));
  const south = clampLat(Math.min(bounds.north, bounds.south));
  const west = clampLng(Math.min(bounds.west, bounds.east));
  const east = clampLng(Math.max(bounds.west, bounds.east));

  const nw = latLngToTile(north, west, z);
  const se = latLngToTile(south, east, z);
  const minX = Math.min(nw.x, se.x);
  const maxX = Math.max(nw.x, se.x);
  const minY = Math.min(nw.y, se.y);
  const maxY = Math.max(nw.y, se.y);
  return { z, minX, maxX, minY, maxY, count: (maxX - minX + 1) * (maxY - minY + 1) };
}

/** Quantidade total de tiles dos bounds somando todos os zooms pedidos. */
export function estimateTileCount(bounds: LatLngBounds, zooms: number[]): number {
  return zooms.reduce((total, z) => total + tileRangeForBounds(bounds, z).count, 0);
}

/** Lista todos os tiles dos bounds nos zooms pedidos (ordem zoom→y→x). */
export function listTilesForBounds(bounds: LatLngBounds, zooms: number[]): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (const z of zooms) {
    const range = tileRangeForBounds(bounds, z);
    for (let y = range.minY; y <= range.maxY; y++) {
      for (let x = range.minX; x <= range.maxX; x++) {
        tiles.push({ z: range.z, x, y });
      }
    }
  }
  return tiles;
}

/**
 * Bounds geográficos da vista atual do mapa (centro + zoom + tamanho da
 * tela em pixels). É exatamente a área que o usuário está vendo.
 */
export function boundsForView(center: LatLng, zoom: number, widthPx: number, heightPx: number): LatLngBounds {
  const centerPixel = latLngToWorldPixel(center.lat, center.lng, zoom);
  const nw = worldPixelToLatLng(centerPixel.x - widthPx / 2, centerPixel.y - heightPx / 2, zoom);
  const se = worldPixelToLatLng(centerPixel.x + widthPx / 2, centerPixel.y + heightPx / 2, zoom);
  return {
    north: clampLat(nw.lat),
    south: clampLat(se.lat),
    west: clampLng(nw.lng),
    east: clampLng(se.lng),
  };
}

/**
 * URL do tile — a chave do cache automático. O mapa-base é o Google
 * Satélite; osm/hybrid só aparecem como reserva de leitura de tiles
 * antigos já guardados no aparelho.
 */
export function tileUrlForType(type: BaseMapType, z: number, x: number, y: number): string {
  if (type === 'osm') return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
  if (type === 'satellite') return `https://mt1.google.com/vt/lyrs=s&x=${x}&y=${y}&z=${z}`;
  if (type === 'hybrid') return `https://mt1.google.com/vt/lyrs=y&x=${x}&y=${y}&z=${z}`;
  return '';
}
