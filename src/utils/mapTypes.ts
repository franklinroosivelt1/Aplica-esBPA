// Tipos compartilhados do módulo Mapas Georreferenciados (PresidentMaps).
// Extraídos de PresidentMaps.tsx sem alteração de formato: os objetos
// salvos no IndexedDB/localStorage continuam exatamente os mesmos.

export interface ImportedMap {
  id: string;
  name: string;
  dataUrl: string; // High-res image rendered from PDF page 1
  width: number;
  height: number;
  topLeft: { lat: number; lng: number };
  bottomRight: { lat: number; lng: number };
  opacity?: number;
  // False only when no reliable georeferencing metadata was found and the
  // user explicitly confirmed manual (estimated) positioning on import.
  georeferenced?: boolean;
  manualPositioning?: boolean;
}

export interface KmlData {
  id: string;
  name: string;
  visible: boolean;
  color?: string;
  thickness?: 'grossa' | 'media' | 'fina';
  opacity?: number;
  format?: 'kml' | 'gpkg' | 'zip' | 'geojson' | 'gpx';
  // True only for the synthetic demonstrative base (never official data)
  demonstrativo?: boolean;
  // Camada grande (ex.: shapefile CAR com dezenas de milhares de
  // polígonos): geometria/atributos compactos ficam na store
  // 'compactLayers' do IndexedDB (ver carLayer.ts/mapsDb.ts) e
  // `features` fica vazio — nada de dezenas de milhares de objetos
  // na memória nem duplicados na persistência.
  compact?: {
    featureCount: number;
    bbox: [number, number, number, number];
    csvMatched?: number;
    csvFileName?: string;
  };
  features: Array<{
    type: 'Point' | 'LineString' | 'Polygon' | 'MultiPolygon';
    name: string;
    description?: string;
    coordinates: Array<{ lat: number; lng: number }>;
    rings?: Array<Array<{ lat: number; lng: number }>>;
    bbox?: [number, number, number, number];
    properties?: Record<string, any>;
    numCar?: string;
    municipio?: string;
    areaHa?: string;
    proprietario?: string;
    situacao?: string;
    moduloFiscal?: string;
    tipoImovel?: string;
    dataCadastro?: string;
    dataAtualizacao?: string;
  }>;
}

export interface SavedPoint {
  id: string;
  name: string;
  lat: number;
  lng: number;
  createdAt: number;
  isTrack?: boolean;
  points?: Array<{ lat: number; lng: number; time?: number; accuracy?: number }>;
  distance?: number;
  duration?: number;
}

export interface SavedDistance {
  id: string;
  name: string;
  points: Array<{ lat: number; lng: number }>;
  distance: number;
  createdAt: number;
}

export interface SavedArea {
  id: string;
  name: string;
  points: Array<{ lat: number; lng: number }>;
  area: number; // in hectares
  createdAt: number;
}

export type BaseMapType = 'satellite' | 'hybrid' | 'osm' | 'none';

/** Base com tiles baixáveis (todas menos a grade vazia). */
export type TileBaseMapType = Exclude<BaseMapType, 'none'>;
