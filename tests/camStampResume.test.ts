import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  assessCameraHealth,
  gpsWarningDisplayReasons,
  type CameraHealthSnapshot,
} from '../src/utils/camStampResume';

const camStampSource = readFileSync(new URL('../src/views/CamStamp.tsx', import.meta.url), 'utf8');

function snapshot(overrides: Partial<CameraHealthSnapshot> = {}): CameraHealthSnapshot {
  return {
    hasStream: true,
    trackStates: ['live'],
    trackMuted: [false],
    readyState: 4,
    paused: false,
    currentTime: 12.7,
    previousCurrentTime: 12.0,
    sampleElapsedMs: 700,
    playAttempted: false,
    ...overrides,
  };
}

test('câmera saudável: currentTime avançando não reacende', () => {
  assert.equal(assessCameraHealth(snapshot()), 'healthy');
});

test('stream morto: sem stream, sem track ou track ended reacende na hora', () => {
  assert.equal(assessCameraHealth(snapshot({ hasStream: false })), 'dead');
  assert.equal(assessCameraHealth(snapshot({ trackStates: [], trackMuted: [] })), 'dead');
  assert.equal(
    assessCameraHealth(snapshot({ trackStates: ['ended'], previousCurrentTime: null, sampleElapsedMs: 0 })),
    'dead',
  );
});

test('congelado: currentTime parado na janela da amostra reacende', () => {
  assert.equal(assessCameraHealth(snapshot({ currentTime: 12.0 })), 'dead');
  assert.equal(assessCameraHealth(snapshot({ currentTime: 12.005 })), 'dead');
});

test('congelado: track muted ou readyState baixo após a amostra reacende', () => {
  assert.equal(assessCameraHealth(snapshot({ trackMuted: [true] })), 'dead');
  assert.equal(assessCameraHealth(snapshot({ readyState: 1 })), 'dead');
  assert.equal(assessCameraHealth(snapshot({ readyState: 0 })), 'dead');
});

test('pausado: primeiro tenta play(), se continuar pausado reacende', () => {
  assert.equal(assessCameraHealth(snapshot({ paused: true })), 'needs-play');
  assert.equal(
    assessCameraHealth(snapshot({ paused: true, playAttempted: true })),
    'dead',
  );
});

test('primeira amostra ou janela curta: não conclui congelamento', () => {
  assert.equal(
    assessCameraHealth(snapshot({ previousCurrentTime: null, sampleElapsedMs: 0 })),
    'unknown',
  );
  assert.equal(
    assessCameraHealth(snapshot({ currentTime: 12.0, sampleElapsedMs: 200 })),
    'unknown',
  );
});

test('motivos de GPS exibidos não trazem precisão nem idade', () => {
  const cases = [
    gpsWarningDisplayReasons({ level: 'missing', isStale: false, isImprecise: false }),
    gpsWarningDisplayReasons({ level: 'warn', isStale: true, isImprecise: false }),
    gpsWarningDisplayReasons({ level: 'warn', isStale: false, isImprecise: true }),
    gpsWarningDisplayReasons({ level: 'warn', isStale: true, isImprecise: true }),
    gpsWarningDisplayReasons({ level: 'warn', isStale: false, isImprecise: false }),
  ];
  for (const reasons of cases) {
    assert.ok(reasons.length > 0, 'confirmação de captura continua existindo');
    for (const reason of reasons) {
      assert.doesNotMatch(reason, /±|\d+\s*m\b|há\s*\d|precisão/i);
    }
  }
  assert.deepEqual(
    gpsWarningDisplayReasons({ level: 'ok', isStale: false, isImprecise: false }),
    [],
  );
});

test('overlay da câmera não exibe precisão/idade do GPS, só o selo mínimo', () => {
  const start = camStampSource.indexOf('const renderOverlay');
  const end = camStampSource.indexOf('return (\n    <div className="fixed inset-0', start);
  assert.ok(start >= 0 && end > start, 'renderOverlay não encontrado');
  const overlay = camStampSource.slice(start, end);
  assert.match(overlay, /GPS ativo/);
  assert.doesNotMatch(overlay, /±|accuracy|gpsAgeSeconds|precisão desconhecida/);
});

test('diálogo de confirmação usa motivos genéricos, sem números de GPS', () => {
  assert.match(camStampSource, /setPendingGpsWarning\(gpsWarningDisplayReasons\(/);
  assert.doesNotMatch(camStampSource, /setPendingGpsWarning\(gpsQuality\.reasons\)/);
});

test('proteção interna e carimbo na foto continuam com precisão/idade', () => {
  // Avaliação interna de qualidade segue existindo (captura e solicitação).
  assert.match(camStampSource, /assessGpsFix\(/);
  // Carimbo gravado na foto mantém o aviso com os valores.
  const start = camStampSource.indexOf('const handleCapture');
  const end = camStampSource.indexOf('const requestCapture');
  const body = camStampSource.slice(start, end);
  assert.match(body, /gpsWarningLine/);
  assert.match(body, /±\$\{Math\.round\(coords\.accuracy\)\} m/);
});

test('retorno ao aplicativo agenda recuperação e listeners são removidos', () => {
  assert.match(camStampSource, /document\.addEventListener\('visibilitychange', onVisible\)/);
  assert.match(camStampSource, /window\.addEventListener\('focus', onReturn\)/);
  assert.match(camStampSource, /window\.addEventListener\('pageshow', onReturn\)/);
  assert.match(camStampSource, /CapacitorApp\.addListener\('resume', onReturn\)/);
  assert.match(camStampSource, /CapacitorApp\.addListener\('appStateChange'/);
  assert.match(camStampSource, /document\.removeEventListener\('visibilitychange', onVisible\)/);
  assert.match(camStampSource, /window\.removeEventListener\('focus', onReturn\)/);
  assert.match(camStampSource, /window\.removeEventListener\('pageshow', onReturn\)/);
  assert.match(camStampSource, /removeCapacitorListeners\.forEach\(remove => remove\(\)\)/);
  assert.match(camStampSource, /handle\.remove\(\)/);
});

test('recuperação libera o stream antigo antes de reacender, sem foto simulada', () => {
  const start = camStampSource.indexOf('const startCamera');
  const end = camStampSource.indexOf('const runCameraRecoveryCheck');
  const body = camStampSource.slice(start, end);
  const stopIndex = body.indexOf('stopCurrentStream();');
  const gumIndex = body.indexOf('getCameraStream(1280, 720)');
  assert.ok(stopIndex >= 0 && gumIndex > stopIndex, 'stream antigo liberado antes de reacender a câmera');
  // Constraints ideais/fallback do Safari ficam em iosCompat (testados lá).
  assert.match(body, /cameraErrorMessage\(err\)/);
  // Falha ao reacender cai na tela de câmera indisponível com retry.
  assert.match(camStampSource, /Câmera indisponível/);
  assert.match(camStampSource, /Tentar novamente/);
  // Sem loop infinito de reacendimento se os quadros seguirem congelados.
  assert.match(camStampSource, /frozenRestartCountRef\.current >= 3/);
});
