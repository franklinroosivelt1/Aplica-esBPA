import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureSaveOutcome, photoFilename } from '../src/utils/photoSave';
import {
  DEFAULT_SETTINGS,
  FONT_SIZE_OPTIONS,
  normalizeCameraSettings,
  normalizeFontSize,
} from '../src/types/settings';

const camStampSource = readFileSync(new URL('../src/views/CamStamp.tsx', import.meta.url), 'utf8');
const nativeSource = readFileSync(new URL('../src/utils/native.ts', import.meta.url), 'utf8');

/** Extrai o corpo de handleCapture até o próximo bloco (requestCapture). */
function handleCaptureBody(): string {
  const start = camStampSource.indexOf('const handleCapture');
  const end = camStampSource.indexOf('const requestCapture');
  assert.ok(start >= 0 && end > start, 'handleCapture não encontrado');
  return camStampSource.slice(start, end);
}

test('captura não dispara compartilhar nem baixar (sem folha pós-foto)', () => {
  const body = handleCaptureBody();
  assert.doesNotMatch(body, /navigator\.share|shareBlobNative|handleSharePhoto/);
  assert.doesNotMatch(body, /link\.download|createElement\('a'\)|\.click\(\)/);
  // Captura salva: galeria interna + galeria pública do aparelho no APK.
  assert.match(body, /idbGalleryPutMany/);
  assert.match(body, /savePhotoToGallery/);
});

test('compartilhar continua existindo só como ação explícita da galeria', () => {
  assert.match(camStampSource, /handleSharePhoto\(item\.url/);
  assert.match(camStampSource, /handleSharePhoto\(selectedImage\)/);
  assert.match(camStampSource, /Baixar Foto/);
});

test('savePhotoToGallery usa o plugin MediaStore e não compartilha', () => {
  assert.match(nativeSource, /registerPlugin<PhotoGalleryPlugin>\('PhotoGallery'\)/);
  const start = nativeSource.indexOf('export async function savePhotoToGallery');
  const end = nativeSource.indexOf('async function shareDataNative');
  const body = nativeSource.slice(start, end);
  assert.doesNotMatch(body, /Share|shareBlobNative/);
  assert.match(body, /PhotoGallery\.savePhoto/);
});

test('tamanho da fonte exibido em português, valor interno preservado', () => {
  assert.deepEqual(FONT_SIZE_OPTIONS, [
    { value: 'Small', label: 'Pequena' },
    { value: 'Medium', label: 'Média' },
    { value: 'Large', label: 'Grande' },
  ]);
  assert.match(camStampSource, /AJUSTES DA CÂMERA/);
  assert.doesNotMatch(camStampSource, />\s*\{s\}\s*</);
});

test('ajustes salvos antigos (Small/Medium/Large) continuam válidos', () => {
  assert.equal(normalizeFontSize('Small'), 'Small');
  assert.equal(normalizeFontSize('Medium'), 'Medium');
  assert.equal(normalizeFontSize('Large'), 'Large');
  // E se um rótulo em português for salvo, também migra sem quebrar.
  assert.equal(normalizeFontSize('Pequena'), 'Small');
  assert.equal(normalizeFontSize('Média'), 'Medium');
  assert.equal(normalizeFontSize('Grande'), 'Large');
  assert.equal(normalizeFontSize('enorme'), DEFAULT_SETTINGS.fontSize);
  assert.equal(normalizeFontSize(undefined), DEFAULT_SETTINGS.fontSize);
});

test('normalizeCameraSettings preserva válidos e repõe inválidos', () => {
  assert.deepEqual(normalizeCameraSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeCameraSettings('lixo'), DEFAULT_SETTINGS);
  const saved = {
    coordFormat: 'UTM',
    fontSize: 'Large',
    customText: 'OPERAÇÃO X',
    position: 'TopRight',
    showDateTime: false,
  };
  assert.deepEqual(normalizeCameraSettings(saved), saved);
  const partial = normalizeCameraSettings({ fontSize: 'Small', position: 'Meio' });
  assert.equal(partial.fontSize, 'Small');
  assert.equal(partial.position, DEFAULT_SETTINGS.position);
  assert.equal(partial.customText, DEFAULT_SETTINGS.customText);
});

test('resultado da captura: confirmação discreta e aviso sem perda silenciosa', () => {
  assert.deepEqual(captureSaveOutcome({ internalSaved: true, publicStatus: 'saved' }), {
    toast: 'Foto salva na galeria',
    warning: null,
  });
  assert.deepEqual(captureSaveOutcome({ internalSaved: true, publicStatus: 'not-applicable' }), {
    toast: 'Foto salva na galeria do aplicativo',
    warning: null,
  });
  const publicFailed = captureSaveOutcome({ internalSaved: true, publicStatus: 'failed' });
  assert.match(publicFailed.warning ?? '', /Não foi possível salvar a foto na galeria do aparelho/);
  assert.match(publicFailed.warning ?? '', /continuar fotografando/);
  const internalFailed = captureSaveOutcome({ internalSaved: false, publicStatus: 'saved' });
  assert.match(internalFailed.warning ?? '', /NÃO ficou na galeria do aplicativo/);
  const bothFailed = captureSaveOutcome({ internalSaved: false, publicStatus: 'failed' });
  assert.match(bothFailed.warning ?? '', /NÃO ficou salva nem/);
});

test('nome do arquivo da foto é único por captura', () => {
  assert.equal(photoFilename(1_700_000_000_000), 'FOTO_GEORREFERENCIADA_1700000000000.jpeg');
  assert.notEqual(photoFilename(1), photoFilename(2));
});
