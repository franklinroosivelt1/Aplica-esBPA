// Camadas vetoriais grandes (shapefile ZIP / CSV CAR) sem travar o celular.
//
// Problema do caminho antigo (shpjs + objetos GeoJSON): o DBF real da base
// CAR do Acre tem 163 MB descompactado (53.599 registros x 3.051 bytes,
// 24 campos — vários de 254 caracteres com dados pessoais). O shpjs lê o
// DBF inteiro, monta dezenas de milhares de objetos com TODOS os campos,
// a geometria era duplicada (coordinates + rings), a descrição HTML era
// pré-gerada por feição e tudo isso era gravado no IndexedDB e iterado a
// cada frame/toque. No celular isso estoura memória/tempo.
//
// Estratégia deste módulo (sem dependência nova):
//  - Parser próprio de ZIP (diretório central) + inflate em streaming via
//    DecompressionStream: o DBF de 163 MB NUNCA é materializado inteiro;
//    lemos registro a registro e só extraímos os campos essenciais
//    (cod_imovel, município, área, status, condição, datas, tipo,
//    módulo fiscal, nome do imóvel e titular). Campos sensíveis do DBF
//    (cpf_cnpj, data de nascimento, documentos) nunca são lidos nem
//    gravados.
//  - Geometria quantizada (1e-7 grau ~ 1 cm) em Int32Array + anéis por
//    índices (Uint32Array): ~8 bytes/ponto em vez de objetos {lat,lng}.
//  - Atributos em colunas com dicionário (município/status/condição/tipo
//    repetem muito): persistência no IndexedDB fica em poucos MB.
//  - Índice espacial Flatbush sobre os bboxes: desenho e toque consultam
//    só a área visível/ponto tocado, com teto de feições desenhadas e
//    decimação de pontos em pixels quando afastado.
//  - Importação em chunks com progresso e cancelamento (AbortSignal),
//    cedendo a UI entre chunks (yield), sem worker (o inflate já é
//    assíncrono fora da thread principal nos navegadores).
//  - CSV CAR (sem geometria) vira tabela de atributos associada aos
//    polígonos por cod_imovel, em qualquer ordem de importação.

import Flatbush from 'flatbush';
import proj4 from 'proj4';

try {
  proj4.defs('EPSG:4326', '+proj=longlat +datum=WGS84 +no_defs');
  proj4.defs('EPSG:4674', '+proj=longlat +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +no_defs');
  proj4.defs('EPSG:4618', '+proj=longlat +ellps=aust_SA +towgs84=-67.35,3.88,-38.22,0,0,0,0 +no_defs');
  proj4.defs('EPSG:31988', '+proj=utm +zone=18 +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');
  proj4.defs('EPSG:31989', '+proj=utm +zone=19 +south +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');
  proj4.defs('EPSG:32718', '+proj=utm +zone=18 +south +datum=WGS84 +units=m +no_defs');
  proj4.defs('EPSG:32719', '+proj=utm +zone=19 +south +datum=WGS84 +units=m +no_defs');
} catch (e) {
  console.warn('Proj4 CRS definition notice:', e);
}

export const QUANT = 1e7; // graus -> inteiro (precisão ~1,1 cm)
export const MAX_DRAW_FEATURES = 6000;

export interface ImportProgress {
  phase: string;
  done: number;
  total: number; // 0 = desconhecido
}

export interface ImportOptions {
  onProgress?: (p: ImportProgress) => void;
  signal?: AbortSignal;
}

export class ImportCancelledError extends Error {
  constructor() {
    super('Importação cancelada.');
    this.name = 'ImportCancelledError';
  }
}

function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new ImportCancelledError();
}

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// ---------------------------------------------------------------------------
// Atributos essenciais (linha lógica) e colunas compactas persistidas
// ---------------------------------------------------------------------------

export interface CarAttrRow {
  codImovel?: string;
  nomeImovel?: string;
  proprietario?: string;
  municipio?: string;
  areaHa?: number;
  moduloFiscal?: number;
  status?: string;
  situacao?: string;
  condicao?: string;
  tipo?: string;
  dataCadastro?: string;
  dataAtualizacao?: string;
  reservaLegalHa?: number;
  appHa?: number;
  numRetific?: number;
}

export interface AttrColumns {
  codImovel: (string | null)[];
  nomeImovel: (string | null)[];
  proprietario: (string | null)[];
  dataCadastro: (string | null)[];
  dataAtualizacao: (string | null)[];
  municipioDict: string[];
  municipioIdx: Int32Array;
  statusDict: string[];
  statusIdx: Int32Array;
  situacaoDict: string[];
  situacaoIdx: Int32Array;
  condicaoDict: string[];
  condicaoIdx: Int32Array;
  tipoDict: string[];
  tipoIdx: Int32Array;
  areaHa: Float64Array;
  moduloFiscal: Float32Array;
  reservaLegalHa: Float64Array;
  appHa: Float64Array;
  numRetific: Int32Array;
}

class DictBuilder {
  dict: string[] = [];
  private map = new Map<string, number>();
  idx: number[] = [];
  push(value?: string) {
    if (!value) {
      this.idx.push(-1);
      return;
    }
    let i = this.map.get(value);
    if (i === undefined) {
      i = this.dict.length;
      this.dict.push(value);
      this.map.set(value, i);
    }
    this.idx.push(i);
  }
}

export class AttrColumnBuilder {
  private codImovel: (string | null)[] = [];
  private nomeImovel: (string | null)[] = [];
  private proprietario: (string | null)[] = [];
  private dataCadastro: (string | null)[] = [];
  private dataAtualizacao: (string | null)[] = [];
  private municipio = new DictBuilder();
  private status = new DictBuilder();
  private situacao = new DictBuilder();
  private condicao = new DictBuilder();
  private tipo = new DictBuilder();
  private areaHa: number[] = [];
  private moduloFiscal: number[] = [];
  private reservaLegalHa: number[] = [];
  private appHa: number[] = [];
  private numRetific: number[] = [];
  count = 0;

  push(row: CarAttrRow) {
    this.codImovel.push(row.codImovel || null);
    this.nomeImovel.push(row.nomeImovel || null);
    this.proprietario.push(row.proprietario || null);
    this.dataCadastro.push(row.dataCadastro || null);
    this.dataAtualizacao.push(row.dataAtualizacao || null);
    this.municipio.push(row.municipio);
    this.status.push(row.status);
    this.situacao.push(row.situacao);
    this.condicao.push(row.condicao);
    this.tipo.push(row.tipo);
    this.areaHa.push(row.areaHa ?? NaN);
    this.moduloFiscal.push(row.moduloFiscal ?? NaN);
    this.reservaLegalHa.push(row.reservaLegalHa ?? NaN);
    this.appHa.push(row.appHa ?? NaN);
    this.numRetific.push(row.numRetific ?? -1);
    this.count++;
  }

  finalize(): AttrColumns {
    return {
      codImovel: this.codImovel,
      nomeImovel: this.nomeImovel,
      proprietario: this.proprietario,
      dataCadastro: this.dataCadastro,
      dataAtualizacao: this.dataAtualizacao,
      municipioDict: this.municipio.dict,
      municipioIdx: Int32Array.from(this.municipio.idx),
      statusDict: this.status.dict,
      statusIdx: Int32Array.from(this.status.idx),
      situacaoDict: this.situacao.dict,
      situacaoIdx: Int32Array.from(this.situacao.idx),
      condicaoDict: this.condicao.dict,
      condicaoIdx: Int32Array.from(this.condicao.idx),
      tipoDict: this.tipo.dict,
      tipoIdx: Int32Array.from(this.tipo.idx),
      areaHa: Float64Array.from(this.areaHa),
      moduloFiscal: Float32Array.from(this.moduloFiscal),
      reservaLegalHa: Float64Array.from(this.reservaLegalHa),
      appHa: Float64Array.from(this.appHa),
      numRetific: Int32Array.from(this.numRetific),
    };
  }
}

const dictGet = (dict: string[], idx: Int32Array, i: number): string | undefined =>
  idx[i] >= 0 ? dict[idx[i]] : undefined;

export function attrRowAt(cols: AttrColumns, i: number): CarAttrRow {
  const num = (v: number) => (Number.isFinite(v) ? v : undefined);
  return {
    codImovel: cols.codImovel[i] || undefined,
    nomeImovel: cols.nomeImovel[i] || undefined,
    proprietario: cols.proprietario[i] || undefined,
    municipio: dictGet(cols.municipioDict, cols.municipioIdx, i),
    status: dictGet(cols.statusDict, cols.statusIdx, i),
    situacao: dictGet(cols.situacaoDict, cols.situacaoIdx, i),
    condicao: dictGet(cols.condicaoDict, cols.condicaoIdx, i),
    tipo: dictGet(cols.tipoDict, cols.tipoIdx, i),
    areaHa: num(cols.areaHa[i]),
    moduloFiscal: num(cols.moduloFiscal[i]),
    reservaLegalHa: num(cols.reservaLegalHa[i]),
    appHa: num(cols.appHa[i]),
    dataCadastro: cols.dataCadastro[i] || undefined,
    dataAtualizacao: cols.dataAtualizacao[i] || undefined,
    numRetific: cols.numRetific[i] >= 0 ? cols.numRetific[i] : undefined,
  };
}

// ---------------------------------------------------------------------------
// Camada compacta (geometria quantizada + atributos)
// ---------------------------------------------------------------------------

export interface CompactLayerData {
  version: 1;
  featureCount: number;
  bbox: [number, number, number, number]; // minLng, minLat, maxLng, maxLat
  coords: Int32Array; // [lng,lat,...] quantizados (x QUANT)
  ringPointStart: Uint32Array;
  ringPointCount: Uint32Array;
  featureRingStart: Uint32Array;
  featureRingCount: Uint32Array;
  featureBbox: Int32Array; // 4 por feição, quantizados
  attrs: AttrColumns;
  csvMatched?: number;
  csvFileName?: string;
}

export class CompactLayerBuilder {
  private coords: number[] = [];
  private ringPointStart: number[] = [];
  private ringPointCount: number[] = [];
  private featureRingStart: number[] = [];
  private featureRingCount: number[] = [];
  private featureBbox: number[] = [];
  private attrs = new AttrColumnBuilder();
  private minLng = Infinity;
  private minLat = Infinity;
  private maxLng = -Infinity;
  private maxLat = -Infinity;
  featureCount = 0;
  pointCount = 0;

  /** rings: anéis [lng,lat][] (polígono/multipolígono achatados; furos
   *  são tratados por even-odd no toque/preenchimento). */
  addFeature(rings: Array<Array<readonly [number, number]>>, attr: CarAttrRow) {
    const ringStart = this.ringPointStart.length;
    let fMinLng = Infinity, fMinLat = Infinity, fMaxLng = -Infinity, fMaxLat = -Infinity;
    let keptRings = 0;
    for (const ring of rings) {
      if (ring.length < 3) continue;
      const start = this.pointCount;
      for (const [lng, lat] of ring) {
        this.coords.push(Math.round(lng * QUANT), Math.round(lat * QUANT));
        this.pointCount++;
        if (lng < fMinLng) fMinLng = lng;
        if (lng > fMaxLng) fMaxLng = lng;
        if (lat < fMinLat) fMinLat = lat;
        if (lat > fMaxLat) fMaxLat = lat;
      }
      this.ringPointStart.push(start);
      this.ringPointCount.push(ring.length);
      keptRings++;
    }
    if (keptRings === 0) return;
    this.featureRingStart.push(ringStart);
    this.featureRingCount.push(keptRings);
    this.featureBbox.push(
      Math.round(fMinLng * QUANT), Math.round(fMinLat * QUANT),
      Math.round(fMaxLng * QUANT), Math.round(fMaxLat * QUANT),
    );
    if (fMinLng < this.minLng) this.minLng = fMinLng;
    if (fMaxLng > this.maxLng) this.maxLng = fMaxLng;
    if (fMinLat < this.minLat) this.minLat = fMinLat;
    if (fMaxLat > this.maxLat) this.maxLat = fMaxLat;
    this.attrs.push(attr);
    this.featureCount++;
  }

  finalize(): CompactLayerData {
    return {
      version: 1,
      featureCount: this.featureCount,
      bbox: [this.minLng, this.minLat, this.maxLng, this.maxLat],
      coords: Int32Array.from(this.coords),
      ringPointStart: Uint32Array.from(this.ringPointStart),
      ringPointCount: Uint32Array.from(this.ringPointCount),
      featureRingStart: Uint32Array.from(this.featureRingStart),
      featureRingCount: Uint32Array.from(this.featureRingCount),
      featureBbox: Int32Array.from(this.featureBbox),
      attrs: this.attrs.finalize(),
    };
  }
}

/** Tamanho aproximado persistido (bytes) da camada compacta. */
export function compactLayerByteSize(data: CompactLayerData): number {
  let bytes = data.coords.byteLength + data.ringPointStart.byteLength +
    data.ringPointCount.byteLength + data.featureRingStart.byteLength +
    data.featureRingCount.byteLength + data.featureBbox.byteLength;
  const a = data.attrs;
  bytes += a.municipioIdx.byteLength + a.statusIdx.byteLength + a.situacaoIdx.byteLength +
    a.condicaoIdx.byteLength + a.tipoIdx.byteLength + a.areaHa.byteLength +
    a.moduloFiscal.byteLength + a.reservaLegalHa.byteLength + a.appHa.byteLength +
    a.numRetific.byteLength;
  const strBytes = (arr: (string | null)[]) =>
    arr.reduce((s, v) => s + (v ? v.length * 2 + 8 : 8), 0);
  bytes += strBytes(a.codImovel) + strBytes(a.nomeImovel) + strBytes(a.proprietario) +
    strBytes(a.dataCadastro) + strBytes(a.dataAtualizacao);
  for (const d of [a.municipioDict, a.statusDict, a.situacaoDict, a.condicaoDict, a.tipoDict]) {
    bytes += d.reduce((s, v) => s + v.length * 2 + 8, 0);
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// Runtime: índice espacial + consultas (desenho / toque / busca por código)
// ---------------------------------------------------------------------------

export class CompactLayerRuntime {
  readonly data: CompactLayerData;
  private index: Flatbush | null = null;
  private codIndex: Map<string, number> | null = null;
  private areaOrder: Uint32Array | null = null;
  private drawCacheKey = '';
  private drawCache: number[] = [];

  constructor(data: CompactLayerData) {
    this.data = data;
    if (data.featureCount > 0) {
      const fb = new Flatbush(data.featureCount);
      const bb = data.featureBbox;
      for (let i = 0; i < data.featureCount; i++) {
        fb.add(bb[i * 4] / QUANT, bb[i * 4 + 1] / QUANT, bb[i * 4 + 2] / QUANT, bb[i * 4 + 3] / QUANT);
      }
      fb.finish();
      this.index = fb;
    }
  }

  queryBbox(minLng: number, minLat: number, maxLng: number, maxLat: number): number[] {
    if (!this.index) return [];
    return this.index.search(minLng, minLat, maxLng, maxLat);
  }

  /**
   * Feições para desenhar na área visível: consulta o índice, descarta
   * feições sub-pixel quando afastado e aplica teto (maiores primeiro)
   * para nunca desenhar dezenas de milhares de polígonos num frame.
   */
  queryForDraw(
    minLng: number, minLat: number, maxLng: number, maxLat: number, zoom: number,
  ): number[] {
    const key = [minLng, minLat, maxLng, maxLat].map((v) => v.toFixed(4)).join(',') +
      '|' + zoom.toFixed(2);
    if (key === this.drawCacheKey) return this.drawCache;
    let result = this.queryBbox(minLng, minLat, maxLng, maxLat);
    if (result.length > MAX_DRAW_FEATURES) {
      // pixels por grau de longitude neste zoom
      const pxPerDeg = (256 * Math.pow(2, zoom)) / 360;
      const bb = this.data.featureBbox;
      result = result.filter((i) => {
        const wPx = ((bb[i * 4 + 2] - bb[i * 4]) / QUANT) * pxPerDeg;
        const hPx = ((bb[i * 4 + 3] - bb[i * 4 + 1]) / QUANT) * pxPerDeg;
        return wPx >= 2 || hPx >= 2;
      });
    }
    if (result.length > MAX_DRAW_FEATURES) {
      if (!this.areaOrder) {
        const bb = this.data.featureBbox;
        const order = Array.from({ length: this.data.featureCount }, (_, i) => i);
        order.sort((a, b) => {
          const areaA = (bb[a * 4 + 2] - bb[a * 4]) * (bb[a * 4 + 3] - bb[a * 4 + 1]);
          const areaB = (bb[b * 4 + 2] - bb[b * 4]) * (bb[b * 4 + 3] - bb[b * 4 + 1]);
          return areaB - areaA;
        });
        this.areaOrder = Uint32Array.from(order);
      }
      const wanted = new Set(result);
      const capped: number[] = [];
      for (const i of this.areaOrder) {
        if (wanted.has(i)) {
          capped.push(i);
          if (capped.length >= MAX_DRAW_FEATURES) break;
        }
      }
      result = capped;
    }
    this.drawCacheKey = key;
    this.drawCache = result;
    return result;
  }

  invalidateDrawCache() {
    this.drawCacheKey = '';
  }

  featureRings(i: number): Array<Array<{ lat: number; lng: number }>> {
    const d = this.data;
    const rings: Array<Array<{ lat: number; lng: number }>> = [];
    const ringStart = d.featureRingStart[i];
    const ringCount = d.featureRingCount[i];
    for (let r = 0; r < ringCount; r++) {
      const start = d.ringPointStart[ringStart + r];
      const count = d.ringPointCount[ringStart + r];
      const ring: Array<{ lat: number; lng: number }> = new Array(count);
      for (let p = 0; p < count; p++) {
        ring[p] = {
          lng: d.coords[(start + p) * 2] / QUANT,
          lat: d.coords[(start + p) * 2 + 1] / QUANT,
        };
      }
      rings.push(ring);
    }
    return rings;
  }

  /** Ponto dentro do polígono (even-odd sobre todos os anéis: furos ok). */
  pointInFeature(i: number, lng: number, lat: number): boolean {
    const d = this.data;
    const qx = lng * QUANT;
    const qy = lat * QUANT;
    let inside = false;
    const ringStart = d.featureRingStart[i];
    const ringCount = d.featureRingCount[i];
    for (let r = 0; r < ringCount; r++) {
      const start = d.ringPointStart[ringStart + r];
      const count = d.ringPointCount[ringStart + r];
      for (let p = 0, q = count - 1; p < count; q = p++) {
        const xi = d.coords[(start + p) * 2];
        const yi = d.coords[(start + p) * 2 + 1];
        const xj = d.coords[(start + q) * 2];
        const yj = d.coords[(start + q) * 2 + 1];
        if ((yi > qy) !== (yj > qy) && qx < ((xj - xi) * (qy - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
    }
    return inside;
  }

  findByCod(cod: string): number {
    if (!this.codIndex) {
      this.codIndex = new Map();
      const codes = this.data.attrs.codImovel;
      for (let i = 0; i < codes.length; i++) {
        const c = codes[i];
        if (c && !this.codIndex.has(c)) this.codIndex.set(c, i);
      }
    }
    return this.codIndex.get(cod) ?? -1;
  }
}

// ---------------------------------------------------------------------------
// Exibição (balão) a partir dos atributos essenciais
// ---------------------------------------------------------------------------

export function decodeStatus(status?: string): string | undefined {
  if (!status) return undefined;
  const map: Record<string, string> = {
    AT: 'Ativo / Inscrito',
    PE: 'Pendente',
    CA: 'Cancelado',
    SU: 'Suspenso',
  };
  return map[status.trim().toUpperCase()] || status;
}

export function decodeTipo(tipo?: string): string | undefined {
  if (!tipo) return undefined;
  const map: Record<string, string> = {
    IRU: 'Imóvel Rural Privado',
    AST: 'Assentamento da Reforma Agrária',
    PCT: 'Povos e Comunidades Tradicionais',
    TI: 'Terra Indígena',
    UC: 'Unidade de Conservação',
    PLS: 'Posse Declarada',
  };
  return map[tipo.trim().toUpperCase()] || tipo;
}

export function formatHa(value?: number): string | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return `${value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ha`;
}

export interface AttrDisplay {
  numCar?: string;
  nomeImovel?: string;
  municipio?: string;
  areaHa?: string;
  moduloFiscal?: string;
  tipoImovel?: string;
  situacao?: string;
  condicao?: string;
  proprietario?: string;
  dataCadastro?: string;
  dataAtualizacao?: string;
  reservaLegalHa?: string;
  appHa?: string;
}

export function attrDisplay(row: CarAttrRow): AttrDisplay {
  const statusDecoded = decodeStatus(row.status);
  let situacao = row.situacao || statusDecoded;
  if (row.situacao && statusDecoded && row.situacao !== statusDecoded) {
    situacao = `${statusDecoded} — ${row.situacao}`;
  }
  return {
    numCar: row.codImovel,
    nomeImovel: row.nomeImovel,
    municipio: row.municipio,
    areaHa: formatHa(row.areaHa),
    moduloFiscal: row.moduloFiscal !== undefined && Number.isFinite(row.moduloFiscal)
      ? `${row.moduloFiscal.toFixed(2)} MF`
      : undefined,
    tipoImovel: decodeTipo(row.tipo),
    situacao,
    condicao: row.condicao,
    proprietario: row.proprietario,
    dataCadastro: row.dataCadastro,
    dataAtualizacao: row.dataAtualizacao,
    reservaLegalHa: formatHa(row.reservaLegalHa),
    appHa: formatHa(row.appHa),
  };
}

const escapeHtml = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function buildAttrDescription(row: CarAttrRow, demonstrativo = false): string {
  const d = attrDisplay(row);
  const lines: string[] = [];
  if (demonstrativo) {
    lines.push('<div><b>⚠️ DEMONSTRATIVO — NÃO OFICIAL:</b> dado sintético de exemplo, não usar para fiscalização.</div>');
  }
  const add = (label: string, value?: string) => {
    if (value) lines.push(`<div><b>${label}:</b> ${escapeHtml(value)}</div>`);
  };
  add('Nº CAR', d.numCar);
  add('Imóvel', d.nomeImovel);
  add('Município', d.municipio);
  add('Área Declarada', d.areaHa);
  add('Módulos Fiscais', d.moduloFiscal);
  add('Tipo de Imóvel', d.tipoImovel);
  add('Situação Cadastral', d.situacao);
  add('Condição', d.condicao);
  add('Proprietário / Titular', d.proprietario);
  add('Data de Inscrição', d.dataCadastro);
  add('Data de Atualização', d.dataAtualizacao);
  add('Reserva Legal (RL)', d.reservaLegalHa);
  add('Área Preservação (APP)', d.appHa);
  return lines.join('');
}

// ---------------------------------------------------------------------------
// Mapeamento de nomes de campos (DBF truncado a 10 chars / CSV / GeoJSON)
// Somente campos essenciais são lidos; o resto do DBF é ignorado no stream.
// ---------------------------------------------------------------------------

type AttrKey = keyof CarAttrRow;

// [chave, nomes aceitos em ordem de prioridade]
const FIELD_CANDIDATES: Array<[AttrKey, string[]]> = [
  ['codImovel', ['cod_imovel', 'codimovel', 'codigo_imovel', 'num_car', 'numero_car', 'num_recibo', 'recibo', 'cod_car']],
  ['nomeImovel', ['nom_imovel', 'nome_imovel', 'nome_imove', 'imovel_nome', 'nome', 'name']],
  ['proprietario', ['nome_compl', 'nome_completo', 'proprietario', 'possuidor', 'titular', 'nom_pessoa', 'declarante', 'nome_prop', 'nom_prop']],
  ['municipio', ['nom_munici', 'municipio', 'nom_mun', 'nome_munic', 'cidade', 'mun']],
  ['areaHa', ['num_area_i', 'num_area', 'area_ha', 'area_total', 'area_prop', 'area']],
  ['moduloFiscal', ['num_modulo', 'mod_fiscal', 'modulo_fiscal', 'modulos_fiscais', 'num_mod_fi']],
  ['status', ['ind_status', 'status_car', 'status']],
  ['situacao', ['situacao', 'sit_cadast', 'situacao_cadastral']],
  ['condicao', ['des_condic', 'condicao_i', 'condicao_analise', 'condicao']],
  ['tipo', ['ind_tipo', 'tipo_imovel', 'des_tipo', 'tipo']],
  ['dataCadastro', ['dat_criaca', 'data_criacao', 'dt_inclusa', 'data_cadastro', 'dat_cadast', 'data_cad']],
  ['dataAtualizacao', ['dat_atuali', 'data_atualizacao', 'dt_atualiza', 'data_atuali']],
  ['reservaLegalHa', ['reserva_legal', 'arl_ha', 'area_rl', 'num_arl', 'reserva_ha']],
  ['appHa', ['area_app', 'app_ha', 'num_app', 'area_preservacao']],
  ['numRetific', ['num_retific', 'num_retificacao']],
];

const NUMERIC_KEYS = new Set<AttrKey>(['areaHa', 'moduloFiscal', 'reservaLegalHa', 'appHa', 'numRetific']);

const normalizeFieldName = (name: string) =>
  name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9_]/g, '');

/** Para cada chave essencial, o índice da coluna de origem (ou -1). */
export function mapFieldColumns(headers: string[]): Map<AttrKey, number> {
  const normalized = headers.map(normalizeFieldName);
  const result = new Map<AttrKey, number>();
  for (const [key, candidates] of FIELD_CANDIDATES) {
    for (const cand of candidates) {
      const idx = normalized.indexOf(cand);
      if (idx >= 0) {
        result.set(key, idx);
        break;
      }
    }
  }
  return result;
}

export function parseAttrNumber(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.trim().replace(/\s/g, '');
  if (!cleaned) return undefined;
  // Aceita "69,1531" (CSV federal) e "69.1531" (DBF numérico).
  const normalized = cleaned.includes(',') && !cleaned.includes('.')
    ? cleaned.replace(',', '.')
    : cleaned.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  const value = parseFloat(normalized);
  return Number.isFinite(value) ? value : undefined;
}

function rowFromValues(values: Map<AttrKey, string>): CarAttrRow {
  const row: CarAttrRow = {};
  for (const [key, raw] of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (NUMERIC_KEYS.has(key)) {
      const num = parseAttrNumber(trimmed);
      if (num !== undefined) (row as any)[key] = num;
    } else if (key === 'dataCadastro' || key === 'dataAtualizacao') {
      // "2014-08-22 00:00:00.000" / "2014/08/22 00:00:00.000" -> "2014-08-22"
      const isoDate = trimmed.match(/^(\d{4})[-/](\d{2})[-/](\d{2})[ T]/);
      (row as any)[key] = isoDate ? `${isoDate[1]}-${isoDate[2]}-${isoDate[3]}` : trimmed;
    } else {
      (row as any)[key] = trimmed;
    }
  }
  return row;
}

// ---------------------------------------------------------------------------
// ZIP em streaming (diretório central + DecompressionStream)
// ---------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export class UnsupportedZipError extends Error {
  code = 'ZIP_NAO_SUPORTADO';
}

async function readZipEntries(blob: Blob): Promise<ZipEntry[]> {
  const tailSize = Math.min(blob.size, 65557);
  const tail = new Uint8Array(await blob.slice(blob.size - tailSize).arrayBuffer());
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Arquivo ZIP inválido (diretório central não encontrado).');
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  const totalEntries = tailView.getUint16(eocd + 10, true);
  let cdSize = tailView.getUint32(eocd + 12, true);
  let cdOffset = tailView.getUint32(eocd + 16, true);

  // ZIP64: valores 0xFFFF/0xFFFFFFFF apontam para o registro ZIP64.
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    let locator = -1;
    for (let i = eocd - 20; i >= 0; i--) {
      if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x06 && tail[i + 3] === 0x07) {
        locator = i;
        break;
      }
    }
    if (locator < 0) throw new Error('Arquivo ZIP64 inválido.');
    const zip64Offset = Number(tailView.getBigUint64(locator + 8, true));
    const zip64 = new DataView(await blob.slice(zip64Offset, zip64Offset + 56).arrayBuffer());
    cdSize = Number(zip64.getBigUint64(40, true));
    cdOffset = Number(zip64.getBigUint64(48, true));
  }

  const cd = new Uint8Array(await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];
  let pos = 0;
  while (pos + 46 <= cd.length) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    let compressedSize = view.getUint32(pos + 20, true);
    let uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    let localHeaderOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(cd.subarray(pos + 46, pos + 46 + nameLen));
    // Extra ZIP64 (0x0001): tamanhos/offset de 8 bytes na ordem fixa.
    let extraPos = pos + 46 + nameLen;
    const extraEnd = extraPos + extraLen;
    while (extraPos + 4 <= extraEnd) {
      const tag = view.getUint16(extraPos, true);
      const size = view.getUint16(extraPos + 2, true);
      if (tag === 0x0001) {
        let p = extraPos + 4;
        if (uncompressedSize === 0xffffffff) { uncompressedSize = Number(view.getBigUint64(p, true)); p += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = Number(view.getBigUint64(p, true)); p += 8; }
        if (localHeaderOffset === 0xffffffff) { localHeaderOffset = Number(view.getBigUint64(p, true)); p += 8; }
      }
      extraPos += 4 + size;
    }
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function entryDataStart(blob: Blob, entry: ZipEntry): Promise<number> {
  const header = new DataView(
    await blob.slice(entry.localHeaderOffset, entry.localHeaderOffset + 30).arrayBuffer(),
  );
  if (header.getUint32(0, true) !== 0x04034b50) {
    throw new Error(`ZIP corrompido na entrada '${entry.name}'.`);
  }
  const nameLen = header.getUint16(26, true);
  const extraLen = header.getUint16(28, true);
  return entry.localHeaderOffset + 30 + nameLen + extraLen;
}

async function entryStream(blob: Blob, entry: ZipEntry): Promise<ReadableStream<Uint8Array>> {
  const start = await entryDataStart(blob, entry);
  const compressed = blob.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return compressed.stream() as ReadableStream<Uint8Array>;
  if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new UnsupportedZipError(
        'Este aparelho não suporta descompactação em streaming (DecompressionStream).',
      );
    }
    return (compressed.stream() as ReadableStream<Uint8Array>).pipeThrough(
      new DecompressionStream('deflate-raw'),
    ) as ReadableStream<Uint8Array>;
  }
  throw new UnsupportedZipError(
    `Método de compressão ZIP ${entry.method} não suportado em '${entry.name}'. Recompacte o shapefile em ZIP comum (deflate).`,
  );
}

async function entryText(blob: Blob, entry: ZipEntry): Promise<string> {
  const stream = await entryStream(blob, entry);
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const all = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.length;
  }
  return new TextDecoder('utf-8').decode(all);
}

/** Leitor incremental: readExact/skip sem materializar o arquivo inteiro. */
class StreamReader {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private chunks: Uint8Array[] = [];
  private buffered = 0;
  private eof = false;

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader();
  }

  private async fill(minBytes: number): Promise<void> {
    while (this.buffered < minBytes && !this.eof) {
      const { done, value } = await this.reader.read();
      if (done) {
        this.eof = true;
        break;
      }
      if (value && value.length > 0) {
        this.chunks.push(value);
        this.buffered += value.length;
      }
    }
  }

  /** Lê exatamente n bytes; retorna null se EOF antes de qualquer byte. */
  async readExact(n: number): Promise<Uint8Array | null> {
    await this.fill(n);
    if (this.buffered === 0) return null;
    if (this.buffered < n) {
      throw new Error('Arquivo truncado durante a leitura em streaming.');
    }
    const out = new Uint8Array(n);
    let written = 0;
    while (written < n) {
      const chunk = this.chunks[0];
      const take = Math.min(chunk.length, n - written);
      out.set(chunk.subarray(0, take), written);
      written += take;
      this.buffered -= take;
      if (take === chunk.length) this.chunks.shift();
      else this.chunks[0] = chunk.subarray(take);
    }
    return out;
  }

  /** Descarta n bytes sem copiar (pula campos do DBF que não usamos). */
  async skip(n: number): Promise<void> {
    let remaining = n;
    while (remaining > 0) {
      await this.fill(1);
      if (this.buffered === 0) throw new Error('Arquivo truncado durante a leitura em streaming.');
      const chunk = this.chunks[0];
      const take = Math.min(chunk.length, remaining);
      remaining -= take;
      this.buffered -= take;
      if (take === chunk.length) this.chunks.shift();
      else this.chunks[0] = chunk.subarray(take);
    }
  }

  async cancel() {
    try {
      await this.reader.cancel();
    } catch { /* já fechado */ }
  }
}

// ---------------------------------------------------------------------------
// .prj -> CRS (geográfico passa; UTM 18S/19S reprojeta; resto bloqueia)
// ---------------------------------------------------------------------------

export function epsgFromPrj(prj: string): number | null {
  if (!prj) return null;
  const authority = [...prj.matchAll(/AUTHORITY\s*\[\s*"EPSG"\s*,\s*"?(\d+)"?\s*\]/gi)];
  if (authority.length > 0) return parseInt(authority[authority.length - 1][1], 10);
  const isSirgas = /SIRGAS|GRS_?1980|GRS80/i.test(prj);
  if (/PROJCS|PROJCRS/i.test(prj)) {
    let zone: number | null = null;
    const zoneMatch = prj.match(/UTM[_ ]?(?:Zone|zone|ZONA)?[_ ]?(\d{1,2})/i) ||
      prj.match(/zone\s*(\d{1,2})/i);
    if (zoneMatch) zone = parseInt(zoneMatch[1], 10);
    if (zone === null) {
      const cm = prj.match(/Central_Meridian"\s*,\s*(-?[\d.]+)/i) ||
        prj.match(/longitude_of_origin"\s*,\s*(-?[\d.]+)/i);
      if (cm) zone = Math.round((parseFloat(cm[1]) + 183) / 6);
    }
    const south = /False_Northing"\s*,\s*10000000/i.test(prj) ||
      /Latitude_Of_Origin"\s*,\s*-/i.test(prj) ||
      /19S|18S|south|Sul/i.test(prj);
    if ((zone === 18 || zone === 19) && south) {
      if (isSirgas) return zone === 18 ? 31988 : 31989;
      return zone === 18 ? 32718 : 32719;
    }
    return -1; // projetado não suportado
  }
  if (/GEOGCS|GEOGCRS|GCS_|SIRGAS|WGS/i.test(prj)) {
    if (isSirgas) return 4674;
    if (/SAD69|South_American_1969|aust_SA/i.test(prj)) return 4618;
    return 4326;
  }
  return null;
}

const SUPPORTED_PROJECTED = new Set([31988, 31989, 32718, 32719]);
const GEOGRAPHIC = new Set([4326, 4674, 4618]);

function encodingFromCpg(cpg: string): string {
  const value = cpg.trim().toUpperCase();
  if (!value || value === 'UTF-8' || value === 'UTF8' || value === '65001') return 'utf-8';
  if (value === 'ISO-8859-1' || value === '88591' || value === 'LATIN1') return 'iso-8859-1';
  if (value === 'WINDOWS-1252' || value === '1252' || value === 'ANSI') return 'windows-1252';
  return 'utf-8';
}

// ---------------------------------------------------------------------------
// Shapefile ZIP -> camada compacta (streaming, chunks, progresso, cancelar)
// ---------------------------------------------------------------------------

export interface ShapefileImportResult {
  data: CompactLayerData;
  layerName: string;
  srid: string;
  skipped: number;
}

interface DbfField {
  name: string;
  type: string;
  length: number;
  offset: number; // dentro do registro (após o byte de exclusão)
}

export async function parseShapefileZip(
  blob: Blob,
  fileName: string,
  opts: ImportOptions = {},
): Promise<ShapefileImportResult> {
  checkCancelled(opts.signal);
  const entries = await readZipEntries(blob);
  const byBase = new Map<string, Map<string, ZipEntry>>();
  for (const entry of entries) {
    const clean = entry.name.replace(/\\/g, '/');
    const base = clean.split('/').pop() || clean;
    const dot = base.lastIndexOf('.');
    if (dot < 0) continue;
    const stem = base.slice(0, dot).toLowerCase();
    const ext = base.slice(dot + 1).toLowerCase();
    if (!byBase.has(stem)) byBase.set(stem, new Map());
    byBase.get(stem)!.set(ext, entry);
  }
  // Grupo com o maior .shp (a base de polígonos, se houver vários).
  let bestStem = '';
  let bestSize = -1;
  for (const [stem, group] of byBase) {
    const shp = group.get('shp');
    if (shp && shp.uncompressedSize > bestSize) {
      bestSize = shp.uncompressedSize;
      bestStem = stem;
    }
  }
  if (!bestStem) {
    throw new Error(
      `Nenhum shapefile (.shp) encontrado dentro de '${fileName}'. Envie o ZIP com .shp, .shx, .dbf e .prj.`,
    );
  }
  const group = byBase.get(bestStem)!;
  const shpEntry = group.get('shp')!;
  const dbfEntry = group.get('dbf');
  const prjEntry = group.get('prj');
  const cpgEntry = group.get('cpg');

  let epsg: number | null = null;
  if (prjEntry) {
    epsg = epsgFromPrj(await entryText(blob, prjEntry));
  }
  if (epsg === -1 || (epsg !== null && !GEOGRAPHIC.has(epsg) && !SUPPORTED_PROJECTED.has(epsg))) {
    throw new Error(
      `Sistema de coordenadas do shapefile '${fileName}' não suportado para reprojeção automática` +
      (epsg && epsg > 0 ? ` (EPSG:${epsg})` : '') +
      '. Para não salvar uma camada deslocada no mapa, a importação foi cancelada e nada foi salvo. ' +
      'Converta a base para EPSG:4326/4674 (longitude/latitude) ou UTM 18S/19S (EPSG:31988, 31989, 32718 ou 32719) e importe novamente.',
    );
  }
  const reprojectFrom = epsg !== null && SUPPORTED_PROJECTED.has(epsg) ? epsg : null;
  const encoding = cpgEntry ? encodingFromCpg(await entryText(blob, cpgEntry)) : 'utf-8';
  const textDecoder = new TextDecoder(encoding);

  // --- DBF: cabeçalho + campos; só os essenciais serão lidos por registro.
  let dbfReader: StreamReader | null = null;
  let dbfRecordCount = 0;
  let dbfRecordLength = 0;
  let wantedFields: Array<{ key: AttrKey; offset: number; length: number }> = [];
  if (dbfEntry) {
    dbfReader = new StreamReader(await entryStream(blob, dbfEntry));
    const header = await dbfReader.readExact(32);
    if (!header) throw new Error(`DBF vazio dentro de '${fileName}'.`);
    const hv = new DataView(header.buffer, header.byteOffset, header.byteLength);
    dbfRecordCount = hv.getUint32(4, true);
    const headerLength = hv.getUint16(8, true);
    dbfRecordLength = hv.getUint16(10, true);
    const rest = await dbfReader.readExact(headerLength - 32);
    if (!rest) throw new Error(`DBF truncado dentro de '${fileName}'.`);
    const fields: DbfField[] = [];
    let offset = 0;
    for (let pos = 0; pos + 32 <= rest.length; pos += 32) {
      if (rest[pos] === 0x0d) break;
      const nameBytes = rest.subarray(pos, pos + 11);
      const zero = nameBytes.indexOf(0);
      const name = new TextDecoder('ascii').decode(zero >= 0 ? nameBytes.subarray(0, zero) : nameBytes);
      const length = rest[pos + 16];
      fields.push({ name, type: String.fromCharCode(rest[pos + 11]), length, offset });
      offset += length;
    }
    const columnMap = mapFieldColumns(fields.map((f) => f.name));
    wantedFields = [...columnMap.entries()]
      .map(([key, idx]) => ({ key, offset: fields[idx].offset, length: fields[idx].length }))
      .sort((a, b) => a.offset - b.offset);
  }

  const readDbfRow = async (): Promise<CarAttrRow | null> => {
    if (!dbfReader) return {};
    const flag = await dbfReader.readExact(1);
    if (!flag) return null;
    const deleted = flag[0] === 0x2a; // '*'
    const values = new Map<AttrKey, string>();
    let cursor = 0;
    for (const field of wantedFields) {
      if (field.offset > cursor) await dbfReader.skip(field.offset - cursor);
      const bytes = await dbfReader.readExact(field.length);
      if (bytes) values.set(field.key, textDecoder.decode(bytes));
      cursor = field.offset + field.length;
    }
    const consumed = 1 + cursor;
    if (dbfRecordLength > consumed) await dbfReader.skip(dbfRecordLength - consumed);
    return deleted ? null : rowFromValues(values);
  };

  // --- SHP: cabeçalho de 100 bytes + registros sequenciais.
  const shpReader = new StreamReader(await entryStream(blob, shpEntry));
  const shpHeader = await shpReader.readExact(100);
  if (!shpHeader) throw new Error(`SHP vazio dentro de '${fileName}'.`);
  const shv = new DataView(shpHeader.buffer, shpHeader.byteOffset, shpHeader.byteLength);
  const shapeType = shv.getInt32(32, true);
  const POLYGON_TYPES = new Set([5, 15, 25]); // Polygon, PolygonZ, PolygonM
  if (!POLYGON_TYPES.has(shapeType)) {
    await shpReader.cancel();
    if (dbfReader) await dbfReader.cancel();
    throw new Error(
      `O shapefile dentro de '${fileName}' não é de polígonos (tipo ${shapeType}). ` +
      'As Camadas Vetoriais desenham polígonos de imóveis (Polygon/MultiPolygon).',
    );
  }
  const total = dbfRecordCount > 0 ? dbfRecordCount : 0;
  const builder = new CompactLayerBuilder();
  let processed = 0;
  let skipped = 0;
  let sawProjectedCoords = false;

  try {
    for (;;) {
      checkCancelled(opts.signal);
      // Chunk: processa um lote, reporta progresso e cede a UI.
      let chunkDone = 0;
      while (chunkDone < 1000) {
        const recHeader = await shpReader.readExact(8);
        if (!recHeader) break;
        const rhv = new DataView(recHeader.buffer, recHeader.byteOffset, recHeader.byteLength);
        const contentWords = rhv.getInt32(4, false);
        const contentBytes = contentWords * 2;
        const content = await shpReader.readExact(contentBytes);
        if (!content) throw new Error(`SHP truncado dentro de '${fileName}'.`);
        const attr = dbfReader ? await readDbfRow() : {};
        processed++;
        chunkDone++;

        const cv = new DataView(content.buffer, content.byteOffset, content.byteLength);
        const recShapeType = cv.getInt32(0, true);
        if (recShapeType === 0 || attr === null) {
          skipped++;
          continue;
        }
        if (!POLYGON_TYPES.has(recShapeType) || contentBytes < 44) {
          skipped++;
          continue;
        }
        const numParts = cv.getInt32(36, true);
        const numPoints = cv.getInt32(40, true);
        const partsOffset = 44;
        const pointsOffset = partsOffset + numParts * 4;
        if (pointsOffset + numPoints * 16 > contentBytes) {
          skipped++;
          continue;
        }
        const partStarts: number[] = [];
        for (let p = 0; p < numParts; p++) partStarts.push(cv.getInt32(partsOffset + p * 4, true));
        const rings: Array<Array<readonly [number, number]>> = [];
        for (let p = 0; p < numParts; p++) {
          const start = partStarts[p];
          const end = p + 1 < numParts ? partStarts[p + 1] : numPoints;
          const ring: Array<readonly [number, number]> = [];
          for (let i = start; i < end; i++) {
            let x = cv.getFloat64(pointsOffset + i * 16, true);
            let y = cv.getFloat64(pointsOffset + i * 16 + 8, true);
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            if (reprojectFrom !== null) {
              [x, y] = proj4(`EPSG:${reprojectFrom}`, 'EPSG:4326', [x, y]);
            } else if (Math.abs(x) > 180 || Math.abs(y) > 90) {
              sawProjectedCoords = true;
            }
            ring.push([x, y] as const);
          }
          if (ring.length >= 3) rings.push(ring);
        }
        if (rings.length === 0) {
          skipped++;
          continue;
        }
        builder.addFeature(rings, attr ?? {});
      }
      opts.onProgress?.({ phase: 'Lendo polígonos e atributos', done: processed, total });
      if (chunkDone === 0) break;
      checkCancelled(opts.signal);
      await yieldToUi();
      if (total > 0 && processed >= total && chunkDone < 1000) break;
    }
  } finally {
    await shpReader.cancel();
    if (dbfReader) await dbfReader.cancel();
  }

  if (sawProjectedCoords) {
    throw new Error(
      `Coordenadas projetadas detectadas no shapefile '${fileName}' sem sistema de coordenadas identificado (.prj ausente ou inválido). ` +
      'Para não salvar uma camada deslocada no mapa, a importação foi cancelada e nada foi salvo.',
    );
  }
  if (builder.featureCount === 0) {
    throw new Error(
      `Nenhum polígono válido encontrado no shapefile dentro de '${fileName}'.`,
    );
  }

  const layerName = shpEntry.name.replace(/\\/g, '/').split('/').pop()!.replace(/\.shp$/i, '');
  return {
    data: builder.finalize(),
    layerName,
    srid: reprojectFrom !== null
      ? `EPSG:${reprojectFrom} → EPSG:4326 (reprojetado na importação)`
      : epsg === 4674
        ? 'SIRGAS 2000 (EPSG:4674)'
        : 'WGS 84 (EPSG:4326)',
    skipped,
  };
}

// ---------------------------------------------------------------------------
// CSV CAR (tabela de atributos sem geometria) em chunks
// ---------------------------------------------------------------------------

export class CsvWithoutCodError extends Error {
  code = 'CSV_SEM_COD_IMOVEL';
}

export interface CarCsvResult {
  attrs: AttrColumns;
  count: number;
  headers: string[];
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

export function detectCsvDelimiter(headerLine: string): string {
  const candidates = [';', ',', '\t', '|'];
  let best = ';';
  let bestCount = -1;
  for (const cand of candidates) {
    const count = splitCsvLine(headerLine, cand).length;
    if (count > bestCount) {
      bestCount = count;
      best = cand;
    }
  }
  return best;
}

export async function parseCarCsv(
  blob: Blob,
  fileName: string,
  opts: ImportOptions = {},
): Promise<CarCsvResult> {
  checkCancelled(opts.signal);
  const builder = new AttrColumnBuilder();
  let headers: string[] = [];
  let columnMap: Map<AttrKey, number> | null = null;
  let delimiter = ';';
  let processed = 0;

  const handleLine = (rawLine: string) => {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim()) return;
    if (columnMap === null) {
      const clean = line.replace(/^﻿/, '');
      delimiter = detectCsvDelimiter(clean);
      headers = splitCsvLine(clean, delimiter).map((h) => h.trim());
      columnMap = mapFieldColumns(headers);
      if (!columnMap.has('codImovel')) {
        throw new CsvWithoutCodError(
          `A tabela '${fileName}' não tem coluna cod_imovel (código do CAR), então não dá para associá-la aos polígonos.`,
        );
      }
      return;
    }
    const parts = splitCsvLine(line, delimiter);
    const values = new Map<AttrKey, string>();
    for (const [key, idx] of columnMap) {
      if (idx < parts.length) values.set(key, parts[idx]);
    }
    const row = rowFromValues(values);
    if (!row.codImovel) return;
    builder.push(row);
    processed++;
  };

  const stream = blob.stream() as ReadableStream<Uint8Array>;
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let sinceYield = 0;
  try {
    for (;;) {
      checkCancelled(opts.signal);
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        handleLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        sinceYield++;
        if (sinceYield >= 4000) {
          sinceYield = 0;
          opts.onProgress?.({ phase: 'Lendo tabela CSV', done: processed, total: 0 });
          checkCancelled(opts.signal);
          await yieldToUi();
        }
        newline = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
  } finally {
    try {
      await reader.cancel();
    } catch { /* já fechado */ }
  }

  if (columnMap === null || builder.count === 0) {
    throw new Error(`Nenhuma linha válida com cod_imovel encontrada em '${fileName}'.`);
  }
  opts.onProgress?.({ phase: 'Lendo tabela CSV', done: processed, total: processed });
  return { attrs: builder.finalize(), count: builder.count, headers };
}

// ---------------------------------------------------------------------------
// Associação CSV <-> polígonos por cod_imovel
// ---------------------------------------------------------------------------

function dictSetter(dict: string[], idx: Int32Array) {
  const map = new Map<string, number>();
  dict.forEach((v, i) => map.set(v, i));
  return (i: number, value?: string) => {
    if (!value) return;
    let pos = map.get(value);
    if (pos === undefined) {
      pos = dict.length;
      dict.push(value);
      map.set(value, pos);
    }
    idx[i] = pos;
  };
}

/**
 * Aplica os atributos do CSV sobre as feições da camada com o mesmo
 * cod_imovel (o CSV, importado explicitamente, atualiza status, condição,
 * área, módulo, tipo, município e datas; campos só do shapefile, como
 * titular e nome do imóvel, são preservados). Retorna nº de associados.
 */
export function mergeCsvIntoLayer(data: CompactLayerData, csv: AttrColumns): number {
  const csvByCod = new Map<string, number>();
  for (let i = 0; i < csv.codImovel.length; i++) {
    const cod = csv.codImovel[i];
    if (cod && !csvByCod.has(cod)) csvByCod.set(cod, i);
  }
  const a = data.attrs;
  const setMunicipio = dictSetter(a.municipioDict, a.municipioIdx);
  const setStatus = dictSetter(a.statusDict, a.statusIdx);
  const setSituacao = dictSetter(a.situacaoDict, a.situacaoIdx);
  const setCondicao = dictSetter(a.condicaoDict, a.condicaoIdx);
  const setTipo = dictSetter(a.tipoDict, a.tipoIdx);
  let matched = 0;
  for (let i = 0; i < data.featureCount; i++) {
    const cod = a.codImovel[i];
    if (!cod) continue;
    const j = csvByCod.get(cod);
    if (j === undefined) continue;
    matched++;
    const row = attrRowAt(csv, j);
    setMunicipio(i, row.municipio);
    setStatus(i, row.status);
    setSituacao(i, row.situacao);
    setCondicao(i, row.condicao);
    setTipo(i, row.tipo);
    if (row.areaHa !== undefined) a.areaHa[i] = row.areaHa;
    if (row.moduloFiscal !== undefined) a.moduloFiscal[i] = row.moduloFiscal;
    if (row.reservaLegalHa !== undefined) a.reservaLegalHa[i] = row.reservaLegalHa;
    if (row.appHa !== undefined) a.appHa[i] = row.appHa;
    if (row.numRetific !== undefined) a.numRetific[i] = row.numRetific;
    if (row.dataCadastro) a.dataCadastro[i] = row.dataCadastro;
    if (row.dataAtualizacao) a.dataAtualizacao[i] = row.dataAtualizacao;
    if (row.nomeImovel && !a.nomeImovel[i]) a.nomeImovel[i] = row.nomeImovel;
    if (row.proprietario && !a.proprietario[i]) a.proprietario[i] = row.proprietario;
  }
  return matched;
}

/** Converte feições já materializadas (GPKG/GeoJSON grandes) p/ compacto. */
export async function compactFromRings(
  features: Array<{ rings: Array<Array<{ lat: number; lng: number }>>; attr: CarAttrRow }>,
  opts: ImportOptions = {},
): Promise<CompactLayerData> {
  const builder = new CompactLayerBuilder();
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    builder.addFeature(
      f.rings.map((ring) => ring.map((pt) => [pt.lng, pt.lat] as const)),
      f.attr,
    );
    if (i > 0 && i % 2000 === 0) {
      checkCancelled(opts.signal);
      opts.onProgress?.({ phase: 'Compactando camada', done: i, total: features.length });
      await yieldToUi();
    }
  }
  return builder.finalize();
}
