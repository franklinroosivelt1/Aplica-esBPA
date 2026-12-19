import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isIOSDevice, isStandaloneDisplay, chooseFileDelivery, dataUrlToBlob,
  fileAcceptFor, VECTOR_FILE_ACCEPT, shouldHoldWakeLock, WakeLockController,
  trackRecordingWarning, isQuotaExceededError, storageErrorMessage,
  requestPersistentStorage, cameraConstraintAttempts, cameraErrorMessage,
  fileDeliveryMessage, geolocationErrorMessage, shareOrDownloadFile,
  copyTextToClipboard,
} from '../src/utils/iosCompat';

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';

test('detecção iOS: iPhone, iPad disfarçado de Mac, Android e Mac de verdade', () => {
  assert.equal(isIOSDevice({ userAgent: IPHONE_UA, maxTouchPoints: 5 }), true);
  assert.equal(isIOSDevice({ userAgent: IPAD_DESKTOP_UA, maxTouchPoints: 5 }), true);
  assert.equal(isIOSDevice({ userAgent: ANDROID_UA, maxTouchPoints: 5 }), false);
  assert.equal(isIOSDevice({ userAgent: MAC_UA, maxTouchPoints: 0 }), false);
  assert.equal(isIOSDevice({ userAgent: '', platform: 'iPad', maxTouchPoints: 5 }), true);
});

test('standalone: display-mode ou navigator.standalone do iOS', () => {
  assert.equal(isStandaloneDisplay(true, false), true);
  assert.equal(isStandaloneDisplay(false, true), true);
  assert.equal(isStandaloneDisplay(false, false), false);
});

test('entrega de arquivo: iOS compartilha, APK baixa (ponte nativa), Android baixa', () => {
  // iOS: share com arquivo é o caminho principal, mesmo no botão Baixar
  assert.equal(chooseFileDelivery({ ios: true, native: false, canShareFiles: true, preferShare: false }), 'share');
  assert.equal(chooseFileDelivery({ ios: true, native: false, canShareFiles: true, preferShare: true }), 'share');
  // iOS sem Web Share de arquivos: abre em nova guia (download blob não é confiável)
  assert.equal(chooseFileDelivery({ ios: true, native: false, canShareFiles: false, preferShare: false }), 'open');
  // APK Android: download interceptado pela ponte nativa, nunca muda
  assert.equal(chooseFileDelivery({ ios: false, native: true, canShareFiles: true, preferShare: true }), 'download');
  // Android/desktop web: baixar continua download; compartilhar usa share se houver
  assert.equal(chooseFileDelivery({ ios: false, native: false, canShareFiles: true, preferShare: false }), 'download');
  assert.equal(chooseFileDelivery({ ios: false, native: false, canShareFiles: true, preferShare: true }), 'share');
  assert.equal(chooseFileDelivery({ ios: false, native: false, canShareFiles: false, preferShare: true }), 'download');
});

test('mensagens de entrega são honestas por desfecho', () => {
  assert.match(fileDeliveryMessage('shared', 'a.kml'), /Salvar em Arquivos/);
  assert.match(fileDeliveryMessage('opened', 'a.kml'), /nova guia/);
  assert.match(fileDeliveryMessage('cancelled', 'a.kml'), /cancelado/);
  assert.match(fileDeliveryMessage('downloaded', 'a.kml'), /baixado/);
});

test('dataUrlToBlob síncrono preserva tipo e bytes', async () => {
  const blob = dataUrlToBlob('data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff]).toString('base64'));
  assert.equal(blob.type, 'image/jpeg');
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [0xff, 0xd8, 0xff]);
  const text = dataUrlToBlob('data:text/plain;charset=utf-8,ol%C3%A1');
  assert.equal(await text.text(), 'olá');
  assert.throws(() => dataUrlToBlob('https://example.com/x.jpg'));
});

test('accept: amplo no iOS (sem acinzentar), específico no Android', () => {
  assert.equal(fileAcceptFor(true, VECTOR_FILE_ACCEPT), undefined);
  assert.equal(fileAcceptFor(false, VECTOR_FILE_ACCEPT), VECTOR_FILE_ACCEPT);
  assert.match(VECTOR_FILE_ACCEPT, /\.gpkg/);
  assert.match(VECTOR_FILE_ACCEPT, /\.kml/);
});

test('wake lock: só gravando, sem pausa, visível e fora do APK', () => {
  assert.equal(shouldHoldWakeLock({ recording: true, paused: false, visible: true, native: false }), true);
  assert.equal(shouldHoldWakeLock({ recording: true, paused: true, visible: true, native: false }), false);
  assert.equal(shouldHoldWakeLock({ recording: false, paused: false, visible: true, native: false }), false);
  assert.equal(shouldHoldWakeLock({ recording: true, paused: false, visible: false, native: false }), false);
  assert.equal(shouldHoldWakeLock({ recording: true, paused: false, visible: true, native: true }), false);
});

test('WakeLockController: adquire uma vez, libera, reacende após liberação do sistema', async () => {
  let requests = 0;
  let releaseListener: (() => void) | null = null;
  const makeSentinel = () => ({
    released: false,
    release: async function (this: { released: boolean }) { this.released = true; },
    addEventListener: (_t: 'release', fn: () => void) => { releaseListener = fn; },
  });
  const controller = new WakeLockController({
    request: async () => { requests++; return makeSentinel(); },
  });

  assert.equal(await controller.sync({ recording: true, paused: false, visible: true, native: false }), true);
  assert.equal(controller.held, true);
  // segundo sync gravando não pede de novo
  await controller.sync({ recording: true, paused: false, visible: true, native: false });
  assert.equal(requests, 1);
  // pausar libera
  await controller.sync({ recording: true, paused: true, visible: true, native: false });
  assert.equal(controller.held, false);
  // continuar reacende
  await controller.sync({ recording: true, paused: false, visible: true, native: false });
  assert.equal(requests, 2);
  assert.equal(controller.held, true);
  // sistema liberou (tela bloqueou): controlador esquece e reacende ao voltar
  releaseListener!();
  assert.equal(controller.held, false);
  await controller.sync({ recording: true, paused: false, visible: true, native: false });
  assert.equal(requests, 3);
  // parar/cancelar libera
  await controller.sync({ recording: false, paused: false, visible: true, native: false });
  assert.equal(controller.held, false);
});

test('WakeLockController: sem suporte não quebra a gravação', async () => {
  const controller = new WakeLockController({
    request: async () => { throw new Error('indisponível'); },
  });
  assert.equal(await controller.acquire(), false);
  assert.equal(controller.held, false);
  await controller.release();
});

test('aviso de trilha: honesto no iPhone, ausente no APK', () => {
  assert.equal(trackRecordingWarning({ native: true, ios: false }), null);
  assert.match(trackRecordingWarning({ native: false, ios: true })!, /tela acesa/);
  assert.match(trackRecordingWarning({ native: false, ios: true })!, /pausa a gravação/);
  assert.match(trackRecordingWarning({ native: false, ios: false })!, /página estiver aberta/);
});

test('quota: reconhece QuotaExceeded e avisa sem apagar nada', () => {
  assert.equal(isQuotaExceededError({ name: 'QuotaExceededError' }), true);
  assert.equal(isQuotaExceededError({ code: 22 }), true);
  assert.equal(isQuotaExceededError(new Error('outro')), false);
  assert.match(storageErrorMessage({ name: 'QuotaExceededError' }), /Armazenamento cheio/);
  assert.match(storageErrorMessage({ name: 'QuotaExceededError' }), /Nada foi apagado/);
});

test('armazenamento persistente: pede uma vez, respeita já persistente, nunca lança', async () => {
  let persistCalls = 0;
  assert.equal(await requestPersistentStorage({
    persisted: async () => false,
    persist: async () => { persistCalls++; return true; },
  }), true);
  assert.equal(persistCalls, 1);
  assert.equal(await requestPersistentStorage({
    persisted: async () => true,
    persist: async () => { persistCalls++; return true; },
  }), true);
  assert.equal(persistCalls, 1);
  assert.equal(await requestPersistentStorage({}), false);
  assert.equal(await requestPersistentStorage({
    persist: async () => { throw new Error('negado'); },
  }), false);
});

test('câmera: constraints só com ideal (nada de exact) e fallback simples', () => {
  const attempts = cameraConstraintAttempts(1920, 1080);
  assert.equal(attempts.length, 3);
  const serialized = JSON.stringify(attempts);
  assert.doesNotMatch(serialized, /exact/);
  assert.match(serialized, /"facingMode":\{"ideal":"environment"\}/);
  assert.deepEqual(attempts[2], { video: true, audio: false });
});

test('câmera: mensagens de permissão, HTTPS e iOS', () => {
  assert.match(
    cameraErrorMessage({ name: 'NotAllowedError' }, { secureContext: false, ios: true }),
    /HTTPS/,
  );
  assert.match(
    cameraErrorMessage({ name: 'NotAllowedError' }, { secureContext: true, ios: true }),
    /Ajustes > Safari > Câmera/,
  );
  assert.match(
    cameraErrorMessage({ name: 'NotAllowedError' }, { secureContext: true, ios: false }),
    /permissão da câmera foi negada/,
  );
  assert.match(
    cameraErrorMessage({ name: 'NotReadableError' }, { secureContext: true, ios: true }),
    /outro aplicativo/,
  );
});

test('GPS: negado no iPhone aponta Ajustes; sem HTTPS aponta o endereço seguro', () => {
  assert.match(geolocationErrorMessage({ code: 1 }, { secureContext: true, ios: true }), /Serviços de Localização/);
  assert.match(geolocationErrorMessage({ code: 1 }, { secureContext: false, ios: true }), /HTTPS/);
  assert.match(geolocationErrorMessage({ code: 2 }, { secureContext: true, ios: false }), /indisponível/);
});

test('entrega: tipo sem charset compartilha no Safari; .kml cai para octet-stream', async () => {
  const shared: Array<{ name: string; type: string }> = [];
  const originalNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: IPHONE_UA,
      platform: 'iPhone',
      maxTouchPoints: 5,
      canShare: ({ files }: { files: File[] }) =>
        files[0].type === 'text/csv' || files[0].type === 'application/octet-stream',
      share: async ({ files }: { files: File[] }) => {
        shared.push({ name: files[0].name, type: files[0].type });
      },
    },
  });
  try {
    const csvOutcome = await shareOrDownloadFile(
      new Blob(['a;b'], { type: 'text/csv;charset=utf-8' }),
      'cubagem.csv',
      { ios: true, native: false },
    );
    assert.equal(csvOutcome, 'shared');
    assert.deepEqual(shared[0], { name: 'cubagem.csv', type: 'text/csv' });

    const kmlOutcome = await shareOrDownloadFile(
      new Blob(['<kml/>'], { type: 'application/vnd.google-earth.kml+xml' }),
      'pontos.kml',
      { ios: true, native: false },
    );
    assert.equal(kmlOutcome, 'shared');
    assert.deepEqual(shared[1], { name: 'pontos.kml', type: 'application/octet-stream' });
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: originalNavigator,
    });
  }
});

test('copiar texto: sem Clipboard API nem documento, retorna false (não finge sucesso)', async () => {
  assert.equal(await copyTextToClipboard('coordenada'), false);
});
