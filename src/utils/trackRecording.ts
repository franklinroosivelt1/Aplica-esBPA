// Estados da gravação de trilha (puro/testável): gravando, pausado,
// parado. Pausar não grava pontos nem conta tempo; parar abre o salvar;
// cancelar descarta. O tempo decorrido desconta os períodos pausados.

export type TrackRecordingState = 'idle' | 'recording' | 'paused';

export type TrackRecordingAction = 'start' | 'pause' | 'resume' | 'stop' | 'cancel';

export function nextTrackState(
  state: TrackRecordingState,
  action: TrackRecordingAction,
): TrackRecordingState {
  switch (action) {
    case 'start': return state === 'idle' ? 'recording' : state;
    case 'pause': return state === 'recording' ? 'paused' : state;
    case 'resume': return state === 'paused' ? 'recording' : state;
    case 'stop':
    case 'cancel': return 'idle';
    default: return state;
  }
}

/** Só grava ponto do GPS quando está gravando (não pausado/parado). */
export const shouldRecordPoint = (state: TrackRecordingState): boolean =>
  state === 'recording';

/**
 * Tempo de gravação em segundos: do início até agora (ou até parar),
 * descontando o total pausado e a pausa em curso.
 */
export function trackElapsedSeconds(opts: {
  startTime: number | null;
  now: number;
  pausedTotalMs?: number;
  pausedAt?: number | null;
}): number {
  if (!opts.startTime) return 0;
  const pausedMs = (opts.pausedTotalMs ?? 0)
    + (opts.pausedAt ? Math.max(0, opts.now - opts.pausedAt) : 0);
  return Math.max(0, Math.floor((opts.now - opts.startTime - pausedMs) / 1000));
}
