import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseShapefileZip,
  parseCarCsv,
  mergeCsvIntoLayer,
  CompactLayerRuntime,
  CompactLayerBuilder,
  attrRowAt,
  attrDisplay,
  epsgFromPrj,
  CsvWithoutCodError,
  ImportCancelledError,
  MAX_DRAW_FEATURES,
} from '../src/utils/carLayer';

// --- Fixture mínima gerada programaticamente (shapefile ZIP + CSV CAR) ---

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = -1;
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ data[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream()
    .pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function buildZip(
  entries: Array<{ name: string; data: Uint8Array }>,
  compress = false,
): Promise<Blob> {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const stored = compress ? await deflateRaw(entry.data) : entry.data;
    const method = compress ? 8 : 0;
    const crc = crc32(entry.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, method, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, stored.length, true);
    local.setUint32(22, entry.data.length, true);
    local.setUint16(26, nameBytes.length, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, stored);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(10, method, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, stored.length, true);
    cd.setUint32(24, entry.data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);
    offset += 30 + nameBytes.length + stored.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(eocd.buffer)] as BlobPart[]);
}

type Ring = Array<[number, number]>;

function buildShp(features: Ring[][]): Uint8Array {
  const records: Uint8Array[] = [];
  let totalLength = 100;
  features.forEach((rings, idx) => {
    const numPoints = rings.reduce((s, r) => s + r.length, 0);
    const contentBytes = 4 + 32 + 4 + 4 + rings.length * 4 + numPoints * 16;
    const record = new DataView(new ArrayBuffer(8 + contentBytes));
    record.setInt32(0, idx + 1, false);
    record.setInt32(4, contentBytes / 2, false);
    record.setInt32(8, 5, true); // Polygon
    const xs = rings.flatMap((r) => r.map((p) => p[0]));
    const ys = rings.flatMap((r) => r.map((p) => p[1]));
    record.setFloat64(12, Math.min(...xs), true);
    record.setFloat64(20, Math.min(...ys), true);
    record.setFloat64(28, Math.max(...xs), true);
    record.setFloat64(36, Math.max(...ys), true);
    record.setInt32(44, rings.length, true);
    record.setInt32(48, numPoints, true);
    let partStart = 0;
    rings.forEach((ring, p) => {
      record.setInt32(52 + p * 4, partStart, true);
      partStart += ring.length;
    });
    let pos = 52 + rings.length * 4;
    for (const ring of rings) {
      for (const [x, y] of ring) {
        record.setFloat64(pos, x, true);
        record.setFloat64(pos + 8, y, true);
        pos += 16;
      }
    }
    records.push(new Uint8Array(record.buffer));
    totalLength += record.byteLength;
  });
  const header = new DataView(new ArrayBuffer(100));
  header.setInt32(0, 9994, false);
  header.setInt32(24, totalLength / 2, false);
  header.setInt32(28, 1000, true);
  header.setInt32(32, 5, true);
  const all = new Uint8Array(totalLength);
  all.set(new Uint8Array(header.buffer), 0);
  let offset = 100;
  for (const record of records) {
    all.set(record, offset);
    offset += record.length;
  }
  return all;
}

interface DbfFieldDef { name: string; type: 'C' | 'N'; length: number; decimals?: number }

function buildDbf(
  fields: DbfFieldDef[],
  rows: Array<Record<string, string>>,
  encoding: 'utf-8' | 'iso-8859-1' = 'utf-8',
): Uint8Array {
  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((s, f) => s + f.length, 0);
  const total = headerLength + rows.length * recordLength + 1;
  const out = new Uint8Array(total).fill(0x20);
  const view = new DataView(out.buffer);
  out[0] = 0x03;
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  const encoder = new TextEncoder();
  fields.forEach((field, i) => {
    const pos = 32 + i * 32;
    out.set(encoder.encode(field.name).subarray(0, 11), pos);
    out[pos + 11] = field.type.charCodeAt(0);
    out[pos + 16] = field.length;
    out[pos + 17] = field.decimals || 0;
  });
  out[headerLength - 1] = 0x0d;
  const encodeValue = (value: string): Uint8Array => {
    if (encoding === 'iso-8859-1') {
      return Uint8Array.from([...value].map((ch) => ch.charCodeAt(0) & 0xff));
    }
    return encoder.encode(value);
  };
  rows.forEach((row, r) => {
    let pos = headerLength + r * recordLength;
    out[pos] = 0x20;
    pos++;
    for (const field of fields) {
      const bytes = encodeValue(row[field.name] || '').subarray(0, field.length);
      if (field.type === 'N') {
        out.set(bytes, pos + field.length - bytes.length);
      } else {
        out.set(bytes, pos);
      }
      pos += field.length;
    }
  });
  out[total - 1] = 0x1a;
  return out;
}

const PRJ_SIRGAS =
  'GEOGCS["GCS_SIRGAS_2000",DATUM["D_SIRGAS_2000",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';

const DBF_FIELDS: DbfFieldDef[] = [
  { name: 'cod_imovel', type: 'C', length: 50 },
  { name: 'nom_imovel', type: 'C', length: 40 },
  { name: 'num_area_i', type: 'N', length: 18, decimals: 4 },
  { name: 'nom_munici', type: 'C', length: 30 },
  { name: 'ind_status', type: 'C', length: 2 },
  { name: 'condicao_i', type: 'C', length: 60 },
  { name: 'nome_compl', type: 'C', length: 60 },
  { name: 'cpf_cnpj', type: 'C', length: 20 },
  { name: 'dat_criaca', type: 'C', length: 24 },
];

const square = (lng: number, lat: number, size: number): Ring => [
  [lng, lat], [lng + size, lat], [lng + size, lat + size], [lng, lat + size], [lng, lat],
];

async function fixtureZip(compress = false): Promise<Blob> {
  const shp = buildShp([
    [square(-67.85, -9.99, 0.02)],
    [square(-67.80, -9.99, 0.02), square(-67.795, -9.985, 0.005)], // com furo
    [square(-68.66, -9.06, 0.03)],
  ]);
  const dbf = buildDbf(DBF_FIELDS, [
    {
      cod_imovel: 'AC-1200401-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      nom_imovel: 'Fazenda Teste Um', num_area_i: '123.4567',
      nom_munici: 'Rio Branco', ind_status: 'AT', condicao_i: 'Aguardando análise',
      nome_compl: 'Titular Um', cpf_cnpj: '000.000.000-00',
      dat_criaca: '2018-06-14 00:00:00.000',
    },
    {
      cod_imovel: 'AC-1200401-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      nom_imovel: 'Fazenda Teste Dois', num_area_i: '50.0000',
      nom_munici: 'Rio Branco', ind_status: 'PE', condicao_i: '',
      nome_compl: 'Titular Dois', cpf_cnpj: '111.111.111-11',
      dat_criaca: '2020-01-02 00:00:00.000',
    },
    {
      cod_imovel: 'AC-1200500-CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
      nom_imovel: 'Seringal Teste', num_area_i: '900.1000',
      nom_munici: 'Sena Madureira', ind_status: 'AT', condicao_i: '',
      nome_compl: 'Titular Três', cpf_cnpj: '222.222.222-22',
      dat_criaca: '2017-03-04 00:00:00.000',
    },
  ]);
  const encoder = new TextEncoder();
  return buildZip([
    { name: 'BASE_TESTE.prj', data: encoder.encode(PRJ_SIRGAS) },
    { name: 'BASE_TESTE.cpg', data: encoder.encode('UTF-8') },
    { name: 'BASE_TESTE.shp', data: shp },
    { name: 'BASE_TESTE.dbf', data: dbf },
  ], compress);
}

const CSV_TEXT = [
  'cod_imovel;cod_estado;municipio;dat_criaca;dat_atuali;num_retific;mod_fiscal;nom_tema;ind_tipo;des_condic;ind_status;num_area',
  'AC-1200401-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA;AC;Rio Branco;2018-06-14;2026-12-09;1;1,2345;Área do imóvel;IRU;Analisado, aguardando atendimento a notificação;PE;130,0000',
  'AC-1200500-CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC;AC;Sena Madureira;2017-03-04;2026-12-10;0;9,0010;Área do imóvel;AST;Em análise;AT;900,1000',
  'AC-9999999-DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD;AC;Outro;2020-01-01;2026-01-01;0;1,0000;Área do imóvel;IRU;Em análise;AT;10,0000',
].join('\n');

test('shapefile ZIP (stored e deflate): polígonos, atributos essenciais, sem CPF', async () => {
  for (const compress of [false, true]) {
    const blob = await fixtureZip(compress);
    let progressCalls = 0;
    const result = await parseShapefileZip(blob, 'base_teste.zip', {
      onProgress: () => progressCalls++,
    });
    assert.equal(result.data.featureCount, 3);
    assert.equal(result.layerName, 'BASE_TESTE');
    assert.match(result.srid, /4674/);
    assert.ok(progressCalls > 0);

    const row = attrRowAt(result.data.attrs, 0);
    assert.equal(row.codImovel, 'AC-1200401-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    assert.equal(row.municipio, 'Rio Branco');
    assert.equal(row.areaHa, 123.4567);
    assert.equal(row.proprietario, 'Titular Um');
    assert.equal(row.dataCadastro, '2018-06-14');
    const display = attrDisplay(row);
    assert.equal(display.situacao, 'Ativo / Inscrito');
    assert.equal(display.condicao, 'Aguardando análise');

    // Campo sensível do DBF nunca é lido nem persistido.
    const serialized = JSON.stringify(result.data.attrs);
    assert.ok(!serialized.includes('000.000.000-00'));
    assert.ok(!serialized.includes('cpf'));
  }
});

test('índice espacial: consulta por área, toque com furo e busca por código', async () => {
  const { data } = await parseShapefileZip(await fixtureZip(), 'base_teste.zip');
  const runtime = new CompactLayerRuntime(data);
  assert.deepEqual(
    runtime.queryBbox(-67.86, -10.0, -67.77, -9.96).sort(),
    [0, 1],
  );
  assert.equal(runtime.pointInFeature(0, -67.84, -9.98), true);
  assert.equal(runtime.pointInFeature(0, -67.70, -9.98), false);
  // Dentro do furo da feição 1: fora do polígono.
  assert.equal(runtime.pointInFeature(1, -67.7925, -9.9825), false);
  assert.equal(runtime.pointInFeature(1, -67.799, -9.989), true);
  assert.equal(runtime.findByCod('AC-1200500-CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'), 2);
  assert.equal(runtime.findByCod('AC-0000000-INEXISTENTE'), -1);
  const rings = runtime.featureRings(1);
  assert.equal(rings.length, 2);
});

test('CSV CAR: parse em chunks e associação por cod_imovel (ZIP -> CSV)', async () => {
  const { data } = await parseShapefileZip(await fixtureZip(), 'base_teste.zip');
  const csv = await parseCarCsv(new Blob([CSV_TEXT]), 'base_federal.csv');
  assert.equal(csv.count, 3);
  const matched = mergeCsvIntoLayer(data, csv.attrs);
  assert.equal(matched, 2);

  const updated = attrRowAt(data.attrs, 0);
  assert.equal(updated.status, 'PE'); // CSV atualiza o status
  assert.equal(updated.condicao, 'Analisado, aguardando atendimento a notificação');
  assert.equal(updated.areaHa, 130);
  assert.ok(Math.abs((updated.moduloFiscal ?? 0) - 1.2345) < 1e-6);
  assert.equal(updated.tipo, 'IRU');
  assert.equal(updated.dataAtualizacao, '2026-12-09');
  assert.equal(updated.numRetific, 1);
  // Campos só do shapefile são preservados.
  assert.equal(updated.proprietario, 'Titular Um');
  assert.equal(updated.nomeImovel, 'Fazenda Teste Um');
  assert.equal(attrDisplay(updated).tipoImovel, 'Imóvel Rural Privado');

  const untouched = attrRowAt(data.attrs, 1);
  assert.equal(untouched.status, 'PE');
  assert.equal(untouched.dataAtualizacao, undefined);
});

test('CSV antes do ZIP: tabela guardada associa quando o shapefile chega', async () => {
  const csv = await parseCarCsv(new Blob([CSV_TEXT]), 'base_federal.csv');
  const { data } = await parseShapefileZip(await fixtureZip(), 'base_teste.zip');
  assert.equal(mergeCsvIntoLayer(data, csv.attrs), 2);
  assert.equal(attrRowAt(data.attrs, 2).tipo, 'AST');
});

test('CSV sem cod_imovel é recusado como tabela CAR (fallback p/ titulares)', async () => {
  await assert.rejects(
    parseCarCsv(new Blob(['CAR;PROPRIETARIO\nAC-1;Fulano']), 'titulares.csv'),
    (err: any) => err instanceof CsvWithoutCodError,
  );
});

test('cancelamento da importação não produz camada parcial', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    parseShapefileZip(await fixtureZip(), 'base_teste.zip', { signal: controller.signal }),
    (err: any) => err instanceof ImportCancelledError,
  );
});

test('desenho afastado: teto de feições e descarte sub-pixel', () => {
  const builder = new CompactLayerBuilder();
  // 9.000 quadradinhos espalhados pelo Acre.
  for (let i = 0; i < 9000; i++) {
    const lng = -73.8 + (i % 100) * 0.07;
    const lat = -11.1 + Math.floor(i / 100) * 0.04;
    builder.addFeature([square(lng, lat, 0.001)], { codImovel: `AC-${i}` });
  }
  const runtime = new CompactLayerRuntime(builder.finalize());
  const drawnZoomOut = runtime.queryForDraw(-74, -11.5, -66, -6.5, 7);
  assert.ok(drawnZoomOut.length <= MAX_DRAW_FEATURES);
  const drawnZoomIn = runtime.queryForDraw(-73.85, -11.15, -73.7, -11.0, 14);
  assert.ok(drawnZoomIn.length > 0 && drawnZoomIn.length < 100);
});

test('epsgFromPrj: SIRGAS geográfico, UTM 19S e projetado desconhecido', () => {
  assert.equal(epsgFromPrj(PRJ_SIRGAS), 4674);
  const utm19s = 'PROJCS["SIRGAS_2000_UTM_Zone_19S",GEOGCS["GCS_SIRGAS_2000",DATUM["D_SIRGAS_2000",SPHEROID["GRS_1980",6378137.0,298.257222101]]],PROJECTION["Transverse_Mercator"],PARAMETER["Central_Meridian",-69.0],PARAMETER["False_Northing",10000000.0],UNIT["Meter",1.0]]';
  assert.equal(epsgFromPrj(utm19s), 31989);
  const unknown = 'PROJCS["Custom",GEOGCS["GCS_WGS_1984"],PROJECTION["Lambert_Conformal_Conic"],UNIT["Meter",1.0]]';
  assert.equal(epsgFromPrj(unknown), -1);
  assert.equal(epsgFromPrj(''), null);
});

test('DBF ISO-8859-1 (.cpg) decodifica acentos', async () => {
  const shp = buildShp([[square(-67.85, -9.99, 0.02)]]);
  const dbf = buildDbf(DBF_FIELDS, [{
    cod_imovel: 'AC-1200401-EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE',
    nom_imovel: 'Sítio Açaí', num_area_i: '10.0000',
    nom_munici: 'Mâncio Lima', ind_status: 'AT', condicao_i: '',
    nome_compl: 'Titular Acentuado', cpf_cnpj: '333.333.333-33',
    dat_criaca: '2019-05-06 00:00:00.000',
  }], 'iso-8859-1');
  const encoder = new TextEncoder();
  const blob = await buildZip([
    { name: 'BASE.prj', data: encoder.encode(PRJ_SIRGAS) },
    { name: 'BASE.cpg', data: encoder.encode('ISO-8859-1') },
    { name: 'BASE.shp', data: shp },
    { name: 'BASE.dbf', data: dbf },
  ]);
  const { data } = await parseShapefileZip(blob, 'base.zip');
  const row = attrRowAt(data.attrs, 0);
  assert.equal(row.municipio, 'Mâncio Lima');
  assert.equal(row.nomeImovel, 'Sítio Açaí');
});
