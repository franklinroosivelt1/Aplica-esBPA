// Saúde do stream da câmera da Foto Georreferenciada (CamStamp).
//
// Ao sair do aplicativo e retornar, o Android/WebView pode deixar o
// getUserMedia "congelado": a última imagem fica na tela, mas nenhum quadro
// novo chega (track encerrada/muted, vídeo pausado ou currentTime parado).
// Estas funções puras decidem, a partir de uma amostra do <video>/stream,
// se a câmera está saudável, se basta tentar play() de novo ou se o stream
// precisa ser liberado e reacendido. Quem executa é o CamStamp.tsx.

export interface CameraHealthSnapshot {
  /** Existe um MediaStream ligado ao <video>. */
  hasStream: boolean;
  /** readyState das tracks de vídeo ('live' | 'ended'); vazio = sem track. */
  trackStates: string[];
  /** muted de cada track de vídeo (fonte temporariamente indisponível). */
  trackMuted: boolean[];
  /** HTMLVideoElement.readyState (0 = nada, 2 = quadro atual, 4 = pode tocar). */
  readyState: number;
  /** HTMLVideoElement.paused. */
  paused: boolean;
  /** HTMLVideoElement.currentTime na amostra atual. */
  currentTime: number;
  /** currentTime da amostra anterior, ou null se esta é a primeira. */
  previousCurrentTime: number | null;
  /** Milissegundos entre a amostra anterior e esta. */
  sampleElapsedMs: number;
  /** Já tentamos play() nesta verificação e o vídeo continua pausado. */
  playAttempted: boolean;
}

export type CameraHealth =
  /** Quadros avançando: não mexer (preserva zoom/ajustes, sem piscar). */
  | 'healthy'
  /** Pausado, mas ainda não tentamos play(): tentar antes de reacender. */
  | 'needs-play'
  /** Stream morto ou congelado: liberar tracks e reacender getUserMedia. */
  | 'dead'
  /** Amostra insuficiente para concluir: aguardar e amostrar de novo. */
  | 'unknown';

/** Tempo mínimo entre amostras para concluir que o currentTime parou. */
export const CAMERA_STALL_SAMPLE_MS = 500;
/** Avanço mínimo do currentTime (s) para considerar que há quadros novos. */
export const CAMERA_MIN_TIME_ADVANCE_S = 0.01;

export function assessCameraHealth(snapshot: CameraHealthSnapshot): CameraHealth {
  // Sem stream, sem track de vídeo ou com track encerrada: morto na hora,
  // sem precisar esperar a segunda amostra.
  if (!snapshot.hasStream || snapshot.trackStates.length === 0) return 'dead';
  if (snapshot.trackStates.some(state => state === 'ended')) return 'dead';

  if (snapshot.paused) {
    // Pausado ao voltar do segundo plano costuma resolver com play();
    // se já tentamos e continua pausado, o stream está congelado.
    return snapshot.playAttempted ? 'dead' : 'needs-play';
  }

  const sampledLongEnough = snapshot.sampleElapsedMs >= CAMERA_STALL_SAMPLE_MS;
  if (snapshot.previousCurrentTime === null || !sampledLongEnough) {
    // Primeira amostra (ou janela curta demais): só dá para concluir se já
    // houver quadro tocável; o restante exige a segunda amostra.
    return 'unknown';
  }

  // Track muted por toda a janela da amostra = fonte parada (típico ao
  // voltar de outro aplicativo no Android). Muted momentâneo não chega
  // aqui porque a janela mínima já passou.
  if (snapshot.trackMuted.some(Boolean)) return 'dead';

  // Sem quadro atual depois da janela de amostragem: congelado.
  if (snapshot.readyState < 2) return 'dead';

  const advanced = snapshot.currentTime - snapshot.previousCurrentTime;
  if (advanced <= CAMERA_MIN_TIME_ADVANCE_S) return 'dead';

  return 'healthy';
}

/**
 * Motivos do aviso de GPS exibidos na tela, SEM valores de precisão (±m)
 * nem idade da leitura — esses números ficam só na avaliação interna
 * (assessGpsFix) e no carimbo gravado na foto. A confirmação antes de
 * capturar continua existindo; só a exibição dos números some.
 */
export function gpsWarningDisplayReasons(input: {
  level: 'ok' | 'warn' | 'missing';
  /** A última posição passou do limite interno de idade. */
  isStale: boolean;
  /** A precisão passou do limite interno ou não pôde ser confirmada. */
  isImprecise: boolean;
}): string[] {
  if (input.level === 'ok') return [];
  if (input.level === 'missing') {
    return ['Sem posição GPS ainda (buscando satélites).'];
  }
  const reasons: string[] = [];
  if (input.isStale) reasons.push('A última posição GPS está desatualizada.');
  if (input.isImprecise) reasons.push('O sinal de GPS está fraco no momento.');
  // warn sem causa identificada (não deve acontecer): motivo genérico.
  if (reasons.length === 0) reasons.push('O sinal de GPS não está bom para registro.');
  return reasons;
}
