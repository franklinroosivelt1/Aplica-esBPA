import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  nextTrackState, shouldRecordPoint, trackElapsedSeconds,
} from '../src/utils/trackRecording';

test('estados: iniciar, pausar, continuar, parar, cancelar', () => {
  assert.equal(nextTrackState('idle', 'start'), 'recording');
  assert.equal(nextTrackState('recording', 'pause'), 'paused');
  assert.equal(nextTrackState('paused', 'resume'), 'recording');
  assert.equal(nextTrackState('recording', 'stop'), 'idle');
  assert.equal(nextTrackState('paused', 'stop'), 'idle');
  assert.equal(nextTrackState('recording', 'cancel'), 'idle');
  // transições inválidas não mudam o estado
  assert.equal(nextTrackState('idle', 'pause'), 'idle');
  assert.equal(nextTrackState('recording', 'resume'), 'recording');
  assert.equal(nextTrackState('paused', 'start'), 'paused');
});

test('pausado não grava pontos', () => {
  assert.equal(shouldRecordPoint('recording'), true);
  assert.equal(shouldRecordPoint('paused'), false);
  assert.equal(shouldRecordPoint('idle'), false);
});

test('tempo decorrido desconta pausas', () => {
  const start = 1_000_000;
  assert.equal(trackElapsedSeconds({ startTime: start, now: start + 60_000 }), 60);
  // pausou 20s no meio
  assert.equal(trackElapsedSeconds({
    startTime: start, now: start + 60_000, pausedTotalMs: 20_000,
  }), 40);
  // pausa em curso congela o relógio
  assert.equal(trackElapsedSeconds({
    startTime: start, now: start + 90_000, pausedAt: start + 30_000,
  }), 30);
  assert.equal(trackElapsedSeconds({ startTime: null, now: start }), 0);
});
