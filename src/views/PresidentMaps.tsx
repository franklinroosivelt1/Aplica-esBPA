import React, { useState, useEffect, useRef } from 'react';
import { 
  Compass, 
  Layers, 
  Wrench, 
  MapPin, 
  Route, 
  ChevronLeft, 
  ChevronRight,
  Plus,
  Menu, 
  X, 
  Eye, 
  EyeOff, 
  Trash2, 
  Upload, 
  Check, 
  Copy,
  Navigation,
  Globe,
  ChevronDown,
  ChevronUp,
  ArrowUp,
  ArrowDown,
  Share2,
  Save,
  Pencil,
  RotateCcw,
  Crosshair,
  ShieldCheck,
  Maximize2,
  Loader2,
  FileText,
  Sparkles,
  RefreshCw,
  ExternalLink,
  Edit3,
  AlertTriangle,
  Search,
  SlidersHorizontal,
  Pause,
  Play,
} from 'lucide-react';
import { decimalToDMS } from '../utils/coords';
import {
  geodesicDistanceKm, polylineDistanceKm, polygonAreaHectares,
  moveMeasurePoint, compassHeadingDeg, smoothHeadingDeg,
} from '../utils/geoMeasure';
import {
  nextTrackState, shouldRecordPoint, trackElapsedSeconds,
  type TrackRecordingState,
} from '../utils/trackRecording';
import {
  isNativeApp, nativeTrackStart, nativeTrackPause, nativeTrackResume,
  nativeTrackStop, nativeTrackCancel, nativeTrackGetState,
} from '../utils/native';
import {
  isIOS, shareOrDownloadFile, fileDeliveryMessage, fileAcceptFor,
  VECTOR_FILE_ACCEPT, GEOPDF_FILE_ACCEPT, WakeLockController,
  trackRecordingWarning, safeLocalStorageSet, geolocationErrorMessage,
  copyTextToClipboard, openExternalUrl,
} from '../utils/iosCompat';
import brandLogo from '../assets/images/batalhao_ambiental_logo_1779854041969.png';
import { parseUploadedFile, SicarProperty, getPreloadedAcreBase, isDemonstrativeLayerName, displayLayerName } from '../utils/sicarEngine';
import { getStoredLayers, getCustomOwners, saveCustomOwner, importCustomOwnersCsv } from '../utils/sicarStorage';
import type { ImportedMap, KmlData, SavedPoint, SavedDistance, SavedArea, BaseMapType } from '../utils/mapTypes';
import {
  buildSavedItems, filterSavedItems, countSavedItemsByKind,
  formatSavedItemDate, SAVED_ITEM_FILTERS, SAVED_ITEM_KIND_LABEL,
  type SavedItemEntry, type SavedItemFilter, type SavedItemKind,
} from '../utils/savedItems';
import { TILE_SIZE, latLngToWorldPixel, worldPixelToLatLng, tileUrlForType } from '../utils/mapTiles';
import { dbSaveTile, dbGetTile, dbTrimTileCache, dbSaveMap, dbGetMaps, dbDeleteMap, dbSaveKml, dbGetKmls, dbDeleteKml, dbSaveCompactLayer, dbGetCompactLayer, dbDeleteCompactLayer, dbSaveCarAttrTable, dbGetCarAttrTables, dbDeleteCarAttrTable } from '../utils/mapsDb';
import type { CarAttrTableRecord } from '../utils/mapsDb';
import {
  parseShapefileZip, parseCarCsv, mergeCsvIntoLayer, compactFromRings,
  CompactLayerRuntime, attrRowAt, attrDisplay, buildAttrDescription,
  CsvWithoutCodError, ImportCancelledError, parseAttrNumber, QUANT,
} from '../utils/carLayer';
import type { CarAttrRow, CompactLayerData } from '../utils/carLayer';

export type { ImportedMap, KmlData } from '../utils/mapTypes';

// Tipos (ImportedMap/KmlData/...) em ../utils/mapTypes; camada IndexedDB
// (PresidentMapsDB_v2: mapas/kmlLayers/tiles_cache) em ../utils/mapsDb;
// matemática de tiles em ../utils/mapTiles.

// Extract ring coordinates from GeoJSON Polygon / MultiPolygon
function extractRingsFromGeometry(geom: any): Array<Array<{ lat: number; lng: number }>> {
  const rings: Array<Array<{ lat: number; lng: number }>> = [];
  if (!geom || !geom.coordinates) return rings;

  if (geom.type === 'Polygon') {
    for (const rawRing of geom.coordinates) {
      if (Array.isArray(rawRing) && rawRing.length > 0) {
        const ring: Array<{ lat: number; lng: number }> = [];
        for (const pt of rawRing) {
          if (Array.isArray(pt) && pt.length >= 2) {
            const lng = Number(pt[0]);
            const lat = Number(pt[1]);
            if (!isNaN(lat) && !isNaN(lng)) {
              ring.push({
                lat: Math.round(lat * 1000000) / 1000000,
                lng: Math.round(lng * 1000000) / 1000000
              });
            }
          }
        }
        if (ring.length >= 3) {
          rings.push(ring);
        }
      }
    }
  } else if (geom.type === 'MultiPolygon') {
    for (const poly of geom.coordinates) {
      if (Array.isArray(poly)) {
        for (const rawRing of poly) {
          if (Array.isArray(rawRing) && rawRing.length > 0) {
            const ring: Array<{ lat: number; lng: number }> = [];
            for (const pt of rawRing) {
              if (Array.isArray(pt) && pt.length >= 2) {
                const lng = Number(pt[0]);
                const lat = Number(pt[1]);
                if (!isNaN(lat) && !isNaN(lng)) {
                  ring.push({
                    lat: Math.round(lat * 1000000) / 1000000,
                    lng: Math.round(lng * 1000000) / 1000000
                  });
                }
              }
            }
            if (ring.length >= 3) {
              rings.push(ring);
            }
          }
        }
      }
    }
  }
  return rings;
}

// Convert SicarProperty objects (from GPKG or Shapefile ZIP) to vector layer features
function convertSicarPropertiesToFeatures(properties: SicarProperty[]): KmlData['features'] {
  const features: KmlData['features'] = [];

  properties.forEach((prop, idx) => {
    const rings = extractRingsFromGeometry(prop.geometry);
    if (rings.length === 0) return;

    const primaryRing = rings[0];
    const resolvedCar = (prop.numCar && !prop.numCar.includes('não disponível'))
      ? prop.numCar
      : (prop.codImovel && !prop.codImovel.includes('não disponível'))
        ? prop.codImovel
        : undefined;

    const isDemonstrative = prop.demonstrativo === true
      || typeof prop.properties?.demonstrativo === 'string';
    const featName = isDemonstrative
      ? `[DEMONSTRATIVO — NÃO OFICIAL] ${resolvedCar || `Imóvel Rural #${idx + 1}`}`
      : (resolvedCar || `Imóvel Rural #${idx + 1}`);

    const descLines: string[] = [];
    if (isDemonstrative) {
      descLines.push('<div><b>⚠️ DEMONSTRATIVO — NÃO OFICIAL:</b> dado sintético de exemplo, não usar para fiscalização.</div>');
    }
    if (resolvedCar) {
      descLines.push(`<div><b>Nº CAR:</b> ${resolvedCar}</div>`);
    }
    if (prop.codImovel && !prop.codImovel.includes('não disponível') && prop.codImovel !== resolvedCar) {
      descLines.push(`<div><b>Código do Imóvel:</b> ${prop.codImovel}</div>`);
    }
    if (prop.municipio && !prop.municipio.includes('não disponível')) {
      descLines.push(`<div><b>Município:</b> ${prop.municipio}</div>`);
    }
    if (prop.areaHa && !prop.areaHa.includes('não disponível')) {
      descLines.push(`<div><b>Área Declarada:</b> ${prop.areaHa}</div>`);
    }
    if (prop.moduloFiscal) {
      descLines.push(`<div><b>Módulos Fiscais:</b> ${prop.moduloFiscal}</div>`);
    }
    if (prop.tipoImovel) {
      descLines.push(`<div><b>Tipo de Imóvel:</b> ${prop.tipoImovel}</div>`);
    }
    if (prop.situacao && !prop.situacao.includes('não disponível')) {
      descLines.push(`<div><b>Situação Cadastral:</b> ${prop.situacao}</div>`);
    }
    if (prop.proprietario && !prop.proprietario.includes('não disponível')) {
      descLines.push(`<div><b>Proprietário / Titular:</b> ${prop.proprietario}</div>`);
    }
    if (prop.dataCadastro && !prop.dataCadastro.includes('não disponível')) {
      descLines.push(`<div><b>Data de Inscrição:</b> ${prop.dataCadastro}</div>`);
    }
    if (prop.dataAtualizacao && !prop.dataAtualizacao.includes('não disponível')) {
      descLines.push(`<div><b>Data de Atualização:</b> ${prop.dataAtualizacao}</div>`);
    }
    if (prop.reservaLegalHa && !prop.reservaLegalHa.includes('não disponível')) {
      descLines.push(`<div><b>Reserva Legal (RL):</b> ${prop.reservaLegalHa}</div>`);
    }
    if (prop.appHa && !prop.appHa.includes('não disponível')) {
      descLines.push(`<div><b>Área Preservação (APP):</b> ${prop.appHa}</div>`);
    }

    features.push({
      type: 'Polygon',
      name: featName,
      description: descLines.length > 0 ? descLines.join('') : undefined,
      coordinates: primaryRing,
      rings: rings,
      bbox: prop.bbox,
      numCar: resolvedCar,
      municipio: prop.municipio && !prop.municipio.includes('não disponível') ? prop.municipio : undefined,
      areaHa: prop.areaHa && !prop.areaHa.includes('não disponível') ? prop.areaHa : undefined,
      proprietario: prop.proprietario && !prop.proprietario.includes('não disponível') ? prop.proprietario : undefined,
      situacao: prop.situacao && !prop.situacao.includes('não disponível') ? prop.situacao : undefined,
      moduloFiscal: prop.moduloFiscal,
      tipoImovel: prop.tipoImovel,
      dataCadastro: prop.dataCadastro && !prop.dataCadastro.includes('não disponível') ? prop.dataCadastro : undefined,
      dataAtualizacao: prop.dataAtualizacao && !prop.dataAtualizacao.includes('não disponível') ? prop.dataAtualizacao : undefined,
      properties: prop.properties
    });
  });

  return features;
}

// Atributos essenciais de uma feição SICAR (GPKG/GeoJSON) para a camada
// compacta — sem carregar o objeto `properties` completo.
function sicarPropertyToAttrRow(prop: SicarProperty): CarAttrRow {
  const clean = (v?: string) =>
    v && !v.includes('não disponível') ? v : undefined;
  return {
    codImovel: clean(prop.codImovel) || clean(prop.numCar),
    municipio: clean(prop.municipio),
    areaHa: parseAttrNumber(clean(prop.areaHa)?.replace(/\s*ha$/i, '')),
    moduloFiscal: parseAttrNumber(prop.moduloFiscal?.replace(/\s*MF$/i, '')),
    situacao: clean(prop.situacao),
    condicao: prop.condicao,
    tipo: prop.tipoImovel,
    proprietario: clean(prop.proprietario),
    dataCadastro: clean(prop.dataCadastro),
    dataAtualizacao: clean(prop.dataAtualizacao),
    reservaLegalHa: parseAttrNumber(clean(prop.reservaLegalHa)?.replace(/\s*ha$/i, '')),
    appHa: parseAttrNumber(clean(prop.appHa)?.replace(/\s*ha$/i, '')),
  };
}

const layerFeatureCount = (layer: KmlData): number =>
  layer.compact ? layer.compact.featureCount : layer.features.length;

// --- HAVERSINE GEODETIC DISTANCE MATH ---
// Distância geodésica (km) entre coordenadas — ver utils/geoMeasure,
// com testes de distâncias conhecidas. Nunca escala de tela/projeção.
const calculateHaversineDistance = geodesicDistanceKm;

// --- GPS TRACK SANITIZER & ANOMALY FILTER (ANTI-TELEPORTATION) ---
function sanitizeTrackPoints(rawPoints: Array<{ lat: number; lng: number; time?: number; accuracy?: number }>): {
  cleanedPoints: Array<{ lat: number; lng: number; time?: number; accuracy?: number }>;
  distanceMeters: number;
  anomaliesRemoved: number;
} {
  if (!rawPoints || rawPoints.length === 0) {
    return { cleanedPoints: [], distanceMeters: 0, anomaliesRemoved: 0 };
  }
  if (rawPoints.length === 1) {
    return { cleanedPoints: rawPoints, distanceMeters: 0, anomaliesRemoved: 0 };
  }

  // 1. Filter out invalid/zero coordinates and points with very bad accuracy (> 60m)
  const valid = rawPoints.filter(p => 
    typeof p.lat === 'number' && !isNaN(p.lat) &&
    typeof p.lng === 'number' && !isNaN(p.lng) &&
    p.lat >= -90 && p.lat <= 90 &&
    p.lng >= -180 && p.lng <= 180 &&
    !(p.lat === 0 && p.lng === 0) &&
    !(p.accuracy && p.accuracy > 60)
  );

  let anomaliesCount = rawPoints.length - valid.length;

  if (valid.length <= 2) {
    let d = 0;
    for (let i = 1; i < valid.length; i++) {
      d += calculateHaversineDistance(valid[i - 1], valid[i]) * 1000;
    }
    return { cleanedPoints: valid, distanceMeters: d, anomaliesRemoved: anomaliesCount };
  }

  // 2. Remove anomalous spikes (e.g. jumping > 1.5 km to cell tower and jumping back, or jump > 2.5 km)
  const result: Array<{ lat: number; lng: number; time?: number; accuracy?: number }> = [];

  for (let i = 0; i < valid.length; i++) {
    const curr = valid[i];

    if (result.length === 0) {
      result.push(curr);
      continue;
    }

    const prev = result[result.length - 1];
    const distFromPrev = calculateHaversineDistance(prev, curr) * 1000;

    // Check if next point exists to identify triangular spike
    if (i < valid.length - 1) {
      const next = valid[i + 1];
      const distFromNext = calculateHaversineDistance(curr, next) * 1000;
      const distPrevToNext = calculateHaversineDistance(prev, next) * 1000;

      // Spike condition: point shoots > 1500m away, next shoots > 1500m back, while prev and next are close (< 1200m)
      if (distFromPrev > 1500 && distFromNext > 1500 && distPrevToNext < 1200) {
        anomaliesCount++;
        continue; // Discard anomaly spike
      }
    }

    // Check extreme single jump (> 2500m)
    if (distFromPrev > 2500) {
      anomaliesCount++;
      continue; // Discard absurd jump
    }

    result.push(curr);
  }

  // 3. Recalculate true cumulative distance in meters
  let totalDistance = 0;
  for (let i = 1; i < result.length; i++) {
    totalDistance += calculateHaversineDistance(result[i - 1], result[i]) * 1000;
  }

  return {
    cleanedPoints: result,
    distanceMeters: totalDistance,
    anomaliesRemoved: anomaliesCount
  };
}

// Coordinate preset for the Environmental Police (BPA) in Acre, Brazil
const BASE_LAT = -9.04312;
const BASE_LNG = -68.65581;

const ACRE_MUNICIPIOS = [
  "Rio Branco", "Sena Madureira", "Cruzeiro do Sul", "Tarauacá", 
  "Feijó", "Epitaciolândia", "Brasiléia", "Senador Guiomard", 
  "Mâncio Lima", "Porto Walter", "Assis Brasil", "Plácido de Castro", "Xapuri", "Porto Acre"
];

const ACRE_MUNICIPIOS_GEO = [
  { name: "Sena Madureira", lat: -9.06, lng: -68.66 },
  { name: "Rio Branco", lat: -9.97, lng: -67.81 },
  { name: "Cruzeiro do Sul", lat: -7.63, lng: -72.67 },
  { name: "Tarauacá", lat: -8.16, lng: -70.76 },
  { name: "Feijó", lat: -8.16, lng: -70.35 },
  { name: "Epitaciolândia", lat: -11.02, lng: -68.74 },
  { name: "Brasiléia", lat: -11.01, lng: -68.75 },
  { name: "Senador Guiomard", lat: -9.90, lng: -67.73 },
  { name: "Mâncio Lima", lat: -7.61, lng: -72.90 },
  { name: "Porto Walter", lat: -8.27, lng: -72.74 },
  { name: "Assis Brasil", lat: -10.94, lng: -69.57 },
  { name: "Plácido de Castro", lat: -10.33, lng: -67.15 },
  { name: "Xapuri", lat: -10.30, lng: -68.50 },
  { name: "Porto Acre", lat: -9.58, lng: -67.53 },
  { name: "Manoel Urbano", lat: -8.84, lng: -69.26 },
  { name: "Bujari", lat: -9.82, lng: -67.95 },
  { name: "Acrelândia", lat: -9.83, lng: -66.88 },
  { name: "Capixaba", lat: -10.32, lng: -67.92 },
  { name: "Santa Rosa do Purus", lat: -9.43, lng: -70.50 },
  { name: "Jordão", lat: -9.43, lng: -71.88 },
  { name: "Marechal Thaumaturgo", lat: -8.94, lng: -72.79 },
  { name: "Rodrigues Alves", lat: -7.74, lng: -72.65 }
];

// Load PDF.js from the local vendor bundle only (precached for offline
// use). No CDN fallback: if the local file fails, GeoPDF import reports a
// clear error instead of silently depending on the network.
const loadPdfJs = (): Promise<any> => {
  return new Promise((resolve, reject) => {
    if ((window as any).pdfjsLib) {
      resolve((window as any).pdfjsLib);
      return;
    }
    const script = document.createElement('script');
    script.src = '/vendor/pdfjs/pdf.min.js';
    script.async = true;
    script.onload = () => {
      const pdfjsLib = (window as any).pdfjsLib;
      if (!pdfjsLib) {
        reject(new Error('O leitor de PDF local (PDF.js) não carregou. Feche e reabra o aplicativo com internet uma vez para completar a instalação e tente de novo.'));
        return;
      }
      pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.js';
      resolve(pdfjsLib);
    };
    script.onerror = () => reject(new Error('O leitor de PDF local (PDF.js) não carregou. Feche e reabra o aplicativo com internet uma vez para completar a instalação e tente de novo.'));
    document.head.appendChild(script);
  });
};

function distToSegment(p: { x: number; y: number }, v: { x: number; y: number }, w: { x: number; y: number }) {
  const l2 = (v.x - w.x) ** 2 + (v.y - w.y) ** 2;
  if (l2 === 0) return Math.sqrt((p.x - v.x) ** 2 + (p.y - v.y) ** 2);
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.sqrt((p.x - (v.x + t * (w.x - v.x))) ** 2 + (p.y - (v.y + t * (w.y - v.y))) ** 2);
}

function isPointInPolygon(p: { x: number; y: number }, vs: Array<{ x: number; y: number }>) {
  let inside = false;
  for (let i = 0, j = vs.length - 1; i < vs.length; j = i++) {
    const xi = vs[i].x, yi = vs[i].y;
    const xj = vs[j].x, yj = vs[j].y;
    const intersect = ((yi > p.y) !== (yj > p.y))
        && (p.x < (xj - xi) * (p.y - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

interface PresidentMapsProps {
  onBack: () => void;
}

type TabType = 'camadas' | 'ferramentas' | 'pontos' | 'trajetos';

const convertImageToDataURL = (img: HTMLImageElement): string | null => {
  try {
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = img.naturalWidth || 256;
    tempCanvas.height = img.naturalHeight || 256;
    const tempCtx = tempCanvas.getContext('2d');
    if (!tempCtx) return null;
    tempCtx.drawImage(img, 0, 0);
    return tempCanvas.toDataURL('image/png');
  } catch (e) {
    return null;
  }
};

export default function PresidentMaps({ onBack }: PresidentMapsProps) {
  const [activeTab, setActiveTab] = useState<TabType>('camadas');
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [deviceHeading, setDeviceHeading] = useState<number>(0);
  const [smoothHeading, setSmoothHeading] = useState<number>(0);
  const prevHeading = useRef<number>(0);

  // Seta direcional: aponta SEMPRE para a frente do smartphone (topo do
  // aparelho), pela bússola — mapa mantido com norte para cima. Sem
  // bússola, a seta fica para cima, sem erro.
  const compassPermissionAsked = useRef(false);
  const requestCompassPermission = () => {
    if (compassPermissionAsked.current) return;
    if (typeof DeviceOrientationEvent === 'undefined') return;
    const doe = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<string>;
    };
    if (typeof doe?.requestPermission !== 'function') {
      compassPermissionAsked.current = true;
      return;
    }
    compassPermissionAsked.current = true;
    doe.requestPermission()
      .then((result) => {
        if (result !== 'granted') {
          // Negada: avisa o caminho e permite tentar de novo no próximo
          // toque (depois de liberar nos Ajustes), em vez de a seta
          // ficar parada para sempre sem explicação.
          compassPermissionAsked.current = false;
          setStatusMessage(
            'Bússola sem permissão: a seta não aponta para a frente do aparelho. '
            + 'No iPhone, libere em Ajustes > Safari > Movimento e Orientação e toque no mapa de novo.',
          );
          setTimeout(() => setStatusMessage(null), 6000);
        }
      })
      .catch(() => {
        compassPermissionAsked.current = false;
      });
  };

  const compassAbsoluteSeen = useRef(false);
  useEffect(() => {
    const handleOrientation = (e: DeviceOrientationEvent) => {
      // Android dispara os dois eventos; o absoluto (norte verdadeiro)
      // manda — o relativo só entra se o absoluto nunca chegar.
      if ((e as DeviceOrientationEvent & { absolute?: boolean }).absolute) {
        compassAbsoluteSeen.current = true;
      } else if (compassAbsoluteSeen.current
        && !(e as DeviceOrientationEvent & { webkitCompassHeading?: number }).webkitCompassHeading) {
        return;
      }
      const screenAngle = (window.screen?.orientation?.angle ?? 0) as number;
      const heading = compassHeadingDeg(
        e as DeviceOrientationEvent & { webkitCompassHeading?: number },
        screenAngle,
      );
      if (heading !== null) setDeviceHeading(heading);
    };
    // 'deviceorientationabsolute' (Android) traz o norte verdadeiro;
    // 'deviceorientation' cobre iOS (webkitCompassHeading).
    window.addEventListener('deviceorientationabsolute', handleOrientation as EventListener);
    window.addEventListener('deviceorientation', handleOrientation);
    return () => {
      window.removeEventListener('deviceorientationabsolute', handleOrientation as EventListener);
      window.removeEventListener('deviceorientation', handleOrientation);
    };
  }, []);

  // Suavização circular contínua (sem salto 359→0, sem tremida)
  useEffect(() => {
    const next = smoothHeadingDeg(prevHeading.current, deviceHeading);
    if (next !== prevHeading.current) {
      prevHeading.current = next;
      setSmoothHeading(next);
    }
  }, [deviceHeading]);

  // Selected feature ballon state
  const [selectedFeature, setSelectedFeature] = useState<{
    name: string;
    description?: string;
    type: string;
    layerName: string;
    layerColor?: string;
    lat: number;
    lng: number;
    coordinates?: Array<{ lat: number; lng: number }>;
    rings?: Array<Array<{ lat: number; lng: number }>>;
    numCar?: string;
    municipio?: string;
    areaHa?: string;
    proprietario?: string;
    situacao?: string;
    moduloFiscal?: string;
    tipoImovel?: string;
    dataCadastro?: string;
    dataAtualizacao?: string;
    properties?: Record<string, any>;
  } | null>(null);

  // Overlapping features state (for areas with multiple overlapping CAR properties)
  const [overlappingFeatures, setOverlappingFeatures] = useState<Array<NonNullable<typeof selectedFeature>>>([]);
  const [overlappingIndex, setOverlappingIndex] = useState<number>(0);
  const [isOverlappingMenuOpen, setIsOverlappingMenuOpen] = useState(false);
  const [isEditingOwner, setIsEditingOwner] = useState(false);
  const [ownerInputText, setOwnerInputText] = useState('');

  // Modal display state for large CAR info window
  const [isCarDetailsModalOpen, setIsCarDetailsModalOpen] = useState(false);

  useEffect(() => {
    setOwnerInputText('');
    setIsEditingOwner(false);
  }, [selectedFeature?.numCar, selectedFeature?.name]);

  const [isProcessingVectorFile, setIsProcessingVectorFile] = useState(false);
  const [vectorUploadStatus, setVectorUploadStatus] = useState<string | null>(null);
  const [vectorUploadProgress, setVectorUploadProgress] = useState<number | null>(null);
  const vectorImportAbortRef = useRef<AbortController | null>(null);
  // Camadas compactas grandes: dados + índice espacial fora do estado
  // React (typed arrays); o contador força redesenho quando carregam.
  const compactRuntimesRef = useRef<Map<string, CompactLayerRuntime>>(new Map());
  const [compactLayersVersion, setCompactLayersVersion] = useState(0);
  // Tabelas CSV CAR guardadas (sem geometria) para associar por cod_imovel.
  const [carAttrTables, setCarAttrTables] = useState<CarAttrTableRecord[]>([]);

  const [selectedSavedPoint, setSelectedSavedPoint] = useState<SavedPoint | null>(null);
  const [selectedDistance, setSelectedDistance] = useState<SavedDistance | null>(null);
  const [selectedArea, setSelectedArea] = useState<SavedArea | null>(null);

  // --- GIS TACTICAL MEASURING AND SAVED POINTS STATES ---
  const [measuringMode, setMeasuringMode] = useState<'none' | 'add_point' | 'measure_distance' | 'measure_area'>('none');
  const [measurePoints, setMeasurePoints] = useState<Array<{ lat: number; lng: number }>>([]);
  const [areaPoints, setAreaPoints] = useState<Array<{ lat: number; lng: number }>>([]);
  // Ajuste de medição já salva: salvar atualiza o registro existente.
  const [editingSavedDistanceId, setEditingSavedDistanceId] = useState<string | null>(null);
  const [editingSavedAreaId, setEditingSavedAreaId] = useState<string | null>(null);
  // Marcador sendo arrastado (segurar e arrastar) na medição
  const [draggingMeasure, setDraggingMeasure] = useState<{ mode: 'measure_distance' | 'measure_area'; index: number } | null>(null);
  
  // Saved Points List (with automatic GPS glitch / anomaly sanitization)
  const [savedPoints, setSavedPoints] = useState<SavedPoint[]>(() => {
    const got = localStorage.getItem('president_saved_points');
    if (got) {
      try {
        const parsed: SavedPoint[] = JSON.parse(got);
        return parsed.map(pt => {
          if (pt.isTrack && pt.points && pt.points.length > 1) {
            const { cleanedPoints, distanceMeters, anomaliesRemoved } = sanitizeTrackPoints(pt.points);
            if (anomaliesRemoved > 0) {
              return {
                ...pt,
                points: cleanedPoints,
                distance: distanceMeters
              };
            }
          }
          return pt;
        });
      } catch (e) { return []; }
    }
    return [];
  });

  // Save to LocalStorage whenever savedPoints change
  const initialSavedPointsRef = useRef(savedPoints);
  useEffect(() => {
    // Não gravar na abertura: valor ilegível salvo não é apagado só por
    // abrir o módulo; grava quando o usuário realmente altera a lista.
    if (savedPoints === initialSavedPointsRef.current) return;
    safeLocalStorageSet('president_saved_points', JSON.stringify(savedPoints));
  }, [savedPoints]);

  // Saved Distances List
  const [savedDistances, setSavedDistances] = useState<SavedDistance[]>(() => {
    const got = localStorage.getItem('president_saved_distances');
    if (got) {
      try { return JSON.parse(got); } catch (e) { return []; }
    }
    return [];
  });

  // Save to LocalStorage whenever savedDistances change
  const initialSavedDistancesRef = useRef(savedDistances);
  useEffect(() => {
    // Não gravar na abertura: valor ilegível salvo não é apagado só por
    // abrir o módulo; grava quando o usuário realmente altera a lista.
    if (savedDistances === initialSavedDistancesRef.current) return;
    safeLocalStorageSet('president_saved_distances', JSON.stringify(savedDistances));
  }, [savedDistances]);

  // Saved Areas List
  const [savedAreas, setSavedAreas] = useState<SavedArea[]>(() => {
    const got = localStorage.getItem('president_saved_areas');
    if (got) {
      try { return JSON.parse(got); } catch (e) { return []; }
    }
    return [];
  });

  // Save to LocalStorage whenever savedAreas change
  const initialSavedAreasRef = useRef(savedAreas);
  useEffect(() => {
    // Não gravar na abertura: valor ilegível salvo não é apagado só por
    // abrir o módulo; grava quando o usuário realmente altera a lista.
    if (savedAreas === initialSavedAreasRef.current) return;
    safeLocalStorageSet('president_saved_areas', JSON.stringify(savedAreas));
  }, [savedAreas]);

  // Collapsible dropdown toggle states for Distance, Area, and Track in the Tab view
  const [isDistanceDropdownOpen, setIsDistanceDropdownOpen] = useState(false);
  const [isAreaDropdownOpen, setIsAreaDropdownOpen] = useState(false);
  const [isTrackDropdownOpen, setIsTrackDropdownOpen] = useState(false);

  const [expandedDistanceMenuId, setExpandedDistanceMenuId] = useState<string | null>(null);
  const [expandedAreaMenuId, setExpandedAreaMenuId] = useState<string | null>(null);
  const [expandedTrackMenuId, setExpandedTrackMenuId] = useState<string | null>(null);

  const [editingDistanceId, setEditingDistanceId] = useState<string | null>(null);
  const [editingAreaId, setEditingAreaId] = useState<string | null>(null);
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [editItemName, setEditItemName] = useState('');

  // Point Addition fields
  const [pointName, setPointName] = useState('');
  const [pointFormat, setPointFormat] = useState<'DMS' | 'DEC'>('DMS');
  const [decLat, setDecLat] = useState('-9.043120');
  const [decLng, setDecLng] = useState('-68.655810');
  
  // Latitude DMS Pieces
  const [latD, setLatD] = useState('9');
  const [latM, setLatM] = useState('3');
  const [latS, setLatS] = useState('0.15');
  const [latH, setLatH] = useState('S');

  // Longitude DMS Pieces
  const [lngD, setLngD] = useState('68');
  const [lngM, setLngM] = useState('40');
  const [lngS, setLngS] = useState('3.06');
  const [lngH, setLngH] = useState('W');

  // Point expansion and editing states
  const [editingPointId, setEditingPointId] = useState<string | null>(null);
  // Lista única da aba Pontos Salvos (pontos/distâncias/áreas/trilhas)
  const [savedItemsFilter, setSavedItemsFilter] = useState<SavedItemFilter>('todos');
  const [expandedSavedItemId, setExpandedSavedItemId] = useState<string | null>(null);
  const [confirmingDeleteSavedItemId, setConfirmingDeleteSavedItemId] = useState<string | null>(null);

  // Collapsible Submenu Dropdowns states
  const [isGeoMapsOpen, setIsGeoMapsOpen] = useState(false);
  const [isVectorLayersOpen, setIsVectorLayersOpen] = useState(false);

  // Map state
  const [center, setCenter] = useState(() => {
    const saved = localStorage.getItem('president_map_center');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (typeof parsed.lat === 'number' && typeof parsed.lng === 'number') {
          return parsed;
        }
      } catch (e) {}
    }
    return { lat: BASE_LAT, lng: BASE_LNG };
  });
  const [zoom, setZoom] = useState(() => {
    const saved = localStorage.getItem('president_map_zoom');
    if (saved) {
      const z = parseInt(saved, 10);
      if (!isNaN(z)) return z;
    }
    return 13;
  });
  const [rotation, setRotation] = useState(0); // in radians

  // Lists of maps and layers
  const [importedMaps, setImportedMaps] = useState<ImportedMap[]>([]);
  const [activeMapIds, setActiveMapIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('president_active_map_ids');
      return saved ? JSON.parse(saved) : [];
    } catch (e) {
      return [];
    }
  });
  const [kmlLayers, setKmlLayers] = useState<KmlData[]>([]);
  const [openLayerOptions, setOpenLayerOptions] = useState<Record<string, boolean>>({});

  const toggleLayerOptions = (layerId: string) => {
    setOpenLayerOptions(prev => ({
      ...prev,
      [layerId]: !prev[layerId]
    }));
  };

  // Mapa-base fixo: abre direto no Google Satélite, sem seletor.
  // (Tiles antigos de outros provedores no cache ainda são lidos como
  // reserva offline — ver fallback de tiles no desenho do canvas.)
  const baseMap: BaseMapType = 'satellite';

  // Helper: Resolve owner name from feature itself, custom owners storage, or cross-referencing other active layers
  const resolveFeatureOwner = (feat: NonNullable<typeof selectedFeature> | null): string | undefined => {
    if (!feat) return undefined;
    if (feat.proprietario && !feat.proprietario.includes('não disponível')) {
      return feat.proprietario;
    }
    const carKey = feat.numCar || feat.name;
    if (!carKey) return undefined;

    const customOwners = getCustomOwners();
    if (customOwners[carKey]) return customOwners[carKey];

    const cleanKey = carKey.replace(/[^A-Za-z0-9]/g, '');
    for (const [k, v] of Object.entries(customOwners)) {
      if (k.replace(/[^A-Za-z0-9]/g, '') === cleanKey) return v;
    }

    // Cross-reference any other loaded layer that might have this CAR code with owner
    for (const layer of kmlLayers) {
      if (layer.compact) {
        const runtime = compactRuntimesRef.current.get(layer.id);
        if (runtime) {
          const idx = runtime.findByCod(carKey);
          if (idx >= 0) {
            const owner = runtime.data.attrs.proprietario[idx];
            if (owner) return owner;
          }
        }
        continue;
      }
      for (const f of layer.features) {
        const otherCar = f.numCar || f.name;
        if (otherCar && (otherCar === carKey || otherCar.replace(/[^A-Za-z0-9]/g, '') === cleanKey)) {
          if (f.proprietario && !f.proprietario.includes('não disponível')) {
            return f.proprietario;
          }
        }
      }
    }
    return undefined;
  };

  // GPS real-world parameters
  const [gpsCoords, setGpsCoords] = useState<{ lat: number, lng: number, accuracy: number } | null>(null);
  // Localização sempre real (GPS do telefone): sem fonte simulada.

  // GPS Track Recording States (loaded from localStorage to survive background suspension)
  const [isRecordingGpsTrack, setIsRecordingGpsTrack] = useState<boolean>(() => {
    return localStorage.getItem('president_recording_active') === 'true';
  });
  const [recordedTrackPoints, setRecordedTrackPoints] = useState<Array<{ lat: number; lng: number }>>(() => {
    try {
      const saved = localStorage.getItem('president_recorded_points');
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed)
        ? parsed.filter(pt => pt && Number.isFinite(pt.lat) && Number.isFinite(pt.lng))
        : [];
    } catch {
      return [];
    }
  });
  const [recordedTrackDistance, setRecordedTrackDistance] = useState<number>(() => {
    const saved = localStorage.getItem('president_recorded_distance');
    return saved ? parseFloat(saved) : 0;
  });
  const [recordedTrackElapsedTime, setRecordedTrackElapsedTime] = useState<number>(() => {
    const saved = localStorage.getItem('president_recorded_elapsed_time');
    return saved ? parseInt(saved) : 0;
  });
  const [recordedTrackStartTime, setRecordedTrackStartTime] = useState<number | null>(() => {
    const saved = localStorage.getItem('president_recorded_start_time');
    return saved ? parseInt(saved) : null;
  });
  const [trackName, setTrackName] = useState<string>(() => {
    return localStorage.getItem('president_recorded_track_name') || '';
  });
  // Pausa da trilha: pausado não grava pontos nem conta tempo.
  const [isTrackPaused, setIsTrackPaused] = useState<boolean>(() => {
    return localStorage.getItem('president_recording_paused') === 'true';
  });
  const [trackPausedTotalMs, setTrackPausedTotalMs] = useState<number>(() => {
    const saved = localStorage.getItem('president_recording_paused_total');
    return saved ? parseInt(saved) : 0;
  });
  const [trackPausedAt, setTrackPausedAt] = useState<number | null>(() => {
    const saved = localStorage.getItem('president_recording_paused_at');
    return saved ? parseInt(saved) : null;
  });
  const trackState: TrackRecordingState = !isRecordingGpsTrack
    ? 'idle'
    : isTrackPaused ? 'paused' : 'recording';

  // Synchronize active GPS recording states to localStorage for complete offline / background survival
  useEffect(() => {
    safeLocalStorageSet('president_recording_active', isRecordingGpsTrack ? 'true' : 'false');
    if (!isRecordingGpsTrack) {
      localStorage.removeItem('president_recording_paused');
      localStorage.removeItem('president_recording_paused_total');
      localStorage.removeItem('president_recording_paused_at');
      localStorage.removeItem('president_recorded_points');
      localStorage.removeItem('president_recorded_distance');
      localStorage.removeItem('president_recorded_elapsed_time');
      localStorage.removeItem('president_recorded_start_time');
      localStorage.removeItem('president_recorded_track_name');
    }
  }, [isRecordingGpsTrack]);

  useEffect(() => {
    if (isRecordingGpsTrack) {
      safeLocalStorageSet('president_recorded_points', JSON.stringify(recordedTrackPoints));
    }
  }, [recordedTrackPoints, isRecordingGpsTrack]);

  useEffect(() => {
    if (isRecordingGpsTrack) {
      safeLocalStorageSet('president_recorded_distance', recordedTrackDistance.toString());
    }
  }, [recordedTrackDistance, isRecordingGpsTrack]);

  useEffect(() => {
    if (isRecordingGpsTrack) {
      safeLocalStorageSet('president_recorded_elapsed_time', recordedTrackElapsedTime.toString());
    }
  }, [recordedTrackElapsedTime, isRecordingGpsTrack]);

  useEffect(() => {
    if (isRecordingGpsTrack && recordedTrackStartTime !== null) {
      safeLocalStorageSet('president_recorded_start_time', recordedTrackStartTime.toString());
    }
  }, [recordedTrackStartTime, isRecordingGpsTrack]);

  useEffect(() => {
    if (isRecordingGpsTrack) {
      safeLocalStorageSet('president_recorded_track_name', trackName);
    }
  }, [trackName, isRecordingGpsTrack]);

  useEffect(() => {
    if (isRecordingGpsTrack) {
      safeLocalStorageSet('president_recording_paused', isTrackPaused ? 'true' : 'false');
      safeLocalStorageSet('president_recording_paused_total', trackPausedTotalMs.toString());
      if (trackPausedAt !== null) {
        safeLocalStorageSet('president_recording_paused_at', trackPausedAt.toString());
      } else {
        localStorage.removeItem('president_recording_paused_at');
      }
    }
  }, [isRecordingGpsTrack, isTrackPaused, trackPausedTotalMs, trackPausedAt]);

  // Local state for GPS track name input field
  const [inputTrackName, setInputTrackName] = useState('');

  // Refs for tracking interactive elements
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Pinça no mapa é do mapa: gesturestart/gesturechange do Safari dariam
  // zoom na página inteira. Prevenidos só no contêiner do mapa (o resto do
  // aplicativo mantém o zoom de acessibilidade).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const prevent = (e: Event) => e.preventDefault();
    el.addEventListener('gesturestart', prevent);
    el.addEventListener('gesturechange', prevent);
    return () => {
      el.removeEventListener('gesturestart', prevent);
      el.removeEventListener('gesturechange', prevent);
    };
  }, []);

  const [dimensions, setDimensions] = useState({ width: 800, height: 600 });
  const isDragging = useRef(false);
  const dragStart = useRef({ x: 0, y: 0 });
  const initialCenterPixel = useRef({ x: 0, y: 0 });
  const mouseDownTime = useRef(0);
  const touchStartTime = useRef(0);
  const lastTouchTime = useRef<number>(0);

  // Segurar e arrastar marcador da medição (distância/área)
  const measureDragRef = useRef<{
    mode: 'measure_distance' | 'measure_area';
    index: number;
    startX: number;
    startY: number;
    active: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);

  // Touch gesture support for rotation and zoom pinch
  const touchState = useRef<{
    initialDist: number;
    initialZoom: number;
    initialAngle: number;
    initialRotation: number;
    initialCenterPixel: { x: number, y: number };
  } | null>(null);

  // Image caches to hold renders of offline files and tile servers
  const tileCache = useRef<Map<string, HTMLImageElement>>(new Map());
  const failedTileUrls = useRef<Set<string>>(new Set());
  const tileRetryCount = useRef<Map<string, number>>(new Map());
  const mapImageCache = useRef<Map<string, HTMLImageElement>>(new Map());

  // Trigger manual canvas paint
  const [paintCount, setPaintCount] = useState(0);
  const triggerRedraw = () => setPaintCount(prev => prev + 1);

  // Automatically retry failed tiles when connectivity returns
  useEffect(() => {
    const handleOnline = () => {
      failedTileUrls.current.forEach(url => {
        const img = tileCache.current.get(url);
        if (img && img.src && img.src.startsWith('blob:')) {
          URL.revokeObjectURL(img.src);
        }
        tileCache.current.delete(url);
      });
      failedTileUrls.current.clear();
      triggerRedraw();
    };

    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  // Despejo LRU do cache automático em segundo plano ao abrir os Mapas
  // (sem expiração por idade) e liberação de memória ao sair
  useEffect(() => {
    dbTrimTileCache().catch(err => console.warn("Failed to clean up old tiles:", err));

    return () => {
      // Cleanup all Blob URLs cached when exiting the Maps module to immediately free memory!
      tileCache.current.forEach(img => {
        if (img.src && img.src.startsWith('blob:')) {
          URL.revokeObjectURL(img.src);
        }
      });
      tileCache.current.clear();
      failedTileUrls.current.clear();

      mapImageCache.current.forEach(img => {
        if (img.src && img.src.startsWith('blob:')) {
          URL.revokeObjectURL(img.src);
        }
      });
      mapImageCache.current.clear();
      console.log("[System] Memória de texturas liberada com sucesso.");
    };
  }, []);

  // Sync states with LocalStorage
  useEffect(() => {
    safeLocalStorageSet('president_map_center', JSON.stringify(center));
  }, [center]);

  useEffect(() => {
    safeLocalStorageSet('president_map_zoom', zoom.toString());
  }, [zoom]);

  useEffect(() => {
    safeLocalStorageSet('president_active_map_ids', JSON.stringify(activeMapIds));
  }, [activeMapIds]);

  // Reorder map layers for overlay sequence (higher index = rendered on top)
  const moveMapLayer = (index: number, direction: 'up' | 'down' | 'top' | 'bottom') => {
    if (index < 0 || index >= importedMaps.length) return;
    let targetIndex = index;
    if (direction === 'up') targetIndex = index + 1;
    else if (direction === 'down') targetIndex = index - 1;
    else if (direction === 'top') targetIndex = importedMaps.length - 1;
    else if (direction === 'bottom') targetIndex = 0;

    if (targetIndex < 0 || targetIndex >= importedMaps.length || targetIndex === index) return;

    const newMaps = [...importedMaps];
    const [moved] = newMaps.splice(index, 1);
    newMaps.splice(targetIndex, 0, moved);

    setImportedMaps(newMaps);
    safeLocalStorageSet('president_map_order', JSON.stringify(newMaps.map(m => m.id)));
    triggerRedraw();
    showTemporaryStatus(
      direction === 'up' || direction === 'top'
        ? `Mapa "${moved.name}" sobreposto (Camada ${targetIndex + 1}/${newMaps.length})`
        : `Mapa "${moved.name}" posicionado abaixo (Camada ${targetIndex + 1}/${newMaps.length})`
    );
  };

  const updateMapOpacity = (id: string, opacity: number) => {
    setImportedMaps(prev => {
      const updated = prev.map(m => m.id === id ? { ...m, opacity } : m);
      const targetMap = updated.find(m => m.id === id);
      if (targetMap) {
        dbSaveMap(targetMap).catch(() => {
          showTemporaryStatus('Não foi possível salvar a opacidade do mapa neste aparelho.');
        });
      }
      return updated;
    });
    triggerRedraw();
  };

  // Initialize and load saved maps and layers
  useEffect(() => {
    dbGetMaps().catch((err) => {
      console.warn('Falha ao carregar mapas importados:', err);
      setStatusMessage('Não foi possível carregar os mapas importados salvos neste aparelho. Nada foi apagado; feche e reabra o módulo para tentar de novo.');
      setTimeout(() => setStatusMessage(null), 6000);
      return [] as ImportedMap[];
    }).then(maps => {
      // Sort maps according to saved layer order if present
      const savedOrderStr = localStorage.getItem('president_map_order');
      if (savedOrderStr) {
        try {
          const savedOrder: string[] = JSON.parse(savedOrderStr);
          maps.sort((a, b) => {
            const idxA = savedOrder.indexOf(a.id);
            const idxB = savedOrder.indexOf(b.id);
            if (idxA === -1) return 1;
            if (idxB === -1) return -1;
            return idxA - idxB;
          });
        } catch (e) {}
      }
      setImportedMaps(maps);
      if (maps.length > 0) {
        const savedActiveIdsStr = localStorage.getItem('president_active_map_ids');
        if (savedActiveIdsStr) {
          try {
            const savedActiveIds = JSON.parse(savedActiveIdsStr) as string[];
            // Filter to only include valid, existing map IDs
            const validActiveIds = savedActiveIds.filter(id => maps.some(m => m.id === id));
            setActiveMapIds(validActiveIds);
          } catch (e) {
            setActiveMapIds([maps[0].id]);
          }
        } else {
          setActiveMapIds([maps[0].id]);
        }
        const hasSavedLocation = localStorage.getItem('president_map_center');
        if (!hasSavedLocation) {
          setCenter({ lat: maps[0].topLeft.lat + (maps[0].bottomRight.lat - maps[0].topLeft.lat) / 2, lng: maps[0].topLeft.lng + (maps[0].bottomRight.lng - maps[0].topLeft.lng) / 2 });
        }
      }
    });

    dbGetKmls().catch((err) => {
      console.warn('Falha ao carregar camadas vetoriais:', err);
      setStatusMessage('Não foi possível carregar as camadas vetoriais salvas neste aparelho. Nada foi apagado; feche e reabra o módulo para tentar de novo.');
      setTimeout(() => setStatusMessage(null), 6000);
      return [] as KmlData[];
    }).then(async kmls => {
      // Ordem de sobreposição salva (Subir/Descer das Camadas Vetoriais)
      try {
        const savedOrder = JSON.parse(localStorage.getItem('president_vector_order') || '[]') as string[];
        if (savedOrder.length > 0) {
          kmls.sort((a, b) => {
            const idxA = savedOrder.indexOf(a.id);
            const idxB = savedOrder.indexOf(b.id);
            if (idxA === -1) return 1;
            if (idxB === -1) return -1;
            return idxA - idxB;
          });
        }
      } catch (e) {}
      setKmlLayers(kmls);
      // Carrega geometria/atributos das camadas compactas (offline)
      let loadedCompact = false;
      for (const layer of kmls) {
        if (layer.compact && !compactRuntimesRef.current.has(layer.id)) {
          try {
            const data = await dbGetCompactLayer(layer.id);
            if (data) {
              compactRuntimesRef.current.set(layer.id, new CompactLayerRuntime(data));
              loadedCompact = true;
            }
          } catch (e) {
            console.warn('Falha ao carregar camada compacta:', layer.name, e);
          }
        }
      }
      if (loadedCompact) setCompactLayersVersion(v => v + 1);
    });

    dbGetCarAttrTables().then(tables => setCarAttrTables(tables)).catch(() => {});

    // Handle Resize
    if (containerRef.current) {
      const resizeObserver = new ResizeObserver(entries => {
        for (let entry of entries) {
          setDimensions({
            width: entry.contentRect.width,
            height: entry.contentRect.height
          });
        }
      });
      resizeObserver.observe(containerRef.current);
      return () => resizeObserver.disconnect();
    }
  }, []);

  // Reference to last accepted GPS point for speed/jump calculations
  const lastAcceptedGpsRef = useRef<{ lat: number; lng: number; time: number; accuracy: number } | null>(null);
  // Retomada após pausa/bloqueio de tela (web): o próximo ponto entra
  // sem o filtro anti-salto e sem somar a distância do trecho sem
  // gravação — senão, ao voltar longe do último ponto, todos os pontos
  // seguintes seriam rejeitados como "salto" e a trilha pararia em
  // silêncio.
  const trackResumeGapRef = useRef(false);
  const gpsDeniedWarnedRef = useRef(false);

  // Centralized GPS processor that filters out low-accuracy cell tower spikes & teleportation glitches
  const processGpsPosition = (pos: GeolocationPosition) => {
    const { latitude: lat, longitude: lng, accuracy } = pos.coords;

    // 1. Basic coordinate sanity check
    if (isNaN(lat) || isNaN(lng) || (lat === 0 && lng === 0) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return;
    }

    // 2. Always update current GPS state for real-time map indicator & UI stats
    setGpsCoords({ lat, lng, accuracy });

    // 3. If track recording is active and not in simulated mode, apply strict GIS filtering
    if (shouldRecordPoint(trackState) && !isNativeApp()) {
      // Quality Gate 1: Accuracy filter (satellite GPS is <= 45m; cellular antennas/WiFi guesses are > 50m up to 100km)
      if (accuracy > 45) {
        console.warn(`[GPS Filter] Ponto descartado: baixa precisão (±${accuracy.toFixed(1)}m > 45m)`);
        return;
      }

      const newPoint = { lat, lng, time: Date.now(), accuracy };
      const acceptAfterGap = trackResumeGapRef.current;
      trackResumeGapRef.current = false;

      setRecordedTrackPoints(prev => {
        if (prev.length === 0) {
          lastAcceptedGpsRef.current = newPoint;
          return [newPoint];
        }

        const lastPt = prev[prev.length - 1];
        const distKm = calculateHaversineDistance(lastPt, newPoint);
        const distM = distKm * 1000;

        if (acceptAfterGap) {
          // Primeiro ponto depois da pausa/bloqueio: entra na trilha,
          // mas a distância do trecho sem gravação não é inventada.
          lastAcceptedGpsRef.current = newPoint;
          return distM < 1.0 ? prev : [...prev, newPoint];
        }

        // Quality Gate 2: Ignore minimal jitter while standing still (< 1.0m)
        if (distM < 1.0) {
          return prev;
        }

        // Quality Gate 3: Anti-Teleportation & Outlier Rejection
        const lastTime = (lastPt as any).time || (newPoint.time - 2000);
        const timeDeltaSec = Math.max((newPoint.time - lastTime) / 1000, 1);
        const speedKmh = (distM / timeDeltaSec) * 3.6;

        // In field conditions (Acre forests/trails), an officer or vehicle does not exceed 140 km/h,
        // and cannot jump > 2.0 km in a single reading (like the 195 km jump to Feijó cell tower).
        if (distM > 2000 || (distM > 250 && speedKmh > 140)) {
          console.warn(`[GPS Filter] Salto anômalo rejeitado: ${distM.toFixed(1)}m em ${timeDeltaSec.toFixed(1)}s (${speedKmh.toFixed(1)} km/h)`);
          return prev;
        }

        // Valid point! Accumulate real ground distance and append point
        setRecordedTrackDistance(d => d + distM);
        lastAcceptedGpsRef.current = newPoint;
        return [...prev, newPoint];
      });
    }
  };

  // Track real GPS position continuously
  useEffect(() => {
    if (!navigator.geolocation) return;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        gpsDeniedWarnedRef.current = false;
        processGpsPosition(pos);
      },
      (err) => {
        console.warn("GPS Indisponível ou Permissão Negada", err);
        // Permissão negada não fica silenciosa: avisa uma vez com o
        // caminho para liberar (o restante do mapa continua utilizável).
        if (err?.code === 1 && !gpsDeniedWarnedRef.current) {
          gpsDeniedWarnedRef.current = true;
          setStatusMessage(geolocationErrorMessage(err));
          setTimeout(() => setStatusMessage(null), 6000);
        }
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 5000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [isRecordingGpsTrack, isTrackPaused]);

  // Redraw whenever parameters adapt (wrapped in requestAnimationFrame to prevent state lockups and drop frames on high interactions like pan/pinch)
  useEffect(() => {
    let frameId = requestAnimationFrame(() => {
      triggerRedraw();
    });
    return () => cancelAnimationFrame(frameId);
  }, [center, zoom, rotation, activeMapIds, baseMap, kmlLayers, compactLayersVersion, selectedFeature, overlappingFeatures, overlappingIndex, gpsCoords, dimensions, importedMaps, isRecordingGpsTrack, recordedTrackPoints]);

  // Handle drawing operation over HTML5 Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Clear background
    ctx.fillStyle = '#dfe8ec'; // fundo neutro cinza-azulado (área sem tile em cache)
    ctx.fillRect(0, 0, dimensions.width, dimensions.height);

    const centerPixel = latLngToWorldPixel(center.lat, center.lng, zoom);

    // Save state for rotated/translated mapping
    ctx.save();
    ctx.translate(dimensions.width / 2, dimensions.height / 2);
    ctx.rotate(-rotation);

    // Subtle base grid underneath tiles so uncached offline margins stay legible
    ctx.strokeStyle = '#c9d8df';
    ctx.lineWidth = 1;
    const bgStep = 64;
    const bgRangeX = Math.ceil(dimensions.width / bgStep) + 4;
    const bgRangeY = Math.ceil(dimensions.height / bgStep) + 4;
    for (let x = -bgRangeX; x <= bgRangeX; x++) {
      ctx.beginPath();
      ctx.moveTo(x * bgStep, -dimensions.height);
      ctx.lineTo(x * bgStep, dimensions.height);
      ctx.stroke();
    }
    for (let y = -bgRangeY; y <= bgRangeY; y++) {
      ctx.beginPath();
      ctx.moveTo(-dimensions.width, y * bgStep);
      ctx.lineTo(dimensions.width, y * bgStep);
      ctx.stroke();
    }

    const resolveTileUrlForType = tileUrlForType;

    // Cache automático da área visualizada (como AlpineQuest): todo tile
    // exibido é gravado no IndexedDB (tiles_cache) e relido sem internet
    // ao voltar à mesma área/zoom. Tiles antigos guardados no Cache
    // Storage (tiles de versões anteriores) são lidos e
    // migrados para o IndexedDB, sem apagar nada. Sem botão e sem aviso.
    const requestTileImage = (tileUrl: string, offlineCacheOnly = false) => {
      if (!tileUrl || tileCache.current.has(tileUrl)) return;

      const loadingImg = new Image();
      if (tileCache.current.size >= 300) {
        const oldestKey = tileCache.current.keys().next().value;
        if (oldestKey) {
          const imgToEvict = tileCache.current.get(oldestKey);
          if (imgToEvict && imgToEvict.src && imgToEvict.src.startsWith('blob:')) {
            URL.revokeObjectURL(imgToEvict.src);
          }
          tileCache.current.delete(oldestKey);
        }
      }
      tileCache.current.set(tileUrl, loadingImg);

      const scheduleRetry = () => {
        // Tile que falhou (rede instável) é tentado de novo algumas
        // vezes, em vez de deixar faixa vazia permanente no mapa.
        const attempts = (tileRetryCount.current.get(tileUrl) || 0) + 1;
        tileRetryCount.current.set(tileUrl, attempts);
        if (attempts <= 3 && navigator.onLine) {
          setTimeout(() => {
            const img = tileCache.current.get(tileUrl);
            if (img && !(img.complete && img.naturalWidth > 0)) {
              tileCache.current.delete(tileUrl);
              failedTileUrls.current.delete(tileUrl);
              triggerRedraw();
            }
          }, 1200 * attempts);
        }
      };
      const showImage = (src: string) => {
        loadingImg.onload = () => {
          failedTileUrls.current.delete(tileUrl);
          tileRetryCount.current.delete(tileUrl);
          triggerRedraw();
        };
        loadingImg.onerror = () => {
          failedTileUrls.current.add(tileUrl);
          scheduleRetry();
          triggerRedraw();
        };
        loadingImg.src = src;
      };
      const markFailed = () => {
        // Sem tile em cache e sem rede: fundo neutro, sem quebrar e sem
        // indicador de conexão. O desenho tenta tile pai/filho/reserva.
        failedTileUrls.current.add(tileUrl);
        scheduleRetry();
        triggerRedraw();
      };

      (async () => {
        try {
          const cached = await dbGetTile(tileUrl);
          if (cached) {
            showImage(cached instanceof Blob ? URL.createObjectURL(cached) : cached);
            return;
          }
        } catch (e) { /* segue para legado/rede */ }

        // Legado: Cache Storage (service worker / tiles guardados por versões anteriores)
        if (typeof caches !== 'undefined') {
          try {
            const hit = await caches.match(tileUrl);
            if (hit) {
              const blob = await hit.blob();
              if (blob.size > 0) {
                dbSaveTile(tileUrl, blob).catch(() => {});
                showImage(URL.createObjectURL(blob));
                return;
              }
              // Resposta opaca sem corpo legível: o service worker serve
              // o tile direto do Cache Storage pelo <img>.
              showImage(tileUrl);
              return;
            }
          } catch (e) { /* segue para rede */ }
        }

        if (offlineCacheOnly || !navigator.onLine) {
          markFailed();
          return;
        }

        // Online e tile exibido: busca uma vez e grava automaticamente.
        // O servidor de tiles do Google responde com CORS liberado
        // (Access-Control-Allow-Origin: *), então o corpo é legível e o
        // tile vai para o IndexedDB; sem CORS, cai para no-cors +
        // Cache Storage no catch abaixo.
        try {
          const response = await fetch(tileUrl);
          if (!response.ok && response.type !== 'opaque') {
            throw new Error('HTTP ' + response.status);
          }
          const blob = await response.blob();
          if (blob.size > 0) {
            // IndexedDB é o cache offline (igual ao APK). Não duplicar
            // manualmente no Cache Storage: no iPhone isso dobra o
            // consumo de armazenamento da área visualizada.
            dbSaveTile(tileUrl, blob).catch(err => console.warn("Failed to save tile:", err));
            showImage(URL.createObjectURL(blob));
          } else {
            showImage(tileUrl);
          }
        } catch (e) {
          // Sem CORS/rede instável: tenta no-cors gravando no Cache
          // Storage que o service worker lê; por fim <img> direto.
          try {
            const opaque = await fetch(tileUrl, { mode: 'no-cors' });
            if (typeof caches !== 'undefined' && (opaque.ok || opaque.type === 'opaque')) {
              const cache = await caches.open('google-tiles-cache');
              await cache.put(tileUrl, opaque);
            }
          } catch (e2) { /* segue para o <img> */ }
          loadingImg.crossOrigin = "anonymous";
          showImage(tileUrl);
        }
      })();
    };

    // 1. CHOOSE BASE MAP TILES
    {
      const tileZoom = Math.floor(zoom);
      const centerPixelAtTileZoom = latLngToWorldPixel(center.lat, center.lng, tileZoom);
      const centerTileX = Math.floor(centerPixelAtTileZoom.x / TILE_SIZE);
      const centerTileY = Math.floor(centerPixelAtTileZoom.y / TILE_SIZE);
      // Grade dimensionada pela tela + vizinhos imediatos (pré-busca
      // discreta da borda, sem download em massa). Com o mapa rotacionado,
      // amplia para cobrir os cantos.
      const tileScale = Math.pow(2, zoom - tileZoom);
      const gridExtentX = rotation !== 0 ? 3 : Math.min(3, Math.ceil(dimensions.width / (TILE_SIZE * tileScale) / 2) + 1);
      const gridExtentY = rotation !== 0 ? 3 : Math.min(3, Math.ceil(dimensions.height / (TILE_SIZE * tileScale) / 2) + 1);

      const numTiles = Math.pow(2, tileZoom);

      // Silently pre-warm immediate parent overview tile when online so zooming in offline still displays imagery
      if (navigator.onLine && tileZoom > 5) {
        const parentCenterUrl = resolveTileUrlForType(
          baseMap,
          tileZoom - 1,
          Math.floor(centerTileX / 2),
          Math.floor(centerTileY / 2)
        );
        if (parentCenterUrl && !tileCache.current.has(parentCenterUrl)) {
          requestTileImage(parentCenterUrl, false);
        }
      }

      for (let dx = -gridExtentX; dx <= gridExtentX; dx++) {
        for (let dy = -gridExtentY; dy <= gridExtentY; dy++) {
          const tx = centerTileX + dx;
          const ty = centerTileY + dy;

          // Wrap mercator bounds at tileZoom
          if (tx < 0 || tx >= numTiles || ty < 0 || ty >= numTiles) continue;

          const tileX = tx * TILE_SIZE;
          const tileY = ty * TILE_SIZE;

          const dxFromCenter = tileX - centerPixelAtTileZoom.x;
          const dyFromCenter = tileY - centerPixelAtTileZoom.y;

          const scale = Math.pow(2, zoom - tileZoom);
          const screenX = dxFromCenter * scale;
          const screenY = dyFromCenter * scale;
          const drawSize = TILE_SIZE * scale;

          const tileUrl = resolveTileUrlForType(baseMap, tileZoom, tx, ty);

          if (tileUrl) {
            const cachedImg = tileCache.current.get(tileUrl);
            if (cachedImg && cachedImg.complete && cachedImg.naturalWidth !== 0) {
              ctx.drawImage(cachedImg, screenX, screenY, drawSize, drawSize);
            } else {
              if (!cachedImg) {
                requestTileImage(tileUrl, !navigator.onLine);
              }

              // Fallback 1: Ancestor / Parent tile cropping (up to 4 zoom levels out)
              let fallbackDrawn = false;
              const minAncestorZoom = Math.max(4, tileZoom - 4);
              for (let pz = tileZoom - 1; pz >= minAncestorZoom; pz--) {
                const factor = Math.pow(2, tileZoom - pz);
                const px = Math.floor(tx / factor);
                const py = Math.floor(ty / factor);
                const parentUrl = resolveTileUrlForType(baseMap, pz, px, py);
                const parentImg = tileCache.current.get(parentUrl);

                if (parentImg && parentImg.complete && parentImg.naturalWidth > 0) {
                  const subW = parentImg.naturalWidth / factor;
                  const subH = parentImg.naturalHeight / factor;
                  const subX = (tx % factor) * subW;
                  const subY = (ty % factor) * subH;
                  ctx.drawImage(parentImg, subX, subY, subW, subH, screenX, screenY, drawSize, drawSize);
                  fallbackDrawn = true;
                  break;
                } else if (!parentImg && (!navigator.onLine || failedTileUrls.current.has(tileUrl))) {
                  // When offline, pull cached ancestor tiles from IndexedDB/CacheStorage
                  requestTileImage(parentUrl, true);
                }
              }

              // Fallback 2: Child tile quadrants (zoom + 1) when user viewed higher detail online and zoomed out offline
              if (!fallbackDrawn && tileZoom < 19) {
                const cz = tileZoom + 1;
                const halfDraw = drawSize / 2;
                for (let cx = 0; cx < 2; cx++) {
                  for (let cy = 0; cy < 2; cy++) {
                    const childUrl = resolveTileUrlForType(baseMap, cz, tx * 2 + cx, ty * 2 + cy);
                    const childImg = tileCache.current.get(childUrl);
                    if (childImg && childImg.complete && childImg.naturalWidth > 0) {
                      ctx.drawImage(childImg, screenX + cx * halfDraw, screenY + cy * halfDraw, halfDraw, halfDraw);
                      fallbackDrawn = true;
                    }
                  }
                }
              }

              // Fallback 3: Cross-basemap offline cache (e.g. viewed Satellite online, switched to Hybrid/OSM offline)
              if (!fallbackDrawn && (!navigator.onLine || failedTileUrls.current.has(tileUrl))) {
                const altTypes: BaseMapType[] = (['satellite', 'hybrid', 'osm'] as BaseMapType[]).filter(t => t !== baseMap);
                for (const altType of altTypes) {
                  const altUrl = resolveTileUrlForType(altType, tileZoom, tx, ty);
                  const altImg = tileCache.current.get(altUrl);
                  if (altImg && altImg.complete && altImg.naturalWidth > 0) {
                    ctx.drawImage(altImg, screenX, screenY, drawSize, drawSize);
                    fallbackDrawn = true;
                    break;
                  } else if (!altImg && !navigator.onLine) {
                    requestTileImage(altUrl, true);
                  }
                }
              }
            }
          }
        }
      }
    }

    // 2. RENDER THE ACTIVE GEOPDF IMAGES (MULTIPLE SUPPORTED)
    importedMaps.forEach(activeMap => {
      if (!activeMapIds.includes(activeMap.id)) return;

      let mapImg = mapImageCache.current.get(activeMap.id);
      if (!mapImg) {
        mapImg = new Image();
        mapImg.src = activeMap.dataUrl;
        mapImg.onload = () => {
          triggerRedraw();
        };
        mapImageCache.current.set(activeMap.id, mapImg);
      }

      if (mapImg && mapImg.complete) {
        const tlPixel = latLngToWorldPixel(activeMap.topLeft.lat, activeMap.topLeft.lng, zoom);
        const brPixel = latLngToWorldPixel(activeMap.bottomRight.lat, activeMap.bottomRight.lng, zoom);

        const targetX = tlPixel.x - centerPixel.x;
        const targetY = tlPixel.y - centerPixel.y;
        const targetW = brPixel.x - tlPixel.x;
        const targetH = brPixel.y - tlPixel.y;

        // Render PDF content onto Web Mercator coordinates with layer opacity
        const prevAlpha = ctx.globalAlpha;
        if (activeMap.opacity !== undefined) {
          ctx.globalAlpha = activeMap.opacity;
        }
        ctx.drawImage(mapImg, targetX, targetY, targetW, targetH);
        ctx.globalAlpha = prevAlpha;

        // Highlight map boundary visually (tactical military cyan/blue style)
        ctx.strokeStyle = '#3b82f6';
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 4]);
        ctx.strokeRect(targetX, targetY, targetW, targetH);
        ctx.setLineDash([]);
      }
    });

    // 3. RENDER VECTOR LAYERS (CAR / GPKG / ZIP / KML)
    // Calculate visible viewport lat/lng bounding box with safety margin for high-speed spatial culling
    const cMargin = 100;
    const vpNW = worldPixelToLatLng(centerPixel.x - dimensions.width / 2 - cMargin, centerPixel.y - dimensions.height / 2 - cMargin, zoom);
    const vpSE = worldPixelToLatLng(centerPixel.x + dimensions.width / 2 + cMargin, centerPixel.y + dimensions.height / 2 + cMargin, zoom);
    const vpMinLng = Math.min(vpNW.lng, vpSE.lng);
    const vpMaxLng = Math.max(vpNW.lng, vpSE.lng);
    const vpMinLat = Math.min(vpNW.lat, vpSE.lat);
    const vpMaxLat = Math.max(vpNW.lat, vpSE.lat);

    kmlLayers.forEach(layer => {
      if (!layer.visible) return;

      const strokeColor = layer.color || '#eab308'; // High-visibility tactical amber default
      let lineWidth = 3; // Default (Grossa)
      if (layer.thickness === 'fina') {
        lineWidth = 1;
      } else if (layer.thickness === 'media') {
        lineWidth = 2;
      }

      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.globalAlpha = layer.opacity ?? 1;

      // Camada compacta grande (shapefile CAR): índice espacial consulta
      // só a área visível (com teto + descarte sub-pixel quando afastado),
      // um único caminho no canvas e decimação de pontos em pixels.
      // Apenas contorno, sem preenchimento (ver diretriz abaixo).
      if (layer.compact) {
        const runtime = compactRuntimesRef.current.get(layer.id);
        if (runtime) {
          const data = runtime.data;
          const visibleIdx = runtime.queryForDraw(vpMinLng, vpMinLat, vpMaxLng, vpMaxLat, zoom);
          ctx.beginPath();
          for (const fi of visibleIdx) {
            const ringStart = data.featureRingStart[fi];
            const ringCount = data.featureRingCount[fi];
            for (let r = 0; r < ringCount; r++) {
              const start = data.ringPointStart[ringStart + r];
              const count = data.ringPointCount[ringStart + r];
              let lastX = Infinity;
              let lastY = Infinity;
              for (let p = 0; p < count; p++) {
                const lng = data.coords[(start + p) * 2] / QUANT;
                const lat = data.coords[(start + p) * 2 + 1] / QUANT;
                const wPx = latLngToWorldPixel(lat, lng, zoom);
                const px = wPx.x - centerPixel.x;
                const py = wPx.y - centerPixel.y;
                if (p === 0) {
                  ctx.moveTo(px, py);
                  lastX = px;
                  lastY = py;
                } else if (Math.abs(px - lastX) + Math.abs(py - lastY) >= 1.2) {
                  ctx.lineTo(px, py);
                  lastX = px;
                  lastY = py;
                }
              }
              ctx.closePath();
            }
          }
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        return;
      }

      layer.features.forEach(feat => {
        if (!feat.coordinates || feat.coordinates.length === 0) return;

        // Viewport culling: skip features located completely outside the screen viewport
        if (feat.bbox) {
          const [fMinLng, fMinLat, fMaxLng, fMaxLat] = feat.bbox;
          if (fMaxLng < vpMinLng || fMinLng > vpMaxLng || fMaxLat < vpMinLat || fMinLat > vpMaxLat) {
            return;
          }
        }

        if (feat.type === 'Point') {
          const pt = feat.coordinates[0];
          const wPx = latLngToWorldPixel(pt.lat, pt.lng, zoom);
          const px = wPx.x - centerPixel.x;
          const py = wPx.y - centerPixel.y;
          ctx.save();
          ctx.beginPath();
          ctx.arc(px, py, 6, 0, Math.PI * 2);
          ctx.fillStyle = strokeColor;
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          // Render Point Label with dark halo for crisp contrast over satellite maps
          const label = feat.name || 'Ponto';
          ctx.font = 'bold 11px sans-serif';
          ctx.lineWidth = 3;
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
          ctx.strokeText(label, px + 9, py + 4);
          ctx.fillStyle = '#ffffff';
          ctx.fillText(label, px + 9, py + 4);
          ctx.restore();
        } else if (feat.type === 'LineString') {
          ctx.beginPath();
          const wPx0 = latLngToWorldPixel(feat.coordinates[0].lat, feat.coordinates[0].lng, zoom);
          ctx.moveTo(wPx0.x - centerPixel.x, wPx0.y - centerPixel.y);
          for (let i = 1; i < feat.coordinates.length; i++) {
            const wPxi = latLngToWorldPixel(feat.coordinates[i].lat, feat.coordinates[i].lng, zoom);
            ctx.lineTo(wPxi.x - centerPixel.x, wPxi.y - centerPixel.y);
          }
          ctx.stroke();
        } else if (feat.type === 'Polygon' || feat.type === 'MultiPolygon') {
          // DIRECTIVE: "Necessito que seja apenas marcado os limites, o centro dos polígonos não deve ser preenchido, pois é necessário ver as características físicas do local"
          // We strictly stroke polygon boundary lines and NEVER call ctx.fill() so underlying physical terrain and satellite imagery remain 100% visible!
          const ringsToDraw = (feat.rings && feat.rings.length > 0) ? feat.rings : [feat.coordinates];

          ctx.beginPath();
          for (const ring of ringsToDraw) {
            if (ring.length < 2) continue;
            const wPx0 = latLngToWorldPixel(ring[0].lat, ring[0].lng, zoom);
            ctx.moveTo(wPx0.x - centerPixel.x, wPx0.y - centerPixel.y);
            for (let i = 1; i < ring.length; i++) {
              const wPxi = latLngToWorldPixel(ring[i].lat, ring[i].lng, zoom);
              ctx.lineTo(wPxi.x - centerPixel.x, wPxi.y - centerPixel.y);
            }
            ctx.closePath();
          }
          ctx.stroke();
          // NO ctx.fill()! Center remains 100% transparent!
          // Polygon labels are removed per user request to keep visual clean and uncluttered without visual pollution.
        }
      });
      ctx.globalAlpha = 1;
    });

    // 3.4. DRAW OUTLINES FOR OTHER OVERLAPPING PROPERTIES IN CLUSTER
    if (overlappingFeatures.length > 1) {
      for (let oi = 0; oi < overlappingFeatures.length; oi++) {
        const otherFeat = overlappingFeatures[oi];
        if (otherFeat === selectedFeature) continue;
        if (!otherFeat.coordinates || otherFeat.coordinates.length < 2) continue;
        const otherRings = (otherFeat.rings && otherFeat.rings.length > 0) ? otherFeat.rings : [otherFeat.coordinates];
        
        ctx.save();
        ctx.beginPath();
        for (const ring of otherRings) {
          if (ring.length < 2) continue;
          const wPx0 = latLngToWorldPixel(ring[0].lat, ring[0].lng, zoom);
          ctx.moveTo(wPx0.x - centerPixel.x, wPx0.y - centerPixel.y);
          for (let i = 1; i < ring.length; i++) {
            const wPxi = latLngToWorldPixel(ring[i].lat, ring[i].lng, zoom);
            ctx.lineTo(wPxi.x - centerPixel.x, wPxi.y - centerPixel.y);
          }
          ctx.closePath();
        }
        ctx.fillStyle = 'rgba(245, 158, 11, 0.12)';
        ctx.fill();
        ctx.setLineDash([8, 5]);
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3.5. DRAW HIGHLIGHT FOR CURRENTLY SELECTED VECTOR / CAR PROPERTY
    if (selectedFeature && selectedFeature.coordinates && selectedFeature.coordinates.length > 0) {
      if (selectedFeature.type === 'Polygon' || selectedFeature.type === 'MultiPolygon') {
        const ringsToDraw = (selectedFeature.rings && selectedFeature.rings.length > 0)
          ? selectedFeature.rings
          : [selectedFeature.coordinates];

        ctx.save();
        ctx.beginPath();
        for (const ring of ringsToDraw) {
          if (ring.length < 2) continue;
          const wPx0 = latLngToWorldPixel(ring[0].lat, ring[0].lng, zoom);
          ctx.moveTo(wPx0.x - centerPixel.x, wPx0.y - centerPixel.y);
          for (let i = 1; i < ring.length; i++) {
            const wPxi = latLngToWorldPixel(ring[i].lat, ring[i].lng, zoom);
            ctx.lineTo(wPxi.x - centerPixel.x, wPxi.y - centerPixel.y);
          }
          ctx.closePath();
        }

        // 1. Semi-transparent tactical highlight fill (so the operator can clearly see the exact area and shape)
        ctx.fillStyle = 'rgba(59, 130, 246, 0.32)'; // Tactical Blue fill at 32%
        ctx.fill();

        // 2. Thick outer glowing border
        ctx.strokeStyle = '#38bdf8'; // Tactical Cyan / Sky Blue
        ctx.lineWidth = 4.5;
        ctx.lineJoin = 'round';
        ctx.stroke();

        // 3. Crisp inner white border
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();

        // 4. Highlight vertices (geodesic corners of the selected property)
        for (const ring of ringsToDraw) {
          for (const pt of ring) {
            const wPx = latLngToWorldPixel(pt.lat, pt.lng, zoom);
            const vx = wPx.x - centerPixel.x;
            const vy = wPx.y - centerPixel.y;
            ctx.beginPath();
            ctx.arc(vx, vy, 4, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.strokeStyle = '#0284c7';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        }

        // 5. Centroid target crosshair
        const centroid = averageLatLng(selectedFeature.coordinates);
        const cwPx = latLngToWorldPixel(centroid.lat, centroid.lng, zoom);
        const cx = cwPx.x - centerPixel.x;
        const cy = cwPx.y - centerPixel.y;
        
        ctx.beginPath();
        ctx.arc(cx, cy, 8, 0, Math.PI * 2);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, 3, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();

        ctx.restore();
      } else if (selectedFeature.type === 'LineString') {
        ctx.save();
        ctx.beginPath();
        const wPx0 = latLngToWorldPixel(selectedFeature.coordinates[0].lat, selectedFeature.coordinates[0].lng, zoom);
        ctx.moveTo(wPx0.x - centerPixel.x, wPx0.y - centerPixel.y);
        for (let i = 1; i < selectedFeature.coordinates.length; i++) {
          const wPxi = latLngToWorldPixel(selectedFeature.coordinates[i].lat, selectedFeature.coordinates[i].lng, zoom);
          ctx.lineTo(wPxi.x - centerPixel.x, wPxi.y - centerPixel.y);
        }
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 5;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      } else if (selectedFeature.type === 'Point') {
        const pt = selectedFeature.coordinates[0];
        const wPx = latLngToWorldPixel(pt.lat, pt.lng, zoom);
        const px = wPx.x - centerPixel.x;
        const py = wPx.y - centerPixel.y;
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, 14, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(59, 130, 246, 0.35)';
        ctx.fill();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 4. DRAW GPS USER POSITION (Active Beacon)
    const positionToShow = gpsCoords;
    if (positionToShow) {
      const gpsPixel = latLngToWorldPixel(positionToShow.lat, positionToShow.lng, zoom);
      const gx = gpsPixel.x - centerPixel.x;
      const gy = gpsPixel.y - centerPixel.y;

      // 1. Draw thin discrete dashed line connecting GPS position to map center (0,0)
      const distKm = calculateHaversineDistance(positionToShow, center);
      const distM = distKm * 1000;
      
      if (distM > 5) { // Only show line if user is at least 5m away from map center
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(0, 0);
        ctx.strokeStyle = 'rgba(59, 130, 246, 0.65)'; // Discrete tactical blue line
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 5]); // Dashed line
        ctx.stroke();
        ctx.restore();

        // Draw modern distance badge close to the central reticle (0, 0)
        const len = Math.sqrt(gx * gx + gy * gy);
        let mx = gx / 2;
        let my = gy / 2;
        if (len > 40) {
          mx = (gx / len) * 40;
          my = (gy / len) * 40;
        }
        const label = distM < 1000 ? `${Math.round(distM)} m` : `${distKm.toFixed(2)} km`;
        
        ctx.save();
        ctx.font = 'bold 9.5px monospace';
        const textWidth = ctx.measureText(label).width;
        const padX = 6;
        const bW = textWidth + padX * 2;
        const bH = 16;
        const bx = mx - bW / 2;
        const by = my - bH / 2;
        
        ctx.beginPath();
        if (ctx.roundRect) {
          ctx.roundRect(bx, by, bW, bH, 4);
        } else {
          ctx.rect(bx, by, bW, bH);
        }
        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)'; // Sleek dark slate
        ctx.fill();
        ctx.strokeStyle = '#3b82f6'; // Clean blue border
        ctx.lineWidth = 1;
        ctx.stroke();
        
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, mx, my + 0.5);
        ctx.restore();
      }

      // 2. Draw the new vivid blue arrowhead reticle always pointing in device heading direction
      ctx.save();
      ctx.translate(gx, gy);
      
      const headingRad = (smoothHeading * Math.PI) / 180;
      ctx.rotate(headingRad);

      // Soft blue glow ring
      ctx.beginPath();
      ctx.arc(0, 0, 15, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(59, 130, 246, 0.15)';
      ctx.fill();

      // Sharp arrowhead path (vivid blue)
      ctx.beginPath();
      ctx.moveTo(0, -15);         // Top apex
      ctx.lineTo(11, 11);         // Bottom-right wing
      ctx.lineTo(0, 3);           // Bottom-center indentation
      ctx.lineTo(-11, 11);        // Bottom-left wing
      ctx.closePath();

      ctx.fillStyle = '#0066ff';  // Vivid blue
      ctx.fill();

      // Sharp white outline for high contrast
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.restore();
    }

    // 4b. DRAW SAVED POINTS
    savedPoints.forEach(pt => {
      const ptPixel = latLngToWorldPixel(pt.lat, pt.lng, zoom);
      const px = ptPixel.x - centerPixel.x;
      const py = ptPixel.y - centerPixel.y;

      // Subtle outer blue glow ring
      ctx.beginPath();
      ctx.arc(px, py, 14, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.15)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(-rotation);

      // Draw beautiful, discrete, tactical crosshair marker (modern style)
      const cx = 0;
      const cy = 0;
      const r = 5.5;

      // Outer ring
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(59, 130, 246, 0.2)';
      ctx.fill();
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Crosshair tick marks
      ctx.beginPath();
      // Top
      ctx.moveTo(cx, cy - r - 2); ctx.lineTo(cx, cy - r);
      // Bottom
      ctx.moveTo(cx, cy + r); ctx.lineTo(cx, cy + r + 2);
      // Left
      ctx.moveTo(cx - r - 2, cy); ctx.lineTo(cx - r, cy);
      // Right
      ctx.moveTo(cx + r, cy); ctx.lineTo(cx + r + 2, cy);
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Center solid core dot
      ctx.beginPath();
      ctx.arc(cx, cy, 2, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();

      // Draw modern slate/blue badge above the marker
      const labelText = pt.name || 'Ponto';
      ctx.font = 'bold 9px monospace';
      const textWidth = ctx.measureText(labelText).width;
      
      const badgeW = textWidth + 10;
      const badgeH = 15;
      const bx = -badgeW / 2;
      const by = -21; // Positioned neatly just above the marker

      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(bx, by, badgeW, badgeH, 4);
      } else {
        ctx.rect(bx, by, badgeW, badgeH);
      }
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)'; // Dark tactical slate
      ctx.fill();
      ctx.strokeStyle = '#3b82f6'; // Tactical blue border
      ctx.lineWidth = 1;
      ctx.stroke();

      // Text inside badge
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, 0, by + badgeH / 2 + 0.5);

      ctx.restore();
    });

    // 4c. DRAW MEASURE DISTANCE PATH
    if (measurePoints.length > 0) {
      ctx.beginPath();
      const startPixel = latLngToWorldPixel(measurePoints[0].lat, measurePoints[0].lng, zoom);
      ctx.moveTo(startPixel.x - centerPixel.x, startPixel.y - centerPixel.y);
      for (let i = 1; i < measurePoints.length; i++) {
        const ptPixel = latLngToWorldPixel(measurePoints[i].lat, measurePoints[i].lng, zoom);
        ctx.lineTo(ptPixel.x - centerPixel.x, ptPixel.y - centerPixel.y);
      }
      ctx.strokeStyle = '#3b82f6'; // Bright blue
      ctx.lineWidth = 3;
      ctx.setLineDash([6, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw node circles and measurement increments
      let accumulatedDistance = 0;
      measurePoints.forEach((pt, idx) => {
        const ptPixel = latLngToWorldPixel(pt.lat, pt.lng, zoom);
        const px = ptPixel.x - centerPixel.x;
        const py = ptPixel.y - centerPixel.y;

        const isDraggedNode = draggingMeasure?.mode === 'measure_distance' && draggingMeasure.index === idx;
        ctx.beginPath();
        ctx.arc(px, py, isDraggedNode ? 10 : 5, 0, Math.PI * 2);
        ctx.fillStyle = '#2563eb';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        if (idx > 0) {
          accumulatedDistance += calculateHaversineDistance(measurePoints[idx - 1], pt);
        }

        // Point index indicator badge
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(-rotation);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 8px monospace';
        ctx.shadowColor = 'rgba(0,0,0,0.8)';
        ctx.shadowBlur = 3;
        ctx.fillText(`P${idx+1}`, 8, -4);
        ctx.restore();
      });
    }

    // 4d. DRAW MEASURE AREA POLYGON
    if (areaPoints.length > 0) {
      ctx.beginPath();
      const startPixel = latLngToWorldPixel(areaPoints[0].lat, areaPoints[0].lng, zoom);
      ctx.moveTo(startPixel.x - centerPixel.x, startPixel.y - centerPixel.y);
      for (let i = 1; i < areaPoints.length; i++) {
        const ptPixel = latLngToWorldPixel(areaPoints[i].lat, areaPoints[i].lng, zoom);
        ctx.lineTo(ptPixel.x - centerPixel.x, ptPixel.y - centerPixel.y);
      }
      if (areaPoints.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = 'rgba(234, 179, 8, 0.2)'; // Warm golden transparent area fill
        ctx.fill();
      }

      ctx.strokeStyle = '#eab308'; // Golden border
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Draw points of the area polygon
      areaPoints.forEach((pt, idx) => {
        const ptPixel = latLngToWorldPixel(pt.lat, pt.lng, zoom);
        const px = ptPixel.x - centerPixel.x;
        const py = ptPixel.y - centerPixel.y;

        const isDraggedNode = draggingMeasure?.mode === 'measure_area' && draggingMeasure.index === idx;
        ctx.beginPath();
        ctx.arc(px, py, isDraggedNode ? 10 : 5, 0, Math.PI * 2);
        ctx.fillStyle = '#ca8a04';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(-rotation);
        ctx.fillStyle = '#fef08a';
        ctx.font = 'bold 8px monospace';
        ctx.shadowColor = 'rgba(0,0,0,0.85)';
        ctx.shadowBlur = 3;
        ctx.fillText(`V${idx+1}`, 8, -4);
        ctx.restore();
      });

      // Compute polygon area
      if (areaPoints.length >= 3) {
        let sumX = 0, sumY = 0;
        areaPoints.forEach(pt => {
          const ptPixel = latLngToWorldPixel(pt.lat, pt.lng, zoom);
          sumX += ptPixel.x - centerPixel.x;
          sumY += ptPixel.y - centerPixel.y;
        });
        const cx = sumX / areaPoints.length;
        const cy = sumY / areaPoints.length;

        const totalAreaHectares = polygonAreaHectares(areaPoints);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(-rotation);
        ctx.fillStyle = '#fef08a';
        ctx.font = 'bold 10px monospace';
        ctx.shadowColor = 'rgba(0,0,0,0.85)';
        ctx.shadowBlur = 4;
        ctx.textAlign = 'center';
        ctx.fillText(`${totalAreaHectares.toFixed(2)} ha`, 0, 4);
        ctx.restore();
      }
    }

    // 4cc. DRAW SAVED DISTANCE PATHS
    savedDistances.forEach(sd => {
      if (sd.points.length > 0) {
        ctx.beginPath();
        const startPixel = latLngToWorldPixel(sd.points[0].lat, sd.points[0].lng, zoom);
        ctx.moveTo(startPixel.x - centerPixel.x, startPixel.y - centerPixel.y);
        for (let i = 1; i < sd.points.length; i++) {
          const ptPixel = latLngToWorldPixel(sd.points[i].lat, sd.points[i].lng, zoom);
          ctx.lineTo(ptPixel.x - centerPixel.x, ptPixel.y - centerPixel.y);
        }
        ctx.strokeStyle = '#10b981'; // Bright emerald green for saved paths
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // Draw node circles and distance label at the end
        sd.points.forEach((pt, idx) => {
          const ptPixel = latLngToWorldPixel(pt.lat, pt.lng, zoom);
          const px = ptPixel.x - centerPixel.x;
          const py = ptPixel.y - centerPixel.y;
          ctx.beginPath();
          ctx.arc(px, py, 4, 0, Math.PI * 2);
          ctx.fillStyle = '#065f46';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1;
          ctx.stroke();
        });
      }
    });

    // 4dd. DRAW SAVED AREA POLYGONS
    savedAreas.forEach(sa => {
      if (sa.points.length >= 3) {
        ctx.beginPath();
        const startPixel = latLngToWorldPixel(sa.points[0].lat, sa.points[0].lng, zoom);
        ctx.moveTo(startPixel.x - centerPixel.x, startPixel.y - centerPixel.y);
        for (let i = 1; i < sa.points.length; i++) {
          const ptPixel = latLngToWorldPixel(sa.points[i].lat, sa.points[i].lng, zoom);
          ctx.lineTo(ptPixel.x - centerPixel.x, ptPixel.y - centerPixel.y);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(217, 119, 6, 0.15)'; // Golden transparent
        ctx.fill();
        ctx.strokeStyle = '#f59e0b'; // Amber
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    });

    // 4g. DRAW SAVED GPS TRACKS/TRAILS
    savedPoints.forEach(pt => {
      if (pt.isTrack && pt.points && pt.points.length >= 2) {
        ctx.beginPath();
        const startPixel = latLngToWorldPixel(pt.points[0].lat, pt.points[0].lng, zoom);
        ctx.moveTo(startPixel.x - centerPixel.x, startPixel.y - centerPixel.y);
        for (let i = 1; i < pt.points.length; i++) {
          const ptPixel = latLngToWorldPixel(pt.points[i].lat, pt.points[i].lng, zoom);
          ctx.lineTo(ptPixel.x - centerPixel.x, ptPixel.y - centerPixel.y);
        }
        
        // Draw path shadow/glow
        ctx.strokeStyle = 'rgba(168, 85, 247, 0.4)'; // Glow purple
        ctx.lineWidth = 6;
        ctx.stroke();

        ctx.strokeStyle = '#a855f7'; // Solid vibrant purple for saved track
        ctx.lineWidth = 3;
        ctx.stroke();

        // Draw green start dot and red end dot
        const startPx = startPixel.x - centerPixel.x;
        const startPy = startPixel.y - centerPixel.y;
        ctx.beginPath();
        ctx.arc(startPx, startPy, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#10b981';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.stroke();

        const endPt = pt.points[pt.points.length - 1];
        const endPixel = latLngToWorldPixel(endPt.lat, endPt.lng, zoom);
        const endPx = endPixel.x - centerPixel.x;
        const endPy = endPixel.y - centerPixel.y;
        ctx.beginPath();
        ctx.arc(endPx, endPy, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#ef4444';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    });

    // 4h. DRAW ACTIVE RECORDING GPS TRACK
    if (isRecordingGpsTrack && recordedTrackPoints.length >= 2) {
      ctx.beginPath();
      const startPixel = latLngToWorldPixel(recordedTrackPoints[0].lat, recordedTrackPoints[0].lng, zoom);
      ctx.moveTo(startPixel.x - centerPixel.x, startPixel.y - centerPixel.y);
      for (let i = 1; i < recordedTrackPoints.length; i++) {
        const ptPixel = latLngToWorldPixel(recordedTrackPoints[i].lat, recordedTrackPoints[i].lng, zoom);
        ctx.lineTo(ptPixel.x - centerPixel.x, ptPixel.y - centerPixel.y);
      }

      ctx.strokeStyle = 'rgba(236, 72, 153, 0.4)'; // Glow pink for recording
      ctx.lineWidth = 6;
      ctx.stroke();

      ctx.strokeStyle = '#ec4899'; // Vibrant pink for active recording
      ctx.lineWidth = 3.5;
      ctx.stroke();

      // Green start point
      const startPx = startPixel.x - centerPixel.x;
      const startPy = startPixel.y - centerPixel.y;
      ctx.beginPath();
      ctx.arc(startPx, startPy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#10b981';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.restore();

    // 5. DRAW COMPASS ACCENT (Static decal)
    ctx.lineWidth = 2;
  }, [paintCount, dimensions, center, zoom, rotation, activeMapIds, baseMap, kmlLayers, compactLayersVersion, selectedFeature, overlappingFeatures, overlappingIndex, gpsCoords, savedPoints, savedDistances, savedAreas, measurePoints, areaPoints, measuringMode, isRecordingGpsTrack, recordedTrackPoints, draggingMeasure, smoothHeading]);

  // Helpers for locating screen coordinate of lat/lng
  const getScreenPos = (lat: number, lng: number) => {
    const centerPixel = latLngToWorldPixel(center.lat, center.lng, zoom);
    const wPx = latLngToWorldPixel(lat, lng, zoom);
    const cx = wPx.x - centerPixel.x;
    const cy = wPx.y - centerPixel.y;
    // Apply rotation
    const cosAngle = Math.cos(-rotation);
    const sinAngle = Math.sin(-rotation);
    const rx = cx * cosAngle - cy * sinAngle;
    const ry = cx * sinAngle + cy * cosAngle;
    return {
      x: rx + dimensions.width / 2,
      y: ry + dimensions.height / 2
    };
  };

  const averageLatLng = (points: Array<{lat: number, lng: number}>) => {
    if (points.length === 0) return { lat: 0, lng: 0 };
    let sumLat = 0;
    let sumLng = 0;
    points.forEach(p => {
      sumLat += p.lat;
      sumLng += p.lng;
    });
    return { lat: sumLat / points.length, lng: sumLng / points.length };
  };

  const findSavedDistanceAt = (sx: number, sy: number): SavedDistance | null => {
    for (const sd of savedDistances) {
      if (sd.points.length < 2) continue;
      const pts = sd.points.map(pt => getScreenPos(pt.lat, pt.lng));
      for (let i = 0; i < pts.length - 1; i++) {
        const dist = distToSegment({ x: sx, y: sy }, pts[i], pts[i+1]);
        if (dist <= 15) {
          return sd;
        }
      }
    }
    return null;
  };

  const findSavedAreaAt = (sx: number, sy: number): SavedArea | null => {
    for (const sa of savedAreas) {
      if (sa.points.length < 3) continue;
      const pts = sa.points.map(pt => getScreenPos(pt.lat, pt.lng));
      if (isPointInPolygon({ x: sx, y: sy }, pts)) {
        return sa;
      }
      for (let i = 0; i < pts.length; i++) {
        const nextIdx = (i + 1) % pts.length;
        const dist = distToSegment({ x: sx, y: sy }, pts[i], pts[nextIdx]);
        if (dist <= 15) {
          return sa;
        }
      }
    }
    return null;
  };

  const findAllFeaturesAt = (sx: number, sy: number) => {
    const centerPixel = latLngToWorldPixel(center.lat, center.lng, zoom);
    const matchedList: Array<NonNullable<typeof selectedFeature>> = [];
    const tapLatLng = screenToLatLng(sx, sy);
    // Tolerância de toque (12 px) em graus, para pré-filtro por bbox.
    const tolDeg = (12 * 360) / (256 * Math.pow(2, zoom));

    for (const layer of kmlLayers) {
      if (!layer.visible) continue;

      // Camada compacta grande: índice espacial acha os candidatos no
      // ponto tocado; só as feições atingidas são materializadas p/ o balão.
      if (layer.compact) {
        const runtime = compactRuntimesRef.current.get(layer.id);
        if (!runtime) continue;
        const candidates = runtime.queryBbox(
          tapLatLng.lng - tolDeg, tapLatLng.lat - tolDeg,
          tapLatLng.lng + tolDeg, tapLatLng.lat + tolDeg,
        );
        for (const fi of candidates) {
          let matched = runtime.pointInFeature(fi, tapLatLng.lng, tapLatLng.lat);
          const rings = runtime.featureRings(fi);
          if (!matched) {
            // Perto da divisa (<= 12 px), como no comportamento original.
            outer: for (const ring of rings) {
              const pts = ring.map(pt => getScreenPos(pt.lat, pt.lng));
              for (let i = 0; i < pts.length; i++) {
                const next = pts[(i + 1) % pts.length];
                if (distToSegment({ x: sx, y: sy }, pts[i], next) <= 12) {
                  matched = true;
                  break outer;
                }
              }
            }
          }
          if (!matched) continue;
          const row = attrRowAt(runtime.data.attrs, fi);
          const display = attrDisplay(row);
          const isDemonstrative = layer.demonstrativo === true
            || isDemonstrativeLayerName(layer.name) || isDemonstrativeLayerName(layer.id);
          matchedList.push({
            name: isDemonstrative
              ? `[DEMONSTRATIVO — NÃO OFICIAL] ${display.numCar || row.nomeImovel || `Imóvel Rural #${fi + 1}`}`
              : (display.numCar || row.nomeImovel || `Imóvel Rural #${fi + 1}`),
            description: buildAttrDescription(row, isDemonstrative),
            type: 'Polygon',
            layerName: layer.name,
            layerColor: layer.color,
            lat: rings[0]?.[0]?.lat ?? tapLatLng.lat,
            lng: rings[0]?.[0]?.lng ?? tapLatLng.lng,
            coordinates: rings[0],
            rings,
            numCar: display.numCar,
            municipio: display.municipio,
            areaHa: display.areaHa,
            proprietario: display.proprietario,
            situacao: display.condicao && display.situacao
              ? `${display.situacao} (${display.condicao})`
              : display.situacao || display.condicao,
            moduloFiscal: display.moduloFiscal,
            tipoImovel: display.tipoImovel,
            dataCadastro: display.dataCadastro,
            dataAtualizacao: display.dataAtualizacao,
            properties: undefined,
          });
        }
        continue;
      }

      for (const feat of layer.features) {
        // Pré-filtro por bbox: não projeta anéis de feições longe do toque.
        if (feat.bbox) {
          const [fMinLng, fMinLat, fMaxLng, fMaxLat] = feat.bbox;
          if (tapLatLng.lng < fMinLng - tolDeg || tapLatLng.lng > fMaxLng + tolDeg
            || tapLatLng.lat < fMinLat - tolDeg || tapLatLng.lat > fMaxLat + tolDeg) {
            continue;
          }
        }
        if (!feat.coordinates || feat.coordinates.length === 0) continue;
        
        const ringsToCheck = (feat.rings && feat.rings.length > 0) ? feat.rings : [feat.coordinates];
        let matched = false;

        if (feat.type === 'Point') {
          const pt = feat.coordinates[0];
          const wPx = latLngToWorldPixel(pt.lat, pt.lng, zoom);
          const cx = wPx.x - centerPixel.x;
          const cy = wPx.y - centerPixel.y;
          const cosAngle = Math.cos(-rotation);
          const sinAngle = Math.sin(-rotation);
          const rx = cx * cosAngle - cy * sinAngle;
          const ry = cx * sinAngle + cy * cosAngle;
          const px = rx + dimensions.width / 2;
          const py = ry + dimensions.height / 2;
          const dist = Math.sqrt((sx - px)**2 + (sy - py)**2);
          if (dist <= 20) {
            matched = true;
          }
        } else if (feat.type === 'LineString') {
          const pts = feat.coordinates.map(pt => {
            const wPx = latLngToWorldPixel(pt.lat, pt.lng, zoom);
            const cx = wPx.x - centerPixel.x;
            const cy = wPx.y - centerPixel.y;
            const cosAngle = Math.cos(-rotation);
            const sinAngle = Math.sin(-rotation);
            const rx = cx * cosAngle - cy * sinAngle;
            const ry = cx * sinAngle + cy * cosAngle;
            return {
              x: rx + dimensions.width / 2,
              y: ry + dimensions.height / 2
            };
          });
          for (let i = 0; i < pts.length - 1; i++) {
            const dist = distToSegment({ x: sx, y: sy }, pts[i], pts[i+1]);
            if (dist <= 12) {
              matched = true;
              break;
            }
          }
        } else if (feat.type === 'Polygon' || feat.type === 'MultiPolygon') {
          for (const ring of ringsToCheck) {
            const ringPts = ring.map(pt => {
              const wPx = latLngToWorldPixel(pt.lat, pt.lng, zoom);
              const cx = wPx.x - centerPixel.x;
              const cy = wPx.y - centerPixel.y;
              const cosAngle = Math.cos(-rotation);
              const sinAngle = Math.sin(-rotation);
              const rx = cx * cosAngle - cy * sinAngle;
              const ry = cx * sinAngle + cy * cosAngle;
              return {
                x: rx + dimensions.width / 2,
                y: ry + dimensions.height / 2
              };
            });

            // 1. Check distance to boundary edges (within 12px)
            for (let i = 0; i < ringPts.length; i++) {
              const nextIdx = (i + 1) % ringPts.length;
              const dist = distToSegment({ x: sx, y: sy }, ringPts[i], ringPts[nextIdx]);
              if (dist <= 12) {
                matched = true;
                break;
              }
            }
            if (matched) break;

            // 2. Also check if clicked inside the polygon
            if (isPointInPolygon({ x: sx, y: sy }, ringPts)) {
              matched = true;
              break;
            }
          }
        }
        
        if (matched) {
          matchedList.push({
            name: feat.name,
            description: feat.description,
            type: feat.type,
            layerName: layer.name,
            layerColor: layer.color,
            lat: feat.coordinates[0].lat,
            lng: feat.coordinates[0].lng,
            coordinates: feat.coordinates,
            rings: feat.rings,
            numCar: feat.numCar,
            municipio: feat.municipio,
            areaHa: feat.areaHa,
            proprietario: feat.proprietario,
            situacao: feat.situacao,
            moduloFiscal: feat.moduloFiscal,
            tipoImovel: feat.tipoImovel,
            dataCadastro: feat.dataCadastro,
            dataAtualizacao: feat.dataAtualizacao,
            properties: feat.properties,
          });
        }
      }
    }
    return matchedList;
  };

  const findFeatureAt = (sx: number, sy: number) => {
    const list = findAllFeaturesAt(sx, sy);
    return list.length > 0 ? list[0] : null;
  };

  // Marcador de medição sob o toque (raio generoso para o dedo)
  const findMeasurePointAt = (sx: number, sy: number): { mode: 'measure_distance' | 'measure_area'; index: number } | null => {
    if (measuringMode !== 'measure_distance' && measuringMode !== 'measure_area') return null;
    const points = measuringMode === 'measure_distance' ? measurePoints : areaPoints;
    let best: { mode: 'measure_distance' | 'measure_area'; index: number } | null = null;
    let bestDist = 30;
    points.forEach((pt, index) => {
      const pos = getScreenPos(pt.lat, pt.lng);
      const dist = Math.hypot(sx - pos.x, sy - pos.y);
      if (dist <= bestDist) {
        bestDist = dist;
        best = { mode: measuringMode, index };
      }
    });
    return best;
  };

  // Começa a vigiar o toque sobre um marcador: segurar ~300ms ativa o
  // arrasto (o mapa não se move); mover antes disso arrasta o mapa.
  const beginMeasureDragWatch = (clientX: number, clientY: number): boolean => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return false;
    const hit = findMeasurePointAt(clientX - rect.left, clientY - rect.top);
    if (!hit) return false;
    const drag = { ...hit, startX: clientX, startY: clientY, active: false, timer: null as ReturnType<typeof setTimeout> | null };
    drag.timer = setTimeout(() => {
      drag.active = true;
      isDragging.current = false;
      setDraggingMeasure({ mode: drag.mode, index: drag.index });
      try { navigator.vibrate?.(30); } catch { /* sem vibração */ }
    }, 300);
    measureDragRef.current = drag;
    return true;
  };

  // Move o marcador arrastado; distância/área recalculam na hora (painel
  // e desenho leem os mesmos pontos).
  const moveMeasureDrag = (clientX: number, clientY: number): boolean => {
    const drag = measureDragRef.current;
    if (!drag) return false;
    if (!drag.active) {
      if (Math.hypot(clientX - drag.startX, clientY - drag.startY) > 12) {
        // Moveu antes de segurar: é arrasto do mapa, não do marcador.
        if (drag.timer) clearTimeout(drag.timer);
        measureDragRef.current = null;
        return false;
      }
      return true; // aguardando segurar: mapa parado
    }
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return true;
    const coord = screenToLatLng(clientX - rect.left, clientY - rect.top);
    if (drag.mode === 'measure_distance') {
      setMeasurePoints(prev => moveMeasurePoint(prev, drag.index, coord));
    } else {
      setAreaPoints(prev => moveMeasurePoint(prev, drag.index, coord));
    }
    return true;
  };

  // Termina o arrasto; true = toque consumido (não inserir ponto novo).
  const endMeasureDrag = (): boolean => {
    const drag = measureDragRef.current;
    if (!drag) return false;
    if (drag.timer) clearTimeout(drag.timer);
    measureDragRef.current = null;
    setDraggingMeasure(null);
    return true;
  };

  // Handle Drag / Pan Mouse down
  const handleMouseDown = (e: React.MouseEvent) => {
    if (Date.now() - lastTouchTime.current < 1000) return;
    requestCompassPermission();
    if (beginMeasureDragWatch(e.clientX, e.clientY)) {
      dragStart.current = { x: e.clientX, y: e.clientY };
      initialCenterPixel.current = latLngToWorldPixel(center.lat, center.lng, zoom);
      mouseDownTime.current = Date.now();
      isDragging.current = true;
      return;
    }
    isDragging.current = true;
    dragStart.current = { x: e.clientX, y: e.clientY };
    initialCenterPixel.current = latLngToWorldPixel(center.lat, center.lng, zoom);
    mouseDownTime.current = Date.now();
  };

  // Handle Drag / Pan Mouse move
  const handleMouseMove = (e: React.MouseEvent) => {
    if (Date.now() - lastTouchTime.current < 1000) return;
    if (measureDragRef.current && moveMeasureDrag(e.clientX, e.clientY)) return;
    if (!isDragging.current) return;
    const dx = e.clientX - dragStart.current.x;
    const dy = e.clientY - dragStart.current.y;

    // Accounts for rotation in mapping translation offsets
    const cosAngle = Math.cos(rotation);
    const sinAngle = Math.sin(rotation);

    const worldDx = dx * cosAngle - dy * sinAngle;
    const worldDy = dx * sinAngle + dy * cosAngle;

    const newCenterX = initialCenterPixel.current.x - worldDx;
    const newCenterY = initialCenterPixel.current.y - worldDy;

    const latLng = worldPixelToLatLng(newCenterX, newCenterY, zoom);
    setCenter(latLng);
  };

  const handleMouseUpOrLeave = (e: React.MouseEvent) => {
    if (Date.now() - lastTouchTime.current < 1000) {
      isDragging.current = false;
      return;
    }
    if (measureDragRef.current) {
      const wasActive = measureDragRef.current.active;
      const moved = Math.hypot(e.clientX - dragStart.current.x, e.clientY - dragStart.current.y);
      endMeasureDrag();
      isDragging.current = false;
      // Segurar/arrastar ou tocar num marcador existente não insere ponto.
      if (wasActive || moved < 12) return;
    }
    if (isDragging.current && e.type === 'mouseup') {
      const duration = Date.now() - mouseDownTime.current;
      const dx = e.clientX - dragStart.current.x;
      const dy = e.clientY - dragStart.current.y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (duration < 300 && distance < 6) {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;

          if (measuringMode === 'measure_distance') {
            const coord = screenToLatLng(sx, sy);
            setMeasurePoints(prev => [...prev, coord]);
          } else if (measuringMode === 'measure_area') {
            const coord = screenToLatLng(sx, sy);
            setAreaPoints(prev => [...prev, coord]);
          } else {
            let foundSavedPoint: SavedPoint | null = null;
            for (const pt of savedPoints) {
              const pos = getScreenPos(pt.lat, pt.lng);
              const dist = Math.sqrt((sx - pos.x)**2 + (sy - pos.y)**2);
              if (dist <= 22) {
                foundSavedPoint = pt;
                break;
              }
            }

            if (foundSavedPoint) {
              setSelectedSavedPoint(foundSavedPoint);
              setSelectedDistance(null);
              setSelectedArea(null);
              setSelectedFeature(null);
            } else {
              const foundDistance = findSavedDistanceAt(sx, sy);
              if (foundDistance) {
                setSelectedDistance(foundDistance);
                setSelectedSavedPoint(null);
                setSelectedArea(null);
                setSelectedFeature(null);
              } else {
                const foundArea = findSavedAreaAt(sx, sy);
                if (foundArea) {
                  setSelectedArea(foundArea);
                  setSelectedSavedPoint(null);
                  setSelectedDistance(null);
                  setSelectedFeature(null);
                } else {
                  setSelectedSavedPoint(null);
                  setSelectedDistance(null);
                  setSelectedArea(null);
                  const matchedList = findAllFeaturesAt(sx, sy);
                  if (matchedList.length > 0) {
                    const currentKey = selectedFeature ? (selectedFeature.numCar || selectedFeature.name) : null;
                    const existingIdx = currentKey ? matchedList.findIndex(f => (f.numCar || f.name) === currentKey) : -1;

                    let targetIdx = 0;
                    if (existingIdx >= 0 && matchedList.length > 1) {
                      targetIdx = (existingIdx + 1) % matchedList.length;
                      showTemporaryStatus(`Alternando sobreposição: Imóvel ${targetIdx + 1} de ${matchedList.length}`);
                    } else if (matchedList.length > 1) {
                      showTemporaryStatus(`⚠️ Sobreposição detectada: ${matchedList.length} imóveis neste ponto. Use ◀ ▶ para alternar.`);
                    }

                    setOverlappingFeatures(matchedList);
                    setOverlappingIndex(targetIdx);
                    setSelectedFeature(matchedList[targetIdx]);
                    setIsCarDetailsModalOpen(false);
                    setIsOverlappingMenuOpen(false);
                  } else {
                    setSelectedFeature(null);
                    setOverlappingFeatures([]);
                    setOverlappingIndex(0);
                    setIsCarDetailsModalOpen(false);
                    setIsOverlappingMenuOpen(false);
                  }
                }
              }
            }
          }
        }
      }
    }
    isDragging.current = false;
  };

  const handleWheel = (e: React.WheelEvent) => {
    const scale = e.deltaY < 0 ? 1 : -1;
    const newZoom = Math.max(1.0, Math.min(100.0, zoom + scale * 0.5));
    setZoom(newZoom);
  };

  // Touch gesture support on mobile (Rotation and pinch Zoom)
  const handleTouchStart = (e: React.TouchEvent) => {
    lastTouchTime.current = Date.now();
    if (e.touches.length === 1) {
      requestCompassPermission();
      beginMeasureDragWatch(e.touches[0].clientX, e.touches[0].clientY);
      isDragging.current = true;
      dragStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      initialCenterPixel.current = latLngToWorldPixel(center.lat, center.lng, zoom);
      touchState.current = null;
      touchStartTime.current = Date.now();
    } else if (e.touches.length === 2) {
      endMeasureDrag();
      isDragging.current = false;
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.sqrt((t1.clientX - t2.clientX) ** 2 + (t1.clientY - t2.clientY) ** 2);
      const angle = Math.atan2(t2.clientY - t1.clientY, t2.clientX - t1.clientX);

      touchState.current = {
        initialDist: dist,
        initialZoom: zoom,
        initialAngle: angle,
        initialRotation: rotation,
        initialCenterPixel: latLngToWorldPixel(center.lat, center.lng, zoom)
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    lastTouchTime.current = Date.now();
    if (e.touches.length === 1 && measureDragRef.current
        && moveMeasureDrag(e.touches[0].clientX, e.touches[0].clientY)) {
      return;
    }
    if (e.touches.length === 1 && isDragging.current) {
      const touch = e.touches[0];
      const dx = touch.clientX - dragStart.current.x;
      const dy = touch.clientY - dragStart.current.y;

      const cosAngle = Math.cos(rotation);
      const sinAngle = Math.sin(rotation);

      const worldDx = dx * cosAngle - dy * sinAngle;
      const worldDy = dx * sinAngle + dy * cosAngle;

      const newCenterX = initialCenterPixel.current.x - worldDx;
      const newCenterY = initialCenterPixel.current.y - worldDy;

      const latLng = worldPixelToLatLng(newCenterX, newCenterY, zoom);
      setCenter(latLng);
    } else if (e.touches.length === 2 && touchState.current) {
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      
      // Calculate Pinch Zoom
      const dist = Math.sqrt((t1.clientX - t2.clientX) ** 2 + (t1.clientY - t2.clientY) ** 2);
      const scale = dist / touchState.current.initialDist;
      const zoomDiff = Math.log2(scale);
      const nextZoom = Math.max(1.0, Math.min(100.0, touchState.current.initialZoom + zoomDiff));
      setZoom(nextZoom);

      // Calculate Two-Finger Rotation
      const angle = Math.atan2(t2.clientY - t1.clientY, t2.clientX - t1.clientX);
      const angleDiff = angle - touchState.current.initialAngle;
      setRotation(touchState.current.initialRotation - angleDiff);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    lastTouchTime.current = Date.now();
    if (measureDragRef.current) {
      const wasActive = measureDragRef.current.active;
      const touch0 = e.changedTouches?.[0];
      const moved = touch0
        ? Math.hypot(touch0.clientX - dragStart.current.x, touch0.clientY - dragStart.current.y)
        : 0;
      endMeasureDrag();
      isDragging.current = false;
      if (wasActive || moved < 12) return;
    }
    if (isDragging.current && e.changedTouches && e.changedTouches.length === 1) {
      const duration = Date.now() - touchStartTime.current;
      const touch = e.changedTouches[0];
      const dx = touch.clientX - dragStart.current.x;
      const dy = touch.clientY - dragStart.current.y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (duration < 300 && distance < 8) {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
          const sx = touch.clientX - rect.left;
          const sy = touch.clientY - rect.top;
          
          if (measuringMode === 'measure_distance') {
            const coord = screenToLatLng(sx, sy);
            setMeasurePoints(prev => [...prev, coord]);
          } else if (measuringMode === 'measure_area') {
            const coord = screenToLatLng(sx, sy);
            setAreaPoints(prev => [...prev, coord]);
          } else {
            let foundSavedPoint: SavedPoint | null = null;
            for (const pt of savedPoints) {
              const pos = getScreenPos(pt.lat, pt.lng);
              const dist = Math.sqrt((sx - pos.x)**2 + (sy - pos.y)**2);
              if (dist <= 22) {
                foundSavedPoint = pt;
                break;
              }
            }

            if (foundSavedPoint) {
              setSelectedSavedPoint(foundSavedPoint);
              setSelectedDistance(null);
              setSelectedArea(null);
              setSelectedFeature(null);
            } else {
              const foundDistance = findSavedDistanceAt(sx, sy);
              if (foundDistance) {
                setSelectedDistance(foundDistance);
                setSelectedSavedPoint(null);
                setSelectedArea(null);
                setSelectedFeature(null);
              } else {
                const foundArea = findSavedAreaAt(sx, sy);
                if (foundArea) {
                  setSelectedArea(foundArea);
                  setSelectedSavedPoint(null);
                  setSelectedDistance(null);
                  setSelectedFeature(null);
                } else {
                  setSelectedSavedPoint(null);
                  setSelectedDistance(null);
                  setSelectedArea(null);
                  const matchedList = findAllFeaturesAt(sx, sy);
                  if (matchedList.length > 0) {
                    const currentKey = selectedFeature ? (selectedFeature.numCar || selectedFeature.name) : null;
                    const existingIdx = currentKey ? matchedList.findIndex(f => (f.numCar || f.name) === currentKey) : -1;

                    let targetIdx = 0;
                    if (existingIdx >= 0 && matchedList.length > 1) {
                      targetIdx = (existingIdx + 1) % matchedList.length;
                      showTemporaryStatus(`Alternando sobreposição: Imóvel ${targetIdx + 1} de ${matchedList.length}`);
                    } else if (matchedList.length > 1) {
                      showTemporaryStatus(`⚠️ Sobreposição detectada: ${matchedList.length} imóveis neste ponto. Use ◀ ▶ para alternar.`);
                    }

                    setOverlappingFeatures(matchedList);
                    setOverlappingIndex(targetIdx);
                    setSelectedFeature(matchedList[targetIdx]);
                    setIsCarDetailsModalOpen(false);
                    setIsOverlappingMenuOpen(false);
                  } else {
                    setSelectedFeature(null);
                    setOverlappingFeatures([]);
                    setOverlappingIndex(0);
                    setIsCarDetailsModalOpen(false);
                    setIsOverlappingMenuOpen(false);
                  }
                }
              }
            }
          }
        }
      }
    }
    isDragging.current = false;
  };

  // --- TACTICAL GIS UTILITIES ---
  const syncDMSFromLatLng = (latitude: number, longitude: number) => {
    // Latitude
    const absLat = Math.abs(latitude);
    const dLat = Math.floor(absLat);
    const mLat = Math.floor((absLat - dLat) * 60);
    const sLat = ((absLat - dLat - mLat / 60) * 3600).toFixed(2);
    const hLat = latitude >= 0 ? 'N' : 'S';

    setLatD(dLat.toString());
    setLatM(mLat.toString());
    setLatS(sLat);
    setLatH(hLat);

    // Longitude
    const absLng = Math.abs(longitude);
    const dLng = Math.floor(absLng);
    const mLng = Math.floor((absLng - dLng) * 65); // Standardize slightly or exactly 60
    const finalMLng = Math.floor((absLng - dLng) * 60);
    const sLng = ((absLng - dLng - finalMLng / 60) * 3600).toFixed(2);
    const hLng = longitude >= 0 ? 'E' : 'W';

    setLngD(dLng.toString());
    setLngM(finalMLng.toString());
    setLngS(sLng);
    setLngH(hLng);
  };

  const syncDECFromLatLng = (latitude: number, longitude: number) => {
    setDecLat(latitude.toFixed(6));
    setDecLng(longitude.toFixed(6));
  };

  const getLatLngFromDMS = (
    ld: string, lm: string, ls: string, lh: string,
    gd: string, gm: string, gs: string, gh: string
  ) => {
    const latDegrees = parseFloat(ld) || 0;
    const latMinutes = parseFloat(lm) || 0;
    const latSeconds = parseFloat(ls.replace(',', '.')) || 0;
    const latSign = lh === 'S' ? -1 : 1;
    const parsedLat = latSign * (latDegrees + latMinutes / 60 + latSeconds / 3600);

    const lngDegrees = parseFloat(gd) || 0;
    const lngMinutes = parseFloat(gm) || 0;
    const lngSeconds = parseFloat(gs.replace(',', '.')) || 0;
    const lngSign = gh === 'W' ? -1 : 1;
    const parsedLng = lngSign * (lngDegrees + lngMinutes / 60 + lngSeconds / 3600);

    return { lat: parsedLat, lng: parsedLng };
  };

  const updateCenterFromDMS = (
    ld: string, lm: string, ls: string, lh: string,
    gd: string, gm: string, gs: string, gh: string
  ) => {
    const coords = getLatLngFromDMS(ld, lm, ls, lh, gd, gm, gs, gh);
    setCenter(coords);
  };

  const handleExportKml = () => {
    if (savedPoints.length === 0) {
      showTemporaryStatus("Nenhum ponto registrado para exportar.");
      return;
    }
    
    // Generate valid KML string for download
    const kmlHeader = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n    <name>Saved Points</name>\n`;
    const kmlBody = savedPoints.map(pt => `    <Placemark>\n      <name>${pt.name}</name>\n      <description>Salvo via Aplicações BPA\nLatitude: ${decimalToDMS(pt.lat, 'lat')}\nLongitude: ${decimalToDMS(pt.lng, 'lng')}</description>\n      <Point>\n        <coordinates>${pt.lng},${pt.lat},0</coordinates>\n      </Point>\n    </Placemark>\n`).join('');
    const kmlFooter = `  </Document>\n</kml>`;
    const fullKml = kmlHeader + kmlBody + kmlFooter;
    
    const filename = `pontos_${Date.now()}.kml`;
    void shareOrDownloadFile(
      new Blob([fullKml], { type: 'application/vnd.google-earth.kml+xml' }),
      filename,
      { title: 'Pontos salvos', native: isNativeApp() },
    ).then((outcome) => {
      showTemporaryStatus(outcome === 'downloaded'
        ? "Arquivo KML exportado com sucesso!"
        : fileDeliveryMessage(outcome, filename));
    }).catch((err) => {
      console.error(err);
      showTemporaryStatus("Erro ao exportar arquivo KML.");
    });
  };

  const shareDistanceAsKml = (sd: SavedDistance) => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${sd.name}</name>
    <Placemark>
      <name>${sd.name}</name>
      <description>Trajeto medido via Aplicações BPA\nDistância Total: ${sd.distance.toFixed(2)} km</description>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${sd.points.map(p => `${p.lng},${p.lat},0`).join(' ')}</coordinates>
      </LineString>
    </Placemark>
  </Document>
</kml>`;
    
    triggerKmlShareOrDownload(kml, `trajeto_${sd.name.toLowerCase().replace(/\s+/g, '_')}.kml`, sd.name);
  };

  const shareAreaAsKml = (sa: SavedArea) => {
    let coordsStr = sa.points.map(p => `${p.lng},${p.lat},0`).join(' ');
    if (sa.points.length > 0) {
      coordsStr += ` ${sa.points[0].lng},${sa.points[0].lat},0`;
    }

    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${sa.name}</name>
    <Placemark>
      <name>${sa.name}</name>
      <description>Área de terra medida via Aplicações BPA\nTamanho Total: ${sa.area.toFixed(2)} há</description>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>${coordsStr}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;

    triggerKmlShareOrDownload(kml, `area_${sa.name.toLowerCase().replace(/\s+/g, '_')}.kml`, sa.name);
  };

  const shareTrackAsKml = (track: SavedPoint) => {
    if (!track.points || track.points.length === 0) return;
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${track.name}</name>
    <Placemark>
      <name>${track.name}</name>
      <description>Trilha GPS gravada em campo\nDistância Total: ${((track.distance || 0) / 1000).toFixed(2)} km\nDuração: ${formatElapsedTime(track.duration || 0)}</description>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${track.points.map(p => `${p.lng},${p.lat},0`).join(' ')}</coordinates>
      </LineString>
    </Placemark>
  </Document>
</kml>`;
    triggerKmlShareOrDownload(kml, `trilha_${track.name.toLowerCase().replace(/\s+/g, '_')}.kml`, track.name);
  };

  const triggerKmlShareOrDownload = async (kmlContent: string, filename: string, title: string) => {
    try {
      const outcome = await shareOrDownloadFile(
        new Blob([kmlContent], { type: 'application/vnd.google-earth.kml+xml' }),
        filename,
        {
          title,
          text: `Compartilhando ${title} no formato KML`,
          preferShare: true,
          native: isNativeApp(),
        },
      );
      showTemporaryStatus(outcome === 'shared'
        ? "Compartilhado com sucesso!"
        : outcome === 'downloaded'
          ? `Arquivo ${filename} baixado (KML)!`
          : fileDeliveryMessage(outcome, filename));
    } catch (e) {
      console.error(e);
      showTemporaryStatus("Erro ao exportar arquivo KML.");
    }
  };

  const calculateHaversineDistance = (pt1: { lat: number; lng: number }, pt2: { lat: number; lng: number }) => {
    const R = 6371; // Earth major radius in km
    const dLat = (pt2.lat - pt1.lat) * Math.PI / 180;
    const dLng = (pt2.lng - pt1.lng) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(pt1.lat * Math.PI / 180) * Math.cos(pt2.lat * Math.PI / 180) *
              Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  };

  const formatElapsedTime = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n: number) => n.toString().padStart(2, '0');
    if (h > 0) {
      return `${pad(h)}:${pad(m)}:${pad(s)}`;
    }
    return `${pad(m)}:${pad(s)}`;
  };

  const formatDistance = (meters: number) => {
    if (meters < 1000) {
      return `${Math.round(meters)} m`;
    }
    return `${(meters / 1000).toFixed(2)} km`;
  };

  const screenToLatLng = (sx: number, sy: number) => {
    // Subtract center positioning screen translation offset
    const cx = sx - dimensions.width / 2;
    const cy = sy - dimensions.height / 2;

    // Inverse rotation formula
    const cosAngle = Math.cos(rotation);
    const sinAngle = Math.sin(rotation);
    const rx = cx * cosAngle - cy * sinAngle;
    const ry = cx * sinAngle + cy * cosAngle;

    const centerPixel = latLngToWorldPixel(center.lat, center.lng, zoom);
    const worldX = centerPixel.x + rx;
    const worldY = centerPixel.y + ry;

    return worldPixelToLatLng(worldX, worldY, zoom);
  };

  // Synchronize DMS and DEC fields with map center when dragging map in point addition mode
  useEffect(() => {
    if (measuringMode === 'add_point' && isDragging.current) {
      syncDMSFromLatLng(center.lat, center.lng);
      syncDECFromLatLng(center.lat, center.lng);
    }
  }, [center]);

  // Start a completely fresh GPS track recording (real GPS only).
  const startNewRecording = (customName: string): boolean => {
    const finalName = customName.trim() || `TRILHA GPS ${savedPoints.filter(p => p.isTrack).length + 1}`;
    const startTime = Date.now();

    setRecordedTrackStartTime(startTime);
    setRecordedTrackElapsedTime(0);

    let initialPoints: Array<{ lat: number; lng: number; time?: number; accuracy?: number }> = [];
    if (gpsCoords && gpsCoords.accuracy <= 45 && !(gpsCoords.lat === 0 && gpsCoords.lng === 0)) {
      initialPoints = [{ lat: gpsCoords.lat, lng: gpsCoords.lng, time: startTime, accuracy: gpsCoords.accuracy }];
      lastAcceptedGpsRef.current = { lat: gpsCoords.lat, lng: gpsCoords.lng, time: startTime, accuracy: gpsCoords.accuracy };
    } else {
      lastAcceptedGpsRef.current = null;
    }
    
    setRecordedTrackPoints(initialPoints);
    setRecordedTrackDistance(0);
    setTrackName(finalName);
    setIsTrackPaused(false);
    setTrackPausedTotalMs(0);
    setTrackPausedAt(null);
    setIsRecordingGpsTrack(true);
    // APK: serviço em primeiro plano grava mesmo com a tela bloqueada.
    // Web: grava enquanto a página estiver aberta (aviso no painel).
    nativeTrackStart(finalName).catch(err =>
      console.warn('Serviço de trilha indisponível:', err));

    showTemporaryStatus(`Gravação de trilha iniciada: ${finalName}`);
    return true;
  };


  // Sincroniza os pontos gravados pelo serviço Android (inclusive com a
  // tela bloqueada) para a tela.
  const syncNativeTrack = async () => {
    if (!isNativeApp()) return null;
    try {
      const native = await nativeTrackGetState();
      if (native && native.state !== 'idle' && native.points.length > 0) {
        setRecordedTrackPoints(native.points);
        setRecordedTrackDistance(polylineDistanceKm(native.points) * 1000);
        if (native.startTime) setRecordedTrackStartTime(native.startTime);
        setTrackPausedTotalMs(native.pausedTotalMs ?? 0);
        setTrackPausedAt(native.pausedAt ?? null);
        setIsTrackPaused(native.state === 'paused');
      }
      return native;
    } catch (err) {
      console.warn('Falha ao sincronizar trilha nativa:', err);
      return null;
    }
  };

  useEffect(() => {
    if (!isRecordingGpsTrack || !isNativeApp()) return;
    void syncNativeTrack();
    const id = setInterval(() => { void syncNativeTrack(); }, 3000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncNativeTrack();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRecordingGpsTrack]);

  const pauseTrackRecording = () => {
    if (nextTrackState(trackState, 'pause') !== 'paused') return;
    setIsTrackPaused(true);
    setTrackPausedAt(Date.now());
    nativeTrackPause().catch(() => {});
    showTemporaryStatus('Gravação pausada. Toque em Continuar para retomar.');
  };

  const resumeTrackRecording = () => {
    if (nextTrackState(trackState, 'resume') !== 'recording') return;
    if (trackPausedAt) {
      setTrackPausedTotalMs(prev => prev + (Date.now() - trackPausedAt));
    }
    setTrackPausedAt(null);
    setIsTrackPaused(false);
    // Não ligar o último ponto de antes da pausa com o próximo salto.
    lastAcceptedGpsRef.current = null;
    trackResumeGapRef.current = true;
    nativeTrackResume().catch(() => {});
    showTemporaryStatus('Gravação retomada.');
  };

  const finishTrackUi = () => {
    setIsRecordingGpsTrack(false);
    setIsTrackPaused(false);
    setTrackPausedAt(null);
    setTrackPausedTotalMs(0);
  };

  // Parar e Salvar: busca os pontos do serviço (tela bloqueada) e salva.
  const saveTrackRecording = async () => {
    let points = recordedTrackPoints;
    if (isNativeApp()) {
      try {
        const native = await nativeTrackStop();
        if (native && native.points.length > points.length) points = native.points;
      } catch (err) {
        console.warn('Falha ao parar serviço de trilha:', err);
      }
    }
    if (points.length < 2) {
      showTemporaryStatus('Erro: Coordenadas insuficientes para gerar uma trilha (mínimo 2 pontos).');
      finishTrackUi();
      return;
    }
    const finalName = trackName || `TRILHA GPS ${savedPoints.filter(pt => pt.isTrack).length + 1}`;
    const { cleanedPoints, distanceMeters, anomaliesRemoved } = sanitizeTrackPoints(points);
    const pointsToSave = cleanedPoints.length >= 2 ? cleanedPoints : points;
    const distToSave = cleanedPoints.length >= 2 ? distanceMeters : recordedTrackDistance;
    const newTrack: SavedPoint = {
      id: 'track_' + Date.now(),
      name: finalName,
      lat: pointsToSave[0].lat,
      lng: pointsToSave[0].lng,
      isTrack: true,
      points: pointsToSave,
      distance: distToSave,
      duration: trackElapsedSeconds({
        startTime: recordedTrackStartTime, now: Date.now(),
        pausedTotalMs: trackPausedTotalMs, pausedAt: trackPausedAt,
      }),
      createdAt: Date.now(),
    };
    setSavedPoints(prev => [newTrack, ...prev]);
    finishTrackUi();
    showTemporaryStatus(`Trilha "${finalName}" salva com sucesso!${anomaliesRemoved > 0 ? ` (${anomaliesRemoved} saltos anômalos removidos)` : ''}`);
  };

  const cancelTrackRecording = () => {
    if (!window.confirm('Cancelar a gravação? Todos os pontos coletados serão descartados.')) return;
    nativeTrackCancel().catch(() => {});
    finishTrackUi();
    showTemporaryStatus('Gravação cancelada.');
  };

  // Tela acesa durante a gravação (web/iPhone) + keep-alive do navegador
  // Android. No APK quem grava com a tela bloqueada é o serviço em primeiro
  // plano: sem Wake Lock (a tela pode bloquear) e sem áudio de fundo.
  // No iPhone o áudio/worker não mantém GPS em segundo plano no Safari e
  // só gastaria bateria/interferiria no áudio: lá vale o Wake Lock + aviso.
  const wakeLockRef = useRef<WakeLockController | null>(null);
  if (!wakeLockRef.current) wakeLockRef.current = new WakeLockController();
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioOscillatorRef = useRef<OscillatorNode | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const workerRef = useRef<Worker | null>(null);

  useEffect(() => {
    let activeAudio: HTMLAudioElement | null = null;
    let activeWorker: Worker | null = null;
    let activeAudioCtx: AudioContext | null = null;
    let activeOsc: OscillatorNode | null = null;
    
    async function startKeepAlive() {
      if (!isRecordingGpsTrack || isTrackPaused) return;

      // 1. Wake Lock: mantém a tela acesa gravando (libera ao
      // pausar/parar/cancelar pelo stopKeepAlive; reacende ao voltar).
      const wakeHeld = await wakeLockRef.current?.sync({
        recording: isRecordingGpsTrack,
        paused: isTrackPaused,
        visible: document.visibilityState === 'visible',
        native: isNativeApp(),
      });
      if (!isNativeApp() && !wakeHeld
        && document.visibilityState === 'visible') {
        // Sem Wake Lock (Safari antigo/modo de baixo consumo) a tela
        // pode bloquear e pausar a gravação: avisa em vez de prometer.
        setStatusMessage(
          'Não foi possível manter a tela acesa neste aparelho: se ela bloquear, '
          + 'a gravação pausa e continua ao voltar ao aplicativo.',
        );
        setTimeout(() => setStatusMessage(null), 6000);
      }

      // Áudio/worker de fundo só no navegador Android: no iPhone não
      // mantém a gravação com a tela bloqueada e no APK é desnecessário.
      if (isNativeApp() || isIOS()) return;

      // 2. Native wrapper support (Median.co / GoNative container)
      try {
        (window as any).median?.screen?.keepScreenOn?.({ enable: true });
        (window as any).gonative?.screen?.keepScreenOn?.({ enable: true });
        (window as any).median?.backgroundLocation?.start?.();
        (window as any).gonative?.backgroundLocation?.start?.();
      } catch (err) {
        console.warn("Median native bridge not present:", err);
      }
      
      // 3. Web Audio API sub-audible tone (keeps Android audio thread & WebView running in background)
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          if (ctx.state === 'suspended') {
            await ctx.resume();
          }
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(32, ctx.currentTime); // Sub-audible 32Hz
          gain.gain.setValueAtTime(0.0001, ctx.currentTime); // Microscopic volume (inaudible)
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          audioContextRef.current = ctx;
          audioOscillatorRef.current = osc;
          activeAudioCtx = ctx;
          activeOsc = osc;
          console.log("GPS Background: Web Audio API oscillator ativo.");
        }
      } catch (err) {
        console.warn("Web Audio API keepalive error:", err);
      }

      // 4. HTML5 Audio Loop + MediaSession (Registers app as active background media player on Android lockscreen)
      try {
        const audio = new Audio();
        audio.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQQAAAAAAA==';
        audio.loop = true;
        audio.volume = 0.05;
        await audio.play();
        audioRef.current = audio;
        activeAudio = audio;

        if ('mediaSession' in navigator) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: 'Gravação de Trilha GPS Ativa',
            artist: 'President Maps',
            album: 'Rastreamento Georreferenciado em Campo'
          });
          navigator.mediaSession.playbackState = 'playing';
        }
        console.log("GPS Background: MediaSession & Audio ativo.");
      } catch (err) {
        console.warn("GPS Background: Audio loop error:", err);
      }

      // 5. Background Web Worker heartbeat (Runs in worker thread, forcing hardware GPS queries every 2s)
      try {
        const workerBlob = new Blob([`
          let interval = null;
          self.onmessage = function(e) {
            if (e.data === 'start') {
              if (interval) clearInterval(interval);
              interval = setInterval(function() {
                self.postMessage('tick');
              }, 2000);
            } else if (e.data === 'stop') {
              if (interval) clearInterval(interval);
              interval = null;
            }
          };
        `], { type: 'application/javascript' });

        const workerUrl = URL.createObjectURL(workerBlob);
        const worker = new Worker(workerUrl);
        worker.onmessage = (e) => {
          if (e.data === 'tick') {
            // Force hardware GPS position query even if watchPosition entered low-power state
            if (navigator.geolocation) {
              navigator.geolocation.getCurrentPosition(
                (pos) => processGpsPosition(pos),
                (err) => console.warn("Background GPS tick query:", err.message),
                { enableHighAccuracy: true, maximumAge: 0, timeout: 3500 }
              );
            }
          }
        };
        worker.postMessage('start');
        workerRef.current = worker;
        activeWorker = worker;
        console.log("GPS Background: Web Worker GPS Heartbeat iniciado.");
      } catch (err) {
        console.warn("Worker keepalive error:", err);
      }
    }

    function stopKeepAlive() {
      // Libera o Wake Lock (pausar/parar/cancelar/sair da tela).
      void wakeLockRef.current?.release();

      // Release Median native screen keep
      try {
        (window as any).median?.screen?.keepScreenOn?.({ enable: false });
        (window as any).gonative?.screen?.keepScreenOn?.({ enable: false });
      } catch (e) {}

      // Stop Web Worker
      if (activeWorker) {
        activeWorker.postMessage('stop');
        activeWorker.terminate();
      }
      if (workerRef.current) {
        workerRef.current.postMessage('stop');
        workerRef.current.terminate();
        workerRef.current = null;
      }

      // Stop Web Audio
      if (activeOsc) {
        try { activeOsc.stop(); } catch (e) {}
      }
      if (activeAudioCtx) {
        try { activeAudioCtx.close(); } catch (e) {}
      }
      if (audioOscillatorRef.current) {
        try { audioOscillatorRef.current.stop(); } catch (e) {}
        audioOscillatorRef.current = null;
      }
      if (audioContextRef.current) {
        try { audioContextRef.current.close(); } catch (e) {}
        audioContextRef.current = null;
      }

      // Stop HTML5 Audio & MediaSession
      if (activeAudio) {
        activeAudio.pause();
      }
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if ('mediaSession' in navigator) {
        try { navigator.mediaSession.playbackState = 'none'; } catch (e) {}
      }
    }

    if (isRecordingGpsTrack && !isTrackPaused) {
      startKeepAlive();
    } else {
      stopKeepAlive();
    }

    return () => {
      stopKeepAlive();
    };
  }, [isRecordingGpsTrack, isTrackPaused]);

  // Handle visibility changes to re-acquire wake lock & trigger immediate position fix upon unlock
  useEffect(() => {
    const handleVisibility = async () => {
      if (document.visibilityState !== 'visible' && isRecordingGpsTrack
        && !isTrackPaused && !isNativeApp()) {
        // Indo para segundo plano/bloqueio na web: ao voltar, o próximo
        // ponto é retomada (sem filtro anti-salto nem distância inventada).
        trackResumeGapRef.current = true;
      }
      if (document.visibilityState === 'visible' && isRecordingGpsTrack) {
        // Reacende o Wake Lock ao voltar à página — só gravando, sem
        // pausa e fora do APK (pausado não segura a tela acesa).
        await wakeLockRef.current?.sync({
          recording: isRecordingGpsTrack,
          paused: isTrackPaused,
          visible: true,
          native: isNativeApp(),
        });
        // Query GPS hardware immediately upon phone unlock
        if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => processGpsPosition(pos),
            (err) => console.warn(err),
            { enableHighAccuracy: true, maximumAge: 0, timeout: 4000 }
          );
        }
      }
    };
    
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isRecordingGpsTrack, isTrackPaused]);

  // Tempo da trilha (desconta pausas; imune à suspensão da tela)
  useEffect(() => {
    if (!isRecordingGpsTrack) return;
    const tick = () => setRecordedTrackElapsedTime(trackElapsedSeconds({
      startTime: recordedTrackStartTime, now: Date.now(),
      pausedTotalMs: trackPausedTotalMs, pausedAt: trackPausedAt,
    }));
    tick();
    const intervalId = setInterval(tick, 1000);
    return () => clearInterval(intervalId);
  }, [isRecordingGpsTrack, recordedTrackStartTime, trackPausedTotalMs, trackPausedAt]);

  // Gravação restaurada ao reabrir (web): avisa que ela continua e que
  // vale a regra da tela acesa, em vez de retomar em silêncio.
  const restoredRecordingWarnedRef = useRef(false);
  useEffect(() => {
    if (restoredRecordingWarnedRef.current) return;
    restoredRecordingWarnedRef.current = true;
    if (isRecordingGpsTrack && !isNativeApp()) {
      trackResumeGapRef.current = true;
      setStatusMessage(
        'Gravação de trilha retomada de onde parou. No navegador ela só continua '
        + 'com o aplicativo aberto e a tela acesa.',
      );
      setTimeout(() => setStatusMessage(null), 6000);
    }
    // Só na abertura do módulo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Center map on target coordinate
  const centerOnGps = () => {
    // Toque real do usuário: momento válido para pedir a bússola no iOS.
    requestCompassPermission();
    showTemporaryStatus("Buscando localização real do smartphone...");

    if (!navigator.geolocation) {
      showTemporaryStatus("GPS não suportado neste aparelho.");
      return;
    }

    const applyPosition = (pos: GeolocationPosition, isApprox = false) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const accuracy = pos.coords.accuracy;
      setGpsCoords({ lat, lng, accuracy });
      setCenter({ lat, lng });
      setZoom(14);
      showTemporaryStatus(
        isApprox
          ? `Localizado por rede/aproximação! (Precisão: ${accuracy.toFixed(0)}m)`
          : `Localizado com sucesso! (Precisão: ${accuracy.toFixed(1)}m)`
      );
    };

    const handleFinalFallback = (err: GeolocationPositionError) => {
      console.warn(
        "GPS indisponível para centralização:",
        err?.code,
        err?.message || "Sem detalhes"
      );
      if (gpsCoords) {
        setCenter({ lat: gpsCoords.lat, lng: gpsCoords.lng });
        setZoom(14);
        showTemporaryStatus("Centralizado na última posição GPS obtida.");
      } else {
        showTemporaryStatus(geolocationErrorMessage(err));
      }
    };

    navigator.geolocation.getCurrentPosition(
      (pos) => applyPosition(pos, false),
      (err) => {
        // Code 1 = PERMISSION_DENIED: do not retry
        if (err?.code === 1) {
          handleFinalFallback(err);
          return;
        }
        // Timeout / Position unavailable: retry with network/cached location
        console.warn(
          "GPS exato indisponível, tentando localização aproximada:",
          err?.code,
          err?.message || "Sem detalhes"
        );
        navigator.geolocation.getCurrentPosition(
          (pos) => applyPosition(pos, true),
          handleFinalFallback,
          { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
        );
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
    );
  };

  // Temporary floating user prompts
  const showTemporaryStatus = (msg: string) => {
    setStatusMessage(msg);
    setTimeout(() => {
      setStatusMessage(null);
    }, 4000);
  };

  // Copiar só anuncia sucesso quando copiou de verdade (Clipboard API
  // pode faltar/recusar no Safari; o caminho clássico cobre a maioria).
  const copyWithStatus = async (text: string, successMessage: string) => {
    const copied = await copyTextToClipboard(text);
    showTemporaryStatus(copied
      ? successMessage
      : 'Não foi possível copiar automaticamente. Toque e segure no texto para copiar manualmente.');
  };

  // Copy center coordinates to clipboard formatted as DMS
  const copyCoordinates = () => {
    const latDms = decimalToDMS(center.lat, 'lat');
    const lngDms = decimalToDMS(center.lng, 'lng');
    const fullText = `${latDms}, ${lngDms}`;
    
    void copyTextToClipboard(fullText).then((copied) => {
      if (copied) {
        setCopiedText(true);
        setTimeout(() => setCopiedText(false), 2000);
      } else {
        showTemporaryStatus('Não foi possível copiar a coordenada automaticamente.');
      }
    });
  };

  // Share georeferenced map
  const handleShareMap = async (map: ImportedMap) => {
    const manualWarning = (map.manualPositioning || map.georeferenced === false)
      ? '\n\n⚠️ ATENÇÃO: mapa SEM GEORREFERENCIAMENTO — posicionado manualmente (local estimado). Não usar para navegação ou fiscalização precisa.'
      : '';
    const shareText = `Aplicações BPA - Mapa Georreferenciado\n\nNome: ${map.name}\nCoordenada Top-Left: ${map.topLeft.lat}, ${map.topLeft.lng}\nCoordenada Bottom-Right: ${map.bottomRight.lat}, ${map.bottomRight.lng}${manualWarning}\n\nAbra no aplicativo para navegar georreferenciado!`;
    
    const filename = `${map.name.replace(/\s+/g, '_')}_georef.json`;
    try {
      // Arquivo JSON importável em outro aparelho + texto com o aviso.
      // No iPhone é a folha de compartilhar; no Android/APK, download.
      const outcome = await shareOrDownloadFile(
        new Blob([JSON.stringify(map, null, 2)], { type: 'application/json;charset=utf-8' }),
        filename,
        { title: `Aplicações BPA - ${map.name}`, text: shareText, preferShare: true, native: isNativeApp() },
      );
      if (outcome === 'downloaded') {
        const copied = await copyTextToClipboard(shareText);
        showTemporaryStatus(copied
          ? "Backup JSON baixado e texto de compartilhamento copiado para a área de transferência!"
          : "Backup JSON baixado. O texto de compartilhamento não pôde ser copiado automaticamente.");
      } else {
        showTemporaryStatus(outcome === 'shared'
          ? "Opções de compartilhamento abertas!"
          : fileDeliveryMessage(outcome, filename));
      }
    } catch (e) {
      console.error(e);
      showTemporaryStatus("Erro ou compartilhamento cancelado.");
    }
  };

  // --- PARSE GEOPDF SPATIAL REFERENCES ---
  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Limpar o seletor já: importar o mesmo GeoPDF de novo (ex.: após
    // excluir o mapa) precisa disparar a importação outra vez.
    e.target.value = '';
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.pdf') && !lowerName.endsWith('.json')
      && file.type !== 'application/pdf' && file.type !== 'application/json') {
      showTemporaryStatus('Arquivo não aceito: insira um GeoPDF (.pdf) ou mapa compartilhado (.json).');
      e.target.value = '';
      return;
    }

    if (file.name.toLowerCase().endsWith('.json')) {
      showTemporaryStatus("Importando mapa compartilhado...");
      try {
        const text = await file.text();
        const sharedMap = JSON.parse(text);
        if (sharedMap && sharedMap.name && sharedMap.dataUrl && sharedMap.topLeft && sharedMap.bottomRight) {
          const newMap: ImportedMap = {
            id: sharedMap.name + '_' + Date.now(),
            name: sharedMap.name,
            dataUrl: sharedMap.dataUrl,
            width: sharedMap.width || 800,
            height: sharedMap.height || 600,
            topLeft: sharedMap.topLeft,
            bottomRight: sharedMap.bottomRight,
            georeferenced: typeof sharedMap.georeferenced === 'boolean' ? sharedMap.georeferenced : undefined,
            manualPositioning: typeof sharedMap.manualPositioning === 'boolean' ? sharedMap.manualPositioning : undefined
          };
          await dbSaveMap(newMap);
          const maps = await dbGetMaps();
          setImportedMaps(maps);
          setActiveMapIds(prev => [...new Set([...prev, newMap.id])]);
          setCenter({
            lat: newMap.topLeft.lat + (newMap.bottomRight.lat - newMap.topLeft.lat) / 2,
            lng: newMap.topLeft.lng + (newMap.bottomRight.lng - newMap.topLeft.lng) / 2
          });
          setZoom(15);
          showTemporaryStatus(newMap.manualPositioning || newMap.georeferenced === false
            ? `⚠️ Mapa '${newMap.name}' importado SEM GEORREFERENCIAMENTO — posicionado manualmente (local estimado).`
            : `Mapa compartilhado '${newMap.name}' importado do JSON!`);
          return;
        } else {
          showTemporaryStatus("Arquivo JSON de mapa inválido.");
          return;
        }
      } catch (err) {
        showTemporaryStatus("Erro ao descriptografar arquivo compartilhado.");
        return;
      }
    }

    showTemporaryStatus("Lendo arquivo GeoPDF...");

    try {
      // 1. Array buffer for metadata extraction
      const arrayBuffer = await file.arrayBuffer();
      const textDecoder = new TextDecoder('latin1');
      const pdfText = textDecoder.decode(arrayBuffer);

      // Search standard Geospatial PDF metadata
      // OGC standards often contain a /GPTS array or viewport bounds
      let parsedCorners = null;
      const gptsRegex = /\/GPTS\s*\[\s*([^\]]+)\s*\]/;
      const gptsMatch = pdfText.match(gptsRegex);
      const lptsRegex = /\/LPTS\s*\[\s*([^\]]+)\s*\]/;
      const lptsMatch = pdfText.match(lptsRegex);

      if (gptsMatch) {
        const coords = gptsMatch[1].trim().split(/\s+/).map(Number);
        if (coords.length >= 8) {
          // Typically lat0 lng0 lat1 lng1... representing Corners
          // Sort or match to corner bounds
          const lats = [coords[0], coords[2], coords[4], coords[6]];
          const lngs = [coords[1], coords[3], coords[5], coords[7]];
          
          let tlLat = Math.max(...lats);
          let brLat = Math.min(...lats);
          let tlLng = Math.min(...lngs);
          let brLng = Math.max(...lngs);

          // If LPTS exists, we can extrapolate geographical values representation across the entire PDF page 1 bounds
          if (lptsMatch) {
            const lptsCoords = lptsMatch[1].trim().split(/\s+/).map(Number);
            if (lptsCoords.length >= 8) {
              const us = [lptsCoords[0], lptsCoords[2], lptsCoords[4], lptsCoords[6]];
              const vs = [lptsCoords[1], lptsCoords[3], lptsCoords[5], lptsCoords[7]];
              
              const minU = Math.min(...us);
              const maxU = Math.max(...us);
              const minV = Math.min(...vs);
              const maxV = Math.max(...vs);

              const spanU = (maxU - minU) || 1;
              const spanV = (maxV - minV) || 1;

              const spanLng = brLng - tlLng;
              const spanLat = tlLat - brLat;

              tlLng = tlLng - (minU * (spanLng / spanU));
              brLng = brLng + ((1 - maxU) * (spanLng / spanU));

              if (lptsCoords[1] < lptsCoords[5]) {
                tlLat = tlLat + (minV * (spanLat / spanV));
                brLat = brLat - ((1 - maxV) * (spanLat / spanV));
              } else {
                tlLat = tlLat + ((1 - maxV) * (spanLat / spanV));
                brLat = brLat - (minV * (spanLat / spanV));
              }
            }
          }

          const cornersAreValid = [tlLat, brLat, tlLng, brLng].every(Number.isFinite)
            && tlLat > brLat && brLng > tlLng
            && Math.abs(tlLat) <= 90 && Math.abs(brLat) <= 90
            && Math.abs(tlLng) <= 180 && Math.abs(brLng) <= 180
            && (tlLat - brLat) < 10 && (brLng - tlLng) < 10;
          if (cornersAreValid) {
            parsedCorners = {
              topLeft: { lat: tlLat, lng: tlLng },
              bottomRight: { lat: brLat, lng: brLng }
            };
          }
        }
      }

      // No reliable georeferencing metadata: NEVER position silently.
      // Only import after explicit user confirmation, marked as manual.
      const hasGeoreferencing = !!parsedCorners;
      if (!parsedCorners) {
        const confirmedManual = window.confirm(
          '⚠️ GeoPDF SEM GEORREFERENCIAMENTO\n\n' +
          'Não foram detectados metadados confiáveis de coordenadas neste PDF.\n\n' +
          'Se continuar, o mapa será posicionado MANUALMENTE em um local estimado próximo a Rio Branco-AC e ficará marcado como "sem georreferenciamento — posicionado manualmente". ' +
          'Ele NÃO deve ser usado para navegação ou fiscalização precisa.\n\n' +
          'OK = importar posicionado manualmente\nCancelar = não importar'
        );
        if (!confirmedManual) {
          showTemporaryStatus('Importação cancelada: GeoPDF sem georreferenciamento detectado.');
          return;
        }
        parsedCorners = {
          topLeft: { lat: BASE_LAT + 0.015, lng: BASE_LNG - 0.015 },
          bottomRight: { lat: BASE_LAT - 0.015, lng: BASE_LNG + 0.015 }
        };
      }

      // 2. Render PDF to picture
      const pdfjsLib = await loadPdfJs();
      const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
      const pdf = await loadingTask.promise;
      const page = await pdf.getPage(1);

      // Escala alta com teto de canvas: página grande (A0/A1) em escala
      // 2 estoura o limite de canvas do Safari e gera imagem em branco.
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(
        2,
        4096 / Math.max(baseViewport.width, baseViewport.height),
        Math.sqrt((12 * 1024 * 1024) / Math.max(1, baseViewport.width * baseViewport.height)),
      );
      const viewport = page.getViewport({ scale });
      const offscreenCanvas = document.createElement('canvas');
      offscreenCanvas.width = viewport.width;
      offscreenCanvas.height = viewport.height;
      const ctx = offscreenCanvas.getContext('2d');

      if (!ctx) throw new Error("Falha ao inicializar renderizador");

      await page.render({
        canvasContext: ctx,
        viewport: viewport
      }).promise;

      const dataUrl = offscreenCanvas.toDataURL('image/jpeg', 0.85);

      const newMap: ImportedMap = {
        id: file.name + '_' + Date.now(),
        name: file.name.replace(/\.[^/.]+$/, ""),
        dataUrl,
        width: viewport.width,
        height: viewport.height,
        topLeft: parsedCorners.topLeft,
        bottomRight: parsedCorners.bottomRight,
        georeferenced: hasGeoreferencing,
        manualPositioning: !hasGeoreferencing
      };

      await dbSaveMap(newMap);
      const maps = await dbGetMaps();
      setImportedMaps(maps);
      setActiveMapIds(prev => [...new Set([...prev, newMap.id])]);
      
      // Navigate center to loaded map bounds
      setCenter({
        lat: parsedCorners.topLeft.lat + (parsedCorners.bottomRight.lat - parsedCorners.topLeft.lat) / 2,
        lng: parsedCorners.topLeft.lng + (parsedCorners.bottomRight.lng - parsedCorners.topLeft.lng) / 2
      });
      setZoom(15);
      showTemporaryStatus(hasGeoreferencing
        ? `Mapa Georreferenciado '${newMap.name}' importado com sucesso!`
        : `⚠️ Mapa '${newMap.name}' importado SEM GEORREFERENCIAMENTO — posicionado manualmente (local estimado).`);
    } catch (err: any) {
      console.error(err);
      showTemporaryStatus(`Erro ao importar PDF: ${err.message || err}`);
    }
  };

  // --- FOCUS MAP ON VECTOR LAYER BOUNDS ---
  const focusOnLayer = (layer: KmlData) => {
    let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
    let hasCoords = false;

    if (layer.compact) {
      [minLng, minLat, maxLng, maxLat] = layer.compact.bbox;
      hasCoords = Number.isFinite(minLng) && Number.isFinite(maxLng);
    }

    layer.features.forEach(f => {
      if (f.bbox) {
        const [bMinLng, bMinLat, bMaxLng, bMaxLat] = f.bbox;
        minLng = Math.min(minLng, bMinLng);
        maxLng = Math.max(maxLng, bMaxLng);
        minLat = Math.min(minLat, bMinLat);
        maxLat = Math.max(maxLat, bMaxLat);
        hasCoords = true;
      } else if (f.coordinates) {
        f.coordinates.forEach(pt => {
          minLat = Math.min(minLat, pt.lat);
          maxLat = Math.max(maxLat, pt.lat);
          minLng = Math.min(minLng, pt.lng);
          maxLng = Math.max(maxLng, pt.lng);
          hasCoords = true;
        });
      }
    });

    if (hasCoords) {
      setCenter({
        lat: (minLat + maxLat) / 2,
        lng: (minLng + maxLng) / 2
      });
      const dLat = Math.abs(maxLat - minLat);
      const dLng = Math.abs(maxLng - minLng);
      const maxDelta = Math.max(dLat, dLng);
      if (maxDelta < 0.03) setZoom(15);
      else if (maxDelta < 0.1) setZoom(13);
      else if (maxDelta < 0.3) setZoom(11);
      else if (maxDelta < 1.2) setZoom(9);
      else if (maxDelta < 3) setZoom(8);
      else setZoom(7);

      showTemporaryStatus(`Visualizando limites da camada '${displayLayerName(layer.name)}'`);
    }
  };


  // --- CAMADAS COMPACTAS GRANDES + CSV CAR (associação por cod_imovel) ---
  const appendVectorOrder = (id: string) => {
    try {
      const order = JSON.parse(localStorage.getItem('president_vector_order') || '[]') as string[];
      if (!order.includes(id)) {
        order.push(id);
        safeLocalStorageSet('president_vector_order', JSON.stringify(order));
      }
    } catch (e) {}
  };

  const refreshKmlLayersFromDb = async (): Promise<KmlData[]> => {
    const kmls = await dbGetKmls();
    try {
      const savedOrder = JSON.parse(localStorage.getItem('president_vector_order') || '[]') as string[];
      if (savedOrder.length > 0) {
        kmls.sort((a, b) => {
          const idxA = savedOrder.indexOf(a.id);
          const idxB = savedOrder.indexOf(b.id);
          if (idxA === -1) return 1;
          if (idxB === -1) return -1;
          return idxA - idxB;
        });
      }
    } catch (e) {}
    setKmlLayers(kmls);
    return kmls;
  };

  const importProgressReporter = (fileName: string) => {
    let lastPct = -1;
    return ({ phase, done, total }: { phase: string; done: number; total: number }) => {
      const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null;
      if (pct !== null && pct === lastPct) return;
      lastPct = pct ?? -1;
      setVectorUploadProgress(pct);
      setVectorUploadStatus(total > 0
        ? `${fileName}: ${phase} — ${done.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')} (${pct}%)`
        : `${fileName}: ${phase} — ${done.toLocaleString('pt-BR')} linhas...`);
    };
  };

  // Salva camada compacta já associando as tabelas CSV CAR guardadas
  // (fluxo CSV -> ZIP: a tabela esperava os polígonos).
  const saveCompactVectorLayer = async (params: {
    id: string;
    name: string;
    format: KmlData['format'];
    demonstrativo?: boolean;
    data: CompactLayerData;
  }): Promise<{ layer: KmlData; csvMatched: number }> => {
    const tables = await dbGetCarAttrTables().catch(() => [] as CarAttrTableRecord[]);
    let csvMatched = 0;
    let csvFileName: string | undefined;
    for (const table of tables) {
      const matched = mergeCsvIntoLayer(params.data, table.attrs);
      if (matched > 0) {
        csvMatched = matched;
        csvFileName = table.fileName;
      }
    }
    if (csvMatched > 0) {
      params.data.csvMatched = csvMatched;
      params.data.csvFileName = csvFileName;
    }
    await dbSaveCompactLayer(params.id, params.data);
    const layer: KmlData = {
      id: params.id,
      name: params.name,
      visible: true,
      color: '#eab308',
      thickness: 'grossa',
      format: params.format,
      demonstrativo: params.demonstrativo || undefined,
      compact: {
        featureCount: params.data.featureCount,
        bbox: params.data.bbox,
        csvMatched: csvMatched || undefined,
        csvFileName,
      },
      features: [],
    };
    await dbSaveKml(layer);
    appendVectorOrder(layer.id);
    compactRuntimesRef.current.set(layer.id, new CompactLayerRuntime(params.data));
    setCompactLayersVersion(v => v + 1);
    return { layer, csvMatched };
  };

  // Aplica uma tabela CSV CAR às camadas já importadas (fluxo ZIP -> CSV).
  const applyCsvTableToExistingLayers = async (
    record: CarAttrTableRecord,
  ): Promise<{ matched: number; layersTouched: number; polygonLayers: number }> => {
    const layers = await dbGetKmls();
    let matched = 0;
    let layersTouched = 0;
    let polygonLayers = 0;
    for (const layer of layers) {
      if (layer.compact) {
        polygonLayers++;
        let runtime = compactRuntimesRef.current.get(layer.id);
        if (!runtime) {
          const data = await dbGetCompactLayer(layer.id).catch(() => null);
          if (!data) continue;
          runtime = new CompactLayerRuntime(data);
          compactRuntimesRef.current.set(layer.id, runtime);
        }
        const layerMatched = mergeCsvIntoLayer(runtime.data, record.attrs);
        if (layerMatched > 0) {
          matched += layerMatched;
          layersTouched++;
          runtime.data.csvMatched = layerMatched;
          runtime.data.csvFileName = record.fileName;
          runtime.invalidateDrawCache();
          await dbSaveCompactLayer(layer.id, runtime.data);
          await dbSaveKml({
            ...layer,
            compact: { ...layer.compact, csvMatched: layerMatched, csvFileName: record.fileName },
          });
        }
      } else if (layer.features.length > 0) {
        polygonLayers++;
        const csvByCod = new Map<string, number>();
        for (let i = 0; i < record.attrs.codImovel.length; i++) {
          const cod = record.attrs.codImovel[i];
          if (cod && !csvByCod.has(cod)) csvByCod.set(cod, i);
        }
        let layerMatched = 0;
        for (const feat of layer.features) {
          const cod = feat.numCar;
          if (!cod) continue;
          const idx = csvByCod.get(cod);
          if (idx === undefined) continue;
          const display = attrDisplay(attrRowAt(record.attrs, idx));
          if (display.municipio) feat.municipio = display.municipio;
          if (display.areaHa) feat.areaHa = display.areaHa;
          if (display.moduloFiscal) feat.moduloFiscal = display.moduloFiscal;
          if (display.tipoImovel) feat.tipoImovel = display.tipoImovel;
          if (display.situacao) feat.situacao = display.condicao
            ? `${display.situacao} (${display.condicao})` : display.situacao;
          if (display.dataCadastro) feat.dataCadastro = display.dataCadastro;
          if (display.dataAtualizacao) feat.dataAtualizacao = display.dataAtualizacao;
          layerMatched++;
        }
        if (layerMatched > 0) {
          matched += layerMatched;
          layersTouched++;
          await dbSaveKml(layer);
        }
      }
    }
    if (layersTouched > 0) setCompactLayersVersion(v => v + 1);
    return { matched, layersTouched, polygonLayers };
  };

  // --- PARSE MULTI-FORMAT VECTOR FILES (.GPKG, .ZIP, .KML, .GEOJSON) ---
  const handleVectorFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setIsProcessingVectorFile(true);
    setVectorUploadProgress(null);
    const abortController = new AbortController();
    vectorImportAbortRef.current = abortController;
    const fileList: File[] = Array.from(files);
    let successCount = 0;
    const resultMessages: string[] = [];
    const errorMessages: string[] = [];
    let cancelled = false;

    try {
      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        const lowerName = file.name.toLowerCase();
        const ext = lowerName.split('.').pop() || '';
        const baseName = file.name.replace(/\.[^/.]+$/, "");
        setVectorUploadProgress(null);
        setVectorUploadStatus(`[${i + 1}/${fileList.length}] Processando ${file.name}...`);

        try {
        let isXmlGpx = ext === 'gpx' || lowerName.endsWith('.gpx.xml') || lowerName.endsWith('.gpx.txt');
        let preloadedText: string | null = null;
        if (!isXmlGpx && (ext === 'xml' || ext === 'txt' || ext === '')) {
          // Só o início do arquivo p/ detectar GPX (nada de ler tabela
          // grande inteira na memória antes de saber o formato).
          const head = await file.slice(0, 4096).text();
          if (/<gpx[\s>]/i.test(head)) {
            isXmlGpx = true;
            if (file.size <= 8 * 1024 * 1024) preloadedText = await file.text();
          }
        }

        if (ext === 'kml') {
          setVectorUploadStatus(`Lendo feições KML (${file.name})...`);
          const text = await file.text();
          const parser = new DOMParser();
          const xmlDoc = parser.parseFromString(text, "text/xml");
          
          const placemarks = xmlDoc.querySelectorAll("Placemark");
          const features: KmlData['features'] = [];

          placemarks.forEach(pm => {
            const name = pm.querySelector("name")?.textContent || "Feição Vetorial";
            const descDesc = pm.querySelector("description")?.textContent || "";

            // Look for Point
            const ptCoordsNode = pm.querySelector("Point coordinates");
            if (ptCoordsNode) {
              const coordsStr = ptCoordsNode.textContent || "";
              const parts = coordsStr.trim().split(",");
              if (parts.length >= 2) {
                const lng = parseFloat(parts[0]);
                const lat = parseFloat(parts[1]);
                if (!isNaN(lat) && !isNaN(lng)) {
                  features.push({
                    type: 'Point',
                    name,
                    description: descDesc,
                    coordinates: [{ lat, lng }]
                  });
                }
              }
            }

            // Look for LineString
            const lineCoordsNode = pm.querySelector("LineString coordinates");
            if (lineCoordsNode) {
              const coordsStr = lineCoordsNode.textContent || "";
              const pointsStr = coordsStr.trim().split(/\s+/);
              const pts: Array<{ lat: number, lng: number }> = [];
              
              pointsStr.forEach(pStr => {
                const parts = pStr.split(",");
                if (parts.length >= 2) {
                  const lng = parseFloat(parts[0]);
                  const lat = parseFloat(parts[1]);
                  if (!isNaN(lat) && !isNaN(lng)) {
                    pts.push({ lat, lng });
                  }
                }
              });

              if (pts.length > 0) {
                features.push({
                  type: 'LineString',
                  name,
                  description: descDesc,
                  coordinates: pts
                });
              }
            }

            // Look for Polygon
            const polyCoordsNode = pm.querySelector("Polygon outerBoundaryIs coordinates");
            if (polyCoordsNode) {
              const coordsStr = polyCoordsNode.textContent || "";
              const pointsStr = coordsStr.trim().split(/\s+/);
              const pts: Array<{ lat: number, lng: number }> = [];
              
              pointsStr.forEach(pStr => {
                const parts = pStr.split(",");
                if (parts.length >= 2) {
                  const lng = parseFloat(parts[0]);
                  const lat = parseFloat(parts[1]);
                  if (!isNaN(lat) && !isNaN(lng)) {
                    pts.push({ lat, lng });
                  }
                }
              });

              if (pts.length > 0) {
                features.push({
                  type: 'Polygon',
                  name,
                  description: descDesc,
                  coordinates: pts,
                  rings: [pts]
                });
              }
            }
          });

          if (features.length === 0) {
            throw new Error(`Nenhum elemento geográfico compatível encontrado no KML '${file.name}'.`);
          }

          const newKml: KmlData = {
            id: file.name + '_' + Date.now() + '_' + i,
            name: baseName,
            visible: true,
            color: '#3b82f6',
            thickness: 'grossa',
            format: 'kml',
            features
          };

          await dbSaveKml(newKml);
          appendVectorOrder(newKml.id);
          successCount++;
        } else if (isXmlGpx) {
          setVectorUploadStatus(`Lendo arquivo GPX (${file.name})...`);
          const rawText = (preloadedText ?? await file.text()).replace(/^\uFEFF/, '').trim();
          const sanitizedText = rawText.replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[\da-fA-F]+;)/g, '&amp;');

          const parser = new DOMParser();
          let xmlDoc = parser.parseFromString(rawText, "text/xml");
          if (xmlDoc.getElementsByTagName("parsererror").length > 0) {
            xmlDoc = parser.parseFromString(sanitizedText, "text/xml");
          }

          const parseCoordNum = (val: string | null | undefined): number => {
            if (!val) return NaN;
            return parseFloat(val.trim().replace(',', '.'));
          };

          const escapeHtml = (val: string): string =>
            val
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;');

          const computeCoordsBbox = (pts: Array<{ lat: number; lng: number }>): [number, number, number, number] => {
            let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
            for (const pt of pts) {
              if (pt.lng < minLng) minLng = pt.lng;
              if (pt.lat < minLat) minLat = pt.lat;
              if (pt.lng > maxLng) maxLng = pt.lng;
              if (pt.lat > maxLat) maxLat = pt.lat;
            }
            return [minLng, minLat, maxLng, maxLat];
          };

          const buildGpxDesc = (desc: string, cmt: string, ele?: string, time?: string): string => {
            const parts: string[] = [];
            if (desc) parts.push(`<div><b>Descrição:</b> ${escapeHtml(desc)}</div>`);
            if (cmt && cmt !== desc) parts.push(`<div><b>Comentário:</b> ${escapeHtml(cmt)}</div>`);
            if (ele) parts.push(`<div><b>Altitude:</b> ${escapeHtml(ele)} m</div>`);
            if (time) parts.push(`<div><b>Data/Hora:</b> ${escapeHtml(time)}</div>`);
            return parts.join('');
          };

          const features: KmlData['features'] = [];

          if (xmlDoc.getElementsByTagName("parsererror").length === 0) {
            const getXmlElements = (parent: Document | Element, tagName: string): Element[] => {
              const all = Array.from(parent.getElementsByTagName('*'));
              return all.filter(el => (el.localName || el.tagName).toLowerCase() === tagName.toLowerCase());
            };

            const getDirectChildText = (parent: Element, tagName: string): string => {
              const children = Array.from(parent.children);
              const match = children.find(
                el => (el.localName || el.tagName).toLowerCase() === tagName.toLowerCase()
              );
              return match?.textContent?.trim() || '';
            };

            // 1. Waypoints (<wpt>)
            const wpts = getXmlElements(xmlDoc, 'wpt');
            wpts.forEach((wpt, idx) => {
              const lat = parseCoordNum(wpt.getAttribute('lat'));
              const lng = parseCoordNum(wpt.getAttribute('lon') || wpt.getAttribute('lng'));
              if (!isNaN(lat) && !isNaN(lng)) {
                const name = getDirectChildText(wpt, 'name') || `Ponto GPX #${idx + 1}`;
                const desc = getDirectChildText(wpt, 'desc');
                const cmt = getDirectChildText(wpt, 'cmt');
                const ele = getDirectChildText(wpt, 'ele');
                const time = getDirectChildText(wpt, 'time');
                features.push({
                  type: 'Point',
                  name,
                  description: buildGpxDesc(desc, cmt, ele, time),
                  coordinates: [{ lat, lng }],
                  bbox: [lng, lat, lng, lat]
                });
              }
            });

            // 2. Tracks (<trk> -> <trkseg> -> <trkpt>)
            const trks = getXmlElements(xmlDoc, 'trk');
            trks.forEach((trk, trkIdx) => {
              const trkName = getDirectChildText(trk, 'name') || `Trilha GPX #${trkIdx + 1}`;
              const trkDesc = getDirectChildText(trk, 'desc');
              const trkCmt = getDirectChildText(trk, 'cmt');
              const segs = getXmlElements(trk, 'trkseg');
              const pointContainers = segs.length > 0 ? segs : [trk];

              pointContainers.forEach((container, segIdx) => {
                const trkpts = getXmlElements(container, 'trkpt');
                const pts: Array<{ lat: number; lng: number }> = [];
                trkpts.forEach(pt => {
                  const lat = parseCoordNum(pt.getAttribute('lat'));
                  const lng = parseCoordNum(pt.getAttribute('lon') || pt.getAttribute('lng'));
                  if (!isNaN(lat) && !isNaN(lng)) {
                    pts.push({ lat, lng });
                  }
                });

                if (pts.length >= 2) {
                  const segName = pointContainers.length > 1 ? `${trkName} (Trecho ${segIdx + 1})` : trkName;
                  features.push({
                    type: 'LineString',
                    name: segName,
                    description: buildGpxDesc(trkDesc, trkCmt),
                    coordinates: pts,
                    bbox: computeCoordsBbox(pts)
                  });
                } else if (pts.length === 1) {
                  features.push({
                    type: 'Point',
                    name: trkName,
                    description: buildGpxDesc(trkDesc, trkCmt),
                    coordinates: pts,
                    bbox: computeCoordsBbox(pts)
                  });
                }
              });
            });

            // 3. Routes (<rte> -> <rtept>)
            const rtes = getXmlElements(xmlDoc, 'rte');
            rtes.forEach((rte, rteIdx) => {
              const rteName = getDirectChildText(rte, 'name') || `Rota GPX #${rteIdx + 1}`;
              const rteDesc = getDirectChildText(rte, 'desc');
              const rteCmt = getDirectChildText(rte, 'cmt');
              const rtepts = getXmlElements(rte, 'rtept');
              const pts: Array<{ lat: number; lng: number }> = [];

              rtepts.forEach(pt => {
                const lat = parseCoordNum(pt.getAttribute('lat'));
                const lng = parseCoordNum(pt.getAttribute('lon') || pt.getAttribute('lng'));
                if (!isNaN(lat) && !isNaN(lng)) {
                  pts.push({ lat, lng });
                }
              });

              if (pts.length >= 2) {
                features.push({
                  type: 'LineString',
                  name: rteName,
                  description: buildGpxDesc(rteDesc, rteCmt),
                  coordinates: pts,
                  bbox: computeCoordsBbox(pts)
                });
              } else if (pts.length === 1) {
                features.push({
                  type: 'Point',
                  name: rteName,
                  description: buildGpxDesc(rteDesc, rteCmt),
                  coordinates: pts,
                  bbox: computeCoordsBbox(pts)
                });
              }
            });
          } else {
            // Resilient regex fallback for non-strict GPX XML exported by older GPS tools
            const extractTag = (block: string, tag: string): string => {
              const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
              return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() : '';
            };
            const extractCoords = (attrs: string): { lat: number; lng: number } | null => {
              const latM = attrs.match(/lat=["']([^"']+)["']/i);
              const lonM = attrs.match(/(?:lon|lng)=["']([^"']+)["']/i);
              if (!latM || !lonM) return null;
              const lat = parseCoordNum(latM[1]);
              const lng = parseCoordNum(lonM[1]);
              return !isNaN(lat) && !isNaN(lng) ? { lat, lng } : null;
            };

            const wptRegex = /<wpt\b([^>]*)(?:\/>|>([\s\S]*?)<\/wpt>)/gi;
            let wMatch: RegExpExecArray | null;
            let wIdx = 0;
            while ((wMatch = wptRegex.exec(rawText)) !== null) {
              const coord = extractCoords(wMatch[1]);
              if (coord) {
                const body = wMatch[2] || '';
                wIdx++;
                features.push({
                  type: 'Point',
                  name: extractTag(body, 'name') || `Ponto GPX #${wIdx}`,
                  description: buildGpxDesc(extractTag(body, 'desc'), extractTag(body, 'cmt'), extractTag(body, 'ele'), extractTag(body, 'time')),
                  coordinates: [coord],
                  bbox: [coord.lng, coord.lat, coord.lng, coord.lat]
                });
              }
            }

            const trkRegex = /<trk\b[^>]*>([\s\S]*?)<\/trk>/gi;
            let tMatch: RegExpExecArray | null;
            let tIdx = 0;
            while ((tMatch = trkRegex.exec(rawText)) !== null) {
              tIdx++;
              const trkBody = tMatch[1];
              const trkName = extractTag(trkBody, 'name') || `Trilha GPX #${tIdx}`;
              const pts: Array<{ lat: number; lng: number }> = [];
              const ptRegex = /<trkpt\b([^>]*)(?:\/>|>[\s\S]*?<\/trkpt>)/gi;
              let pMatch: RegExpExecArray | null;
              while ((pMatch = ptRegex.exec(trkBody)) !== null) {
                const coord = extractCoords(pMatch[1]);
                if (coord) pts.push(coord);
              }
              if (pts.length >= 2) {
                features.push({
                  type: 'LineString',
                  name: trkName,
                  description: buildGpxDesc(extractTag(trkBody, 'desc'), extractTag(trkBody, 'cmt')),
                  coordinates: pts,
                  bbox: computeCoordsBbox(pts)
                });
              }
            }

            const rteRegex = /<rte\b[^>]*>([\s\S]*?)<\/rte>/gi;
            let rMatch: RegExpExecArray | null;
            let rIdx = 0;
            while ((rMatch = rteRegex.exec(rawText)) !== null) {
              rIdx++;
              const rteBody = rMatch[1];
              const rteName = extractTag(rteBody, 'name') || `Rota GPX #${rIdx}`;
              const pts: Array<{ lat: number; lng: number }> = [];
              const ptRegex = /<rtept\b([^>]*)(?:\/>|>[\s\S]*?<\/rtept>)/gi;
              let pMatch: RegExpExecArray | null;
              while ((pMatch = ptRegex.exec(rteBody)) !== null) {
                const coord = extractCoords(pMatch[1]);
                if (coord) pts.push(coord);
              }
              if (pts.length >= 2) {
                features.push({
                  type: 'LineString',
                  name: rteName,
                  description: buildGpxDesc(extractTag(rteBody, 'desc'), extractTag(rteBody, 'cmt')),
                  coordinates: pts,
                  bbox: computeCoordsBbox(pts)
                });
              }
            }
          }

          if (features.length === 0) {
            throw new Error(`Nenhum ponto, rota ou trilha compatível encontrado no arquivo GPX '${file.name}'.`);
          }

          const newGpx: KmlData = {
            id: file.name + '_' + Date.now() + '_' + i,
            name: baseName,
            visible: true,
            color: '#3b82f6',
            thickness: 'grossa',
            format: 'gpx',
            features
          };

          await dbSaveKml(newGpx);
          appendVectorOrder(newGpx.id);
          successCount++;

          if (fileList.length === 1 && features.length > 0) {
            focusOnLayer(newGpx);
          }
        } else if (ext === 'zip') {
          // Shapefile ZIP: parser em streaming (só campos essenciais do
          // DBF, geometria quantizada, índice espacial) — base CAR com
          // dezenas de milhares de polígonos sem travar o celular.
          setVectorUploadStatus(`Lendo shapefile (${file.name})...`);
          try {
            const parsed = await parseShapefileZip(file, file.name, {
              signal: abortController.signal,
              onProgress: importProgressReporter(file.name),
            });
            const isDemonstrative = isDemonstrativeLayerName(file.name)
              || isDemonstrativeLayerName(parsed.layerName);
            setVectorUploadStatus(`Salvando camada (${file.name})...`);
            const { layer, csvMatched } = await saveCompactVectorLayer({
              id: file.name + '_' + Date.now() + '_' + i,
              name: isDemonstrative ? displayLayerName(baseName) : baseName,
              format: 'zip',
              demonstrativo: isDemonstrative,
              data: parsed.data,
            });
            successCount++;
            resultMessages.push(
              `Camada '${displayLayerName(layer.name)}': ${parsed.data.featureCount.toLocaleString('pt-BR')} polígonos desenhados no mapa` +
              (csvMatched > 0
                ? `, com atributos do CSV associados a ${csvMatched.toLocaleString('pt-BR')} imóveis por cod_imovel.`
                : '.'),
            );
            if (fileList.length === 1) focusOnLayer(layer);
          } catch (zipErr: any) {
            // Aparelho sem DecompressionStream: ZIP pequeno ainda entra
            // pelo caminho antigo; ZIP grande recebe erro claro.
            if (zipErr?.code === 'ZIP_NAO_SUPORTADO' && file.size <= 12 * 1024 * 1024) {
              const result = await parseUploadedFile(file);
              const features = convertSicarPropertiesToFeatures(result.properties);
              if (features.length === 0) throw zipErr;
              const isDemonstrative = result.info.demonstrativo === true
                || isDemonstrativeLayerName(file.name)
                || isDemonstrativeLayerName(result.info.layerName);
              const newLayer: KmlData = {
                id: file.name + '_' + Date.now() + '_' + i,
                name: isDemonstrative ? displayLayerName(baseName) : baseName,
                visible: true,
                color: '#eab308',
                thickness: 'grossa',
                format: 'zip',
                demonstrativo: isDemonstrative || undefined,
                features,
              };
              await dbSaveKml(newLayer);
              appendVectorOrder(newLayer.id);
              successCount++;
              if (fileList.length === 1) focusOnLayer(newLayer);
            } else {
              throw zipErr;
            }
          }
        } else if (ext === 'gpkg' || ext === 'geojson' || ext === 'json') {
          setVectorUploadStatus(`Carregando banco geoespacial ${ext.toUpperCase()} (${file.name})...`);
          const result = await parseUploadedFile(file);
          if (result.properties.length === 0) {
            throw new Error(`Nenhuma delimitação de imóvel compatível encontrada no arquivo '${file.name}'.`);
          }
          const isDemonstrative = result.info.demonstrativo === true
            || isDemonstrativeLayerName(file.name)
            || isDemonstrativeLayerName(result.info.layerName);
          const layerId = file.name + '_' + Date.now() + '_' + i;
          const layerName = isDemonstrative ? displayLayerName(baseName) : baseName;

          if (result.properties.length >= 1000) {
            // Camada grande: mesma forma compacta do shapefile (índice,
            // desenho só da área visível, persistência enxuta).
            const data = await compactFromRings(
              result.properties.map(prop => ({
                rings: extractRingsFromGeometry(prop.geometry),
                attr: sicarPropertyToAttrRow(prop),
              })),
              { signal: abortController.signal, onProgress: importProgressReporter(file.name) },
            );
            const { layer, csvMatched } = await saveCompactVectorLayer({
              id: layerId,
              name: layerName,
              format: ext === 'gpkg' ? 'gpkg' : 'geojson',
              demonstrativo: isDemonstrative,
              data,
            });
            successCount++;
            resultMessages.push(
              `Camada '${displayLayerName(layer.name)}': ${data.featureCount.toLocaleString('pt-BR')} polígonos desenhados no mapa` +
              (csvMatched > 0
                ? `, com atributos do CSV associados a ${csvMatched.toLocaleString('pt-BR')} imóveis por cod_imovel.`
                : '.'),
            );
            if (fileList.length === 1) focusOnLayer(layer);
          } else {
            const features = convertSicarPropertiesToFeatures(result.properties);
            if (features.length === 0) {
              throw new Error(`Nenhuma delimitação de imóvel compatível encontrada no arquivo '${file.name}'.`);
            }
            const newLayer: KmlData = {
              id: layerId,
              name: layerName,
              visible: true,
              color: '#eab308',
              thickness: 'grossa',
              format: ext === 'gpkg' ? 'gpkg' : 'geojson',
              demonstrativo: isDemonstrative || undefined,
              features,
            };
            await dbSaveKml(newLayer);
            appendVectorOrder(newLayer.id);
            successCount++;
            if (fileList.length === 1) focusOnLayer(newLayer);
          }
        } else if (ext === 'csv' || ext === 'txt') {
          // Tabela CAR (cod_imovel;...): atributos sem geometria, associados
          // aos polígonos por cod_imovel. Lista simples CAR;PROPRIETARIO
          // continua entrando como vínculo de titular (comportamento antigo).
          setVectorUploadStatus(`Lendo tabela (${file.name})...`);
          try {
            const parsedCsv = await parseCarCsv(file, file.name, {
              signal: abortController.signal,
              onProgress: importProgressReporter(file.name),
            });
            const record: CarAttrTableRecord = {
              id: 'car_csv_' + file.name,
              fileName: file.name,
              importedAt: Date.now(),
              count: parsedCsv.count,
              attrs: parsedCsv.attrs,
            };
            await dbSaveCarAttrTable(record);
            setCarAttrTables(await dbGetCarAttrTables().catch(() => [record]));
            const applied = await applyCsvTableToExistingLayers(record);
            if (applied.matched > 0) {
              successCount++;
              resultMessages.push(
                `Tabela CSV associada aos polígonos: ${applied.matched.toLocaleString('pt-BR')} imóveis atualizados por cod_imovel (${parsedCsv.count.toLocaleString('pt-BR')} linhas lidas). Toque num polígono para ver os dados.`,
              );
            } else if (applied.polygonLayers === 0) {
              resultMessages.push(
                `Tabela CSV guardada (${parsedCsv.count.toLocaleString('pt-BR')} linhas), mas ela não tem geometria: nada foi desenhado. Importe agora o ZIP shapefile dos polígonos que os atributos serão associados automaticamente por cod_imovel.`,
              );
            } else {
              resultMessages.push(
                `Tabela CSV guardada (${parsedCsv.count.toLocaleString('pt-BR')} linhas), mas nenhum cod_imovel coincidiu com as camadas de polígonos já importadas. Se importar o shapefile correspondente, a associação será feita automaticamente.`,
              );
            }
          } catch (csvErr: any) {
            if (csvErr instanceof CsvWithoutCodError) {
              const text = await file.text();
              const importedCount = importCustomOwnersCsv(text);
              if (importedCount === 0) throw csvErr;
              successCount++;
              resultMessages.push(`${importedCount} proprietário(s) vinculados ao CAR a partir de ${file.name}!`);
            } else {
              throw csvErr;
            }
          }
        } else {
          throw new Error(`Formato .${ext} não suportado. Por favor, envie arquivos .gpkg, .zip (shapefile), .kml, .gpx, .geojson ou tabela .csv/.txt.`);
        }
        } catch (fileErr: any) {
          if (fileErr instanceof ImportCancelledError || abortController.signal.aborted) {
            cancelled = true;
            break;
          }
          console.error("Erro na importação de arquivo vetorial:", fileErr);
          errorMessages.push(`${file.name}: ${fileErr.message || 'Falha ao processar arquivo'}`);
        }
      }

      await refreshKmlLayersFromDb();
      if (cancelled) {
        showTemporaryStatus('Importação cancelada. Nenhuma camada parcial foi salva.');
      } else if (errorMessages.length > 0) {
        showTemporaryStatus(
          (resultMessages.length > 0 ? resultMessages.join(' ') + ' ' : '') +
          'Erro: ' + errorMessages.join(' '),
        );
      } else if (resultMessages.length > 0) {
        showTemporaryStatus(resultMessages.join(' '));
      } else {
        showTemporaryStatus(`Sucesso! ${successCount} camada(s) vetorial(is) adicionada(s) ao mapa.`);
      }
    } catch (err: any) {
      console.error("Erro na importação de arquivo vetorial:", err);
      showTemporaryStatus(`Erro: ${err.message || 'Falha ao processar arquivo'}`);
    } finally {
      vectorImportAbortRef.current = null;
      setIsProcessingVectorFile(false);
      setVectorUploadStatus(null);
      setVectorUploadProgress(null);
      if (e.target) e.target.value = '';
    }
  };

  // --- SYNC CAR LAYERS FROM SICAR MODULE STORAGE ---
  const handleSyncFromSicar = async () => {
    setIsProcessingVectorFile(true);
    setVectorUploadStatus("Buscando camadas salvas no módulo CAR...");
    try {
      const sicarLayers = await getStoredLayers();
      if (!sicarLayers || sicarLayers.length === 0) {
        showTemporaryStatus("Nenhuma camada armazenada no módulo CAR. Importe arquivos .gpkg ou .zip!");
        return;
      }

      let addedCount = 0;
      for (const sl of sicarLayers) {
        const existing = kmlLayers.some(k => k.id === sl.id
          || k.name === (sl.layerName || sl.fileName)
          || k.name === displayLayerName(sl.layerName || sl.fileName));
        if (existing) continue;

        if (sl.properties.length > 0) {
          const isDemonstrative = (sl as any).demonstrativo === true
            || isDemonstrativeLayerName(sl.layerName)
            || isDemonstrativeLayerName(sl.fileName)
            || isDemonstrativeLayerName(sl.id);
          const rawLayerName = sl.layerName || sl.fileName.replace(/\.[^/.]+$/, "");
          const layerId = sl.id || (sl.layerName + '_' + Date.now());
          const layerName = isDemonstrative ? displayLayerName(rawLayerName) : rawLayerName;
          const format = sl.fileName.toLowerCase().endsWith('.gpkg') ? 'gpkg' : 'zip';
          if (sl.properties.length >= 1000) {
            const data = await compactFromRings(sl.properties.map(prop => ({
              rings: extractRingsFromGeometry(prop.geometry),
              attr: sicarPropertyToAttrRow(prop),
            })));
            await saveCompactVectorLayer({
              id: layerId, name: layerName, format,
              demonstrativo: isDemonstrative, data,
            });
          } else {
            const features = convertSicarPropertiesToFeatures(sl.properties);
            if (features.length === 0) continue;
            const newLayer: KmlData = {
              id: layerId,
              name: layerName,
              visible: true,
              color: '#eab308',
              thickness: 'grossa',
              format,
              demonstrativo: isDemonstrative || undefined,
              features
            };
            await dbSaveKml(newLayer);
            appendVectorOrder(newLayer.id);
          }
          addedCount++;
        }
      }

      const updated = await refreshKmlLayersFromDb();

      if (addedCount > 0) {
        showTemporaryStatus(`${addedCount} camada(s) do CAR sincronizada(s) para o mapa!`);
        if (updated.length > 0) {
          focusOnLayer(updated[updated.length - 1]);
        }
      } else {
        showTemporaryStatus("Todas as camadas do módulo CAR já estão ativas nas Camadas Vetoriais.");
      }
    } catch (err: any) {
      console.error("Erro na sincronização CAR:", err);
      showTemporaryStatus(`Falha na sincronização: ${err.message || err}`);
    } finally {
      setIsProcessingVectorFile(false);
      setVectorUploadStatus(null);
    }
  };

  // --- LOAD DEMONSTRATIVE ACRE CAR BASE ---
  const handleLoadDemoAcre = async () => {
    setIsProcessingVectorFile(true);
    setVectorUploadStatus("Carregando base DEMONSTRATIVA do Acre (exemplo sintético, NÃO OFICIAL)...");
    try {
      const demo = getPreloadedAcreBase();
      const features = convertSicarPropertiesToFeatures(demo.properties);
      const newLayer: KmlData = {
        id: 'demo_acre_car_' + Date.now(),
        name: displayLayerName(demo.info.layerName),
        visible: true,
        color: '#eab308', // Amber gold
        thickness: 'grossa',
        format: 'zip',
        demonstrativo: true,
        features
      };
      await dbSaveKml(newLayer);
      appendVectorOrder(newLayer.id);
      await refreshKmlLayersFromDb();
      setCenter({ lat: -8.607189, lng: -69.788186 });
      setZoom(13.5);
      showTemporaryStatus(`⚠️ Base DEMONSTRATIVA (NÃO OFICIAL) carregada: ${features.length} delimitações de exemplo sintético. Não usar para fiscalização.`);
    } catch (err: any) {
      showTemporaryStatus(`Erro ao carregar base: ${err.message || err}`);
    } finally {
      setIsProcessingVectorFile(false);
      setVectorUploadStatus(null);
    }
  };

  const removeMap = async (id: string, name: string) => {
    await dbDeleteMap(id);
    const maps = await dbGetMaps();
    setImportedMaps(maps);
    setActiveMapIds(prev => prev.filter(mid => mid !== id));
    mapImageCache.current.delete(id);
    showTemporaryStatus(`Mapa "${name}" excluído.`);
  };

  const removeKml = async (id: string, name: string) => {
    await dbDeleteKml(id);
    // Camada compacta: apaga também geometria/atributos guardados.
    await dbDeleteCompactLayer(id).catch(() => {});
    compactRuntimesRef.current.delete(id);
    try {
      const order = JSON.parse(localStorage.getItem('president_vector_order') || '[]') as string[];
      safeLocalStorageSet('president_vector_order', JSON.stringify(order.filter(o => o !== id)));
    } catch (e) {}
    await refreshKmlLayersFromDb();
    showTemporaryStatus(`Camada vetorial "${displayLayerName(name)}" excluída.`);
  };

  const changeKmlOpacity = async (id: string, opacity: number) => {
    const updated = kmlLayers.map(k => {
      if (k.id === id) {
        dbSaveKml({ ...k, opacity }).catch(() => {
          showTemporaryStatus('Não foi possível salvar a opacidade da camada neste aparelho.');
        });
        return { ...k, opacity };
      }
      return k;
    });
    setKmlLayers(updated);
  };

  // Subir/Descer na sobreposição (última da lista desenha por cima).
  const moveVectorLayer = (index: number, direction: 'up' | 'down') => {
    const target = direction === 'up' ? index + 1 : index - 1;
    if (index < 0 || index >= kmlLayers.length || target < 0 || target >= kmlLayers.length) return;
    const reordered = [...kmlLayers];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved);
    setKmlLayers(reordered);
    try {
      safeLocalStorageSet('president_vector_order', JSON.stringify(reordered.map(k => k.id)));
    } catch (e) {}
    triggerRedraw();
    showTemporaryStatus(
      `Camada "${displayLayerName(moved.name)}" ${direction === 'up' ? 'subiu (mais por cima)' : 'desceu (mais para trás)'} na sobreposição.`,
    );
  };

  // Compartilhar camada vetorial: KML quando a camada é exportável no
  // celular; camada gigante compartilha resumo (gerar KML de dezenas de
  // milhares de polígonos travaria/estouraria o compartilhamento).
  const shareVectorLayer = async (layer: KmlData) => {
    const count = layerFeatureCount(layer);
    const escapeXml = (v: string) => v
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const demonstrativeWarning = (layer.demonstrativo === true
      || isDemonstrativeLayerName(layer.name) || isDemonstrativeLayerName(layer.id))
      ? '\n\n⚠️ ATENÇÃO: base DEMONSTRATIVA — NÃO OFICIAL (dados sintéticos de exemplo). Não usar para fiscalização.'
      : '';

    if (count > 3000) {
      const bbox = layer.compact?.bbox;
      const shareText = `Aplicações BPA - Camada Vetorial\n\nNome: ${displayLayerName(layer.name)}\nFormato: ${(layer.format || 'vetorial').toUpperCase()}\nFeições: ${count.toLocaleString('pt-BR')} polígonos` +
        (bbox ? `\nÁrea: lng ${bbox[0].toFixed(4)} a ${bbox[2].toFixed(4)}, lat ${bbox[1].toFixed(4)} a ${bbox[3].toFixed(4)}` : '') +
        (layer.compact?.csvMatched ? `\nAtributos CSV associados: ${layer.compact.csvMatched.toLocaleString('pt-BR')} imóveis` : '') +
        `\n\nCamada grande demais para exportar em KML pelo celular; compartilhe o arquivo original (ZIP/CSV) para importar em outro aparelho.${demonstrativeWarning}`;
      try {
        if (navigator.share) {
          await navigator.share({ title: `Aplicações BPA - ${displayLayerName(layer.name)}`, text: shareText });
          showTemporaryStatus('Opções de compartilhamento abertas!');
        } else {
          const copied = await copyTextToClipboard(shareText);
          showTemporaryStatus(copied
            ? 'Resumo da camada copiado para a área de transferência.'
            : 'Não foi possível compartilhar nem copiar o resumo da camada.');
        }
      } catch (e: any) {
        if (e?.name === 'AbortError') {
          showTemporaryStatus('Compartilhamento cancelado.');
        } else {
          const copied = await copyTextToClipboard(shareText);
          showTemporaryStatus(copied
            ? 'Resumo da camada copiado para a área de transferência.'
            : 'Não foi possível compartilhar nem copiar o resumo da camada.');
        }
      }
      return;
    }

    const placemarks: string[] = [];
    const pushPlacemark = (
      name: string,
      description: string,
      rings: Array<Array<{ lat: number; lng: number }>>,
    ) => {
      if (rings.length === 0) return;
      const polygons = rings.map(ring =>
        `<Polygon><outerBoundaryIs><LinearRing><coordinates>${ring.map(pt => `${pt.lng},${pt.lat},0`).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon>`,
      ).join('');
      placemarks.push(
        `<Placemark><name>${escapeXml(name)}</name>` +
        (description ? `<description>${escapeXml(description)}</description>` : '') +
        (rings.length > 1 ? `<MultiGeometry>${polygons}</MultiGeometry>` : polygons) +
        `</Placemark>`,
      );
    };

    if (layer.compact) {
      const runtime = compactRuntimesRef.current.get(layer.id);
      if (!runtime) {
        showTemporaryStatus('Camada ainda carregando; tente compartilhar em instantes.');
        return;
      }
      for (let i = 0; i < runtime.data.featureCount; i++) {
        const row = attrRowAt(runtime.data.attrs, i);
        const display = attrDisplay(row);
        const descLines = [
          display.numCar ? `Nº CAR: ${display.numCar}` : '',
          display.municipio ? `Município: ${display.municipio}` : '',
          display.areaHa ? `Área: ${display.areaHa}` : '',
          display.situacao ? `Situação: ${display.situacao}` : '',
          display.proprietario ? `Titular: ${display.proprietario}` : '',
        ].filter(Boolean).join('\n');
        pushPlacemark(
          display.numCar || row.nomeImovel || `Imóvel Rural #${i + 1}`,
          descLines + demonstrativeWarning,
          runtime.featureRings(i),
        );
      }
    } else {
      for (const feat of layer.features) {
        const rings = (feat.rings && feat.rings.length > 0) ? feat.rings : [feat.coordinates];
        pushPlacemark(feat.name, demonstrativeWarning.trim(), rings);
      }
    }

    const kml = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n    <name>${escapeXml(displayLayerName(layer.name))}</name>\n    ${placemarks.join('\n    ')}\n  </Document>\n</kml>`;
    await triggerKmlShareOrDownload(
      kml,
      `${displayLayerName(layer.name).replace(/[^\w-]+/g, '_')}.kml`,
      displayLayerName(layer.name),
    );
  };

  const removeCarAttrTable = async (id: string, fileName: string) => {
    await dbDeleteCarAttrTable(id).catch(() => {});
    setCarAttrTables(await dbGetCarAttrTables().catch(() => []));
    showTemporaryStatus(`Tabela CSV "${fileName}" excluída. Os atributos já associados aos polígonos permanecem na camada.`);
  };

  const toggleKmlVisible = async (id: string) => {
    const updated = kmlLayers.map(k => {
      if (k.id === id) {
        const nextVis = !k.visible;
        dbSaveKml({ ...k, visible: nextVis });
        return { ...k, visible: nextVis };
      }
      return k;
    });
    setKmlLayers(updated);
  };

  const changeKmlColor = async (id: string, color: string) => {
    const updated = kmlLayers.map(k => {
      if (k.id === id) {
        dbSaveKml({ ...k, color });
        return { ...k, color };
      }
      return k;
    });
    setKmlLayers(updated);
  };

  const changeKmlThickness = async (id: string, thickness: 'grossa' | 'media' | 'fina') => {
    const updated = kmlLayers.map(k => {
      if (k.id === id) {
        dbSaveKml({ ...k, thickness });
        return { ...k, thickness };
      }
      return k;
    });
    setKmlLayers(updated);
  };

  // Permanent warning seals shown over the map (simulation / demonstrative
  // base / manually positioned map must never look like operational data).
  const hasActiveDemonstrativeLayer = kmlLayers.some(k => k.visible
    && (k.demonstrativo === true || isDemonstrativeLayerName(k.name) || isDemonstrativeLayerName(k.id)));
  const hasActiveManualMap = importedMaps.some(m => activeMapIds.includes(m.id)
    && (m.manualPositioning === true || m.georeferenced === false));

  // Convert decimal coordinates of the fixed crosshair target center point to DMS text
  const dmsLat = decimalToDMS(center.lat, 'lat');
  const dmsLng = decimalToDMS(center.lng, 'lng');

  return (
    <div className="relative h-[100dvh] w-full bg-military-900 text-military-100 font-sans overflow-hidden select-none flex flex-col">
      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes marquee {
          0% { transform: translate3d(0, 0, 0); }
          100% { transform: translate3d(-33.333%, 0, 0); }
        }
      `}} />
      
      {/* 1. COMPACT TOP-LEFT BACK CONTROL */}
      <div className="absolute top-[calc(0.75rem+env(safe-area-inset-top,0px))] left-3 z-40 pointer-events-none">
        <button 
          onClick={onBack}
          className="pointer-events-auto h-9 px-2.5 bg-military-800/95 border border-military-700/80 rounded-xl hover:bg-military-700 hover:border-military-500 transition-all flex items-center gap-1.5 group backdrop-blur-md shadow-lg cursor-pointer"
          id="btn-back-pm"
        >
          <ChevronLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform text-military-300 shrink-0" />
          <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-military-200">Voltar</span>
        </button>
      </div>

      {/* 2. CORE CANVAS INTERACTION PLANE */}
      <div 
        ref={containerRef}
        className="flex-grow w-full relative touch-none"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUpOrLeave}
        onMouseLeave={handleMouseUpOrLeave}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        <canvas 
          ref={canvasRef}
          width={dimensions.width}
          height={dimensions.height}
          className="absolute inset-0 cursor-grab active:cursor-grabbing w-full h-full touch-none"
          id="pm-gis-canvas"
        />

        {/* Permanent warning seals (not inside any panel) */}
        {(hasActiveDemonstrativeLayer || hasActiveManualMap) && (
          <div className="absolute top-[calc(0.75rem+env(safe-area-inset-top,0px))] left-1/2 -translate-x-1/2 z-40 flex flex-col items-center gap-1 pointer-events-none max-w-[92vw]">
            {hasActiveDemonstrativeLayer && (
              <div className="bg-amber-500/95 border border-amber-200 text-zinc-950 text-center rounded-lg px-3 py-1.5 shadow-2xl">
                <div className="font-sans text-[11px] font-black uppercase tracking-wider leading-tight">⚠️ Base CAR DEMONSTRATIVA — NÃO OFICIAL</div>
                <div className="font-mono text-[8px] font-bold uppercase tracking-wider leading-tight">Dados sintéticos de exemplo • Não usar para fiscalização</div>
              </div>
            )}
            {hasActiveManualMap && (
              <div className="bg-orange-600/95 border border-orange-300 text-white text-center rounded-lg px-3 py-1.5 shadow-2xl">
                <div className="font-sans text-[11px] font-black uppercase tracking-wider leading-tight">⚠️ Mapa sem georreferenciamento</div>
                <div className="font-mono text-[8px] font-bold uppercase tracking-wider leading-tight">Posicionado manualmente • Local estimado</div>
              </div>
            )}
          </div>
        )}

        {/* Mira central menor, fina e discreta, sempre exibida: marca a
            coordenada mostrada no campo MIRA embaixo. */}
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none flex items-center justify-center z-20">
          <svg width="18" height="18" viewBox="0 0 100 100" className="drop-shadow-[0_1px_1.5px_rgba(0,0,0,0.55)] select-none">
            <circle cx="50" cy="50" r="5" fill="#0e9f6e" stroke="white" strokeWidth="2.5" />
            <circle cx="50" cy="50" r="26" stroke="white" strokeWidth="4" fill="none" opacity="0.85" />
            <circle cx="50" cy="50" r="26" stroke="#14707f" strokeWidth="2" fill="none" />
            <line x1="50" y1="6" x2="50" y2="18" stroke="white" strokeWidth="4" strokeLinecap="round" opacity="0.85" />
            <line x1="50" y1="6" x2="50" y2="18" stroke="#14707f" strokeWidth="2" strokeLinecap="round" />
            <line x1="50" y1="82" x2="50" y2="94" stroke="white" strokeWidth="4" strokeLinecap="round" opacity="0.85" />
            <line x1="50" y1="82" x2="50" y2="94" stroke="#14707f" strokeWidth="2" strokeLinecap="round" />
            <line x1="6" y1="50" x2="18" y2="50" stroke="white" strokeWidth="4" strokeLinecap="round" opacity="0.85" />
            <line x1="6" y1="50" x2="18" y2="50" stroke="#14707f" strokeWidth="2" strokeLinecap="round" />
            <line x1="82" y1="50" x2="94" y2="50" stroke="white" strokeWidth="4" strokeLinecap="round" opacity="0.85" />
            <line x1="82" y1="50" x2="94" y2="50" stroke="#14707f" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </div>

        {/* 3. COMPACT RIGHT FLOATING DOCK + MAIN MENU BUTTON */}
        <div 
          className="absolute right-3 bottom-[calc(2.75rem+env(safe-area-inset-bottom,0px))] z-30 flex flex-col items-end gap-2"
          onMouseDown={e => e.stopPropagation()}
          onMouseUp={e => e.stopPropagation()}
          onTouchStart={e => e.stopPropagation()}
          onTouchEnd={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
        >
          {/* Botão de Menu */}
          <button
            type="button"
            onClick={() => setIsMenuOpen(true)}
            className="w-10 h-10 rounded-2xl bg-military-800/95 border border-military-700/80 text-military-100 hover:bg-military-700 hover:border-military-500 shadow-xl backdrop-blur-md flex items-center justify-center transition-all cursor-pointer relative"
            title="Menu Principal"
            id="btn-menu-pm"
          >
            <svg
              viewBox="4 4 52 52"
              className="w-9 h-9"
              aria-hidden="true"
            >
              {/* Teal-Green Gear */}
              <g transform="translate(30, 30)" fill="#12b886">
                <circle cx="0" cy="0" r="18.5" />
                {[0, 36, 72, 108, 144, 180, 216, 252, 288, 324].map(deg => (
                  <rect
                    key={deg}
                    x="-3.6"
                    y="-24"
                    width="7.2"
                    height="9"
                    rx="2"
                    transform={`rotate(${deg})`}
                  />
                ))}
                <circle cx="0" cy="0" r="12.5" fill="#ffffff" />
              </g>
              {/* Diagonal Navy Wrench with White Cutout Clearance */}
              <g transform="translate(30, 30) rotate(-45)">
                <rect x="-5.5" y="1" width="11" height="27" rx="5.5" fill="#ffffff" />
                <path
                  d="M-4.5,-10 A8.5,8.5 0 1,0 4.5,-10 L4.5,-3.5 A2,2 0 0,1 2.5,-1.5 L-2.5,-1.5 A2,2 0 0,1 -4.5,-3.5 Z"
                  fill="#1e2d4d"
                />
                <rect x="-3.4" y="1.5" width="6.8" height="24.5" rx="3.4" fill="#1e2d4d" />
              </g>
            </svg>
            {isRecordingGpsTrack && (
              <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-red-500 border border-white animate-pulse" />
            )}
          </button>

          {/* Dock só com Menu (acima) e ícone de localização atual.
              Zoom só por pinça/gesto; mira sempre exibida. */}
          <button
            onClick={centerOnGps}
            className="w-10 h-10 rounded-2xl bg-military-800/95 border border-military-750 text-[#14707f] hover:bg-military-850 shadow-xl backdrop-blur-md flex items-center justify-center transition-all cursor-pointer"
            title="Minha Localização do Telefone"
            id="btn-gps-pm"
          >
            <Navigation className="w-4 h-4" />
          </button>
        </div>

        {/* 4. DMS FIXED COORDINATE READOUT */}
        <div 
          className="absolute bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-30"
          onMouseDown={e => e.stopPropagation()}
          onMouseUp={e => e.stopPropagation()}
          onTouchStart={e => e.stopPropagation()}
          onTouchEnd={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
        >
          <button 
            onClick={copyCoordinates}
            className="bg-military-800/95 border border-military-700 hover:border-sky-600 hover:bg-military-700/95 px-3 py-1.5 rounded-full transition-all shadow-lg flex items-center gap-2 backdrop-blur-md whitespace-nowrap cursor-pointer"
            id="btn-coords-readout"
            title="Clique para Copiar Coordenadas"
          >
            <span className="font-mono text-[9px] text-military-400 font-bold uppercase tracking-wider">MIRA:</span>
            <span className="font-mono text-[10px] font-bold tracking-wider text-military-100 select-all">
              {dmsLat}, {dmsLng}
            </span>
            {copiedText ? (
              <Check className="w-3 h-3 text-emerald-400 shrink-0" />
            ) : (
              <Copy className="w-3 h-3 text-military-500 shrink-0" />
            )}
          </button>
        </div>

        {/* Confirmação curta e discreta (sem balão de "modo ativo") */}
        {statusMessage && measuringMode === 'none' && (
          <div
            className="absolute bottom-[calc(3.25rem+env(safe-area-inset-bottom,0px))] left-3 right-[4.25rem] max-w-sm z-40 bg-[#123c4d]/95 text-white text-[11px] font-mono border border-white/20 py-2 px-3 rounded-2xl shadow-2xl text-center backdrop-blur-md"
            onMouseDown={e => e.stopPropagation()}
            onMouseUp={e => e.stopPropagation()}
            onTouchStart={e => e.stopPropagation()}
            onTouchEnd={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
          >
            {statusMessage}
          </div>
        )}

        {/* Mini Copy Clipboard toast notification */}
        {copiedText && (
          <div 
            className="absolute bottom-[calc(7rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-40 bg-[#14707f] font-mono text-xs font-semibold px-4 py-1.5 rounded-full shadow-lg text-white"
            onMouseDown={e => e.stopPropagation()}
            onMouseUp={e => e.stopPropagation()}
            onTouchStart={e => e.stopPropagation()}
            onTouchEnd={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
          >
            Coordenada copiada
          </div>
        )}

        {/* selectedSavedPoint Balloon (Floating directly on the point's screen position) */}
        {selectedSavedPoint && (() => {
          const screenPos = getScreenPos(selectedSavedPoint.lat, selectedSavedPoint.lng);
          const isOffScreen = screenPos.x < 0 || screenPos.x > dimensions.width || screenPos.y < 0 || screenPos.y > dimensions.height;
          if (isOffScreen) return null;

          return (
            <div 
              style={{ 
                left: screenPos.x, 
                top: screenPos.y,
              }}
              className="absolute pointer-events-auto z-40 -translate-x-1/2 -translate-y-[105%] flex flex-col items-center select-text"
              id="saved-point-balloon-overlay"
              onMouseDown={e => e.stopPropagation()}
              onMouseUp={e => e.stopPropagation()}
              onTouchStart={e => e.stopPropagation()}
              onTouchEnd={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
            >
              {/* Balloon content wrap - Zero transparency solid military theme color */}
              <div className="bg-military-900 border border-military-600 rounded-xl p-3.5 shadow-xl w-[250px] flex flex-col gap-2 relative text-military-100">
                {/* Header */}
                <div className="flex items-start justify-between gap-2 border-b border-military-700/60 pb-1.5">
                  <div className="flex flex-col">
                    <h4 className="font-sans text-xs font-bold text-military-100 uppercase tracking-wide truncate max-w-[200px]">
                      {selectedSavedPoint.name || "Sem Nome"}
                    </h4>
                  </div>
                  <button 
                    onClick={() => setSelectedSavedPoint(null)}
                    className="p-1 rounded-md text-military-400 hover:text-military-100 hover:bg-military-800 transition-colors shrink-0"
                    title="Fechar Balão"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                
                {/* Body Details */}
                <div className="flex flex-col gap-2 text-[10px] font-mono select-all">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[7.5px] text-military-450 uppercase font-black tracking-wider">Graus Minutos Segundos (G.M.S)</span>
                    <div className="bg-black/60 px-2 py-1 rounded text-military-200 border border-military-800/60 text-[9px]">
                      <div>LAT: {decimalToDMS(selectedSavedPoint.lat, 'lat')}</div>
                      <div>LNG: {decimalToDMS(selectedSavedPoint.lng, 'lng')}</div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-0.5">
                    <span className="text-[7.5px] text-military-450 uppercase font-black tracking-wider">Decimal</span>
                    <div className="bg-black/60 px-2 py-1 rounded text-military-205 border border-military-800/60 text-[9px]">
                      <div>LAT: {selectedSavedPoint.lat.toFixed(6)}</div>
                      <div>LNG: {selectedSavedPoint.lng.toFixed(6)}</div>
                    </div>
                  </div>
                </div>

                {/* Footer Action (Wide Copiar Button) */}
                <div className="flex gap-1.5 mt-1">
                  <button
                    onClick={() => {
                      const text = `${selectedSavedPoint.name} | GMS: ${decimalToDMS(selectedSavedPoint.lat, 'lat')} / ${decimalToDMS(selectedSavedPoint.lng, 'lng')} | DEC: ${selectedSavedPoint.lat.toFixed(6)}, ${selectedSavedPoint.lng.toFixed(6)}`;
                      void copyWithStatus(text, "Coordenadas copiadas para área de transferência!");
                    }}
                    className="w-full flex items-center justify-center gap-1.5 py-2 px-2.5 rounded bg-[#14707f] hover:bg-[#14707f] text-[10px] font-mono text-white font-extrabold uppercase tracking-widest transition-all"
                  >
                    Copiar Coordenadas
                  </button>
                </div>
              </div>

              {/* Little Speech Bubble Arrow pointing down at the feature location */}
              <div className="w-3 h-3 bg-military-900 border-r border-b border-military-600 rotate-45 -translate-y-1.5 shadow" />
            </div>
          );
        })()}

        {/* UPPER BALLOON & DETAILED MODAL FOR SELECTED CAR / VECTOR FEATURE */}
        {selectedFeature && (() => {
          const positionCoords = (selectedFeature.coordinates && selectedFeature.coordinates.length > 0)
            ? averageLatLng(selectedFeature.coordinates)
            : { lat: selectedFeature.lat, lng: selectedFeature.lng };

          // Calculations for geometry
          let featureLengthKm = 0;
          let featureAreaHectares = 0;

          if (selectedFeature.coordinates && selectedFeature.coordinates.length > 1) {
            const coords = selectedFeature.coordinates;
            if (selectedFeature.type === 'LineString') {
              for (let i = 1; i < coords.length; i++) {
                featureLengthKm += calculateHaversineDistance(coords[i-1], coords[i]);
              }
            } else if (selectedFeature.type === 'Polygon' || selectedFeature.type === 'MultiPolygon') {
              // Perimeter
              for (let i = 0; i < coords.length; i++) {
                const next = coords[(i + 1) % coords.length];
                featureLengthKm += calculateHaversineDistance(coords[i], next);
              }
              // Area
              featureAreaHectares = polygonAreaHectares(coords);
            }
          }

          const resolvedOwner = resolveFeatureOwner(selectedFeature);

          return (
            <React.Fragment>
              {/* 1. BALÃO COMPACTO NA PARTE SUPERIOR DA TELA: "Informações do CAR" */}
              <div 
                className="absolute top-[calc(0.75rem+env(safe-area-inset-top,0px))] left-[98px] right-3 sm:left-1/2 sm:-translate-x-1/2 sm:right-auto sm:w-full sm:max-w-md z-40 pointer-events-auto select-none animate-fade-in"
                id="car-top-info-balloon"
                onMouseDown={e => e.stopPropagation()}
                onMouseUp={e => e.stopPropagation()}
                onTouchStart={e => e.stopPropagation()}
                onTouchEnd={e => e.stopPropagation()}
                onClick={e => e.stopPropagation()}
              >
                <div className="bg-military-800/95 border-2 border-military-500 rounded-2xl p-2.5 sm:p-3 shadow-2xl backdrop-blur-md flex flex-col gap-2 text-military-100">
                  {/* Linha 1: Título, Proprietário/CAR e Botão Fechar */}
                  <div className="flex items-start justify-between gap-2">
                    <div 
                      onClick={() => setIsCarDetailsModalOpen(true)}
                      className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="w-7 h-7 rounded-lg bg-military-900 border border-military-700 flex items-center justify-center shrink-0 text-military-300">
                        <FileText className="w-3.5 h-3.5" />
                      </div>
                      <div className="flex flex-col min-w-0 flex-1">
                        <h4 className="font-mono text-[10.5px] sm:text-xs font-black uppercase text-military-300 tracking-wide truncate">
                          Informações do CAR
                        </h4>
                        <span className="font-sans text-[11px] sm:text-xs text-military-100 truncate font-extrabold mt-0.5">
                          {resolvedOwner
                            ? resolvedOwner
                            : (selectedFeature.numCar || selectedFeature.name || "Toque para abrir detalhes")}
                        </span>
                        {resolvedOwner && (selectedFeature.numCar || selectedFeature.name) && (
                          <span className="font-mono text-[9px] text-military-400 truncate">
                            {selectedFeature.numCar || selectedFeature.name}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Botão Fechar */}
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFeature(null);
                        setOverlappingFeatures([]);
                        setOverlappingIndex(0);
                        setIsCarDetailsModalOpen(false);
                        setIsOverlappingMenuOpen(false);
                      }}
                      className="p-1.5 rounded-lg bg-military-900 hover:bg-military-850 text-military-200 hover:text-military-100 border border-military-700 transition-all shrink-0 cursor-pointer"
                      title="Fechar Seleção"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Linha 2 (Se houver sobreposição): Seletor único na paleta do app */}
                  {overlappingFeatures.length > 1 && (
                    <div className="flex items-center justify-between gap-1.5 bg-military-900 border border-military-700 rounded-xl px-1.5 py-1">
                      <button
                        type="button"
                        onClick={() => {
                          const nextIdx = (overlappingIndex - 1 + overlappingFeatures.length) % overlappingFeatures.length;
                          setOverlappingIndex(nextIdx);
                          setSelectedFeature(overlappingFeatures[nextIdx]);
                          showTemporaryStatus(`CAR ${nextIdx + 1} de ${overlappingFeatures.length}`);
                        }}
                        className="p-1 rounded-lg bg-military-800 hover:bg-military-850 border border-military-700 text-military-200 transition-colors cursor-pointer shrink-0"
                        title="CAR Anterior"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => setIsOverlappingMenuOpen(!isOverlappingMenuOpen)}
                        className="flex items-center justify-center gap-1.5 font-mono text-[10px] font-black text-military-100 uppercase tracking-wide truncate px-2 py-0.5 rounded-lg hover:bg-military-800 transition-colors cursor-pointer"
                        title="Listar todos os CARs neste ponto"
                      >
                        <Layers className="w-3 h-3 text-military-300 shrink-0" />
                        <span>CAR {overlappingIndex + 1} de {overlappingFeatures.length}</span>
                        <ChevronDown className="w-3 h-3 text-military-400 shrink-0" />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const nextIdx = (overlappingIndex + 1) % overlappingFeatures.length;
                          setOverlappingIndex(nextIdx);
                          setSelectedFeature(overlappingFeatures[nextIdx]);
                          showTemporaryStatus(`CAR ${nextIdx + 1} de ${overlappingFeatures.length}`);
                        }}
                        className="p-1 rounded-lg bg-military-800 hover:bg-military-850 border border-military-700 text-military-200 transition-colors cursor-pointer shrink-0"
                        title="Próximo CAR"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {/* Linha 3: Botões de ação diretos */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setIsCarDetailsModalOpen(true)}
                      className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl bg-military-300 hover:bg-military-200 text-white font-mono text-[10px] font-black uppercase tracking-wider transition-all shadow-xs active:scale-95 cursor-pointer"
                      title="Abrir janela com informações completas"
                    >
                      <Eye className="w-3.5 h-3.5 shrink-0" />
                      <span>Ver Informações</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setCenter(positionCoords);
                        setZoom(Math.max(zoom, 14.5));
                        showTemporaryStatus("Centralizado no imóvel.");
                      }}
                      className="flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-xl bg-military-900 hover:bg-military-850 text-military-100 border border-military-700 font-mono text-[10px] font-bold uppercase transition-all cursor-pointer"
                      title="Centralizar no Mapa"
                    >
                      <Crosshair className="w-3.5 h-3.5 text-military-300 shrink-0" />
                      <span>Focar</span>
                    </button>
                  </div>
                </div>

                {/* Lista suspensa de CARs sobrepostos - Cor única com destaque apenas na borda do selecionado */}
                {isOverlappingMenuOpen && overlappingFeatures.length > 1 && (
                  <div 
                    className="mt-2 bg-military-800 border-2 border-military-600 rounded-xl shadow-2xl p-2.5 flex flex-col gap-2 animate-fade-in text-military-100"
                    onClick={e => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between pb-1.5 border-b border-military-750 text-[10px] font-mono text-military-100 font-black uppercase">
                      <span className="flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-military-300" />
                        CARs Sobrepostos ({overlappingFeatures.length})
                      </span>
                      <button 
                        type="button"
                        onClick={() => setIsOverlappingMenuOpen(false)}
                        className="text-military-400 hover:text-military-100 p-0.5 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="max-h-48 overflow-y-auto space-y-1.5 scrollbar-thin">
                      {overlappingFeatures.map((feat, idx) => {
                        const owner = resolveFeatureOwner(feat);
                        const isCurrent = idx === overlappingIndex;
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => {
                              setOverlappingIndex(idx);
                              setSelectedFeature(feat);
                              setIsOverlappingMenuOpen(false);
                              showTemporaryStatus(`Selecionado: #${idx + 1}`);
                            }}
                            className={`w-full text-left p-2.5 rounded-xl font-mono text-[10px] transition-all cursor-pointer bg-military-900 ${
                              isCurrent
                                ? 'border-2 border-military-300 ring-2 ring-military-500/35 text-military-100 shadow-xs'
                                : 'border border-military-700 text-military-200 hover:border-military-500'
                            }`}
                          >
                            <div className="flex items-center justify-between font-bold gap-2">
                              <span className="truncate">#{idx + 1} {feat.numCar ? feat.numCar.substring(0, 18) + '...' : feat.name}</span>
                              {isCurrent ? (
                                <span className="px-1.5 py-0.5 rounded bg-military-300 text-white text-[9px] font-black shrink-0">
                                  Selecionado
                                </span>
                              ) : (
                                <span className="text-military-400 shrink-0">{feat.areaHa || '—'}</span>
                              )}
                            </div>
                            <div className="text-[10.5px] text-military-200 font-semibold truncate mt-0.5">
                              {owner ? `Titular: ${owner}` : feat.situacao || 'Base CAR'}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* 2. JANELA MAIOR COM INFORMAÇÕES COMPLETAS (SOMENTE AO SER SELECIONADO / ROLÁVEL COM FONTE LEGÍVEL) */}
              {isCarDetailsModalOpen && (
                <div 
                  className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 pointer-events-auto select-text animate-fade-in"
                  id="car-details-modal-overlay"
                  onClick={() => setIsCarDetailsModalOpen(false)}
                  onMouseDown={e => e.stopPropagation()}
                  onMouseUp={e => e.stopPropagation()}
                  onTouchStart={e => e.stopPropagation()}
                  onTouchEnd={e => e.stopPropagation()}
                >
                  <div 
                    className="bg-military-900 border-2 border-military-600 rounded-2xl shadow-2xl w-full max-w-xl max-h-[88dvh] flex flex-col text-military-100 overflow-hidden relative"
                    onClick={e => e.stopPropagation()}
                  >
                    {/* Header */}
                    <div className="flex items-center justify-between p-4 sm:p-5 border-b border-military-700 bg-military-800">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-military-900 border border-military-700 flex items-center justify-center shrink-0 text-military-300">
                          <FileText className="w-5 h-5" />
                        </div>
                        <div className="flex flex-col min-w-0">
                          <h3 className="font-mono text-sm sm:text-base font-black uppercase text-military-100 tracking-wider truncate">
                            Informações Sobre o CAR
                          </h3>
                          <span className="font-mono text-xs text-blue-700 font-bold uppercase truncate mt-0.5">
                            Camada: {selectedFeature.layerName || "Base Vetorial"}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setCenter(positionCoords);
                            setZoom(Math.max(zoom, 14.5));
                            setIsCarDetailsModalOpen(false);
                            showTemporaryStatus("Mapa centralizado no imóvel.");
                          }}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#14707f] hover:bg-[#123c4d] border border-blue-700 text-white font-mono text-xs font-bold uppercase transition-all shadow-xs cursor-pointer"
                          title="Centralizar no Mapa e fechar modal"
                        >
                          <Crosshair className="w-3.5 h-3.5" />
                          <span className="hidden xs:inline">Focar</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setIsCarDetailsModalOpen(false)}
                          className="p-1.5 rounded-xl bg-military-900 hover:bg-military-850 text-military-200 hover:text-military-100 border border-military-700 transition-all cursor-pointer"
                          title="Fechar Janela"
                        >
                          <X className="w-5 h-5" />
                        </button>
                      </div>
                    </div>

                    {/* Scrollable Content Body with Clear & Comfortable Typography */}
                    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3.5 font-sans scrollbar-thin">
                      {/* OWNER / TITULAR SECTION AT THE TOP WHEN IDENTIFIED + EDITABLE FIELD BELOW */}
                      {resolvedOwner && (
                        <div className="flex flex-col gap-2.5 bg-military-800 p-4 rounded-xl border-2 border-military-300 shadow-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-black uppercase text-military-300 flex items-center gap-1.5 tracking-wide">
                              <Check className="w-4 h-4 text-military-300 shrink-0" />
                              Titular / Proprietário Identificado
                            </span>
                          </div>

                          <div className="bg-military-900 px-3.5 py-2.5 rounded-lg border border-military-700">
                            <span className="text-base sm:text-lg font-black text-military-100 leading-snug break-words block">
                              {resolvedOwner}
                            </span>
                          </div>

                          {/* Campo editável sempre visível abaixo para informar outro proprietário */}
                          <div className="pt-2 border-t border-military-750 flex flex-col gap-1.5">
                            <label className="text-[11px] font-bold uppercase text-military-400 tracking-wide">
                              Informar outro proprietário (opcional):
                            </label>
                            <div className="flex flex-wrap sm:flex-nowrap gap-2">
                              <input
                                type="text"
                                value={ownerInputText}
                                onChange={(e) => setOwnerInputText(e.target.value)}
                                placeholder="Digite o nome de outro proprietário..."
                                className="flex-1 min-w-0 bg-military-900 border border-military-700 rounded-lg px-3 py-2 text-xs text-military-100 placeholder-military-600 focus:outline-none focus:border-military-300 font-mono"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const nextOwner = ownerInputText.trim();
                                  if (nextOwner) {
                                    const carCode = selectedFeature.numCar || selectedFeature.name;
                                    saveCustomOwner(carCode, nextOwner);
                                    setSelectedFeature(prev => prev ? { ...prev, proprietario: nextOwner } : null);
                                    setOverlappingFeatures(prev => prev.map(f => ((f.numCar || f.name) === carCode ? { ...f, proprietario: nextOwner } : f)));
                                    setOwnerInputText('');
                                    showTemporaryStatus("Titular atualizado com sucesso!");
                                  }
                                }}
                                className="px-4 py-2 bg-military-300 hover:bg-military-200 text-white text-xs font-mono font-bold uppercase rounded-lg transition-colors cursor-pointer shrink-0"
                              >
                                Salvar
                              </button>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Overlapping Navigation Banner in Modal - Cor única da paleta do app, destaque apenas em volta do selecionado */}
                      {overlappingFeatures.length > 1 && (
                        <div className="bg-military-900 border border-military-700 rounded-xl p-3 sm:p-4 flex flex-col gap-2.5">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2">
                              <Layers className="w-4 h-4 text-military-300 shrink-0" />
                              <span className="text-xs sm:text-sm font-black uppercase text-military-100 tracking-wide">
                                Sobreposição ({overlappingFeatures.length} Imóveis no Ponto)
                              </span>
                            </div>
                            <div className="flex items-center gap-1 font-mono text-xs font-black text-military-100">
                              <button
                                type="button"
                                onClick={() => {
                                  const nextIdx = (overlappingIndex - 1 + overlappingFeatures.length) % overlappingFeatures.length;
                                  setOverlappingIndex(nextIdx);
                                  setSelectedFeature(overlappingFeatures[nextIdx]);
                                }}
                                className="p-1.5 rounded-lg bg-military-800 hover:bg-military-850 border border-military-700 text-military-200 transition-colors cursor-pointer"
                                title="Imóvel Anterior"
                              >
                                <ChevronLeft className="w-4 h-4" />
                              </button>
                              <span className="px-2">{overlappingIndex + 1} de {overlappingFeatures.length}</span>
                              <button
                                type="button"
                                onClick={() => {
                                  const nextIdx = (overlappingIndex + 1) % overlappingFeatures.length;
                                  setOverlappingIndex(nextIdx);
                                  setSelectedFeature(overlappingFeatures[nextIdx]);
                                }}
                                className="p-1.5 rounded-lg bg-military-800 hover:bg-military-850 border border-military-700 text-military-200 transition-colors cursor-pointer"
                                title="Próximo Imóvel"
                              >
                                <ChevronRight className="w-4 h-4" />
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-military-750">
                            {overlappingFeatures.map((feat, idx) => {
                              const featOwner = resolveFeatureOwner(feat);
                              const isCurrent = idx === overlappingIndex;
                              return (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => {
                                    setOverlappingIndex(idx);
                                    setSelectedFeature(feat);
                                  }}
                                  className={`p-2.5 rounded-xl text-left transition-all cursor-pointer bg-military-800 ${
                                    isCurrent
                                      ? 'border-2 border-military-300 ring-2 ring-military-500/35 text-military-100 shadow-sm'
                                      : 'border border-military-700 text-military-200 hover:border-military-500 opacity-85 hover:opacity-100'
                                  }`}
                                >
                                  <div className="flex items-center justify-between text-[11px] font-mono font-black gap-1.5">
                                    <span className="truncate">#{idx + 1} {feat.numCar ? feat.numCar.substring(0, 18) + '...' : feat.name}</span>
                                    {isCurrent && (
                                      <span className="px-1.5 py-0.5 rounded bg-military-300 text-white text-[9px] font-black shrink-0">
                                        Ativo
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-military-200 font-semibold truncate mt-1">
                                    {featOwner ? `Titular: ${featOwner}` : feat.situacao || 'CAR'}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* SICAR Code Card */}
                      {selectedFeature.numCar && (
                        <div className="flex flex-col gap-1.5 bg-military-800 p-3.5 sm:p-4 rounded-xl border border-military-700 shadow-xs">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-black uppercase text-military-300 tracking-wider flex items-center gap-1.5">
                              <span className="w-2 h-2 rounded-full bg-military-300" />
                              Número do CAR (SICAR)
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                void copyWithStatus(selectedFeature.numCar || '', "Nº do CAR copiado!");
                              }}
                              className="flex items-center gap-1 text-xs font-mono font-bold text-military-100 bg-military-900 hover:bg-military-850 px-2.5 py-1 rounded-lg transition-colors border border-military-700 cursor-pointer"
                              title="Copiar Número do CAR"
                            >
                              <Copy className="w-3.5 h-3.5 text-military-300" />
                              <span>Copiar</span>
                            </button>
                          </div>
                          <div className="font-mono font-black text-xs sm:text-sm text-military-100 break-all select-all leading-relaxed bg-military-900 p-3 rounded-lg border border-military-750">
                            {selectedFeature.numCar}
                          </div>
                        </div>
                      )}

                      {/* Property Name */}
                      {selectedFeature.name && (
                        <div className="flex flex-col gap-1 bg-military-800 p-3.5 rounded-xl border border-military-700 shadow-xs">
                          <span className="text-xs font-bold uppercase text-military-400">Denominação / Imóvel</span>
                          <span className="text-sm sm:text-base font-bold text-military-100 break-words">{selectedFeature.name}</span>
                        </div>
                      )}

                      {/* City & Status Grid */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {selectedFeature.municipio && (
                          <div className="flex flex-col gap-1 bg-military-800 p-3.5 rounded-xl border border-military-700 shadow-xs">
                            <span className="text-xs font-bold uppercase text-military-400">Município</span>
                            <span className="text-sm sm:text-base font-bold text-military-100">{selectedFeature.municipio}</span>
                          </div>
                        )}

                        {selectedFeature.situacao && (
                          <div className="flex flex-col gap-1 bg-military-800 p-3.5 rounded-xl border border-military-700 shadow-xs">
                            <span className="text-xs font-bold uppercase text-military-400">Situação Cadastral</span>
                            <div>
                              <span className="inline-block px-3 py-1 rounded-md bg-military-900 border border-military-700 text-sm font-bold text-military-100">
                                {selectedFeature.situacao}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Fiscal Modules & Property Type Grid */}
                      {(selectedFeature.moduloFiscal || selectedFeature.tipoImovel) && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {selectedFeature.moduloFiscal && (
                            <div className="flex flex-col gap-1 bg-military-800 p-3.5 rounded-xl border border-military-700 shadow-xs">
                              <span className="text-xs font-bold uppercase text-military-400">Módulos Fiscais</span>
                              <span className="text-sm sm:text-base font-bold text-military-100 font-mono">{selectedFeature.moduloFiscal}</span>
                            </div>
                          )}

                          {selectedFeature.tipoImovel && (
                            <div className="flex flex-col gap-1 bg-military-800 p-3.5 rounded-xl border border-military-700 shadow-xs">
                              <span className="text-xs font-bold uppercase text-military-400">Tipo de Imóvel</span>
                              <span className="text-sm sm:text-base font-bold text-military-100">{selectedFeature.tipoImovel}</span>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Dates Grid */}
                      {(selectedFeature.dataCadastro || selectedFeature.dataAtualizacao) && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {selectedFeature.dataCadastro && (
                            <div className="flex flex-col gap-1 bg-military-800 p-3.5 rounded-xl border border-military-700 shadow-xs">
                              <span className="text-xs font-bold uppercase text-military-400">Data de Inscrição</span>
                              <span className="text-xs sm:text-sm font-bold text-military-100 font-mono">{selectedFeature.dataCadastro}</span>
                            </div>
                          )}

                          {selectedFeature.dataAtualizacao && (
                            <div className="flex flex-col gap-1 bg-military-800 p-3.5 rounded-xl border border-military-700 shadow-xs">
                              <span className="text-xs font-bold uppercase text-military-400">Última Atualização</span>
                              <span className="text-xs sm:text-sm font-bold text-military-100 font-mono">{selectedFeature.dataAtualizacao}</span>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Areas & Perimeter */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="flex flex-col gap-1 bg-military-800 p-3.5 rounded-xl border border-military-700 shadow-xs">
                          <span className="text-xs font-bold uppercase text-military-400">Área Declarada (CAR)</span>
                          <span className="text-base sm:text-lg font-mono font-black text-military-300">
                            {selectedFeature.areaHa || (featureAreaHectares > 0 ? `${featureAreaHectares.toFixed(2)} ha` : "Não informada")}
                          </span>
                        </div>

                        <div className="flex flex-col gap-1 bg-military-800 p-3.5 rounded-xl border border-military-700 shadow-xs">
                          <span className="text-xs font-bold uppercase text-military-400">Perímetro dos Limites</span>
                          <span className="text-base sm:text-lg font-mono font-black text-military-100">
                            {featureLengthKm > 0 ? `${featureLengthKm.toFixed(3)} km` : "—"}
                          </span>
                          {featureLengthKm > 0 && (
                            <span className="text-xs font-mono text-military-400">
                              ({(featureLengthKm * 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} metros)
                            </span>
                          )}
                        </div>
                      </div>

                      {/* OWNER / TITULAR SECTION WHEN NOT IDENTIFIED YET */}
                      {!resolvedOwner && (
                        <div className="flex flex-col gap-2.5 bg-military-800 p-4 rounded-xl border border-military-700 shadow-xs">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-xs font-black uppercase text-military-100 flex items-center gap-1.5">
                              <AlertTriangle className="w-3.5 h-3.5 text-military-300" />
                              Titular / Proprietário
                            </span>
                            <span className="text-[10px] font-mono font-bold text-military-300 bg-military-900 px-2 py-0.5 rounded border border-military-700">
                              Sigilo LGPD na base aberta SFB
                            </span>
                          </div>
                          
                          <p className="text-xs text-military-300 leading-relaxed">
                            O shapefile público do SICAR/SFB não exporta o nome do proprietário devido ao sigilo da LGPD. Você pode consultar no portal federal ou informar o titular abaixo:
                          </p>
                          
                          <div className="flex flex-wrap sm:flex-nowrap gap-2">
                            <input
                              type="text"
                              value={ownerInputText}
                              onChange={(e) => setOwnerInputText(e.target.value)}
                              placeholder="Informar nome do proprietário..."
                              className="flex-1 min-w-0 bg-military-900 border border-military-700 rounded-lg px-3 py-2 text-xs text-military-100 placeholder-military-600 focus:outline-none focus:border-military-300 font-mono"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const nextOwner = ownerInputText.trim();
                                if (nextOwner) {
                                  const carCode = selectedFeature.numCar || selectedFeature.name;
                                  saveCustomOwner(carCode, nextOwner);
                                  setSelectedFeature(prev => prev ? { ...prev, proprietario: nextOwner } : null);
                                  setOverlappingFeatures(prev => prev.map(f => ((f.numCar || f.name) === carCode ? { ...f, proprietario: nextOwner } : f)));
                                  setOwnerInputText('');
                                  showTemporaryStatus("Titular salvo e vinculado a este imóvel!");
                                }
                              }}
                              className="px-4 py-2 bg-military-300 hover:bg-military-200 text-white text-xs font-mono font-bold uppercase rounded-lg transition-colors cursor-pointer shrink-0"
                            >
                              Salvar
                            </button>
                          </div>

                          <div className="pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                const carCode = selectedFeature.numCar || selectedFeature.name;
                                const copyPromise = copyTextToClipboard(carCode);
                                openExternalUrl('https://car.gov.br/#/consultar', { native: isNativeApp() });
                                void copyPromise.then((copied) => {
                                  showTemporaryStatus(copied
                                    ? "Nº do CAR copiado! Cole na consulta pública do SICAR (car.gov.br)."
                                    : `Consulta do SICAR aberta. Nº do CAR para digitar: ${carCode}`);
                                });
                              }}
                              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-military-900 hover:bg-military-850 text-military-100 border border-military-700 font-mono text-xs font-bold uppercase transition-all active:scale-95 cursor-pointer"
                              title="Copiar código e abrir consulta oficial no SICAR"
                            >
                              <ExternalLink className="w-3.5 h-3.5 text-military-300" />
                              <span>Consultar no SICAR (car.gov.br)</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Spatial Feature Type */}
                      <div className="flex justify-between items-center gap-2 bg-military-800 px-3.5 py-2.5 rounded-xl border border-military-700 shadow-xs">
                        <span className="text-xs font-bold uppercase text-military-400">Tipo de Feição Espacial</span>
                        <span className="text-xs sm:text-sm font-black text-blue-700 uppercase font-mono text-right">
                          {selectedFeature.type === 'Point' ? 'PONTO / MARCO' : selectedFeature.type === 'LineString' ? 'LINHA / TRAJETO' : 'POLÍGONO (DELIMITAÇÃO DO IMÓVEL)'}
                        </span>
                      </div>

                      {/* Coordinates Section */}
                      <div className="flex flex-col gap-2 bg-military-800 p-3.5 rounded-xl border border-military-700 shadow-xs">
                        <span className="text-xs font-bold uppercase text-military-400">Coordenadas do Centroide</span>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs font-mono">
                          <div className="bg-military-900 p-2.5 rounded-lg border border-military-750">
                            <div className="text-military-400 font-bold mb-1 text-[11px]">GRAUS MINUTOS SEGUNDOS (GMS)</div>
                            <div className="text-military-100 font-semibold">LAT: {decimalToDMS(positionCoords.lat, 'lat')}</div>
                            <div className="text-military-100 font-semibold">LNG: {decimalToDMS(positionCoords.lng, 'lng')}</div>
                          </div>
                          <div className="bg-military-900 p-2.5 rounded-lg border border-military-750">
                            <div className="text-military-400 font-bold mb-1 text-[11px]">COORDENADAS DECIMAIS</div>
                            <div className="text-military-100 font-semibold">LAT: {positionCoords.lat.toFixed(6)}</div>
                            <div className="text-military-100 font-semibold">LNG: {positionCoords.lng.toFixed(6)}</div>
                          </div>
                        </div>
                        {selectedFeature.coordinates && selectedFeature.coordinates.length > 0 && (
                          <div className="text-xs font-mono text-military-400 flex items-center justify-between pt-1">
                            <span>Vértices do Perímetro: <strong className="text-military-100">{selectedFeature.coordinates.length} pontos</strong></span>
                          </div>
                        )}
                      </div>

                      {/* GIS / KML Description Table */}
                      {selectedFeature.description && selectedFeature.description.trim() && (
                        <div className="flex flex-col gap-1.5">
                          <span className="text-xs font-bold uppercase text-military-300">Tabela de Atributos GIS / KML</span>
                          <div 
                            className="max-h-[160px] overflow-y-auto border border-military-700 rounded-xl p-3 bg-military-800 text-xs sm:text-[13px] leading-relaxed text-military-100 select-text scrollbar-thin overflow-x-hidden font-mono"
                            dangerouslySetInnerHTML={{ __html: selectedFeature.description }}
                          />
                        </div>
                      )}
                    </div>

                    {/* Modal Footer Actions */}
                    <div className="p-4 sm:p-5 border-t border-military-700 bg-military-800 flex flex-col sm:flex-row gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          let copyText = `--- DADOS DO IMÓVEL (CAR) ---\nPropriedade: ${selectedFeature.name || "Imóvel CAR"}\nCamada: ${selectedFeature.layerName}\nTipo: ${selectedFeature.type}\nCoordenadas Centro: ${positionCoords.lat.toFixed(6)}, ${positionCoords.lng.toFixed(6)} (${decimalToDMS(positionCoords.lat, 'lat')}, ${decimalToDMS(positionCoords.lng, 'lng')})`;
                          if (selectedFeature.numCar) copyText += `\nNº do CAR: ${selectedFeature.numCar}`;
                          if (selectedFeature.municipio) copyText += `\nMunicípio: ${selectedFeature.municipio}`;
                          if (selectedFeature.areaHa) copyText += `\nÁrea Declarada: ${selectedFeature.areaHa}`;
                          if (selectedFeature.moduloFiscal) copyText += `\nMódulos Fiscais: ${selectedFeature.moduloFiscal}`;
                          if (selectedFeature.tipoImovel) copyText += `\nTipo de Imóvel: ${selectedFeature.tipoImovel}`;
                          if (selectedFeature.situacao) copyText += `\nSituação Cadastral: ${selectedFeature.situacao}`;
                          if (resolvedOwner) copyText += `\nTitular / Proprietário: ${resolvedOwner}`;
                          if (selectedFeature.dataCadastro) copyText += `\nData de Inscrição: ${selectedFeature.dataCadastro}`;
                          if (selectedFeature.dataAtualizacao) copyText += `\nData de Atualização: ${selectedFeature.dataAtualizacao}`;
                          if (featureLengthKm > 0) copyText += `\nPerímetro dos Limites: ${featureLengthKm.toFixed(3)} km (${(featureLengthKm * 1000).toLocaleString('pt-BR')} m)`;
                          if (featureAreaHectares > 0 && !selectedFeature.areaHa) copyText += `\nÁrea Calculada: ${featureAreaHectares.toFixed(2)} ha`;
                          if (selectedFeature.description) copyText += `\nAtributos Complementares:\n${selectedFeature.description.replace(/<[^>]*>/g, ' ').trim()}`;
                          void copyWithStatus(copyText, "Todos os dados do CAR foram copiados com sucesso!");
                        }}
                        className="flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-[#14707f] hover:bg-[#123c4d] text-xs sm:text-sm font-mono text-white font-extrabold uppercase tracking-wider transition-all shadow-md active:scale-95 cursor-pointer"
                      >
                        <Copy className="w-4 h-4" />
                        <span>Copiar Todos os Dados</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setCenter(positionCoords);
                          setZoom(Math.max(zoom, 14.5));
                          setIsCarDetailsModalOpen(false);
                          showTemporaryStatus("Mapa centralizado no imóvel.");
                        }}
                        className="flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-military-900 hover:bg-military-850 border border-military-700 text-xs sm:text-sm font-mono text-military-100 font-extrabold uppercase tracking-wider transition-all active:scale-95 cursor-pointer"
                      >
                        <Crosshair className="w-4 h-4" />
                        <span>Ver no Mapa</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setIsCarDetailsModalOpen(false)}
                        className="py-3 px-4 rounded-xl bg-military-850 hover:bg-military-750 border border-military-700 text-xs sm:text-sm font-mono text-military-100 font-extrabold uppercase tracking-wider transition-all active:scale-95 cursor-pointer"
                      >
                        Fechar
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </React.Fragment>
          );
        })()}

        {/* selectedDistance Balloon (Clamped inside viewport with tactical military theme) */}
        {selectedDistance && (() => {
          const centroid = averageLatLng(selectedDistance.points);
          const screenPos = getScreenPos(centroid.lat, centroid.lng);

          const cardWidth = Math.min(270, dimensions.width - 24);
          const minX = 12;
          const maxX = Math.max(12, dimensions.width - cardWidth - 12);
          const clampedX = Math.max(minX, Math.min(maxX, screenPos.x - cardWidth / 2));

          const safeTop = 56;
          const safeBottom = Math.max(safeTop + 140, dimensions.height - 70);
          const anchorBelow = screenPos.y < (dimensions.height * 0.46);
          const targetY = anchorBelow ? (screenPos.y + 16) : (screenPos.y - 250);
          const clampedY = Math.max(safeTop, Math.min(safeBottom - 200, targetY));

          return (
            <div 
              style={{ 
                left: clampedX, 
                top: clampedY,
                width: cardWidth,
              }}
              className="absolute pointer-events-auto z-40 flex flex-col items-center select-text animate-fade-in"
              id="saved-distance-balloon-overlay"
              onMouseDown={e => e.stopPropagation()}
              onMouseUp={e => e.stopPropagation()}
              onTouchStart={e => e.stopPropagation()}
              onTouchEnd={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
            >
              <div className="bg-military-900/95 border border-military-600/90 rounded-2xl p-3.5 shadow-2xl w-full flex flex-col gap-2 relative text-military-100 backdrop-blur-md">
                {/* Header */}
                <div className="flex items-start justify-between gap-2 border-b border-military-700/80 pb-2">
                  <div className="flex flex-col min-w-0">
                    <h4 className="font-sans text-xs font-black text-military-100 uppercase tracking-wide truncate">
                      {selectedDistance.name || "Trajeto Medido"}
                    </h4>
                    <span className="text-[7.5px] font-mono text-military-400 uppercase tracking-widest font-black mt-0.5">Dispositivo Medidor de Linhas</span>
                  </div>
                  <button 
                    onClick={() => setSelectedDistance(null)}
                    className="p-1 rounded-md text-military-400 hover:text-military-100 hover:bg-military-800 transition-colors shrink-0"
                    title="Fechar Balão"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                
                {/* Body Details */}
                <div className="flex flex-col gap-2 text-[10px] font-mono select-all">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[7.5px] text-military-400 uppercase font-black tracking-wider">Distância Total</span>
                    <div className="bg-military-950/70 px-2.5 py-1.5 rounded-lg text-sky-700 border border-military-800/80 text-xs font-black font-mono">
                      {selectedDistance.distance.toFixed(3)} km
                    </div>
                  </div>

                  <div className="flex flex-col gap-0.5">
                    <span className="text-[7.5px] text-military-400 uppercase font-black tracking-wider">Metros</span>
                    <div className="bg-military-950/70 px-2.5 py-1.5 rounded-lg text-military-200 border border-military-800/80 text-xs font-black font-mono">
                      {(selectedDistance.distance * 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} m
                    </div>
                  </div>

                  <div className="flex flex-col gap-0.5">
                    <span className="text-[7.5px] text-military-400 uppercase font-black tracking-wider">Nós / Vértices</span>
                    <div className="bg-military-950/70 px-2.5 py-1.5 rounded-lg text-military-300 border border-military-800/80 text-xs font-black font-mono">
                      {selectedDistance.points.length} pontos
                    </div>
                  </div>
                </div>

                {/* Footer Copy */}
                <div className="flex gap-1.5 mt-1 border-t border-military-700/70 pt-2">
                  <button
                    onClick={() => {
                      const text = `${selectedDistance.name} | Distância: ${selectedDistance.distance.toFixed(3)} km | ${selectedDistance.points.length} pontos`;
                      void copyWithStatus(text, "Informações de trajeto copiadas!");
                    }}
                    className="w-full flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl bg-[#14707f] hover:bg-[#14707f] text-[10px] font-mono text-white font-extrabold uppercase tracking-widest transition-all"
                  >
                    Copiar Dados
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

        {/* selectedArea Balloon (Clamped inside viewport with tactical military theme) */}
        {selectedArea && (() => {
          const centroid = averageLatLng(selectedArea.points);
          const screenPos = getScreenPos(centroid.lat, centroid.lng);

          const cardWidth = Math.min(270, dimensions.width - 24);
          const minX = 12;
          const maxX = Math.max(12, dimensions.width - cardWidth - 12);
          const clampedX = Math.max(minX, Math.min(maxX, screenPos.x - cardWidth / 2));

          const safeTop = 56;
          const safeBottom = Math.max(safeTop + 140, dimensions.height - 70);
          const anchorBelow = screenPos.y < (dimensions.height * 0.46);
          const targetY = anchorBelow ? (screenPos.y + 16) : (screenPos.y - 250);
          const clampedY = Math.max(safeTop, Math.min(safeBottom - 200, targetY));

          return (
            <div 
              style={{ 
                left: clampedX, 
                top: clampedY,
                width: cardWidth,
              }}
              className="absolute pointer-events-auto z-40 flex flex-col items-center select-text animate-fade-in"
              id="saved-area-balloon-overlay"
              onMouseDown={e => e.stopPropagation()}
              onMouseUp={e => e.stopPropagation()}
              onTouchStart={e => e.stopPropagation()}
              onTouchEnd={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
            >
              <div className="bg-military-900/95 border border-military-600/90 rounded-2xl p-3.5 shadow-2xl w-full flex flex-col gap-2 relative text-military-100 backdrop-blur-md">
                {/* Header */}
                <div className="flex items-start justify-between gap-2 border-b border-military-700/80 pb-2">
                  <div className="flex flex-col min-w-0">
                    <h4 className="font-sans text-xs font-black text-military-100 uppercase tracking-wide truncate">
                      {selectedArea.name || "Área Medida"}
                    </h4>
                    <span className="text-[7.5px] font-mono text-military-400 uppercase tracking-widest font-black mt-0.5">Dispositivo Medidor de Polígonos</span>
                  </div>
                  <button 
                    onClick={() => setSelectedArea(null)}
                    className="p-1 rounded-md text-military-400 hover:text-military-100 hover:bg-military-800 transition-colors shrink-0"
                    title="Fechar Balão"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                
                {/* Body Details */}
                <div className="flex flex-col gap-2 text-[10px] font-mono select-all">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[7.5px] text-military-400 uppercase font-black tracking-wider">Área Calculada</span>
                    <div className="bg-military-950/70 px-2.5 py-1.5 rounded-lg text-sky-700 border border-military-800/80 text-xs font-black font-mono">
                      {selectedArea.area.toFixed(2)} ha
                    </div>
                  </div>

                  <div className="flex flex-col gap-0.5">
                    <span className="text-[7.5px] text-military-400 uppercase font-black tracking-wider">Metros Quadrados</span>
                    <div className="bg-military-950/70 px-2.5 py-1.5 rounded-lg text-military-200 border border-military-800/80 text-xs font-black font-mono">
                      {(selectedArea.area * 10000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} m²
                    </div>
                  </div>

                  <div className="flex flex-col gap-0.5">
                    <span className="text-[7.5px] text-military-400 uppercase font-black tracking-wider">Quantidade de Vértices</span>
                    <div className="bg-military-950/70 px-2.5 py-1.5 rounded-lg text-military-300 border border-military-800/80 text-xs font-black font-mono">
                      {selectedArea.points.length} vértices
                    </div>
                  </div>
                </div>

                {/* Footer Action */}
                <div className="flex gap-1.5 mt-1 border-t border-military-700/70 pt-2">
                  <button
                    onClick={() => {
                      const text = `${selectedArea.name} | Área: ${selectedArea.area.toFixed(2)} ha | ${selectedArea.points.length} vértices`;
                      void copyWithStatus(text, "Informações de área copiadas!");
                    }}
                    className="w-full flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl bg-[#14707f] hover:bg-[#14707f] text-[10px] font-mono text-white font-extrabold uppercase tracking-widest transition-all"
                  >
                    Copiar Dados
                  </button>
                </div>
              </div>
            </div>
          );
        })()}


        {/* Controles da trilha sobre o mapa: Pausar / Parar e Salvar / Cancelar */}
        {isRecordingGpsTrack && (
          <div
            className="absolute left-3 right-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] z-40 bg-military-800/98 border border-military-750 p-2.5 px-3 rounded-3xl text-military-100 font-mono backdrop-blur-md shadow-2xl flex flex-col gap-1.5"
            onMouseDown={e => e.stopPropagation()}
            onMouseUp={e => e.stopPropagation()}
            onTouchStart={e => e.stopPropagation()}
            onTouchEnd={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase font-black tracking-wider text-red-500 flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-full ${isTrackPaused ? 'bg-amber-400' : 'bg-red-500 animate-pulse'}`} />
                {isTrackPaused ? 'Trilha pausada' : 'Gravando trilha'}{trackName ? ` • ${trackName}` : ''}
              </span>
              <span className="text-[10px] font-bold text-military-300">
                {formatElapsedTime(recordedTrackElapsedTime)} • {formatDistance(recordedTrackDistance)} • {recordedTrackPoints.length} pts
              </span>
            </div>
            {trackRecordingWarning({ native: isNativeApp(), ios: isIOS() }) && (
              <p className="text-[9px] text-military-400 font-bold">
                {trackRecordingWarning({ native: isNativeApp(), ios: isIOS() })}
              </p>
            )}
            <div className="flex justify-center gap-2">
              {isTrackPaused ? (
                <button
                  onClick={resumeTrackRecording}
                  className="flex-1 h-10 flex items-center justify-center gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-black uppercase tracking-wider transition-all active:scale-95 cursor-pointer"
                  type="button"
                >
                  <Play className="w-4 h-4" /> Continuar
                </button>
              ) : (
                <button
                  onClick={pauseTrackRecording}
                  className="flex-1 h-10 flex items-center justify-center gap-1.5 rounded-full bg-amber-500 hover:bg-amber-400 text-white text-[10px] font-black uppercase tracking-wider transition-all active:scale-95 cursor-pointer"
                  type="button"
                >
                  <Pause className="w-4 h-4" /> Pausar
                </button>
              )}
              <button
                onClick={() => { void saveTrackRecording(); }}
                className="flex-1 h-10 flex items-center justify-center gap-1.5 rounded-full bg-[#14707f] hover:bg-[#123c4d] text-white text-[10px] font-black uppercase tracking-wider transition-all active:scale-95 cursor-pointer"
                type="button"
              >
                <Save className="w-4 h-4" /> Parar e Salvar
              </button>
              <button
                onClick={cancelTrackRecording}
                className="flex-1 h-10 flex items-center justify-center gap-1.5 rounded-full bg-military-900 hover:bg-red-950/40 border border-military-750 text-military-300 hover:text-red-400 text-[10px] font-black uppercase tracking-wider transition-all active:scale-95 cursor-pointer"
                type="button"
              >
                <X className="w-4 h-4" /> Cancelar
              </button>
            </div>
          </div>
        )}

        {/* Painel de medição compacto na parte inferior (cobre o campo MIRA) */}
        {!isRecordingGpsTrack && (measuringMode === 'measure_distance' || measuringMode === 'measure_area') && (
          <div 
            className="absolute left-3 right-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] z-40 bg-military-800/98 border border-military-750 p-2.5 px-3 rounded-3xl text-military-100 font-mono backdrop-blur-md shadow-2xl flex flex-col gap-1.5"
            onMouseDown={e => e.stopPropagation()}
            onMouseUp={e => e.stopPropagation()}
            onTouchStart={e => e.stopPropagation()}
            onTouchEnd={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-military-700/60 pb-1.5">
              <span className="text-[10px] uppercase font-black tracking-wider text-sky-700 flex items-center gap-1.5">
                {/* dica de ajuste fica no rodapé do painel */}
                <span className="w-2 h-2 rounded-full bg-blue-400 animate-pulse" />
                {measuringMode === 'measure_distance' ? 'MODO DE MEDIÇÃO : DISTÂNCIA' : 'MODO DE MEDIÇÃO : ÁREA (HA)'}
              </span>
              <button 
                onClick={() => {
                  setMeasuringMode('none');
                  setMeasurePoints([]);
                  setAreaPoints([]);
                  setEditingSavedDistanceId(null);
                  setEditingSavedAreaId(null);
                  setEditingSavedDistanceId(null);
                  setEditingSavedAreaId(null);
                }}
                className="p-1 hover:bg-military-800 rounded text-military-400 hover:text-white transition-colors cursor-pointer"
                title="Sair da Medição"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            
            <div className="flex items-center justify-between text-xs my-0.5">
              <div className="flex flex-col">
                <span className="text-[9px] text-military-400 uppercase">Pontos Coletados</span>
                <span className="font-bold text-military-100">
                  {measuringMode === 'measure_distance' ? measurePoints.length : areaPoints.length}
                </span>
              </div>
              
              <div className="flex flex-col text-right justify-center">
                <span className="text-[10px] text-military-300 uppercase tracking-widest font-black">Resultado Total</span>
                <span className="font-extrabold text-emerald-600 text-lg tracking-tight leading-tight">
                  {measuringMode === 'measure_distance' ? (() => {
                    return `${polylineDistanceKm(measurePoints).toFixed(2)} km`;
                  })() : (() => {
                    if (areaPoints.length < 3) return 'Poucos Vértices';
                    return `${polygonAreaHectares(areaPoints).toFixed(2)} ha`;
                  })()}
                </span>
              </div>
            </div>


            <p className="text-[9px] text-military-400 font-bold">Toque para inserir • segure um marcador e arraste para ajustar a posição</p>
            <div className="flex justify-center gap-3">
              <button
                onClick={() => {
                  if (measuringMode === 'measure_distance') {
                    if (measurePoints.length > 0) {
                      setMeasurePoints(prev => prev.slice(0, -1));
                      showTemporaryStatus("Último ponto removido.");
                    } else {
                      showTemporaryStatus("Nenhum ponto para apagar.");
                    }
                  } else {
                    if (areaPoints.length > 0) {
                      setAreaPoints(prev => prev.slice(0, -1));
                      showTemporaryStatus("Último vértice removido.");
                    } else {
                      showTemporaryStatus("Nenhum vértice para apagar.");
                    }
                  }
                }}
                className="flex-1 h-9 flex items-center justify-center gap-1.5 rounded-full bg-military-900 hover:bg-military-850 border border-military-750 text-military-300 text-[10px] font-black uppercase tracking-wider transition-all active:scale-95 cursor-pointer"
                title="Desfazer Último Ponto"
                type="button"
              >
                <RotateCcw className="w-4 h-4" /> Desfazer
              </button>
              
              <button
                onClick={() => {
                  if (measuringMode === 'measure_distance') {
                    if (measurePoints.length < 2) {
                      showTemporaryStatus("São necessários pelo menos 2 pontos para obter uma distância.");
                      return;
                    }
                    const total = polylineDistanceKm(measurePoints);
                    if (editingSavedDistanceId) {
                      setSavedDistances(prev => prev.map(item => item.id === editingSavedDistanceId
                        ? { ...item, points: [...measurePoints], distance: total }
                        : item));
                      setEditingSavedDistanceId(null);
                    } else {
                      const newDistance: SavedDistance = {
                        id: `dist_${Date.now()}`,
                        name: `Trajeto ${savedDistances.length + 1}`,
                        points: [...measurePoints],
                        distance: total,
                        createdAt: Date.now()
                      };
                      setSavedDistances(prev => [...prev, newDistance]);
                    }
                    setMeasurePoints([]);
                    setMeasuringMode('none');
                    showTemporaryStatus("Medição de distância salva!");
                  } else {
                    if (areaPoints.length < 3) {
                      showTemporaryStatus("São necessários pelo menos 3 vértices para obter uma área.");
                      return;
                    }
                    const totalAreaHectares = polygonAreaHectares(areaPoints);
                    if (editingSavedAreaId) {
                      setSavedAreas(prev => prev.map(item => item.id === editingSavedAreaId
                        ? { ...item, points: [...areaPoints], area: totalAreaHectares }
                        : item));
                      setEditingSavedAreaId(null);
                    } else {
                      const newArea: SavedArea = {
                        id: `area_${Date.now()}`,
                        name: `Área ${savedAreas.length + 1}`,
                        points: [...areaPoints],
                        area: totalAreaHectares,
                        createdAt: Date.now()
                      };
                      setSavedAreas(prev => [...prev, newArea]);
                    }
                    setAreaPoints([]);
                    setMeasuringMode('none');
                    showTemporaryStatus("Medição de área salva!");
                  }
                }}
                className="flex-1 h-9 flex items-center justify-center gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-black uppercase tracking-wider transition-all active:scale-95 cursor-pointer"
                title="Salvar Medição"
                type="button"
              >
                <Save className="w-4 h-4" /> Salvar
              </button>

              <button
                onClick={() => {
                  setMeasuringMode('none');
                  setMeasurePoints([]);
                  setAreaPoints([]);
                  setEditingSavedDistanceId(null);
                  setEditingSavedAreaId(null);
                  setEditingSavedDistanceId(null);
                  setEditingSavedAreaId(null);
                }}
                className="flex-1 h-9 flex items-center justify-center gap-1.5 rounded-full bg-[#14707f] hover:bg-[#123c4d] text-white text-[10px] font-black uppercase tracking-wider transition-all active:scale-95 cursor-pointer"
                title="Concluir Medição"
                type="button"
              >
                <Check className="w-4 h-4" /> Concluir
              </button>
            </div>
          </div>
        )}

        {/* 4f. ADICIONAR PONTO BOTTOM COORD PANEL */}
        {measuringMode === 'add_point' && (
          <div 
            className="absolute left-3 right-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] z-40 bg-military-800/98 border border-military-750 p-2.5 px-3 rounded-3xl text-military-100 font-sans backdrop-blur-md shadow-2xl flex flex-col gap-1.5"
            onMouseDown={e => e.stopPropagation()}
            onMouseUp={e => e.stopPropagation()}
            onTouchStart={e => e.stopPropagation()}
            onTouchEnd={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
          >
            
            {/* Header section with instructions according to Screenshot 2 */}
            <div className="flex items-center justify-between border-b border-military-800 pb-1.5">
              <div className="flex items-center gap-1.5">
                <Navigation className="w-3 h-3 text-sky-700 rotate-45 shrink-0" />
                <span className="text-[8.5px] font-black tracking-wider uppercase text-military-100">
                  {editingPointId ? (savedPoints.find(p => p.id === editingPointId)?.isTrack ? 'EDITAR TRILHA GPS' : 'EDITAR MARCADOR') : 'REGISTRAR MARCADOR'}
                </span>
              </div>
              <button 
                onClick={() => {
                  setMeasuringMode('none');
                  setEditingPointId(null);
                  setPointName('');
                }}
                className="p-0.5 rounded bg-military-900 hover:bg-military-850 border border-military-750 text-military-400 transition-colors"
                title="Fechar Panel"
              >
                <X className="w-3 h-3" />
              </button>
            </div>

            {/* Row 1: Name entry field & action buttons configured perfectly */}
            <div className="flex items-center gap-1.5">
              <div className="relative flex-grow">
                <input
                  type="text"
                  placeholder="Nome do Ponto"
                  value={pointName}
                  onChange={(e) => setPointName(e.target.value)}
                  className="w-full pl-2.5 pr-8 py-1.5 rounded-lg bg-military-950 border border-military-800 hover:border-military-700 focus:border-sky-600 text-[10.5px] font-mono placeholder-military-450 text-military-100 uppercase tracking-wide focus:outline-none transition-all"
                />
                {pointName && (
                  <button
                    onClick={() => setPointName('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-4.5 h-4.5 rounded-full bg-military-800/80 hover:bg-military-700 flex items-center justify-center text-military-400 transition-colors"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>

              {/* Emerand Save/Check button mimicking Screenshot 2 */}
              <button
                onClick={() => {
                  const editingItem = editingPointId ? savedPoints.find(p => p.id === editingPointId) : null;
                  const isTrack = editingItem?.isTrack;
                  const finalName = pointName.trim() || (isTrack ? `TRILHA GPS ${savedPoints.filter(p => p.isTrack).length + 1}` : `PONTO ${savedPoints.length + 1}`);
                  
                  if (editingPointId) {
                    // Update point or track name
                    setSavedPoints(prev => prev.map(p => {
                      if (p.id === editingPointId) {
                        if (p.isTrack) {
                          return { ...p, name: finalName };
                        } else {
                          let savedLat = center.lat;
                          let savedLng = center.lng;
                          if (pointFormat === 'DMS') {
                            const parsed = getLatLngFromDMS(latD, latM, latS, latH, lngD, lngM, lngS, lngH);
                            savedLat = parsed.lat;
                            savedLng = parsed.lng;
                          }
                          return { ...p, name: finalName, lat: savedLat, lng: savedLng };
                        }
                      }
                      return p;
                    }));
                    showTemporaryStatus(`${isTrack ? 'Trilha GPS' : 'Marcador'} atualizado com sucesso: ${finalName}`);
                    setEditingPointId(null);
                  } else {
                    // Compute target latitude and longitude based on the format currently selected
                    let savedLat = center.lat;
                    let savedLng = center.lng;

                    if (pointFormat === 'DMS') {
                      const parsed = getLatLngFromDMS(latD, latM, latS, latH, lngD, lngM, lngS, lngH);
                      savedLat = parsed.lat;
                      savedLng = parsed.lng;
                    }

                    // Add new point
                    const newPt: SavedPoint = {
                      id: 'point_' + Date.now(),
                      name: finalName,
                      lat: savedLat,
                      lng: savedLng,
                      createdAt: Date.now()
                    };
                    setSavedPoints(prev => [newPt, ...prev]);
                    showTemporaryStatus(`Marcador salvo com sucesso: ${finalName}`);
                  }

                  setPointName('');
                  setMeasuringMode('none');
                }}
                className="p-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition-all shadow-md shrink-0"
                title="Salvar Marcador"
              >
                <Save className="w-4 h-4" />
              </button>
            </div>

            {/* Only show coordinate inputs if we are NOT editing a GPS track */}
            {!(editingPointId && savedPoints.find(p => p.id === editingPointId)?.isTrack) && (
              <>
                {/* Row 2: Tabs for input format selectors */}
                <div className="grid grid-cols-2 bg-military-950 border border-military-850 rounded-lg p-0.5 text-center font-mono text-[8px] font-black uppercase">
                  <button
                    onClick={() => setPointFormat('DMS')}
                    className={`py-0.5 rounded transition-all ${pointFormat === 'DMS' ? 'bg-military-800 border border-military-700 text-sky-700 font-extrabold' : 'text-military-400 hover:text-military-205'}`}
                  >
                    G.M.S
                  </button>
                  <button
                    onClick={() => setPointFormat('DEC')}
                    className={`py-0.5 rounded transition-all ${pointFormat === 'DEC' ? 'bg-military-800 border border-military-700 text-sky-700 font-extrabold' : 'text-military-400 hover:text-military-205'}`}
                  >
                    DECIMAL
                  </button>
                </div>

                {/* Row 3: Configurable details coordinate segments */}
                {pointFormat === 'DMS' ? (
                  <div id="dms-field-grid" className="flex flex-col gap-2 font-mono text-[10px]">
                    {/* Latitude Row */}
                    <div className="flex gap-2 items-center">
                      <span className="w-10 text-military-400 font-black tracking-wider uppercase text-[8px]">LAT:</span>
                      <div className="grid grid-cols-4 gap-1.5 flex-grow">
                        <div className="flex flex-col items-center">
                          <input 
                            type="text" 
                            value={latD} 
                            onChange={(e) => {
                              setLatD(e.target.value);
                              updateCenterFromDMS(e.target.value, latM, latS, latH, lngD, lngM, lngS, lngH);
                            }}
                            inputMode="decimal" autoComplete="off" className="w-full bg-military-950 border border-military-850 text-center rounded p-1 text-military-100 focus:outline-none" 
                          />
                          <span className="text-[7px] text-military-500 uppercase mt-0.5">Graus</span>
                        </div>
                        <div className="flex flex-col items-center">
                          <input 
                            type="text" 
                            value={latM} 
                            onChange={(e) => {
                              setLatM(e.target.value);
                              updateCenterFromDMS(latD, e.target.value, latS, latH, lngD, lngM, lngS, lngH);
                            }}
                            inputMode="decimal" autoComplete="off" className="w-full bg-military-950 border border-military-850 text-center rounded p-1 text-military-100 focus:outline-none" 
                          />
                          <span className="text-[7px] text-military-500 uppercase mt-0.5">Minutos</span>
                        </div>
                        <div className="flex flex-col items-center">
                          <input 
                            type="text" 
                            value={latS} 
                            onChange={(e) => {
                              setLatS(e.target.value);
                              updateCenterFromDMS(latD, latM, e.target.value, latH, lngD, lngM, lngS, lngH);
                            }}
                            inputMode="decimal" autoComplete="off" className="w-full bg-military-950 border border-military-850 text-center rounded p-1 text-military-100 focus:outline-none" 
                          />
                          <span className="text-[7px] text-military-500 uppercase mt-0.5">Segundos</span>
                        </div>
                        <button
                          onClick={() => {
                            const nextH = latH === 'S' ? 'N' : 'S';
                            setLatH(nextH);
                            updateCenterFromDMS(latD, latM, latS, nextH, lngD, lngM, lngS, lngH);
                          }}
                          className="w-full bg-military-950 border border-sky-600/40 text-center rounded p-1 text-sky-700 font-extrabold hover:bg-military-850 transition-colors uppercase"
                        >
                          {latH}
                        </button>
                      </div>
                    </div>

                    {/* Longitude Row */}
                    <div className="flex gap-2 items-center">
                      <span className="w-10 text-military-400 font-black tracking-wider uppercase text-[8px]">LONG:</span>
                      <div className="grid grid-cols-4 gap-1.5 flex-grow">
                        <div className="flex flex-col items-center">
                          <input 
                            type="text" 
                            value={lngD} 
                            onChange={(e) => {
                              setLngD(e.target.value);
                              updateCenterFromDMS(latD, latM, latS, latH, e.target.value, lngM, lngS, lngH);
                            }}
                            inputMode="decimal" autoComplete="off" className="w-full bg-military-950 border border-military-850 text-center rounded p-1 text-military-100 focus:outline-none" 
                          />
                          <span className="text-[7px] text-military-500 uppercase mt-0.5">Graus</span>
                        </div>
                        <div className="flex flex-col items-center">
                          <input 
                            type="text" 
                            value={lngM} 
                            onChange={(e) => {
                              setLngM(e.target.value);
                              updateCenterFromDMS(latD, latM, latS, latH, lngD, e.target.value, lngS, lngH);
                            }}
                            inputMode="decimal" autoComplete="off" className="w-full bg-military-950 border border-military-850 text-center rounded p-1 text-military-100 focus:outline-none" 
                          />
                          <span className="text-[7px] text-military-500 uppercase mt-0.5">Minutos</span>
                        </div>
                        <div className="flex flex-col items-center">
                          <input 
                            type="text" 
                            value={lngS} 
                            onChange={(e) => {
                              setLngS(e.target.value);
                              updateCenterFromDMS(latD, latM, latS, latH, lngD, lngM, e.target.value, lngH);
                            }}
                            inputMode="decimal" autoComplete="off" className="w-full bg-military-950 border border-military-850 text-center rounded p-1 text-military-100 focus:outline-none" 
                          />
                          <span className="text-[7px] text-military-500 uppercase mt-0.5">Segundos</span>
                        </div>
                        <button
                          onClick={() => {
                            const nextH = lngH === 'W' ? 'E' : 'W';
                            setLngH(nextH);
                            updateCenterFromDMS(latD, latM, latS, latH, lngD, lngM, lngS, nextH);
                          }}
                          className="w-full bg-military-950 border border-sky-600/40 text-center rounded p-1 text-sky-700 font-extrabold hover:bg-military-850 transition-colors uppercase"
                        >
                          {lngH}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2 font-mono text-[10px]">
                    {/* Decimal Latitude Input Row */}
                    <div className="flex gap-2 items-center">
                      <span className="w-14 text-military-400 font-black tracking-wider uppercase text-[8px]">LAT DEC:</span>
                      <input
                        type="text"
                        value={decLat}
                        onChange={(e) => {
                          setDecLat(e.target.value);
                          const parsed = parseFloat(e.target.value);
                          if (!isNaN(parsed)) {
                            setCenter(prev => ({ ...prev, lat: parsed }));
                          }
                        }}
                        inputMode="decimal" autoComplete="off" className="flex-grow bg-military-950 border border-military-850 p-1.5 rounded text-military-100 font-mono text-center focus:outline-none focus:border-sky-600/60"
                        placeholder="Ex: -9.043120"
                      />
                    </div>
                    {/* Decimal Longitude Input Row */}
                    <div className="flex gap-2 items-center">
                      <span className="w-14 text-military-400 font-black tracking-wider uppercase text-[8px]">LNG DEC:</span>
                      <input
                        type="text"
                        value={decLng}
                        onChange={(e) => {
                          setDecLng(e.target.value);
                          const parsed = parseFloat(e.target.value);
                          if (!isNaN(parsed)) {
                            setCenter(prev => ({ ...prev, lng: parsed }));
                          }
                        }}
                        inputMode="decimal" autoComplete="off" className="flex-grow bg-military-950 border border-military-850 p-1.5 rounded text-military-100 font-mono text-center focus:outline-none focus:border-sky-600/60"
                        placeholder="Ex: -68.655810"
                      />
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* 5. TACTICAL GIS MULTI-STORAGE MENU DRAWER */}
      <div className={`absolute top-0 right-0 h-full w-[85%] max-w-sm bg-military-900 border-l border-military-700 z-50 transform transition-transform duration-300 ease-out flex flex-col shadow-2xl ${isMenuOpen ? 'translate-x-0' : 'translate-x-full'}`}>
        
        {/* Drawer Header */}
        <div className="px-4 pb-4 pt-[calc(1rem+env(safe-area-inset-top,0px))] border-b border-military-700 flex items-center justify-between bg-military-800">
          <div className="flex items-center gap-2">
            <Compass className="w-5 h-5 text-military-300 animate-spin-slow" />
            <h1 className="text-sm font-black tracking-wider uppercase text-military-100 font-mono">APLICAÇÕES BPA</h1>
          </div>
          <button 
            onClick={() => setIsMenuOpen(false)}
            className="p-1 px-2.5 rounded-lg border border-military-700 bg-military-900/40 hover:bg-military-800 transition-colors"
          >
            <X className="w-4 h-4 text-military-300" />
          </button>
        </div>

        {/* Sliding Tabs Selection Matrix */}
        <div className="grid grid-cols-4 border-b border-military-700 bg-military-800 text-center font-mono">
          <button
            onClick={() => setActiveTab('ferramentas')}
            className={`py-2 text-xs font-black uppercase transition-all flex flex-col items-center justify-center gap-1 h-14 ${activeTab === 'ferramentas' ? 'bg-military-900 text-sky-700 border-b-2 border-sky-600' : 'text-military-400 hover:text-military-200'}`}
          >
            <Wrench className="w-4 h-4" />
            <span className="tracking-wide">Recursos</span>
          </button>

          <button
            onClick={() => setActiveTab('pontos')}
            className={`py-2 text-xs font-black uppercase transition-all flex flex-col items-center justify-center gap-0.5 h-14 ${activeTab === 'pontos' ? 'bg-military-900 text-sky-700 border-b-2 border-sky-600' : 'text-military-400 hover:text-military-200'}`}
          >
            <MapPin className="w-4 h-4" />
            <span className="leading-tight">Pontos<br />Salvos</span>
          </button>
          
          <button
            onClick={() => setActiveTab('camadas')}
            className={`py-2 text-xs font-black uppercase transition-all flex flex-col items-center justify-center gap-0.5 h-14 ${activeTab === 'camadas' ? 'bg-military-900 text-sky-700 border-b-2 border-sky-600' : 'text-military-400 hover:text-military-200'}`}
          >
            <Layers className="w-4 h-4" />
            <span className="leading-tight">Camadas/<br />Mapas</span>
          </button>
          
          <button
            onClick={() => setActiveTab('trajetos')}
            className={`py-2 text-xs font-black uppercase transition-all flex flex-col items-center justify-center gap-0.5 h-14 ${activeTab === 'trajetos' ? 'bg-military-900 text-sky-700 border-b-2 border-sky-600' : 'text-military-400 hover:text-military-200'}`}
          >
            <Route className="w-4 h-4" />
            <span className="leading-tight">Rotas<br />Gravadas</span>
          </button>
        </div>

        {/* Sliding Tabs Viewport */}
        <div className="flex-grow overflow-y-auto px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] space-y-6">
          {activeTab === 'camadas' && (
            <div className="space-y-4">
              
              {/* SECTION B: GEOPDFS/PDF IMPORTADOS */}
              <div className="border border-military-750 rounded-2xl overflow-hidden bg-military-800">
                <button
                  onClick={() => setIsGeoMapsOpen(!isGeoMapsOpen)}
                  className="w-full flex items-center justify-between px-4 py-3 bg-military-800 hover:bg-military-850/60 transition-colors font-mono cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse" />
                    <span className="text-xs uppercase font-extrabold text-military-100 tracking-wider">Mapas Georreferenciados</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[8px] text-military-300 bg-military-900 border border-military-700 px-1 py-0.5 rounded tracking-widest font-black uppercase">GeoPDF/JSON</span>
                    {isGeoMapsOpen ? <ChevronUp className="w-4 h-4 text-military-400" /> : <ChevronDown className="w-4 h-4 text-military-400" />}
                  </div>
                </button>

                {isGeoMapsOpen && (
                  <div className="p-3 space-y-3">
                    {/* Upload Trigger Input */}
                    <label className="flex items-center justify-center gap-2 border border-dashed border-military-650 hover:border-emerald-500 hover:bg-military-800/30 transition-all p-3 rounded-lg cursor-pointer text-military-205">
                      <Upload className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="font-mono text-[11px] font-bold uppercase tracking-wider">Inserir Mapa (PDF / JSON)</span>
                      <input 
                        type="file" 
                        accept={fileAcceptFor(isIOS(), GEOPDF_FILE_ACCEPT)} 
                        onChange={handlePdfUpload}
                        className="hidden" 
                      />
                    </label>

                    {/* List of imported GeoPDF maps with Overlay Ordering */}
                    {importedMaps.length === 0 ? (
                      <div className="text-center p-3 border border-military-800/50 rounded-lg bg-military-800/10">
                        <p className="font-mono text-[9px] text-military-400 tracking-wider">NENHUM MAPA GEO ANEXADO</p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between px-3 py-2 bg-military-900/90 rounded-xl border border-military-750">
                          <span className="font-mono text-[9px] text-military-300 uppercase font-black tracking-wider">
                            Organizar Sobreposição ({importedMaps.length} {importedMaps.length === 1 ? 'Mapa' : 'Mapas'})
                          </span>
                          <span className="font-mono text-[8.5px] text-emerald-400 bg-emerald-950/70 border border-emerald-700/60 px-2 py-0.5 rounded-md font-black uppercase">
                            Topo ➔ Base
                          </span>
                        </div>

                        {[...importedMaps].reverse().map((m, reverseIdx) => {
                          const realIdx = importedMaps.length - 1 - reverseIdx;
                          const isTop = realIdx === importedMaps.length - 1;
                          const isBase = realIdx === 0;
                          const isActive = activeMapIds.includes(m.id);

                          return (
                            <div 
                              key={m.id}
                              className={`rounded-2xl border-2 transition-all duration-200 overflow-hidden shadow-md ${
                                isActive 
                                  ? 'bg-military-850/95 border-emerald-500/80 shadow-emerald-950/30 ring-1 ring-emerald-400/25' 
                                  : 'bg-military-900/85 border-military-600/90 hover:border-military-500 opacity-80 hover:opacity-100 ring-1 ring-white/10'
                              }`}
                            >
                              {/* Header com nível de camada e botões Subir/Descer */}
                              <div className="p-3.5 pb-2.5 bg-military-900/60 border-b border-military-750/50">
                                <div className="flex items-center justify-between gap-2 mb-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${isTop ? 'bg-emerald-400 shadow-sm shadow-emerald-400/60 animate-pulse' : isBase ? 'bg-blue-400' : 'bg-military-400'}`} />
                                    <span className="font-mono text-[9.5px] font-black text-military-200 uppercase tracking-wide truncate">
                                      {isTop ? 'Camada Topo (Sobreposta)' : isBase ? 'Camada Base (Fundo)' : `Camada Intermediária ${realIdx + 1}`}
                                    </span>
                                  </div>

                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => moveMapLayer(realIdx, 'up')}
                                      disabled={isTop}
                                      className="py-1 px-2 bg-military-800 hover:bg-military-750 disabled:opacity-30 disabled:hover:bg-military-800 border border-military-700 rounded-lg text-emerald-300 font-mono text-[9px] font-bold uppercase flex items-center gap-1 cursor-pointer transition-all active:scale-95"
                                      title="Sobrepor (Ficar por cima)"
                                    >
                                      <ArrowUp className="w-3 h-3 text-emerald-400 shrink-0" />
                                      <span>Subir</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => moveMapLayer(realIdx, 'down')}
                                      disabled={isBase}
                                      className="py-1 px-2 bg-military-800 hover:bg-military-750 disabled:opacity-30 disabled:hover:bg-military-800 border border-military-700 rounded-lg text-military-300 hover:text-military-100 disabled:hover:text-military-300 font-mono text-[9px] font-bold uppercase flex items-center gap-1 cursor-pointer transition-all active:scale-95"
                                      title="Enviar para trás"
                                    >
                                      <ArrowDown className="w-3 h-3 text-sky-700 shrink-0" />
                                      <span>Descer</span>
                                    </button>
                                  </div>
                                </div>

                                {/* Nome do mapa em destaque e legível */}
                                <h4 
                                  className="font-sans text-xs sm:text-[13px] font-black uppercase text-military-100 tracking-wide leading-snug break-words"
                                  title={m.name}
                                >
                                  {m.name}
                                </h4>
                                {(m.manualPositioning === true || m.georeferenced === false) && (
                                  <span className="inline-block mt-1.5 font-mono text-[8.5px] font-black uppercase tracking-wider text-orange-200 bg-orange-950/80 border border-orange-500/70 px-2 py-0.5 rounded-md">
                                    ⚠️ Sem georreferenciamento — posicionado manualmente
                                  </span>
                                )}

                                {/* Barra de Ações: Exibir/Ocultar, Compartilhar, Excluir */}
                                <div className="grid grid-cols-3 gap-1.5 mt-3 pt-2 border-t border-military-800/80">
                                  {/* Botão 1: Exibir / Ocultar */}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (activeMapIds.includes(m.id)) {
                                        setActiveMapIds(prev => prev.filter(id => id !== m.id));
                                      } else {
                                        setActiveMapIds(prev => [...prev, m.id]);
                                        setCenter({
                                          lat: m.topLeft.lat + (m.bottomRight.lat - m.topLeft.lat)/2,
                                          lng: m.topLeft.lng + (m.bottomRight.lng - m.topLeft.lng)/2
                                        });
                                      }
                                    }}
                                    className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl border font-mono text-[10px] font-bold uppercase transition-all active:scale-95 cursor-pointer ${
                                      isActive 
                                        ? 'bg-military-750 border-emerald-500/80 text-military-100 shadow-xs' 
                                        : 'bg-military-800 hover:bg-military-750 border-military-700/80 text-military-300 hover:text-military-100'
                                    }`}
                                    id={`btn-view-${m.id}`}
                                  >
                                    {isActive ? (
                                      <>
                                        <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0 shadow-xs shadow-emerald-400" />
                                        <Eye className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                        <span className="text-military-100 font-extrabold">Ativo</span>
                                      </>
                                    ) : (
                                      <>
                                        <EyeOff className="w-3.5 h-3.5 text-military-400 shrink-0" />
                                        <span>Oculto</span>
                                      </>
                                    )}
                                  </button>

                                  {/* Botão 2: Compartilhar */}
                                  <button
                                    type="button"
                                    onClick={() => handleShareMap(m)}
                                    className="flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl bg-military-800 hover:bg-military-750 border border-military-700/80 text-military-200 hover:text-emerald-300 font-mono text-[10px] font-bold uppercase transition-all active:scale-95 cursor-pointer"
                                    title="Compartilhar Mapa"
                                    id={`btn-share-${m.id}`}
                                  >
                                    <Share2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                    <span>Enviar</span>
                                  </button>

                                  {/* Botão 3: Excluir */}
                                  <button
                                    type="button"
                                    onClick={() => removeMap(m.id, m.name)}
                                    className="flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl bg-military-800 hover:bg-red-950/40 border border-military-700/80 hover:border-red-600/50 text-military-300 hover:text-red-300 font-mono text-[10px] font-bold uppercase transition-all active:scale-95 cursor-pointer"
                                    title="Excluir Permanentemente"
                                    id={`btn-delete-${m.id}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5 text-red-400 shrink-0" />
                                    <span>Excluir</span>
                                  </button>
                                </div>
                              </div>

                              {/* Controle de Opacidade/Transparência para Sobreposição */}
                              {isActive && (
                                <div className="p-3.5 bg-military-850/40 border-t border-military-800/60">
                                  <div className="flex items-center justify-between mb-1.5">
                                    <span className="font-mono text-[9.5px] text-military-300 uppercase font-black tracking-wider">
                                      Opacidade / Transparência:
                                    </span>
                                    <span className="font-mono text-[9px] text-emerald-400 font-bold">
                                      {Math.round((m.opacity ?? 1.0) * 100)}%
                                    </span>
                                  </div>
                                  <div className="grid grid-cols-4 gap-1 bg-military-900/80 p-1 rounded-xl border border-military-700/60">
                                    {[
                                      { label: '100%', val: 1.0 },
                                      { label: '75%', val: 0.75 },
                                      { label: '50%', val: 0.5 },
                                      { label: '25%', val: 0.25 }
                                    ].map(op => {
                                      const isSelected = (m.opacity ?? 1.0) === op.val;
                                      return (
                                        <button
                                          key={op.label}
                                          type="button"
                                          onClick={() => updateMapOpacity(m.id, op.val)}
                                          className={`py-1.5 px-2 rounded-lg font-mono text-[10px] font-black uppercase transition-all cursor-pointer text-center ${
                                            isSelected
                                              ? 'bg-emerald-600 text-white shadow-xs border border-emerald-400/40'
                                              : 'text-military-400 hover:text-military-100 hover:bg-military-800/60'
                                          }`}
                                        >
                                          {op.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* SECTION C: CAMADAS VETORIAIS */}
              <div className="border border-military-750 rounded-2xl overflow-hidden bg-military-800">
                <button
                  onClick={() => setIsVectorLayersOpen(!isVectorLayersOpen)}
                  className="w-full flex items-center justify-between px-4 py-3 bg-military-800 hover:bg-military-850/60 transition-colors font-mono cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <span className="w-1.5 h-1.5 bg-sky-600 rounded-full animate-pulse" />
                    <span className="text-xs uppercase font-extrabold text-military-100 tracking-wider">Camadas Vetoriais</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[8px] text-military-200 bg-military-900 border border-military-700 px-1.5 py-0.5 rounded tracking-widest font-black uppercase">
                      GPKG / ZIP / KML / GPX / CSV
                    </span>
                    {kmlLayers.length > 0 && (
                      <span className="font-mono text-[8px] text-sky-700 bg-sky-100 border border-sky-300 px-1.5 py-0.5 rounded font-black">
                        {kmlLayers.length}
                      </span>
                    )}
                    {isVectorLayersOpen ? <ChevronUp className="w-4 h-4 text-military-400" /> : <ChevronDown className="w-4 h-4 text-military-400" />}
                  </div>
                </button>

                {isVectorLayersOpen && (
                  <div className="p-3 space-y-3">
                    
                    {/* Processing / Uploading Status Indicator */}
                    {isProcessingVectorFile && (
                      <div className="p-2.5 rounded-lg bg-military-950/80 border border-blue-600/60 text-sky-700 font-mono text-[9.5px] space-y-2">
                        <div className="flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin text-sky-700 shrink-0" />
                          <span className="flex-1 break-words">{vectorUploadStatus || "Processando arquivo vetorial..."}</span>
                          <button
                            type="button"
                            onClick={() => vectorImportAbortRef.current?.abort()}
                            className="shrink-0 py-1 px-2 rounded-lg border border-red-600/60 text-red-300 font-mono text-[9px] font-bold uppercase cursor-pointer active:scale-95"
                          >
                            Cancelar
                          </button>
                        </div>
                        {vectorUploadProgress !== null && (
                          <div className="h-1.5 rounded-full bg-military-800 overflow-hidden">
                            <div
                              className="h-full bg-sky-600 transition-all"
                              style={{ width: `${vectorUploadProgress}%` }}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {/* Tabelas CSV CAR guardadas (atributos sem geometria) */}
                    {carAttrTables.map(table => (
                      <div key={table.id} className="flex items-center gap-2 p-2.5 rounded-lg bg-military-900/70 border border-military-700 font-mono text-[9.5px] text-military-200">
                        <FileText className="w-4 h-4 text-sky-700 shrink-0" />
                        <span className="flex-1 break-words">
                          Tabela CSV guardada: {table.fileName} ({table.count.toLocaleString('pt-BR')} linhas, sem geometria — associa por cod_imovel ao importar o shapefile)
                        </span>
                        <button
                          type="button"
                          onClick={() => removeCarAttrTable(table.id, table.fileName)}
                          className="shrink-0 py-1 px-2 rounded-lg border border-military-700 text-military-300 font-mono text-[9px] font-bold uppercase cursor-pointer active:scale-95"
                          title="Excluir tabela CSV guardada"
                        >
                          Excluir
                        </button>
                      </div>
                    ))}

                    {/* Botão em destaque INSERIR CAMADA */}
                    <label className="flex items-center justify-center gap-2.5 bg-[#14707f] hover:bg-[#123c4d] active:scale-[0.99] border border-blue-700 shadow-md transition-all py-3.5 px-4 rounded-xl cursor-pointer text-white group">
                      <Upload className="w-4 h-4 text-white group-hover:scale-110 transition-transform shrink-0" />
                      <span className="font-mono text-xs font-black uppercase tracking-wider text-white">
                        INSERIR CAMADA
                      </span>
                      <input
                        type="file"
                        multiple
                        accept={fileAcceptFor(isIOS(), VECTOR_FILE_ACCEPT)}
                        disabled={isProcessingVectorFile}
                        onChange={handleVectorFileUpload}
                        className="hidden" 
                      />
                    </label>

                    {/* Vector Listings */}
                    <div className="space-y-3">
                      {kmlLayers.length === 0 ? (
                        <div className="text-center p-3.5 border border-military-800/50 rounded-lg bg-military-800/10">
                          <p className="font-mono text-[9px] text-military-400 tracking-wider">NENHUMA CAMADA VETORIAL ATIVA</p>
                        </div>
                      ) : (
                        kmlLayers.map((k, layerIndex) => {
                          const isVisible = k.visible;
                          const currentColor = k.color || '#eab308';
                          const currentThickness = k.thickness || 'grossa';
                          const isOptionsOpen = !!openLayerOptions[k.id];

                          return (
                            <div 
                              key={k.id}
                              className={`rounded-2xl border-2 transition-all duration-200 overflow-hidden shadow-md ${
                                isVisible 
                                  ? 'bg-military-850/95 border-military-600 hover:border-sky-600/70 shadow-military-950/40 ring-1 ring-white/10' 
                                  : 'bg-military-900/85 border-military-700/90 opacity-80 hover:opacity-100 ring-1 ring-white/5'
                              }`}
                            >
                              {/* 1. Header: Indicador de cor, Nome, Contagem de feições e Botão OPÇÕES */}
                              <div className="p-3.5 bg-military-900/70">
                                <div className="flex items-start justify-between gap-2.5">
                                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                    <span 
                                      className="w-3.5 h-3.5 rounded-full shrink-0 mt-0.5 shadow-sm border border-white/20 transition-transform"
                                      style={{ backgroundColor: currentColor }}
                                      title={`Cor ativa: ${currentColor}`}
                                    />
                                    <div className="min-w-0 flex-1">
                                      <h4 
                                        className="font-sans text-xs sm:text-[13px] font-black uppercase text-military-100 tracking-wide leading-snug break-words"
                                        title={displayLayerName(k.name)}
                                      >
                                        {displayLayerName(k.name)}
                                      </h4>
                                      <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                                        {(k.demonstrativo === true || isDemonstrativeLayerName(k.name) || isDemonstrativeLayerName(k.id)) && (
                                          <span className="font-mono text-[8.5px] px-2 py-0.5 rounded-md bg-amber-500 border border-amber-200 text-zinc-950 uppercase font-black tracking-wider">
                                            ⚠️ Demonstrativo — Não oficial
                                          </span>
                                        )}
                                        <span className="font-mono text-[9px] px-2 py-0.5 rounded-md bg-military-800 border border-military-700 text-sky-700 uppercase font-black tracking-wider">
                                          {k.format ? k.format.toUpperCase() : 'VETORIAL'}
                                        </span>
                                        <span className="font-mono text-[10px] text-military-200 font-bold">
                                          {layerFeatureCount(k).toLocaleString('pt-BR')} feições
                                        </span>
                                        {k.compact?.csvMatched ? (
                                          <span className="font-mono text-[8.5px] px-2 py-0.5 rounded-md bg-emerald-950/70 border border-emerald-700/60 text-emerald-400 uppercase font-black tracking-wider">
                                            CSV associado: {k.compact.csvMatched.toLocaleString('pt-BR')}
                                          </span>
                                        ) : null}
                                        <span className="text-[9.5px] font-mono text-military-400">
                                          • Sem preenchimento
                                        </span>
                                      </div>
                                    </div>
                                  </div>

                                  {/* Botão OPÇÕES para alternar/ocultar as alterações */}
                                  <button
                                    type="button"
                                    onClick={() => toggleLayerOptions(k.id)}
                                    className={`flex items-center gap-1.5 py-1.5 px-2.5 rounded-xl border font-mono text-[10.5px] font-bold uppercase transition-all active:scale-95 cursor-pointer shrink-0 ${
                                      isOptionsOpen
                                        ? 'bg-military-750 border-military-500 text-military-100 shadow-xs'
                                        : 'bg-military-800 hover:bg-military-750 border-military-700/90 text-military-300 hover:text-military-100'
                                    }`}
                                    title={isOptionsOpen ? "Ocultar opções de alteração" : "Exibir opções de alteração"}
                                  >
                                    <SlidersHorizontal className="w-3.5 h-3.5 text-military-300" />
                                    <span>Opções</span>
                                    {isOptionsOpen ? (
                                      <ChevronUp className="w-3.5 h-3.5 text-military-400" />
                                    ) : (
                                      <ChevronDown className="w-3.5 h-3.5 text-military-400" />
                                    )}
                                  </button>
                                </div>
                              </div>

                              {/* Painel de Alterações (Ocultado ou Exibido pelo Botão Opções) */}
                              {isOptionsOpen && (
                                <div className="border-t border-military-800/80 bg-military-850/40">
                                  {/* 2. Barra de Ações: Ativa/Oculta, Compartilhar e Excluir */}
                                  <div className="p-3 grid grid-cols-3 gap-2 bg-military-900/40">
                                    {/* Botão Visibilidade (Ativa / Oculta) com tonalidade coerente e texto nítido */}
                                    <button
                                      type="button"
                                      onClick={() => toggleKmlVisible(k.id)}
                                      className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl border font-mono text-[10px] font-bold uppercase transition-all active:scale-95 cursor-pointer ${
                                        isVisible
                                          ? 'bg-military-750 border-sky-600/80 text-military-100 shadow-xs'
                                          : 'bg-military-800 hover:bg-military-750 border-military-700/80 text-military-300 hover:text-military-100'
                                      }`}
                                      title={isVisible ? "Ocultar camada do mapa" : "Exibir camada no mapa"}
                                    >
                                      {isVisible ? (
                                        <>
                                          <span className="w-2 h-2 rounded-full bg-blue-400 shrink-0 shadow-xs shadow-blue-400" />
                                          <Eye className="w-3.5 h-3.5 text-sky-700 shrink-0" />
                                          <span className="text-military-100 font-extrabold">Ativa</span>
                                        </>
                                      ) : (
                                        <>
                                          <EyeOff className="w-3.5 h-3.5 text-military-400 shrink-0" />
                                          <span>Oculta</span>
                                        </>
                                      )}
                                    </button>

                                    {/* Botão Compartilhar */}
                                    <button
                                      type="button"
                                      onClick={() => shareVectorLayer(k)}
                                      className="flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl bg-military-800 hover:bg-military-750 border border-military-700/80 text-military-200 hover:text-emerald-300 font-mono text-[10px] font-bold uppercase transition-all active:scale-95 cursor-pointer"
                                      title="Compartilhar camada"
                                    >
                                      <Share2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                      <span>Enviar</span>
                                    </button>

                                    {/* Botão Excluir */}
                                    <button
                                      type="button"
                                      onClick={() => removeKml(k.id, k.name)}
                                      className="flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl bg-military-800 hover:bg-red-950/40 border border-military-700/80 hover:border-red-600/50 text-military-200 hover:text-red-300 font-mono text-[10px] font-bold uppercase transition-all active:scale-95 cursor-pointer"
                                      title="Excluir camada permanentemente"
                                    >
                                      <Trash2 className="w-3.5 h-3.5 text-red-400 shrink-0" />
                                      <span>Excluir</span>
                                    </button>
                                  </div>

                                  {/* Sobreposição: Subir/Descer + Opacidade */}
                                  <div className="px-3 pb-3 space-y-2.5 bg-military-900/40">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-mono text-[9.5px] text-military-300 uppercase font-black tracking-wider">
                                        Sobreposição:
                                      </span>
                                      <div className="flex items-center gap-1">
                                        <button
                                          type="button"
                                          onClick={() => moveVectorLayer(layerIndex, 'up')}
                                          disabled={layerIndex >= kmlLayers.length - 1}
                                          className="py-1 px-2 bg-military-800 hover:bg-military-750 disabled:opacity-30 disabled:hover:bg-military-800 border border-military-700 rounded-lg text-emerald-300 font-mono text-[9px] font-bold uppercase flex items-center gap-1 cursor-pointer transition-all active:scale-95"
                                          title="Subir (ficar mais por cima)"
                                        >
                                          <ArrowUp className="w-3 h-3 text-emerald-400 shrink-0" />
                                          <span>Subir</span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => moveVectorLayer(layerIndex, 'down')}
                                          disabled={layerIndex <= 0}
                                          className="py-1 px-2 bg-military-800 hover:bg-military-750 disabled:opacity-30 disabled:hover:bg-military-800 border border-military-700 rounded-lg text-military-300 hover:text-military-100 disabled:hover:text-military-300 font-mono text-[9px] font-bold uppercase flex items-center gap-1 cursor-pointer transition-all active:scale-95"
                                          title="Descer (ficar mais para trás)"
                                        >
                                          <ArrowDown className="w-3 h-3 text-sky-700 shrink-0" />
                                          <span>Descer</span>
                                        </button>
                                      </div>
                                    </div>
                                    <div className="space-y-1.5">
                                      <div className="flex items-center justify-between">
                                        <span className="font-mono text-[9.5px] text-military-300 uppercase font-black tracking-wider">
                                          Opacidade / Transparência:
                                        </span>
                                        <span className="font-mono text-[9px] text-emerald-400 font-bold">
                                          {Math.round((k.opacity ?? 1.0) * 100)}%
                                        </span>
                                      </div>
                                      <div className="grid grid-cols-4 gap-1 bg-military-900/80 p-1 rounded-xl border border-military-700/60">
                                        {[
                                          { label: '100%', val: 1.0 },
                                          { label: '75%', val: 0.75 },
                                          { label: '50%', val: 0.5 },
                                          { label: '25%', val: 0.25 },
                                        ].map(op => {
                                          const isSelected = (k.opacity ?? 1.0) === op.val;
                                          return (
                                            <button
                                              key={op.label}
                                              type="button"
                                              onClick={() => changeKmlOpacity(k.id, op.val)}
                                              className={`py-1.5 px-2 rounded-lg font-mono text-[10px] font-black uppercase transition-all cursor-pointer text-center ${
                                                isSelected
                                                  ? 'bg-emerald-600 text-white shadow-xs border border-emerald-400/40'
                                                  : 'text-military-400 hover:text-military-100 hover:bg-military-800/60'
                                              }`}
                                            >
                                              {op.label}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  </div>

                                  {/* 3. Painel de Atributos: Cores e Espessura */}
                                  <div className="p-3.5 space-y-3 border-t border-military-800/60">
                                    {/* Seletor de Cores */}
                                    <div className="space-y-1.5">
                                      <div className="flex items-center justify-between">
                                        <span className="font-mono text-[9.5px] text-military-300 uppercase font-black tracking-wider">
                                          Cor das Linhas:
                                        </span>
                                        <span className="font-mono text-[9px] text-military-400 font-bold uppercase">
                                          {
                                            currentColor.toLowerCase() === '#eab308' ? 'Âmbar' :
                                            currentColor.toLowerCase() === '#3b82f6' ? 'Azul' :
                                            currentColor.toLowerCase() === '#ffffff' ? 'Branco' :
                                            currentColor.toLowerCase() === '#16a34a' ? 'Verde' :
                                            currentColor.toLowerCase() === '#dc2626' ? 'Vermelho' :
                                            currentColor.toLowerCase() === '#f97316' ? 'Laranja' : 'Personalizada'
                                          }
                                        </span>
                                      </div>

                                      <div className="flex items-center justify-between gap-1.5 pt-0.5">
                                        {[
                                          { name: 'Âmbar Tático', hex: '#eab308' },
                                          { name: 'Azul Militar', hex: '#3b82f6' },
                                          { name: 'Branco Alta Visibilidade', hex: '#ffffff' },
                                          { name: 'Verde Oliva', hex: '#16a34a' },
                                          { name: 'Vermelho Operacional', hex: '#dc2626' },
                                          { name: 'Laranja Ocre', hex: '#f97316' },
                                        ].map(colorOption => {
                                          const isSelected = currentColor.toLowerCase() === colorOption.hex.toLowerCase();
                                          return (
                                            <button
                                              key={colorOption.hex}
                                              type="button"
                                              onClick={() => changeKmlColor(k.id, colorOption.hex)}
                                              style={{ backgroundColor: colorOption.hex }}
                                              className={`w-7 h-7 rounded-xl flex items-center justify-center transition-all cursor-pointer shadow-sm relative ${
                                                isSelected
                                                  ? 'ring-2 ring-white ring-offset-2 ring-offset-military-900 scale-110'
                                                  : 'opacity-80 hover:opacity-100 hover:scale-105 border border-white/20'
                                              }`}
                                              title={colorOption.name}
                                            >
                                              {isSelected && (
                                                <Check 
                                                  className={`w-3.5 h-3.5 stroke-[3] ${
                                                    colorOption.hex === '#ffffff' ? 'text-black' : 'text-white'
                                                  }`} 
                                                />
                                              )}
                                            </button>
                                          );
                                        })}

                                        {/* Seletor Customizado */}
                                        <label 
                                          className={`relative cursor-pointer w-7 h-7 rounded-xl flex items-center justify-center overflow-hidden bg-gradient-to-tr from-amber-500 via-blue-500 to-red-500 transition-all shadow-sm ${
                                            !['#eab308', '#3b82f6', '#ffffff', '#16a34a', '#dc2626', '#f97316'].includes(currentColor.toLowerCase())
                                              ? 'ring-2 ring-white ring-offset-2 ring-offset-military-900 scale-110'
                                              : 'opacity-85 hover:opacity-100 hover:scale-105 border border-white/30'
                                          }`}
                                          title="Cor Personalizada"
                                        >
                                          <input 
                                            type="color"
                                            value={currentColor}
                                            onChange={(e) => changeKmlColor(k.id, e.target.value)}
                                            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                                          />
                                          <span className="text-[10px] font-black text-white drop-shadow-sm select-none">+</span>
                                        </label>
                                      </div>
                                    </div>

                                    {/* Seletor de Espessura */}
                                    <div className="space-y-1.5 pt-1 border-t border-military-750/30">
                                      <div className="flex items-center justify-between">
                                        <span className="font-mono text-[9.5px] text-military-300 uppercase font-black tracking-wider">
                                          Espessura da Linha:
                                        </span>
                                      </div>

                                      <div className="grid grid-cols-3 gap-1 bg-military-900/80 p-1 rounded-xl border border-military-700/60">
                                        {[
                                          { name: 'Fina', value: 'fina', desc: '1 px' },
                                          { name: 'Média', value: 'media', desc: '2.5 px' },
                                          { name: 'Grossa', value: 'grossa', desc: '4 px' },
                                        ].map(thicknessOption => {
                                          const isActive = currentThickness === thicknessOption.value;
                                          return (
                                            <button
                                              key={thicknessOption.value}
                                              type="button"
                                              onClick={() => changeKmlThickness(k.id, thicknessOption.value as 'grossa' | 'media' | 'fina')}
                                              className={`py-1.5 px-2 rounded-lg font-mono text-[10px] font-black uppercase transition-all flex flex-col items-center justify-center cursor-pointer ${
                                                isActive
                                                  ? 'bg-military-600 text-white shadow-xs border border-military-400/40'
                                                  : 'text-military-400 hover:text-military-100 hover:bg-military-800/60'
                                              }`}
                                            >
                                              <span>{thicknessOption.name}</span>
                                              <span className="text-[7.5px] font-normal opacity-70">{thicknessOption.desc}</span>
                                            </button>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

            </div>
          )}

          {activeTab === 'ferramentas' && (
            <div className="space-y-4">
              <div className="p-1 border-b border-military-800 pb-2">
                <span className="font-mono text-[9px] text-military-400 uppercase tracking-widest font-black">RECURSOS DE MAPEAMENTO</span>
              </div>

              {/* Botão ADICIONAR PONTO (tamanho padronizado com os botões de medição) */}
              <button
                onClick={() => {
                  setMeasuringMode('add_point');
                  syncDMSFromLatLng(center.lat, center.lng);
                  setIsMenuOpen(false);
                }}
                className="w-full flex items-center justify-between px-4 py-3 bg-military-800 hover:bg-military-850/60 transition-colors border border-military-750 rounded-2xl font-mono cursor-pointer group"
              >
                <div className="flex items-center gap-2.5">
                  <span className="p-2 rounded-xl bg-sky-100 text-[#14707f] flex items-center justify-center"><MapPin className="w-4 h-4" /></span>
                  <span className="text-xs uppercase font-extrabold text-military-100 tracking-wider">Adicionar Ponto</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[8px] text-military-300 bg-military-900 border border-military-700 px-1.5 py-0.5 rounded tracking-widest font-black uppercase">
                    {savedPoints.filter(p => !p.isTrack).length} Salvos
                  </span>
                </div>
              </button>

              <div className="p-1 border-b border-military-800 pt-1 pb-1.5">
                <span className="font-mono text-[9px] text-military-400 uppercase tracking-widest font-black">MEDIÇÕES E GRAVAÇÕES EM CAMPO</span>
              </div>

              {/* Collapsible Dropdowns: Medir Distância, Calcular Área, Gravar Trilhas */}
              <div className="space-y-3">
                
                {/* 1. MEDIR DISTÂNCIA */}
                <div className="border border-military-750 rounded-2xl overflow-hidden bg-military-800">
                  <button
                    onClick={() => {
                      setIsDistanceDropdownOpen(!isDistanceDropdownOpen);
                      setIsAreaDropdownOpen(false);
                      setIsTrackDropdownOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-4 py-3 bg-military-800 hover:bg-military-850/60 transition-colors font-mono cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="p-2 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center"><Route className="w-4 h-4" /></span>
                      <span className="text-xs uppercase font-extrabold text-military-100 tracking-wider">Medir Distância</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[8px] text-military-300 bg-military-900 border border-military-700 px-1.5 py-0.5 rounded tracking-widest font-black uppercase">
                        {savedDistances.length} Salvas
                      </span>
                      {isDistanceDropdownOpen ? <ChevronUp className="w-4 h-4 text-military-400" /> : <ChevronDown className="w-4 h-4 text-military-400" />}
                    </div>
                  </button>

                  {isDistanceDropdownOpen && (
                    <div className="p-3 space-y-3">
                      {/* Medir Nova Distância Trigger */}
                      <button
                        onClick={() => {
                          setMeasuringMode('measure_distance');
                          setMeasurePoints([]);
                          setIsMenuOpen(false); // Close slider to let user click on canvas
                                }}
                        className="w-full flex items-center justify-center gap-2 border border-dashed border-military-650 hover:border-sky-600 hover:bg-military-800/30 transition-all p-3 rounded-lg text-military-205 cursor-pointer"
                      >
                        <Plus className="w-4 h-4 text-sky-700 shrink-0" />
                        <span className="font-mono text-[11px] font-bold uppercase tracking-wider">Medir Nova Distância</span>
                      </button>

                      {/* List of saved distances */}
                      <div className="space-y-2 max-h-[220px] overflow-y-auto pr-0.5 text-left">
                        {savedDistances.length === 0 ? (
                          <div className="text-center p-2.5 border border-military-800/50 rounded-lg bg-military-800/10">
                            <p className="font-mono text-[8.5px] text-military-400 tracking-wider uppercase">NENHUMA DISTÂNCIA GRAVADA</p>
                          </div>
                        ) : (
                          savedDistances.map(sd => (
                            <div 
                              key={sd.id}
                              className={`flex flex-col border p-2.5 rounded-xl transition-all ${expandedDistanceMenuId === sd.id ? 'border-military-600 bg-military-800/40' : 'border-military-750 bg-military-850/60 hover:border-military-600'}`}
                            >
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2 truncate max-w-[70%]">
                                  <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 shadow-lg shadow-emerald-500/30 animate-pulse" />
                                  <div className="flex flex-col truncate">
                                    <span className="font-sans text-[11px] uppercase font-black text-military-100 truncate">
                                      {sd.name}
                                    </span>
                                    <span className="font-mono text-[8.5px] text-military-450 mt-0.5">
                                      {sd.distance.toFixed(2)} km &bull; {sd.points.length} pts
                                    </span>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    onClick={() => {
                                      if (sd.points.length > 0) {
                                        setCenter({ lat: sd.points[0].lat, lng: sd.points[0].lng });
                                        setZoom(15);
                                        setIsMenuOpen(false);
                                        showTemporaryStatus(`Centrado em: ${sd.name}`);
                                      }
                                    }}
                                    className="px-2 py-1 bg-[#14707f] hover:bg-[#14707f] text-white font-mono text-[9px] font-black rounded-lg uppercase tracking-wider transition-all"
                                  >
                                    Ir
                                  </button>
                                  <button
                                    onClick={() => setExpandedDistanceMenuId(expandedDistanceMenuId === sd.id ? null : sd.id)}
                                    className={`p-1 rounded-lg border border-transparent transition-all ${expandedDistanceMenuId === sd.id ? 'bg-military-800 text-military-100 border-military-600' : 'text-military-400 hover:text-military-202 hover:bg-military-850'}`}
                                  >
                                    <Menu className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              {/* expanded action links in line with Hamburger menu */}
                              {expandedDistanceMenuId === sd.id && (
                                <div className="grid grid-cols-4 gap-1.5 border-t border-military-800/80 pt-2.5 mt-2.5 animate-fadeIn">
                                  <button
                                    onClick={() => {
                                      setMeasurePoints(sd.points.map(pt => ({ lat: pt.lat, lng: pt.lng })));
                                      setEditingSavedDistanceId(sd.id);
                                      setMeasuringMode('measure_distance');
                                      setIsMenuOpen(false);
                                      if (sd.points.length > 0) setCenter({ lat: sd.points[0].lat, lng: sd.points[0].lng });
                                      showTemporaryStatus('Segure um marcador e arraste para ajustar; depois toque em Salvar.');
                                    }}
                                    className="col-span-4 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-[#14707f] text-white font-mono text-[9px] font-black uppercase tracking-wider transition-all cursor-pointer"
                                  >
                                    Ajustar pontos no mapa
                                  </button>
                                  {editingDistanceId === sd.id ? (
                                    <div className="col-span-4 flex flex-col gap-1.5 p-1 bg-military-900 rounded-lg">
                                      <span className="font-mono text-[7px] text-military-400 uppercase font-black tracking-wider px-1">Renomear Trajeto:</span>
                                      <div className="flex gap-1.5">
                                        <input
                                          type="text"
                                          value={editItemName}
                                          onChange={e => setEditItemName(e.target.value)}
                                          className="flex-grow bg-black/60 border border-military-800 px-2 py-1 text-[10px] rounded text-emerald-300 font-mono focus:outline-none focus:border-emerald-500"
                                          placeholder="Ex. Divisória Norte"
                                        />
                                        <button
                                          onClick={() => {
                                            if (editItemName.trim()) {
                                              setSavedDistances(prev => prev.map(item => item.id === sd.id ? { ...item, name: editItemName.trim() } : item));
                                              setEditingDistanceId(null);
                                              showTemporaryStatus("Nome do trajeto atualizado!");
                                            }
                                          }}
                                          className="bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-[8px] font-bold text-white uppercase rounded font-mono"
                                        >
                                          OK
                                        </button>
                                        <button
                                          onClick={() => setEditingDistanceId(null)}
                                          className="bg-military-800 border border-military-700 px-2 py-1 text-[8px] font-bold text-military-300 uppercase rounded font-mono"
                                        >
                                          Sair
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <>
                                      <button
                                        onClick={() => shareDistanceAsKml(sd)}
                                        className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white"
                                        title="Compartilhar como KML"
                                      >
                                        <Share2 className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                        <span className="font-mono text-[7.5px] uppercase tracking-wide">Partilhar</span>
                                      </button>

                                      <button
                                        onClick={() => {
                                          setEditItemName(sd.name);
                                          setEditingDistanceId(sd.id);
                                        }}
                                        className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white"
                                        title="Editar Nome"
                                      >
                                        <Pencil className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                        <span className="font-mono text-[7.5px] uppercase tracking-wide">Editar</span>
                                      </button>

                                      <button
                                        onClick={() => {
                                          const text = `${sd.name} | Total: ${sd.distance.toFixed(2)} km | Coordenadas: ${sd.points.map((p, idx) => `P${idx+1}: [${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}]`).join(' -> ')}`;
                                          void copyWithStatus(text, "Coordenadas do trajeto copiadas!");
                                        }}
                                        className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white"
                                        title="Copiar Coordenadas"
                                      >
                                        <Copy className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                        <span className="font-mono text-[7.5px] uppercase tracking-wide">Copiar</span>
                                      </button>

                                      <button
                                        onClick={() => {
                                          setSavedDistances(prev => prev.filter(x => x.id !== sd.id));
                                          showTemporaryStatus("Trajeto removido permanentemente.");
                                        }}
                                        className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white animate-fadeIn"
                                        title="Excluir"
                                      >
                                        <Trash2 className="w-3.5 h-3.5 text-red-400 mb-0.5" />
                                        <span className="font-mono text-[7.5px] uppercase tracking-wide">Excluir</span>
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* 2. ÁREA (HA) DROPDOWN */}
                <div className="border border-military-750 rounded-2xl overflow-hidden bg-military-800">
                  <button
                    onClick={() => {
                      setIsAreaDropdownOpen(!isAreaDropdownOpen);
                      setIsDistanceDropdownOpen(false);
                      setIsTrackDropdownOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-4 py-3 bg-military-800 hover:bg-military-850/60 transition-colors font-mono cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="p-2 rounded-xl bg-sky-100 text-sky-700 flex items-center justify-center"><Maximize2 className="w-4 h-4" /></span>
                      <span className="text-xs uppercase font-extrabold text-military-100 tracking-wider">Calcular Área</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[8px] text-military-300 bg-military-900 border border-military-700 px-1.5 py-0.5 rounded tracking-widest font-black uppercase">
                        {savedAreas.length} Salvas
                      </span>
                      {isAreaDropdownOpen ? <ChevronUp className="w-4 h-4 text-military-400" /> : <ChevronDown className="w-4 h-4 text-military-400" />}
                    </div>
                  </button>

                  {isAreaDropdownOpen && (
                    <div className="p-3 space-y-3">
                      {/* Calcular Nova Área Trigger */}
                      <button
                        onClick={() => {
                          setMeasuringMode('measure_area');
                          setAreaPoints([]);
                          setIsMenuOpen(false); // Close slider to let user click on canvas
                                }}
                        className="w-full flex items-center justify-center gap-2 border border-dashed border-military-650 hover:border-yellow-600 hover:bg-military-800/30 transition-all p-3 rounded-lg text-military-205 cursor-pointer"
                      >
                        <Plus className="w-4 h-4 text-yellow-600 shrink-0" />
                        <span className="font-mono text-[11px] font-bold uppercase tracking-wider">Calcular Nova Área</span>
                      </button>

                      {/* List of saved areas */}
                      <div className="space-y-2 max-h-[220px] overflow-y-auto pr-0.5 text-left">
                        {savedAreas.length === 0 ? (
                          <div className="text-center p-2.5 border border-military-800/50 rounded-lg bg-military-800/10">
                            <p className="font-mono text-[8.5px] text-military-400 tracking-wider uppercase">NENHUMA ÁREA GRAVADA</p>
                          </div>
                        ) : (
                          savedAreas.map(sa => (
                            <div 
                              key={sa.id}
                              className={`flex flex-col border p-2.5 rounded-xl transition-all ${expandedAreaMenuId === sa.id ? 'border-military-600 bg-military-800/40' : 'border-military-750 bg-military-850/60 hover:border-military-600'}`}
                            >
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2 truncate max-w-[70%]">
                                  <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0 shadow-lg shadow-emerald-500/30 animate-pulse" />
                                  <div className="flex flex-col truncate">
                                    <span className="font-sans text-[11px] uppercase font-black text-military-100 truncate">
                                      {sa.name}
                                    </span>
                                    <span className="font-mono text-[8.5px] text-military-450 mt-0.5">
                                      {sa.area.toFixed(2)} ha &bull; {sa.points.length} vértices
                                    </span>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    onClick={() => {
                                      if (sa.points.length > 0) {
                                        setCenter({ lat: sa.points[0].lat, lng: sa.points[0].lng });
                                        setZoom(15);
                                        setIsMenuOpen(false);
                                        showTemporaryStatus(`Centrado em: ${sa.name}`);
                                      }
                                    }}
                                    className="px-2 py-1 bg-[#14707f] hover:bg-[#14707f] text-white font-mono text-[9px] font-black rounded-lg uppercase tracking-wider transition-all"
                                  >
                                    Ir
                                  </button>
                                  <button
                                    onClick={() => setExpandedAreaMenuId(expandedAreaMenuId === sa.id ? null : sa.id)}
                                    className={`p-1 rounded-lg border border-transparent transition-all ${expandedAreaMenuId === sa.id ? 'bg-military-800 text-military-100 border-military-600' : 'text-military-400 hover:text-military-202 hover:bg-military-850'}`}
                                  >
                                    <Menu className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>

                              {/* expanded action links for Area */}
                              {expandedAreaMenuId === sa.id && (
                                <div className="grid grid-cols-4 gap-1.5 border-t border-military-800/80 pt-2.5 mt-2.5 animate-fadeIn">
                                  <button
                                    onClick={() => {
                                      setAreaPoints(sa.points.map(pt => ({ lat: pt.lat, lng: pt.lng })));
                                      setEditingSavedAreaId(sa.id);
                                      setMeasuringMode('measure_area');
                                      setIsMenuOpen(false);
                                      if (sa.points.length > 0) setCenter({ lat: sa.points[0].lat, lng: sa.points[0].lng });
                                      showTemporaryStatus('Segure um vértice e arraste para ajustar; depois toque em Salvar.');
                                    }}
                                    className="col-span-4 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-[#14707f] text-white font-mono text-[9px] font-black uppercase tracking-wider transition-all cursor-pointer"
                                  >
                                    Ajustar pontos no mapa
                                  </button>
                                  {editingAreaId === sa.id ? (
                                    <div className="col-span-4 flex flex-col gap-1.5 p-1 bg-military-900 rounded-lg">
                                      <span className="font-mono text-[7px] text-military-400 uppercase font-black tracking-wider px-1">Renomear Área:</span>
                                      <div className="flex gap-1.5">
                                        <input
                                          type="text"
                                          value={editItemName}
                                          onChange={e => setEditItemName(e.target.value)}
                                          className="flex-grow bg-black/60 border border-military-700 px-2 py-1 text-[10px] rounded text-emerald-300 font-mono focus:outline-none focus:border-emerald-500"
                                          placeholder="Ex. Gleba Alfa"
                                        />
                                        <button
                                          onClick={() => {
                                            if (editItemName.trim()) {
                                              setSavedAreas(prev => prev.map(item => item.id === sa.id ? { ...item, name: editItemName.trim() } : item));
                                              setEditingAreaId(null);
                                              showTemporaryStatus("Nome da área atualizado!");
                                            }
                                          }}
                                          className="bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-[8px] font-bold text-white uppercase rounded font-mono"
                                        >
                                          OK
                                        </button>
                                        <button
                                          onClick={() => setEditingAreaId(null)}
                                          className="bg-military-800 border border-military-700 px-2 py-1 text-[8px] font-bold text-military-300 uppercase rounded font-mono"
                                        >
                                          Sair
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <>
                                      <button
                                        onClick={() => shareAreaAsKml(sa)}
                                        className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white"
                                        title="Compartilhar como KML"
                                      >
                                        <Share2 className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                        <span className="font-mono text-[7.5px] uppercase tracking-wide">Partilhar</span>
                                      </button>

                                      <button
                                        onClick={() => {
                                          setEditItemName(sa.name);
                                          setEditingAreaId(sa.id);
                                        }}
                                        className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white"
                                        title="Editar Nome"
                                      >
                                        <Pencil className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                        <span className="font-mono text-[7.5px] uppercase tracking-wide">Editar</span>
                                      </button>

                                      <button
                                        onClick={() => {
                                          const text = `${sa.name} | Tamanho: ${sa.area.toFixed(2)} ha | Vértices: ${sa.points.map((p, idx) => `V${idx+1}: [${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}]`).join(' -> ')}`;
                                          void copyWithStatus(text, "Coordenadas da área copiadas!");
                                        }}
                                        className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white"
                                        title="Copiar Coordenadas"
                                      >
                                        <Copy className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                        <span className="font-mono text-[7.5px] uppercase tracking-wide">Copiar</span>
                                      </button>

                                      <button
                                        onClick={() => {
                                          setSavedAreas(prev => prev.filter(x => x.id !== sa.id));
                                          showTemporaryStatus("Área de terra removida.");
                                        }}
                                        className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white animate-fadeIn"
                                        title="Excluir"
                                      >
                                        <Trash2 className="w-3.5 h-3.5 text-red-400 mb-0.5" />
                                        <span className="font-mono text-[7.5px] uppercase tracking-wide">Excluir</span>
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* 3. GRAVAR TRILHAS */}
                <div className="border border-military-750 rounded-2xl overflow-hidden bg-military-800">
                  <button
                    onClick={() => {
                      setIsTrackDropdownOpen(!isTrackDropdownOpen);
                      setIsDistanceDropdownOpen(false);
                      setIsAreaDropdownOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-4 py-3 bg-military-800 hover:bg-military-850/60 transition-colors font-mono cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className={`p-2 rounded-xl flex items-center justify-center ${isRecordingGpsTrack ? 'bg-red-100 text-red-600' : 'bg-teal-100 text-teal-700'}`}><Navigation className="w-4 h-4" /></span>
                      <span className="text-xs uppercase font-extrabold text-military-100 tracking-wider">Gravar Trilhas</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {isRecordingGpsTrack ? (
                        <span className="font-mono text-[8px] bg-red-950/90 border border-red-500 text-red-300 px-1.5 py-0.5 rounded tracking-widest font-black uppercase animate-pulse">
                          REC &bull; {formatElapsedTime(recordedTrackElapsedTime)}
                        </span>
                      ) : (
                        <span className="font-mono text-[8px] text-military-300 bg-military-900 border border-military-700 px-1.5 py-0.5 rounded tracking-widest font-black uppercase">
                          {savedPoints.filter(p => p.isTrack).length} Salvas
                        </span>
                      )}
                      {isTrackDropdownOpen ? <ChevronUp className="w-4 h-4 text-military-400" /> : <ChevronDown className="w-4 h-4 text-military-400" />}
                    </div>
                  </button>

                  {isTrackDropdownOpen && (
                    <div className="p-3 space-y-3">
                      {isRecordingGpsTrack ? (
                        <div className="space-y-3">
                          {/* Realtime Stats */}
                          <div className="grid grid-cols-3 gap-2 font-mono">
                            <div className="bg-military-900 border border-military-750 p-2 rounded-lg text-center">
                              <span className="text-[7.5px] text-military-400 uppercase font-bold block">TEMPO</span>
                              <span className="text-[10px] text-emerald-400 font-extrabold">{formatElapsedTime(recordedTrackElapsedTime)}</span>
                            </div>
                            <div className="bg-military-900 border border-military-750 p-2 rounded-lg text-center">
                              <span className="text-[7.5px] text-military-400 uppercase font-bold block">DISTÂNCIA</span>
                              <span className="text-[10px] text-emerald-400 font-extrabold">{(recordedTrackDistance / 1000).toFixed(2)} km</span>
                            </div>
                            <div className="bg-military-900 border border-military-750 p-2 rounded-lg text-center">
                              <span className="text-[7.5px] text-military-400 uppercase font-bold block">PONTOS</span>
                              <span className="text-[10px] text-emerald-400 font-extrabold">{recordedTrackPoints.length}</span>
                            </div>
                          </div>

                          <button
                            onClick={() => { void saveTrackRecording(); }}
                            className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 border border-emerald-500 text-white font-sans text-[11px] font-black uppercase rounded-xl tracking-wider shadow-md transition-all cursor-pointer flex items-center justify-center gap-2"
                          >
                            <Save className="w-3.5 h-3.5" />
                            SALVAR GRAVAÇÃO DE TRILHA
                          </button>

                          <button
                            onClick={cancelTrackRecording}
                            className="w-full py-2 bg-military-800 hover:bg-red-950/30 border border-military-750 hover:border-red-900/50 text-military-400 hover:text-red-400 font-sans text-[9px] font-black uppercase rounded-xl tracking-wider transition-all cursor-pointer"
                          >
                            DESCARTAR GRAVAÇÃO
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {/* Name input */}
                          <div>
                            <label className="font-mono text-[8px] uppercase font-black text-military-450 block mb-1 tracking-wide">
                              NOME DA TRILHA
                            </label>
                            <input
                              type="text"
                              placeholder={`TRILHA GPS ${savedPoints.filter(p => p.isTrack).length + 1}`}
                              value={inputTrackName}
                              onChange={(e) => setInputTrackName(e.target.value)}
                              className="w-full px-3 py-2 bg-military-900 border border-military-750 focus:border-military-500 focus:outline-none rounded-lg text-military-100 font-sans text-xs"
                            />
                          </div>

                          {trackRecordingWarning({ native: isNativeApp(), ios: isIOS() }) && (
                            <p className="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-2 leading-snug">
                              {trackRecordingWarning({ native: isNativeApp(), ios: isIOS() })}
                            </p>
                          )}

                          {/* Start Button */}
                          <button
                            onClick={() => {
                              const nameToUse = inputTrackName.trim() || `TRILHA GPS ${savedPoints.filter(p => p.isTrack).length + 1}`;
                              if (startNewRecording(nameToUse)) {
                                setInputTrackName('');
                                setIsMenuOpen(false);
                              }
                            }}
                            className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 border border-emerald-500 text-white font-sans text-[11px] font-black uppercase rounded-xl tracking-wider shadow-md transition-all cursor-pointer flex items-center justify-center gap-2"
                          >
                            <span className="w-2 h-2 rounded-full bg-white animate-pulse"></span>
                            INICIAR GRAVAÇÃO DE TRILHA
                          </button>

                          {/* List of saved tracks */}
                          <div className="space-y-2 max-h-[220px] overflow-y-auto pr-0.5 text-left border-t border-military-750/50 pt-2">
                            <span className="font-mono text-[8px] text-military-400 uppercase font-black tracking-wider block">
                              TRILHAS GRAVADAS ({savedPoints.filter(p => p.isTrack).length})
                            </span>
                            {savedPoints.filter(p => p.isTrack).length === 0 ? (
                              <div className="text-center p-2.5 border border-military-800/50 rounded-lg bg-military-800/10">
                                <p className="font-mono text-[8.5px] text-military-400 tracking-wider uppercase">NENHUMA TRILHA GRAVADA</p>
                              </div>
                            ) : (
                              savedPoints.filter(p => p.isTrack).map(track => (
                                <div 
                                  key={track.id}
                                  className={`flex flex-col border p-2.5 rounded-xl transition-all ${expandedTrackMenuId === track.id ? 'border-military-600 bg-military-800/40' : 'border-military-750 bg-military-850/60 hover:border-military-600'}`}
                                >
                                  <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2 truncate max-w-[70%]">
                                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 shadow-lg shadow-emerald-500/30 animate-pulse" />
                                      <div className="flex flex-col truncate">
                                        <span className="font-sans text-[11px] uppercase font-black text-military-100 truncate">
                                          {track.name}
                                        </span>
                                        <span className="font-mono text-[8.5px] text-military-450 mt-0.5">
                                          {((track.distance || 0) / 1000).toFixed(2)} km &bull; {track.points?.length || 0} pts &bull; {formatElapsedTime(track.duration || 0)}
                                        </span>
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <button
                                        onClick={() => {
                                          if (track.points && track.points.length > 0) {
                                            setCenter({ lat: track.points[0].lat, lng: track.points[0].lng });
                                            setZoom(16);
                                            setIsMenuOpen(false);
                                            showTemporaryStatus(`Centrado na trilha: ${track.name}`);
                                          }
                                        }}
                                        className="px-2 py-1 bg-[#14707f] hover:bg-[#14707f] text-white font-mono text-[9px] font-black rounded-lg uppercase tracking-wider transition-all cursor-pointer"
                                      >
                                        Ir
                                      </button>
                                      <button
                                        onClick={() => setExpandedTrackMenuId(expandedTrackMenuId === track.id ? null : track.id)}
                                        className={`p-1 rounded-lg border border-transparent transition-all cursor-pointer ${expandedTrackMenuId === track.id ? 'bg-military-800 text-military-100 border-military-600' : 'text-military-400 hover:text-military-200 hover:bg-military-850'}`}
                                      >
                                        <Menu className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </div>

                                  {/* expanded action links for Track */}
                                  {expandedTrackMenuId === track.id && (
                                    <div className="grid grid-cols-5 gap-1 border-t border-military-800/80 pt-2.5 mt-2.5 animate-fadeIn">
                                      {editingTrackId === track.id ? (
                                        <div className="col-span-5 flex flex-col gap-1.5 p-1 bg-military-900 rounded-lg">
                                          <span className="font-mono text-[7px] text-military-400 uppercase font-black tracking-wider px-1">Renomear Trilha:</span>
                                          <div className="flex gap-1.5">
                                            <input
                                              type="text"
                                              value={editItemName}
                                              onChange={e => setEditItemName(e.target.value)}
                                              className="flex-grow bg-black/60 border border-military-700 px-2 py-1 text-[10px] rounded text-emerald-300 font-mono focus:outline-none focus:border-emerald-500"
                                              placeholder="Ex. Trilha Mata Alta"
                                            />
                                            <button
                                              onClick={() => {
                                                if (editItemName.trim()) {
                                                  setSavedPoints(prev => prev.map(item => item.id === track.id ? { ...item, name: editItemName.trim() } : item));
                                                  setEditingTrackId(null);
                                                  showTemporaryStatus("Nome da trilha atualizado!");
                                                }
                                              }}
                                              className="bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-[8px] font-bold text-white uppercase rounded font-mono cursor-pointer"
                                            >
                                              OK
                                            </button>
                                            <button
                                              onClick={() => setEditingTrackId(null)}
                                              className="bg-military-800 border border-military-700 px-2 py-1 text-[8px] font-bold text-military-300 uppercase rounded font-mono cursor-pointer"
                                            >
                                              Sair
                                            </button>
                                          </div>
                                        </div>
                                      ) : (
                                        <>
                                          <button
                                            onClick={() => {
                                              if (track.points && track.points.length > 1) {
                                                const { cleanedPoints, distanceMeters, anomaliesRemoved } = sanitizeTrackPoints(track.points);
                                                if (anomaliesRemoved > 0) {
                                                  setSavedPoints(prev => prev.map(item => item.id === track.id ? {
                                                    ...item,
                                                    points: cleanedPoints,
                                                    distance: distanceMeters
                                                  } : item));
                                                  showTemporaryStatus(`Trilha corrigida! ${anomaliesRemoved} salto(s) anômalo(s) removido(s). Nova distância: ${formatDistance(distanceMeters)}.`);
                                                } else {
                                                  showTemporaryStatus("Trilha validada: nenhum salto ou anomalia encontrado.");
                                                }
                                              }
                                            }}
                                            className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-emerald-600 transition-all text-military-300 hover:text-emerald-400 cursor-pointer"
                                            title="Limpar saltos anômalos de GPS (Anti-Glitch)"
                                          >
                                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 mb-0.5" />
                                            <span className="font-mono text-[7px] uppercase tracking-wide">Limpar</span>
                                          </button>

                                          <button
                                            onClick={() => shareTrackAsKml(track)}
                                            className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white cursor-pointer"
                                            title="Compartilhar como KML"
                                          >
                                            <Share2 className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                            <span className="font-mono text-[7.5px] uppercase tracking-wide">Partilhar</span>
                                          </button>

                                          <button
                                            onClick={() => {
                                              setEditItemName(track.name);
                                              setEditingTrackId(track.id);
                                            }}
                                            className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white cursor-pointer"
                                            title="Editar Nome"
                                          >
                                            <Pencil className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                            <span className="font-mono text-[7.5px] uppercase tracking-wide">Editar</span>
                                          </button>

                                          <button
                                            onClick={() => {
                                              const text = `${track.name} | Total: ${((track.distance || 0) / 1000).toFixed(2)} km | Duração: ${formatElapsedTime(track.duration || 0)} | Pontos: ${track.points?.map((p, idx) => `P${idx+1}: [${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}]`).join(' -> ')}`;
                                              void copyWithStatus(text, "Coordenadas da trilha copiadas!");
                                            }}
                                            className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white cursor-pointer"
                                            title="Copiar Coordenadas"
                                          >
                                            <Copy className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                            <span className="font-mono text-[7.5px] uppercase tracking-wide">Copiar</span>
                                          </button>

                                          <button
                                            onClick={() => {
                                              setSavedPoints(prev => prev.filter(x => x.id !== track.id));
                                              showTemporaryStatus("Trilha removida.");
                                            }}
                                            className="flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white animate-fadeIn cursor-pointer"
                                            title="Excluir"
                                          >
                                            <Trash2 className="w-3.5 h-3.5 text-red-400 mb-0.5" />
                                            <span className="font-mono text-[7.5px] uppercase tracking-wide">Excluir</span>
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  )}
                                </div>
                              ))
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

              </div>
            </div>
          )}

          {activeTab === 'pontos' && (() => {
            // Lista única de itens salvos: pontos/marcadores e trilhas
            // (savedPoints), distâncias (savedDistances) e áreas
            // (savedAreas) — mesmas fontes das outras abas, sem
            // duplicar dados nem mudar o armazenamento.
            const allSavedItems = buildSavedItems(savedPoints, savedDistances, savedAreas);
            const savedItemCounts = countSavedItemsByKind(allSavedItems);
            const visibleSavedItems = filterSavedItems(allSavedItems, savedItemsFilter);

            const firstCoordOf = (entry: SavedItemEntry): { lat: number; lng: number } | null => {
              if (entry.kind === 'ponto') return { lat: entry.item.lat, lng: entry.item.lng };
              const first = entry.item.points && entry.item.points.length > 0 ? entry.item.points[0] : null;
              if (first) return { lat: first.lat, lng: first.lng };
              return entry.kind === 'trilha' ? { lat: entry.item.lat, lng: entry.item.lng } : null;
            };

            const goToSavedItem = (entry: SavedItemEntry) => {
              const coord = firstCoordOf(entry);
              if (!coord) return;
              setCenter(coord);
              setZoom(entry.kind === 'distancia' || entry.kind === 'area' ? 15 : 14);
              setIsMenuOpen(false); // Close slider to let user view
              showTemporaryStatus(`Centrado em: ${entry.name}`);
            };

            const copySavedItem = (entry: SavedItemEntry) => {
              let text = '';
              if (entry.kind === 'ponto') {
                const pt = entry.item;
                text = `Marcador: ${pt.name} | Coordenadas: Lat ${decimalToDMS(pt.lat, 'lat')}, Lng ${decimalToDMS(pt.lng, 'lng')} (DEC: ${pt.lat.toFixed(6)}, ${pt.lng.toFixed(6)})`;
              } else if (entry.kind === 'trilha') {
                const track = entry.item;
                text = `${track.name} | Total: ${((track.distance || 0) / 1000).toFixed(2)} km | Duração: ${formatElapsedTime(track.duration || 0)} | Pontos: ${track.points?.map((p, idx) => `P${idx + 1}: [${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}]`).join(' -> ')}`;
              } else if (entry.kind === 'distancia') {
                const sd = entry.item;
                text = `${sd.name} | Total: ${sd.distance.toFixed(2)} km | Coordenadas: ${sd.points.map((p, idx) => `P${idx + 1}: [${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}]`).join(' -> ')}`;
              } else {
                const sa = entry.item;
                text = `${sa.name} | Tamanho: ${sa.area.toFixed(2)} ha | Vértices: ${sa.points.map((p, idx) => `V${idx + 1}: [${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}]`).join(' -> ')}`;
              }
              void copyWithStatus(text, `Informações de "${entry.name}" copiadas!`);
            };

            const deleteSavedItem = (entry: SavedItemEntry) => {
              if (entry.kind === 'ponto' || entry.kind === 'trilha') {
                setSavedPoints(prev => prev.filter(p => p.id !== entry.item.id));
              } else if (entry.kind === 'distancia') {
                setSavedDistances(prev => prev.filter(x => x.id !== entry.item.id));
              } else {
                setSavedAreas(prev => prev.filter(x => x.id !== entry.item.id));
              }
              setConfirmingDeleteSavedItemId(null);
              setExpandedSavedItemId(null);
              showTemporaryStatus(`${SAVED_ITEM_KIND_LABEL[entry.kind]} "${entry.name}" excluído.`);
            };

            const kindIcon = (kind: SavedItemKind) => {
              if (kind === 'ponto') return <MapPin className="w-4 h-4" />;
              if (kind === 'distancia') return <Route className="w-4 h-4" />;
              if (kind === 'area') return <Maximize2 className="w-4 h-4" />;
              return <Navigation className="w-4 h-4" />;
            };
            const kindBadgeClass = (kind: SavedItemKind) => {
              if (kind === 'ponto') return 'bg-military-900 border-military-750 text-military-300';
              if (kind === 'distancia') return 'bg-emerald-100 border-emerald-200 text-emerald-700';
              if (kind === 'area') return 'bg-sky-100 border-sky-200 text-sky-700';
              return 'bg-teal-100 border-teal-200 text-teal-700';
            };

            const actionButtonClass = "flex flex-col items-center justify-center p-1.5 rounded-lg bg-military-800/30 hover:bg-military-800 border border-military-750 hover:border-military-650 transition-all text-military-300 hover:text-white cursor-pointer";
            const actionLabelClass = "font-mono text-[7.5px] uppercase tracking-wide";

            return (
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-military-800 pb-2">
                <span className="font-mono text-[9px] text-military-400 uppercase tracking-widest font-black">ITENS SALVOS</span>
                <span className="font-mono text-[8.5px] text-sky-700 bg-blue-900/30 border border-blue-800/50 px-2 py-0.5 rounded-full uppercase font-bold">
                  {allSavedItems.length} total
                </span>
              </div>

              {/* Filtro simples por tipo */}
              <div className="flex flex-wrap gap-1.5">
                {SAVED_ITEM_FILTERS.map(filter => (
                  <button
                    key={filter.value}
                    onClick={() => setSavedItemsFilter(filter.value)}
                    className={`px-2.5 py-1 rounded-full border font-mono text-[8.5px] font-black uppercase tracking-wider transition-all cursor-pointer ${savedItemsFilter === filter.value ? 'bg-[#14707f] border-[#14707f] text-white' : 'bg-military-800 border-military-750 text-military-350 hover:border-military-500'}`}
                  >
                    {filter.label} ({savedItemCounts[filter.value]})
                  </button>
                ))}
              </div>

              <div className="space-y-2.5">
                {visibleSavedItems.length === 0 ? (
                  <div className="text-center p-6 border border-military-800/50 border-dashed rounded-xl bg-military-800/10">
                    <MapPin className="w-8 h-8 text-military-600 mx-auto mb-2 opacity-50" />
                    {allSavedItems.length === 0 ? (
                      <>
                        <p className="font-mono text-[9px] text-military-400 tracking-wider">NENHUM ITEM SALVO</p>
                        <p className="font-mono text-[8px] text-military-500 mt-1 uppercase">Pontos, distâncias, áreas e trilhas salvos aparecem aqui. Vá na aba "Recursos" para criar</p>
                      </>
                    ) : (
                      <>
                        <p className="font-mono text-[9px] text-military-400 tracking-wider">NENHUM ITEM DESTE TIPO</p>
                        <p className="font-mono text-[8px] text-military-500 mt-1 uppercase">Toque em "Todos" para ver os {allSavedItems.length} itens salvos</p>
                      </>
                    )}
                  </div>
                ) : (
                  visibleSavedItems.map(entry => {
                    const isExpanded = expandedSavedItemId === entry.key;
                    const isConfirmingDelete = confirmingDeleteSavedItemId === entry.key;
                    const dateLabel = formatSavedItemDate(entry.createdAt);
                    const isRenaming = (entry.kind === 'distancia' && editingDistanceId === entry.item.id)
                      || (entry.kind === 'area' && editingAreaId === entry.item.id)
                      || (entry.kind === 'trilha' && editingTrackId === entry.item.id);

                    const saveRename = () => {
                      const newName = editItemName.trim();
                      if (!newName) return;
                      if (entry.kind === 'distancia') {
                        setSavedDistances(prev => prev.map(item => item.id === entry.item.id ? { ...item, name: newName } : item));
                        setEditingDistanceId(null);
                      } else if (entry.kind === 'area') {
                        setSavedAreas(prev => prev.map(item => item.id === entry.item.id ? { ...item, name: newName } : item));
                        setEditingAreaId(null);
                      } else if (entry.kind === 'trilha') {
                        setSavedPoints(prev => prev.map(item => item.id === entry.item.id ? { ...item, name: newName } : item));
                        setEditingTrackId(null);
                      }
                      showTemporaryStatus("Nome atualizado!");
                    };
                    const cancelRename = () => {
                      setEditingDistanceId(null);
                      setEditingAreaId(null);
                      setEditingTrackId(null);
                    };

                    return (
                      <div
                        key={entry.key}
                        className={`flex flex-col border rounded-xl p-3 transition-all ${entry.kind === 'ponto' && editingPointId === entry.item.id ? 'border-emerald-500 bg-emerald-950/20' : 'border-military-750 bg-military-800 hover:border-military-500 hover:shadow-sm'}`}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-3 truncate max-w-[75%]">
                            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${kindBadgeClass(entry.kind)}`} title={SAVED_ITEM_KIND_LABEL[entry.kind]}>
                              {kindIcon(entry.kind)}
                            </div>

                            <div className="flex flex-col truncate">
                              <div className="flex items-center gap-1.5 truncate">
                                <span className={`font-mono text-[7px] font-black uppercase px-1 py-0.2 rounded border shrink-0 ${kindBadgeClass(entry.kind)}`}>
                                  {SAVED_ITEM_KIND_LABEL[entry.kind]}
                                </span>
                                <span className="font-sans text-[11px] uppercase font-black text-military-100 tracking-wide truncate">
                                  {entry.name}
                                </span>
                              </div>

                              <div className="font-mono text-[8.5px] text-military-450 mt-1 leading-snug">
                                {entry.kind === 'ponto' && (
                                  <span>Lat {decimalToDMS(entry.item.lat, 'lat')} &bull; Long {decimalToDMS(entry.item.lng, 'lng')}</span>
                                )}
                                {entry.kind === 'distancia' && (
                                  <span>{entry.item.distance.toFixed(2)} km &bull; {entry.item.points.length} pts</span>
                                )}
                                {entry.kind === 'area' && (
                                  <span>{entry.item.area.toFixed(2)} ha &bull; {entry.item.points.length} vértices</span>
                                )}
                                {entry.kind === 'trilha' && (
                                  <span>{formatDistance(entry.item.distance || 0)} &bull; {formatElapsedTime(entry.item.duration || 0)} &bull; {entry.item.points ? entry.item.points.length : 0} pts</span>
                                )}
                              </div>
                              {dateLabel && (
                                <div className="font-mono text-[8px] text-military-500 mt-0.5">{dateLabel}</div>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              onClick={() => goToSavedItem(entry)}
                              className="px-2.5 py-1 bg-military-900 border border-military-750 hover:bg-[#14707f] hover:text-white hover:border-blue-600 text-military-350 text-[9px] font-black rounded-lg uppercase tracking-wider transition-all cursor-pointer"
                              title="Ir ao local"
                            >
                              Ir
                            </button>
                            <button
                              onClick={() => {
                                setExpandedSavedItemId(isExpanded ? null : entry.key);
                                setConfirmingDeleteSavedItemId(null);
                              }}
                              className={`p-1.5 rounded-lg border transition-all cursor-pointer ${isExpanded ? 'bg-military-950 text-military-100 border-military-600' : 'text-military-400 hover:text-military-200 hover:bg-military-900 border-transparent'}`}
                              title="Ações do item"
                            >
                              <Menu className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className={`grid ${entry.kind === 'trilha' ? 'grid-cols-3' : 'grid-cols-4'} gap-1.5 border-t border-military-800/80 pt-2.5 mt-2.5 animate-fadeIn`}>
                            {(entry.kind === 'distancia' || entry.kind === 'area') && (
                              <button
                                onClick={() => {
                                  if (entry.kind === 'distancia') {
                                    setMeasurePoints(entry.item.points.map(pt => ({ lat: pt.lat, lng: pt.lng })));
                                    setEditingSavedDistanceId(entry.item.id);
                                    setMeasuringMode('measure_distance');
                                    showTemporaryStatus('Segure um marcador e arraste para ajustar; depois toque em Salvar.');
                                  } else {
                                    setAreaPoints(entry.item.points.map(pt => ({ lat: pt.lat, lng: pt.lng })));
                                    setEditingSavedAreaId(entry.item.id);
                                    setMeasuringMode('measure_area');
                                    showTemporaryStatus('Segure um vértice e arraste para ajustar; depois toque em Salvar.');
                                  }
                                  setIsMenuOpen(false);
                                  const coord = firstCoordOf(entry);
                                  if (coord) setCenter(coord);
                                }}
                                className="col-span-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-[#14707f] text-white font-mono text-[9px] font-black uppercase tracking-wider transition-all cursor-pointer"
                              >
                                Ajustar pontos no mapa
                              </button>
                            )}

                            {isRenaming ? (
                              <div className="col-span-full flex flex-col gap-1.5 p-1 bg-military-900 rounded-lg">
                                <span className="font-mono text-[7px] text-military-400 uppercase font-black tracking-wider px-1">Renomear {SAVED_ITEM_KIND_LABEL[entry.kind]}:</span>
                                <div className="flex gap-1.5">
                                  <input
                                    type="text"
                                    value={editItemName}
                                    onChange={e => setEditItemName(e.target.value)}
                                    className="flex-grow bg-black/60 border border-military-800 px-2 py-1 text-[10px] rounded text-emerald-300 font-mono focus:outline-none focus:border-emerald-500"
                                    placeholder="Novo nome"
                                  />
                                  <button
                                    onClick={saveRename}
                                    className="bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-[8px] font-bold text-white uppercase rounded font-mono cursor-pointer"
                                  >
                                    OK
                                  </button>
                                  <button
                                    onClick={cancelRename}
                                    className="bg-military-800 border border-military-700 px-2 py-1 text-[8px] font-bold text-military-300 uppercase rounded font-mono cursor-pointer"
                                  >
                                    Sair
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <button
                                  onClick={() => goToSavedItem(entry)}
                                  className={actionButtonClass}
                                  title="Visualizar no mapa"
                                >
                                  <Eye className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                  <span className={actionLabelClass}>Olhar</span>
                                </button>

                                {entry.kind === 'trilha' && (
                                  <button
                                    onClick={() => {
                                      const track = entry.item;
                                      if (track.points && track.points.length > 1) {
                                        const { cleanedPoints, distanceMeters, anomaliesRemoved } = sanitizeTrackPoints(track.points);
                                        if (anomaliesRemoved > 0) {
                                          setSavedPoints(prev => prev.map(item => item.id === track.id ? {
                                            ...item,
                                            points: cleanedPoints,
                                            distance: distanceMeters
                                          } : item));
                                          showTemporaryStatus(`Trilha corrigida! ${anomaliesRemoved} salto(s) removido(s). Nova distância: ${formatDistance(distanceMeters)}.`);
                                        } else {
                                          showTemporaryStatus("Trilha validada: nenhum salto ou anomalia encontrado.");
                                        }
                                      }
                                    }}
                                    className={actionButtonClass}
                                    title="Limpar saltos anômalos de GPS"
                                  >
                                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 mb-0.5" />
                                    <span className={actionLabelClass}>Limpar</span>
                                  </button>
                                )}

                                <button
                                  onClick={() => {
                                    if (entry.kind === 'ponto') {
                                      setPointName(entry.item.name);
                                      setEditingPointId(entry.item.id);
                                      setMeasuringMode('add_point');
                                      setCenter({ lat: entry.item.lat, lng: entry.item.lng });
                                      syncDMSFromLatLng(entry.item.lat, entry.item.lng);
                                      setIsMenuOpen(false); // Let them edit in coords box
                                    } else {
                                      setEditItemName(entry.name);
                                      if (entry.kind === 'distancia') setEditingDistanceId(entry.item.id);
                                      else if (entry.kind === 'area') setEditingAreaId(entry.item.id);
                                      else setEditingTrackId(entry.item.id);
                                    }
                                  }}
                                  className={actionButtonClass}
                                  title={entry.kind === 'ponto' ? "Editar coordenadas ou nome" : "Renomear"}
                                >
                                  <Pencil className="w-3.5 h-3.5 text-emerald-400 mb-0.5" />
                                  <span className={actionLabelClass}>Editar</span>
                                </button>

                                {entry.kind !== 'ponto' && (
                                  <button
                                    onClick={() => {
                                      if (entry.kind === 'distancia') shareDistanceAsKml(entry.item);
                                      else if (entry.kind === 'area') shareAreaAsKml(entry.item);
                                      else shareTrackAsKml(entry.item);
                                    }}
                                    className={actionButtonClass}
                                    title="Compartilhar como KML"
                                  >
                                    <Share2 className="w-3.5 h-3.5 text-sky-700 mb-0.5" />
                                    <span className={actionLabelClass}>Partilhar</span>
                                  </button>
                                )}

                                <button
                                  onClick={() => copySavedItem(entry)}
                                  className={actionButtonClass}
                                  title="Copiar informações"
                                >
                                  {entry.kind === 'ponto'
                                    ? <Share2 className="w-3.5 h-3.5 text-emerald-400 mb-0.5" />
                                    : <Copy className="w-3.5 h-3.5 text-sky-700 mb-0.5" />}
                                  <span className={actionLabelClass}>{entry.kind === 'ponto' ? 'Enviar' : 'Copiar'}</span>
                                </button>

                                <button
                                  onClick={() => setConfirmingDeleteSavedItemId(entry.key)}
                                  className={actionButtonClass}
                                  title="Excluir"
                                >
                                  <Trash2 className="w-3.5 h-3.5 text-red-500 mb-0.5" />
                                  <span className={actionLabelClass}>Excluir</span>
                                </button>
                              </>
                            )}

                            {isConfirmingDelete && (
                              <div className="col-span-full flex items-center justify-between gap-2 p-2 rounded-lg bg-red-950/30 border border-red-900/50">
                                <span className="font-mono text-[8.5px] text-red-300 uppercase font-black tracking-wide">
                                  Excluir {SAVED_ITEM_KIND_LABEL[entry.kind].toLowerCase()} "{entry.name}"?
                                </span>
                                <div className="flex gap-1.5 shrink-0">
                                  <button
                                    onClick={() => deleteSavedItem(entry)}
                                    className="bg-red-600 hover:bg-red-500 px-2.5 py-1 text-[8px] font-bold text-white uppercase rounded font-mono cursor-pointer"
                                  >
                                    Excluir
                                  </button>
                                  <button
                                    onClick={() => setConfirmingDeleteSavedItemId(null)}
                                    className="bg-military-800 border border-military-700 px-2 py-1 text-[8px] font-bold text-military-300 uppercase rounded font-mono cursor-pointer"
                                  >
                                    Cancelar
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
            );
          })()}

          {activeTab === 'trajetos' && (
            <div className="flex flex-col gap-4 animate-fadeIn">
              {/* Tactical GPS Header */}
              <div className="border border-military-750 bg-military-850 rounded-xl p-4 shadow-sm">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-purple-950/40 border border-sky-200 flex items-center justify-center text-[#14707f]">
                    <Route className="w-4 h-4 text-[#14707f]" />
                  </div>
                  <div className="flex flex-col">
                    <h4 className="font-sans text-xs font-black uppercase text-military-100 tracking-wide">Rastreador de Percurso GPS</h4>
                    <span className="font-mono text-[8px] text-military-450 uppercase">Gravação e Monitoramento de Trajetos</span>
                  </div>
                </div>
                
                {isRecordingGpsTrack && (
                  <div className="mt-3.5 flex items-center gap-2.5 px-3 py-2 border border-red-900/50 bg-red-950/15 rounded-lg text-red-400">
                    <span className="relative flex h-2 w-2 shrink-0">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span>
                    </span>
                    <div className="flex flex-col leading-tight">
                      <span className="font-sans text-[10px] font-black uppercase tracking-wider">
                        {isNativeApp() ? 'GRAVAÇÃO CONTÍNUA EM SEGUNDO PLANO' : 'GRAVAÇÃO DE TRILHA ATIVA'}
                      </span>
                      <span className="font-mono text-[8px] text-red-500/80">
                        {isNativeApp()
                          ? 'Continua mesmo com a tela bloqueada'
                          : 'Mantenha o aplicativo aberto e a tela acesa'}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Recording Stats (Only shown if actively recording) */}
              {isRecordingGpsTrack ? (
                <div className="flex flex-col gap-3.5">
                  {/* Bento Grid Metrics */}
                  <div className="grid grid-cols-2 gap-2.5">
                    {/* Time Elapsed */}
                    <div className="border border-military-750 bg-military-800/80 rounded-xl p-3 flex flex-col justify-between">
                      <span className="font-mono text-[8px] uppercase font-black text-military-450 tracking-wide">TEMPO DECORRIDO</span>
                      <span className="font-mono text-lg font-black text-military-300 mt-1 leading-none">{formatElapsedTime(recordedTrackElapsedTime)}</span>
                    </div>

                    {/* Distance */}
                    <div className="border border-military-750 bg-military-800/80 rounded-xl p-3 flex flex-col justify-between">
                      <span className="font-mono text-[8px] uppercase font-black text-military-450 tracking-wide">DISTÂNCIA TOTAL</span>
                      <span className="font-mono text-lg font-black text-[#14707f] mt-1 leading-none">{formatDistance(recordedTrackDistance)}</span>
                    </div>

                    {/* Point Count */}
                    <div className="border border-military-750 bg-military-800/80 rounded-xl p-3 flex flex-col justify-between">
                      <span className="font-mono text-[8px] uppercase font-black text-military-450 tracking-wide">PONTOS CAPTURADOS</span>
                      <span className="font-mono text-lg font-black text-sky-700 mt-1 leading-none">{recordedTrackPoints.length}</span>
                    </div>

                    {/* Precision/Status */}
                    <div className="border border-military-750 bg-military-800/80 rounded-xl p-3 flex flex-col justify-between">
                      <span className="font-mono text-[8px] uppercase font-black text-military-450 tracking-wide">MODO / SINAL</span>
                      <span className="font-mono text-[11px] font-black text-emerald-600 mt-1 leading-none uppercase truncate">
                        {gpsCoords ? `📡 REAL (~${gpsCoords.accuracy.toFixed(1)}m)` : "📡 REAL (Aguardando...)"}
                      </span>
                    </div>
                  </div>

                  {/* Active coordinates debug line */}
                  <div className="border border-military-750 bg-military-900/50 rounded-xl p-3">
                    <span className="font-mono text-[7.5px] uppercase font-black text-military-450 block mb-1">ÚLTIMA COORDENADA REGISTRADA</span>
                    {recordedTrackPoints.length > 0 ? (
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-1.5 font-mono text-[9px] text-military-300">
                          <span className="bg-military-800 border border-military-700 px-1 py-0.2 rounded text-[7px] font-black text-military-400 uppercase">LAT</span>
                          <span>{decimalToDMS(recordedTrackPoints[recordedTrackPoints.length - 1].lat, 'lat')}</span>
                        </div>
                        <div className="flex items-center gap-1.5 font-mono text-[9px] text-military-300">
                          <span className="bg-military-800 border border-military-700 px-1 py-0.2 rounded text-[7px] font-black text-military-400 uppercase">LNG</span>
                          <span>{decimalToDMS(recordedTrackPoints[recordedTrackPoints.length - 1].lng, 'lng')}</span>
                        </div>
                      </div>
                    ) : (
                      <span className="font-mono text-[9px] text-military-500 uppercase">Aguardando coordenadas GPS...</span>
                    )}
                  </div>

                  {/* Instructions on Lock state */}
                  <div className="border border-emerald-900/40 bg-emerald-950/20 rounded-xl p-3">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                      <span className="font-mono text-[9px] font-black uppercase text-emerald-400 tracking-wider">
                        {isNativeApp() ? 'RASTREAMENTO PERSISTENTE ATIVO' : 'GRAVAÇÃO COM A TELA ACESA'}
                      </span>
                    </div>
                    <p className="font-sans text-[9px] text-military-300 leading-normal">
                      {isNativeApp()
                        ? 'Você pode desligar a tela ou bloquear o smartphone: a gravação continua em segundo plano, com filtro contra saltos anômalos de GPS.'
                        : trackRecordingWarning({ native: false, ios: isIOS() })}
                    </p>
                  </div>

                  {/* Stop controls */}
                  <div className="flex flex-col gap-2 mt-2">
                    <button
                      onClick={() => { void saveTrackRecording(); }}
                      className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 border border-emerald-500 text-white font-sans text-[11px] font-black uppercase rounded-xl tracking-wider shadow-md transition-all cursor-pointer flex items-center justify-center gap-2"
                    >
                      <Save className="w-3.5 h-3.5" />
                      SALVAR GRAVAÇÃO DE TRILHA
                    </button>

                    <button
                      onClick={cancelTrackRecording}
                      className="w-full py-2.5 bg-military-800 hover:bg-red-950/30 border border-military-750 hover:border-red-900/50 text-military-400 hover:text-red-400 font-sans text-[10px] font-black uppercase rounded-xl tracking-wider transition-all cursor-pointer"
                    >
                      DESCARTAR GRAVAÇÃO
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-4">
                  {/* Name field input card */}
                  <div className="border border-military-750 bg-military-800/50 rounded-xl p-3">
                    <label className="font-mono text-[8px] uppercase font-black text-military-450 block mb-1.5 tracking-wide">
                      NOME DO TRAJETO / TRILHA
                    </label>
                    <input
                      type="text"
                      placeholder={`TRILHA GPS ${savedPoints.filter(p => p.isTrack).length + 1}`}
                      value={inputTrackName}
                      onChange={(e) => setInputTrackName(e.target.value)}
                      className="w-full px-3 py-2 bg-military-900 border border-military-750 focus:border-military-500 focus:outline-none rounded-lg text-military-100 font-sans text-xs"
                    />
                  </div>

                  {/* Quick coordinates status */}
                  <div className="border border-military-750 bg-military-850/60 rounded-xl p-3.5">
                    <span className="font-mono text-[8px] uppercase font-black text-military-450 block mb-1.5 tracking-wide">STATUS ATUAL DO HARDWARE</span>
                    
                    <div className="flex flex-col gap-1 font-mono text-[9px] text-military-300">
                      <div className="flex items-center gap-1.5">
                        <span className="bg-military-800 border border-military-700 px-1 py-0.2 rounded text-[7px] font-black text-military-400 uppercase">POS</span>
                        <span>
                          {gpsCoords ? `${gpsCoords.lat.toFixed(6)}, ${gpsCoords.lng.toFixed(6)}` : "Não obtido"}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="bg-military-800 border border-military-700 px-1 py-0.2 rounded text-[7px] font-black text-military-400 uppercase">PREC</span>
                        <span>
                          {gpsCoords ? `± ${gpsCoords.accuracy.toFixed(1)} metros` : "Aguardando sinal"}
                        </span>
                      </div>
                    </div>
                  </div>

                  {trackRecordingWarning({ native: isNativeApp(), ios: isIOS() }) && (
                    <p className="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-2 leading-snug">
                      {trackRecordingWarning({ native: isNativeApp(), ios: isIOS() })}
                    </p>
                  )}

                  {/* Start Button */}
                  <button
                    onClick={() => {
                      const nameToUse = inputTrackName.trim() || `TRILHA GPS ${savedPoints.filter(p => p.isTrack).length + 1}`;
                      if (startNewRecording(nameToUse)) {
                        setInputTrackName(''); // Clear field
                        setIsMenuOpen(false); // volta ao mapa gravando
                      }
                    }}
                    className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 border border-emerald-500 text-white font-sans text-[11px] font-black uppercase rounded-xl tracking-wider shadow-md transition-all cursor-pointer flex items-center justify-center gap-2"
                  >
                    <span className="w-2.5 h-2.5 rounded-full bg-white animate-pulse"></span>
                    INICIAR GRAVAÇÃO DE TRILHA
                  </button>
                </div>
              )}
            </div>
          )}

        </div>

        {/* Drawer footer (Branded version footer) */}
        <div className="p-4 border-t border-military-800 bg-military-900/40">
          <div className="flex items-center justify-between p-3.5 bg-military-850 border border-military-750/50 rounded-xl">
            <div className="flex items-center gap-3">
              <div id="pm-avatar" className="w-10 h-10 rounded-full overflow-hidden bg-military-950 flex items-center justify-center shadow-md border border-military-700">
                <img 
                  src={brandLogo} 
                  alt="Aplicações BPA Logo" 
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer" 
                />
              </div>
              <div className="flex flex-col">
                <span className="font-sans text-[11px] font-bold text-military-100 uppercase tracking-wide">
                  Aplicações BPA
                </span>
                <span className="font-sans text-[9px] text-military-400 uppercase tracking-widest font-bold">
                  Geoprocessamento
                </span>
              </div>
            </div>
            <button className="p-2 text-military-400 hover:text-military-100 hover:bg-military-800/80 rounded-lg transition-colors">
              <Compass className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
