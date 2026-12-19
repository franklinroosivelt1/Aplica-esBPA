// Camada IndexedDB do módulo Mapas Georreferenciados.
// Extraída de PresidentMaps.tsx mantendo o mesmo banco e as stores
// originais — dados já salvos (mapas importados, camadas e tiles
// cacheados) continuam abrindo sem migração:
//   banco:  PresidentMapsDB_v2 (versão 3)
//   stores: mapas (id), kmlLayers (id), tiles_cache (url),
//           compactLayers (id) — geometria/atributos compactos das
//             camadas vetoriais grandes (shapefile CAR etc.),
//           carAttrTables (id) — tabelas CSV CAR sem geometria,
//             aguardando/associadas aos polígonos por cod_imovel.
// A versão 3 só ADICIONA as duas stores novas; nada é apagado.

import type { ImportedMap, KmlData } from './mapTypes';
import type { AttrColumns, CompactLayerData } from './carLayer';

const DB_NAME = 'PresidentMapsDB_v2';
const DB_VERSION = 3;

let cachedDbConnection: IDBDatabase | null = null;

export function initDB(): Promise<IDBDatabase> {
  if (cachedDbConnection) {
    return Promise.resolve(cachedDbConnection);
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      if (!db.objectStoreNames.contains('mapas')) {
        db.createObjectStore('mapas', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('kmlLayers')) {
        db.createObjectStore('kmlLayers', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('tiles_cache')) {
        db.createObjectStore('tiles_cache', { keyPath: 'url' });
      }
      if (!db.objectStoreNames.contains('compactLayers')) {
        db.createObjectStore('compactLayers', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('carAttrTables')) {
        db.createObjectStore('carAttrTables', { keyPath: 'id' });
      }
    };
    request.onsuccess = () => {
      cachedDbConnection = request.result;
      // Safari pode fechar a conexão ao suspender a página e outra aba
      // pode pedir versão nova: esquecer a conexão morta para a próxima
      // operação reabrir, em vez de falhar para sempre em silêncio.
      cachedDbConnection.onclose = () => { cachedDbConnection = null; };
      cachedDbConnection.onversionchange = () => {
        cachedDbConnection?.close();
        cachedDbConnection = null;
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(
      new Error('Banco de mapas bloqueado por outra aba/versão do aplicativo.'),
    );
  });
}

// --- Cache automático de tiles da área visualizada (como AlpineQuest) ---
// Toda área do mapa-base exibida é gravada aqui (IndexedDB tiles_cache,
// mesma store de sempre: tiles antigos continuam valendo) e relida sem
// internet ao voltar à mesma área/zoom. Sem botão e sem aviso na tela.
// Retenção: SEM expiração por idade (a antiga limpeza de 60 dias foi
// removida — apagava em silêncio o cache de campo). Só há despejo LRU
// quando o cache passa do teto abaixo, removendo os tiles há mais tempo
// sem uso. Números: até 12.000 tiles e até ~300 MB; o que atingir
// primeiro dispara o despejo dos mais antigos até voltar ao teto.
export const TILE_CACHE_MAX_ENTRIES = 12000;
export const TILE_CACHE_MAX_BYTES = 300 * 1024 * 1024;

interface TileRecord {
  url: string;
  dataUrl: Blob | string;
  createdAt: number;
  lastAccessAt?: number;
  sizeBytes?: number;
}

const tileSizeBytes = (data: Blob | string): number =>
  data instanceof Blob ? data.size : data.length;

export function dbSaveTile(url: string, data: Blob | string): Promise<void> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('tiles_cache', 'readwrite');
      const now = Date.now();
      tx.objectStore('tiles_cache').put({
        url,
        dataUrl: data,
        createdAt: now,
        lastAccessAt: now,
        sizeBytes: tileSizeBytes(data),
      } satisfies TileRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
}

export function dbGetTile(url: string): Promise<Blob | string | null> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('tiles_cache', 'readonly');
      const req = tx.objectStore('tiles_cache').get(url);
      req.onsuccess = () => {
        const record = req.result as TileRecord | undefined;
        if (!record) {
          resolve(null);
          return;
        }
        // Marca o uso para o despejo LRU, no máximo 1x por dia por tile
        // (sem travar a leitura nem escrever a cada desenho).
        const lastAccess = record.lastAccessAt ?? record.createdAt ?? 0;
        if (Date.now() - lastAccess > 24 * 60 * 60 * 1000) {
          try {
            const writeTx = db.transaction('tiles_cache', 'readwrite');
            writeTx.objectStore('tiles_cache').put({ ...record, lastAccessAt: Date.now() });
          } catch (e) { /* marca de uso é opcional */ }
        }
        resolve(record.dataUrl);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

/** Remove um tile do cache. */
export function dbDeleteTile(url: string): Promise<void> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('tiles_cache', 'readwrite');
      tx.objectStore('tiles_cache').delete(url);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
}

/**
 * Despejo LRU do cache automático: roda em segundo plano ao abrir os
 * Mapas. Não apaga nada por idade; só quando o total passa do teto
 * (entradas ou bytes) remove os tiles há mais tempo sem uso, até voltar
 * ao teto. Tiles de tiles guardados por versões anteriores são tiles comuns aqui e
 * seguem a mesma regra — nada é apagado ao remover a função antiga.
 */
export function dbTrimTileCache(
  maxEntries: number = TILE_CACHE_MAX_ENTRIES,
  maxBytes: number = TILE_CACHE_MAX_BYTES,
): Promise<{ removed: number; kept: number }> {
  return initDB().then(db => {
    return new Promise((resolve) => {
      try {
        // Cursor registro a registro guardando só metadados: getAll()
        // carregaria todos os tiles (até ~300 MB) na memória de uma
        // vez ao abrir os Mapas — no Safari isso pode derrubar a página.
        const metadata: Array<{ url: string; lastAccessAt: number; sizeBytes: number }> = [];
        let totalBytes = 0;
        const readTx = db.transaction('tiles_cache', 'readonly');
        const cursorRequest = readTx.objectStore('tiles_cache').openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (cursor) {
            const record = cursor.value as TileRecord;
            const sizeBytes = record.sizeBytes ?? tileSizeBytes(record.dataUrl);
            metadata.push({
              url: record.url,
              lastAccessAt: record.lastAccessAt ?? record.createdAt ?? 0,
              sizeBytes,
            });
            totalBytes += sizeBytes;
            cursor.continue();
            return;
          }
          if (metadata.length <= maxEntries && totalBytes <= maxBytes) {
            resolve({ removed: 0, kept: metadata.length });
            return;
          }
          const oldestFirst = [...metadata].sort(
            (a, b) => a.lastAccessAt - b.lastAccessAt,
          );
          let remaining = metadata.length;
          const toDelete: string[] = [];
          for (const record of oldestFirst) {
            if (remaining <= maxEntries && totalBytes <= maxBytes) break;
            toDelete.push(record.url);
            remaining--;
            totalBytes -= record.sizeBytes;
          }
          const writeTx = db.transaction('tiles_cache', 'readwrite');
          const store = writeTx.objectStore('tiles_cache');
          for (const url of toDelete) store.delete(url);
          writeTx.oncomplete = () => resolve({ removed: toDelete.length, kept: remaining });
          writeTx.onerror = () => resolve({ removed: 0, kept: metadata.length });
        };
        cursorRequest.onerror = () => resolve({ removed: 0, kept: 0 });
      } catch (e) {
        resolve({ removed: 0, kept: 0 });
      }
    });
  });
}

export function dbSaveMap(map: ImportedMap): Promise<void> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('mapas', 'readwrite');
      tx.objectStore('mapas').put(map);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
}

export function dbGetMaps(): Promise<ImportedMap[]> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('mapas', 'readonly');
      const req = tx.objectStore('mapas').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  });
}

export function dbDeleteMap(id: string): Promise<void> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('mapas', 'readwrite');
      tx.objectStore('mapas').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
}

export function dbSaveKml(kml: KmlData): Promise<void> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kmlLayers', 'readwrite');
      tx.objectStore('kmlLayers').put(kml);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
}

export function dbGetKmls(): Promise<KmlData[]> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kmlLayers', 'readonly');
      const req = tx.objectStore('kmlLayers').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  });
}

export function dbDeleteKml(id: string): Promise<void> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kmlLayers', 'readwrite');
      tx.objectStore('kmlLayers').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
}

// --- Camadas compactas grandes (shapefile CAR etc.) ---
// Registro: { id, data: CompactLayerData } — typed arrays e colunas de
// atributos essenciais; structured clone grava sem duplicar objetos.

export function dbSaveCompactLayer(id: string, data: CompactLayerData): Promise<void> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('compactLayers', 'readwrite');
      tx.objectStore('compactLayers').put({ id, data });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
}

export function dbGetCompactLayer(id: string): Promise<CompactLayerData | null> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('compactLayers', 'readonly');
      const req = tx.objectStore('compactLayers').get(id);
      req.onsuccess = () => resolve((req.result as { data: CompactLayerData } | undefined)?.data ?? null);
      req.onerror = () => reject(req.error);
    });
  });
}

export function dbDeleteCompactLayer(id: string): Promise<void> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('compactLayers', 'readwrite');
      tx.objectStore('compactLayers').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
}

// --- Tabelas CSV CAR (atributos sem geometria, por cod_imovel) ---

export interface CarAttrTableRecord {
  id: string;
  fileName: string;
  importedAt: number;
  count: number;
  attrs: AttrColumns;
}

export function dbSaveCarAttrTable(record: CarAttrTableRecord): Promise<void> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('carAttrTables', 'readwrite');
      tx.objectStore('carAttrTables').put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
}

export function dbGetCarAttrTables(): Promise<CarAttrTableRecord[]> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('carAttrTables', 'readonly');
      const req = tx.objectStore('carAttrTables').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  });
}

export function dbDeleteCarAttrTable(id: string): Promise<void> {
  return initDB().then(db => {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('carAttrTables', 'readwrite');
      tx.objectStore('carAttrTables').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  });
}
