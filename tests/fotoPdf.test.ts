import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFotoPdfLayout,
  resolveFotoPdfOrientation,
  suggestFotoPdfOrientation,
  jpegExifOrientation,
  stripJpegApp1Segments,
  FOTO_PDF_MARGIN_MM,
} from '../src/utils/fotoPdf';

const close = (actual: number, expected: number, tol = 0.02) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${actual} ≈ ${expected} (±${tol})`);

const assertContainSemDistorcao = (
  placement: { xMm: number; yMm: number; widthMm: number; heightMm: number },
  photo: { width: number; height: number },
  page: { pageWidthMm: number; pageHeightMm: number },
) => {
  // Proporção original preservada (sem distorcer/esticar).
  close(placement.widthMm / placement.heightMm, photo.width / photo.height, 0.001);
  // Dentro da página, respeitando a margem pequena.
  assert.ok(placement.xMm >= FOTO_PDF_MARGIN_MM - 0.01, `x=${placement.xMm}`);
  assert.ok(placement.yMm >= FOTO_PDF_MARGIN_MM - 0.01, `y=${placement.yMm}`);
  assert.ok(placement.xMm + placement.widthMm <= page.pageWidthMm - FOTO_PDF_MARGIN_MM + 0.01);
  assert.ok(placement.yMm + placement.heightMm <= page.pageHeightMm - FOTO_PDF_MARGIN_MM + 0.01);
};

test('1 foto retrato em página retrato preenche a largura com margem pequena e centraliza', () => {
  const photo = { width: 3000, height: 4000 }; // 3:4
  const layout = computeFotoPdfLayout([photo], 'portrait');
  assert.equal(layout.orientation, 'portrait');
  assert.equal(layout.pageWidthMm, 210);
  assert.equal(layout.pageHeightMm, 297);
  const [p] = layout.placements;
  assertContainSemDistorcao(p, photo, layout);
  close(p.widthMm, 210 - FOTO_PDF_MARGIN_MM * 2); // encosta nas margens laterais
  close(p.xMm, FOTO_PDF_MARGIN_MM);
  close(p.yMm + p.heightMm / 2, 297 / 2); // centralizada na vertical
});

test('1 foto retrato em página paisagem preenche a altura com margem pequena e centraliza', () => {
  const photo = { width: 3000, height: 4000 };
  const layout = computeFotoPdfLayout([photo], 'landscape');
  assert.equal(layout.orientation, 'landscape');
  assert.equal(layout.pageWidthMm, 297);
  assert.equal(layout.pageHeightMm, 210);
  const [p] = layout.placements;
  assertContainSemDistorcao(p, photo, layout);
  close(p.heightMm, 210 - FOTO_PDF_MARGIN_MM * 2); // encosta nas margens de cima/baixo
  close(p.yMm, FOTO_PDF_MARGIN_MM);
  close(p.xMm + p.widthMm / 2, 297 / 2); // centralizada na horizontal
});

test('1 foto paisagem preenche a folha paisagem; forçada em retrato preenche a largura', () => {
  const photo = { width: 4000, height: 3000 }; // 4:3
  const landscape = computeFotoPdfLayout([photo]);
  assert.equal(landscape.orientation, 'landscape'); // sugestão automática
  assertContainSemDistorcao(landscape.placements[0], photo, landscape);
  close(landscape.placements[0].heightMm, 210 - FOTO_PDF_MARGIN_MM * 2);

  const portrait = computeFotoPdfLayout([photo], 'portrait');
  assertContainSemDistorcao(portrait.placements[0], photo, portrait);
  close(portrait.placements[0].widthMm, 210 - FOTO_PDF_MARGIN_MM * 2);
  close(portrait.placements[0].yMm + portrait.placements[0].heightMm / 2, 297 / 2);
});

test('2 fotos em retrato dividem a folha empilhadas, sem sobreposição', () => {
  const photos = [
    { width: 4000, height: 3000 },
    { width: 3000, height: 4000 },
  ];
  const layout = computeFotoPdfLayout(photos, 'portrait');
  assert.equal(layout.placements.length, 2);
  layout.placements.forEach((p, i) => assertContainSemDistorcao(p, photos[i], layout));
  const [top, bottom] = layout.placements;
  assert.ok(top.yMm + top.heightMm < bottom.yMm, 'fotos empilhadas sem sobrepor');
  assert.ok(top.yMm + top.heightMm <= 297 / 2 + 0.01, '1ª foto na metade de cima');
  assert.ok(bottom.yMm >= 297 / 2 - 0.01, '2ª foto na metade de baixo');
  close(top.heightMm, (297 - FOTO_PDF_MARGIN_MM * 2 - 4) / 2); // foto larga preenche a altura da metade
  close(bottom.heightMm, (297 - FOTO_PDF_MARGIN_MM * 2 - 4) / 2); // foto alta idem
});

test('2 fotos em paisagem dividem a folha lado a lado, sem sobreposição', () => {
  const photos = [
    { width: 3000, height: 4000 },
    { width: 3000, height: 4000 },
  ];
  const layout = computeFotoPdfLayout(photos, 'landscape');
  assert.equal(layout.pageWidthMm, 297);
  layout.placements.forEach((p, i) => assertContainSemDistorcao(p, photos[i], layout));
  const [left, right] = layout.placements;
  assert.ok(left.xMm + left.widthMm < right.xMm, 'fotos lado a lado sem sobrepor');
  // Cada foto preenche a largura da sua metade (limite do contain aqui).
  close(left.widthMm, (297 - FOTO_PDF_MARGIN_MM * 2 - 4) / 2);
  close(right.widthMm, (297 - FOTO_PDF_MARGIN_MM * 2 - 4) / 2);
  close(left.yMm + left.heightMm / 2, 210 / 2); // centralizada na vertical
});

test('orientação por folha: escolha explícita manda; sem escolha vale a sugestão', () => {
  // Folha nova / rascunho antigo sem o campo: sugestão pelo formato.
  assert.equal(suggestFotoPdfOrientation(1, { width: 4000, height: 3000 }), 'landscape');
  assert.equal(suggestFotoPdfOrientation(1, { width: 3000, height: 4000 }), 'portrait');
  assert.equal(suggestFotoPdfOrientation(2, { width: 4000, height: 3000 }), 'portrait');
  assert.equal(resolveFotoPdfOrientation(1, { width: 4000, height: 3000 }, undefined), 'landscape');
  assert.equal(resolveFotoPdfOrientation(1, { width: 4000, height: 3000 }, 'lixo'), 'landscape');
  // Escolha do usuário prevalece sobre a sugestão, folha a folha.
  assert.equal(resolveFotoPdfOrientation(1, { width: 4000, height: 3000 }, 'portrait'), 'portrait');
  assert.equal(resolveFotoPdfOrientation(2, { width: 3000, height: 4000 }, 'landscape'), 'landscape');
  // Páginas mistas no mesmo documento: cada folha resolve a sua.
  const folhas = [
    computeFotoPdfLayout([{ width: 4000, height: 3000 }], 'portrait'),
    computeFotoPdfLayout([{ width: 3000, height: 4000 }], 'landscape'),
    computeFotoPdfLayout([{ width: 4000, height: 3000 }]),
  ];
  assert.deepEqual(
    folhas.map(f => f.orientation),
    ['portrait', 'landscape', 'landscape'],
  );
});

test('dimensões inválidas não geram NaN e mais de 2 fotos é erro', () => {
  const layout = computeFotoPdfLayout([{ width: 0, height: Number.NaN }], 'portrait');
  const [p] = layout.placements;
  assert.ok(Number.isFinite(p.xMm) && Number.isFinite(p.widthMm) && p.widthMm > 0);
  assert.throws(() => computeFotoPdfLayout([{ width: 1, height: 1 }, { width: 1, height: 1 }, { width: 1, height: 1 }]));
});

// --- JPEG EXIF sintético ---
const buildJpegComExif = (orientation: number | null): Uint8Array => {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...Array.from('JFIF\0').map(c => c.charCodeAt(0)), 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sosEImagem = [0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 0x11, 0x22, 0xff, 0xd9];
  if (orientation === null) return new Uint8Array([0xff, 0xd8, ...app0, ...sosEImagem]);
  // APP1 "Exif\0\0" + TIFF little-endian com uma entrada: Orientation (0x0112), SHORT, 1, valor.
  const tiff = [
    0x49, 0x49, 42, 0, 8, 0, 0, 0, // "II", 42, IFD0 em 8
    1, 0, // 1 entrada
    0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0,
    0, 0, 0, 0, // próximo IFD: nenhum
  ];
  const app1Data = [...Array.from('Exif\0\0').map(c => c.charCodeAt(0)), ...tiff];
  const app1Length = app1Data.length + 2;
  const app1 = [0xff, 0xe1, (app1Length >> 8) & 0xff, app1Length & 0xff, ...app1Data];
  return new Uint8Array([0xff, 0xd8, ...app0, ...app1, ...sosEImagem]);
};

test('EXIF: lê a orientação e detecta ausência de EXIF', () => {
  assert.equal(jpegExifOrientation(buildJpegComExif(6)), 6);
  assert.equal(jpegExifOrientation(buildJpegComExif(1)), 1);
  assert.equal(jpegExifOrientation(buildJpegComExif(null)), null);
  assert.equal(jpegExifOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), null); // PNG
  assert.equal(jpegExifOrientation(new Uint8Array([0xff, 0xd8, 0xff])), null); // truncado
});

test('EXIF: remover APP1 mantém os dados da imagem intactos', () => {
  const original = buildJpegComExif(1);
  const semExif = stripJpegApp1Segments(original);
  assert.equal(jpegExifOrientation(semExif), null);
  assert.deepEqual(semExif, buildJpegComExif(null)); // só o APP1 saiu
  // Sem APP1, retorna os mesmos bytes; arquivo inválido também.
  const semApp1 = buildJpegComExif(null);
  assert.equal(stripJpegApp1Segments(semApp1), semApp1);
  const invalido = new Uint8Array([1, 2, 3]);
  assert.equal(stripJpegApp1Segments(invalido), invalido);
});
