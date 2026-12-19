// Compatibilidade iPhone/Safari (PWA via Safari > Adicionar à Tela de
// Início, sempre em HTTPS) sem mudar o comportamento no Android/APK.
//
// Limitações honestas do iOS que este módulo contorna ou expõe:
// - Baixar arquivo por <a download href="blob:"> não é confiável no
//   Safari: o caminho principal é a folha de compartilhar com o arquivo
//   (navigator.share com files), onde o usuário escolhe "Salvar em
//   Arquivos" / "Salvar Imagem". Sem Web Share, abre em nova guia.
// - Gravação de trilha NÃO continua com a tela bloqueada nem em segundo
//   plano no Safari/PWA: só com a página aberta e visível. O Wake Lock
//   (quando disponível) mantém a tela acesa durante a gravação.
// - O Safari pode limpar o armazenamento de sites pouco usados; pedir
//   armazenamento persistente reduz esse risco, sem garantia absoluta.
// - Câmera, GPS e bússola exigem HTTPS (contexto seguro) e permissão;
//   a bússola (DeviceOrientationEvent.requestPermission) só pode ser
//   pedida a partir de um toque do usuário.

export interface DeviceHints {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}

/** iPhone/iPad/iPod, incluindo iPadOS que se anuncia como Macintosh. */
export function isIOSDevice(hints: DeviceHints = {}): boolean {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const ua = hints.userAgent ?? nav?.userAgent ?? '';
  const platform = hints.platform ?? nav?.platform ?? '';
  const touch = hints.maxTouchPoints ?? nav?.maxTouchPoints ?? 0;
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // iPadOS 13+ no Safari pede "site para computador": UA de Mac, mas com toque.
  if (/Macintosh/i.test(ua) && touch > 1) return true;
  if (/^(iPhone|iPad|iPod)/i.test(platform)) return true;
  return false;
}

export const isIOS = (): boolean => isIOSDevice();

/** Rodando como aplicativo da Tela de Início (standalone), não na aba do Safari. */
export function isStandaloneDisplay(
  matchStandalone?: boolean,
  navigatorStandalone?: boolean,
): boolean {
  if (typeof matchStandalone === 'boolean' || typeof navigatorStandalone === 'boolean') {
    return Boolean(matchStandalone || navigatorStandalone);
  }
  if (typeof window === 'undefined') return false;
  const mm = typeof window.matchMedia === 'function'
    && window.matchMedia('(display-mode: standalone)').matches;
  const nav = (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  return mm || nav;
}

// ---------------------------------------------------------------------------
// Compartilhar / baixar arquivo
// ---------------------------------------------------------------------------

export type FileDelivery = 'share' | 'download' | 'open';
export type FileDeliveryOutcome = 'shared' | 'downloaded' | 'opened' | 'cancelled';

export interface FileDeliveryInput {
  ios: boolean;
  /** Dentro do APK Android: o download é interceptado pela ponte nativa. */
  native: boolean;
  canShareFiles: boolean;
  /** true quando o botão é "Compartilhar"; false quando é "Baixar/Salvar". */
  preferShare: boolean;
}

/**
 * Escolha pura do caminho de entrega do arquivo:
 * - APK: download (a ponte nativa converte em folha de compartilhar/salvar).
 * - iOS: compartilhar com arquivo sempre que possível (é assim que se
 *   salva em Arquivos/Fotos); sem Web Share de arquivos, abrir em nova guia.
 * - Demais navegadores: compartilhar só se o botão for de compartilhar e
 *   houver suporte; baixar continua sendo download de verdade.
 */
export function chooseFileDelivery(input: FileDeliveryInput): FileDelivery {
  if (input.native) return 'download';
  if (input.ios) return input.canShareFiles ? 'share' : 'open';
  if (input.preferShare && input.canShareFiles) return 'share';
  return 'download';
}

export function canShareFile(file: File): boolean {
  try {
    return typeof navigator !== 'undefined'
      && typeof navigator.share === 'function'
      && typeof navigator.canShare === 'function'
      && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/** data: URL -> Blob de forma síncrona (preserva o gesto do usuário no Safari). */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || comma < 0) {
    throw new Error('data URL inválida');
  }
  const meta = dataUrl.slice(5, comma);
  const mime = meta.split(';')[0] || 'application/octet-stream';
  const isBase64 = /;base64$/i.test(meta) || meta.includes(';base64;');
  const payload = dataUrl.slice(comma + 1);
  if (!isBase64) {
    return new Blob([decodeURIComponent(payload)], { type: mime });
  }
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function clickAnchorDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function clickAnchorOpen(url: string): void {
  const a = document.createElement('a');
  a.href = url;
  // Esquemas de outros aplicativos (whatsapp://, tg://, mailto:) sem
  // target: com _blank o Safari abre uma guia em branco antes do app.
  if (/^(https?|blob|data):/i.test(url)) a.target = '_blank';
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * Abre endereço externo (IBAMA, BNMP, SICAR, esquemas de outros apps)
 * pelo caminho certo de cada plataforma: no APK, window.open é
 * interceptado pela ponte nativa e vira o navegador do aparelho; na
 * web/PWA, um link target=_blank abre por cima (folha do Safari no
 * iPhone) sem tirar o usuário do aplicativo — window.open com noopener
 * retorna null mesmo quando abre e, no standalone, pode navegar a
 * própria tela do app para fora.
 */
export function openExternalUrl(url: string, options: { native?: boolean } = {}): void {
  if (options.native) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  clickAnchorOpen(url);
}

/**
 * Copia texto com retorno honesto: Clipboard API quando existe e, se
 * ela faltar ou recusar (Safari sem foco, WebView antiga), o caminho
 * clássico do campo temporário. Retorna false quando nada copiou —
 * quem chama só anuncia sucesso com true.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Segue para o caminho clássico abaixo.
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.readOnly = true;
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '0';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const copied = document.execCommand('copy');
    textarea.remove();
    return copied;
  } catch {
    return false;
  }
}

export interface ShareOrDownloadOptions {
  title?: string;
  text?: string;
  preferShare?: boolean;
  native?: boolean;
  ios?: boolean;
}

/**
 * Entrega um arquivo ao usuário pelo melhor caminho da plataforma.
 * Cancelar a folha de compartilhar NÃO cai para download (foi escolha do
 * usuário). Falha real do share cai para download/abertura.
 * No iOS sem Web Share, abre o arquivo em nova guia (rel=noopener) e
 * retorna 'opened' para a tela avisar: Compartilhar > Salvar em Arquivos.
 */
export async function shareOrDownloadFile(
  blob: Blob,
  filename: string,
  options: ShareOrDownloadOptions = {},
): Promise<FileDeliveryOutcome> {
  // Tipo sem parâmetros ("text/csv;charset=utf-8" -> "text/csv"): com o
  // parâmetro, o canShare do Safari recusa arquivos que ele compartilha
  // normalmente (CSV/JSON/TXT). Se mesmo assim o tipo for desconhecido
  // para a folha de compartilhar (ex.: .kml), tenta octet-stream
  // mantendo o nome/extensão — salvar em Arquivos continua igual.
  const mime = (blob.type || 'application/octet-stream').split(';')[0].trim()
    || 'application/octet-stream';
  let file = new File([blob], filename, { type: mime });
  if (!canShareFile(file) && mime !== 'application/octet-stream') {
    const generic = new File([blob], filename, { type: 'application/octet-stream' });
    if (canShareFile(generic)) file = generic;
  }
  const delivery = chooseFileDelivery({
    ios: options.ios ?? isIOS(),
    native: options.native ?? false,
    canShareFiles: canShareFile(file),
    preferShare: options.preferShare ?? false,
  });

  if (delivery === 'share') {
    try {
      await navigator.share({ files: [file], title: options.title || filename, text: options.text });
      return 'shared';
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return 'cancelled';
      // Falha real (ex.: gesto expirado): segue para o caminho de arquivo.
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    if (delivery === 'open' || (delivery === 'share' && (options.ios ?? isIOS()))) {
      // Âncora com target=_blank em vez de window.open: no PWA da Tela
      // de Início o window.open de blob pode substituir a tela do app
      // (ou ser bloqueado em silêncio); o toque num link abre a folha/
      // guia do Safari por cima, com volta para o aplicativo.
      clickAnchorOpen(url);
      // Não revogar já: a nova guia precisa carregar o blob.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return 'opened';
    }
    clickAnchorDownload(url, filename);
    // Revogar tarde: Safari/Android podem demorar a consumir o blob.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return 'downloaded';
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

/** Mensagem curta e honesta para cada desfecho da entrega do arquivo. */
export function fileDeliveryMessage(outcome: FileDeliveryOutcome, filename: string): string {
  switch (outcome) {
    case 'shared':
      return 'Opções de compartilhamento abertas. Para guardar no aparelho, escolha Salvar em Arquivos ou Salvar Imagem.';
    case 'opened':
      return `Arquivo ${filename} aberto em nova guia. Toque em Compartilhar e escolha Salvar em Arquivos para guardá-lo.`;
    case 'cancelled':
      return 'Compartilhamento cancelado. O arquivo continua salvo no aplicativo.';
    default:
      return `Arquivo ${filename} baixado.`;
  }
}

// ---------------------------------------------------------------------------
// Seletor de arquivos (accept)
// ---------------------------------------------------------------------------

/**
 * No iOS, extensões sem tipo conhecido (.kml, .gpx, .geojson, .gpkg...)
 * ficam acinzentadas no seletor se entrarem no accept. Lá o accept é
 * amplo (undefined = todos os arquivos) e a validação fica no código,
 * que já rejeita formato errado com mensagem. No Android/desktop o
 * filtro específico continua valendo.
 */
export function fileAcceptFor(ios: boolean, specificAccept: string): string | undefined {
  return ios ? undefined : specificAccept;
}

export const VECTOR_FILE_ACCEPT =
  '.kml,.gpx,.geojson,.json,.csv,.txt,.zip,.gpkg,application/vnd.google-earth.kml+xml,application/gpx+xml,application/geo+json,text/csv,application/zip';
export const GEOPDF_FILE_ACCEPT = '.pdf,application/pdf,.json,application/json';
export const PDF_FILE_ACCEPT = '.pdf,application/pdf';

// ---------------------------------------------------------------------------
// Wake Lock da gravação de trilha
// ---------------------------------------------------------------------------

export interface WakeLockStateInput {
  recording: boolean;
  paused: boolean;
  visible: boolean;
  /** APK Android: o serviço em primeiro plano grava com a tela bloqueada. */
  native: boolean;
}

/** A tela só fica acesa gravando de verdade, visível e fora do APK. */
export function shouldHoldWakeLock(input: WakeLockStateInput): boolean {
  return input.recording && !input.paused && input.visible && !input.native;
}

export interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
}

export interface WakeLockDeps {
  request?: () => Promise<WakeLockSentinelLike>;
}

/**
 * Controlador de Wake Lock testável: adquire uma vez, libera ao
 * pausar/parar/cancelar, esquece o sentinela quando o sistema o libera
 * (ex.: tela bloqueou) para poder reacender ao voltar à página.
 */
export class WakeLockController {
  private sentinel: WakeLockSentinelLike | null = null;
  private acquiring: Promise<boolean> | null = null;
  private readonly requestFn?: () => Promise<WakeLockSentinelLike>;

  constructor(deps: WakeLockDeps = {}) {
    this.requestFn = deps.request ?? (() => {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      };
      if (!nav.wakeLock?.request) return Promise.reject(new Error('Wake Lock indisponível'));
      return nav.wakeLock.request('screen');
    });
  }

  get held(): boolean {
    return Boolean(this.sentinel && !this.sentinel.released);
  }

  async acquire(): Promise<boolean> {
    if (this.held) return true;
    if (this.acquiring) return this.acquiring;
    this.acquiring = (async () => {
      try {
        const sentinel = await this.requestFn!();
        this.sentinel = sentinel;
        sentinel.addEventListener?.('release', () => {
          if (this.sentinel === sentinel) this.sentinel = null;
        });
        return true;
      } catch {
        this.sentinel = null;
        return false;
      } finally {
        this.acquiring = null;
      }
    })();
    return this.acquiring;
  }

  async release(): Promise<void> {
    const sentinel = this.sentinel;
    this.sentinel = null;
    if (!sentinel) return;
    try {
      await sentinel.release();
    } catch {
      // Já liberado pelo sistema: nada a fazer.
    }
  }

  /** Sincroniza com o estado da gravação/visibilidade. */
  async sync(input: WakeLockStateInput): Promise<boolean> {
    if (shouldHoldWakeLock(input)) return this.acquire();
    await this.release();
    return false;
  }
}

/** Aviso honesto da trilha por plataforma; null no APK (grava bloqueado). */
export function trackRecordingWarning(input: { native: boolean; ios: boolean }): string | null {
  if (input.native) return null;
  if (input.ios) {
    return 'No iPhone, a gravação de trilha só continua com o aplicativo aberto e a tela acesa: '
      + 'se bloquear a tela ou trocar de aplicativo, o Safari pausa a gravação. '
      + 'A tela fica acesa durante a gravação quando o aparelho permite.';
  }
  return 'No navegador, a gravação continua enquanto esta página estiver aberta e visível. '
    + 'Com a tela bloqueada ou em segundo plano ela pode pausar; a tela fica acesa durante a gravação quando o aparelho permite.';
}

// ---------------------------------------------------------------------------
// Armazenamento persistente e quota
// ---------------------------------------------------------------------------

export function isQuotaExceededError(err: unknown): boolean {
  const e = err as { name?: string; code?: number } | null;
  if (!e) return false;
  return e.name === 'QuotaExceededError'
    || e.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || e.code === 22
    || e.code === 1014;
}

export function storageErrorMessage(err: unknown, what = 'os dados'): string {
  if (isQuotaExceededError(err)) {
    return `Armazenamento cheio: não foi possível salvar ${what} neste aparelho. `
      + 'Nada foi apagado. Libere espaço (fotos, vídeos ou aplicativos) ou exporte/compartilhe '
      + 'o que já está salvo e tente de novo.';
  }
  return `Não foi possível salvar ${what} neste aparelho (armazenamento indisponível). `
    + 'Nada foi apagado; os dados anteriores foram mantidos.';
}

interface StorageManagerLike {
  persist?: () => Promise<boolean>;
  persisted?: () => Promise<boolean>;
}

/**
 * Pede armazenamento persistente (reduz a limpeza automática do Safari
 * em sites pouco usados). Nunca lança; retorna se ficou persistente.
 */
export async function requestPersistentStorage(
  storage?: StorageManagerLike,
): Promise<boolean> {
  try {
    const manager = storage ?? (typeof navigator !== 'undefined' ? navigator.storage : undefined);
    if (!manager?.persist) return false;
    if (manager.persisted && await manager.persisted()) return true;
    return await manager.persist();
  } catch {
    return false;
  }
}

let persistentStorageInit = false;

/** Pede persistência na abertura e de novo no primeiro toque (engajamento). */
export function initPersistentStorage(): void {
  if (persistentStorageInit || typeof window === 'undefined') return;
  persistentStorageInit = true;
  void requestPersistentStorage();
  window.addEventListener('pointerdown', () => {
    void requestPersistentStorage();
  }, { once: true, passive: true });
}

export const STORAGE_ERROR_EVENT = 'bpa-storage-error';

/**
 * localStorage.setItem que nunca lança (quota cheia não pode derrubar a
 * tela nem apagar o que já estava salvo): avisa uma vez pelo evento
 * STORAGE_ERROR_EVENT, que o App mostra como banner dispensável.
 */
export function safeLocalStorageSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.warn(`[BPA] Falha ao salvar "${key}" no aparelho:`, err);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(STORAGE_ERROR_EVENT, {
        detail: { key, message: storageErrorMessage(err) },
      }));
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Câmera (getUserMedia compatível com Safari)
// ---------------------------------------------------------------------------

/**
 * Constraints em ordem de preferência: tudo "ideal" (nada de exact, que
 * o Safari rejeita com OverconstrainedError) e, por último, qualquer
 * câmera. facingMode como ideal explícito.
 */
export function cameraConstraintAttempts(width = 1280, height = 720): MediaStreamConstraints[] {
  return [
    { video: { facingMode: { ideal: 'environment' }, width: { ideal: width }, height: { ideal: height } }, audio: false },
    { video: { facingMode: { ideal: 'environment' } }, audio: false },
    { video: true, audio: false },
  ];
}

export async function getCameraStream(width = 1280, height = 720): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error('getUserMedia indisponível'), { name: 'NotSupportedError' });
  }
  let lastError: unknown = null;
  for (const constraints of cameraConstraintAttempts(width, height)) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastError = err;
      const name = (err as { name?: string })?.name;
      // Só tenta a próxima, mais simples, quando o problema é a constraint.
      if (name !== 'OverconstrainedError' && name !== 'NotFoundError') throw err;
    }
  }
  throw lastError;
}

export function cameraErrorMessage(
  err: unknown,
  input: { secureContext?: boolean; ios?: boolean } = {},
): string {
  const secure = input.secureContext
    ?? (typeof window !== 'undefined' ? window.isSecureContext : true);
  if (!secure) {
    return 'A câmera só funciona em conexão segura (HTTPS). Abra o aplicativo pelo endereço '
      + 'https oficial (no iPhone: Safari > Adicionar à Tela de Início) e tente de novo.';
  }
  const name = (err as { name?: string })?.name;
  const ios = input.ios ?? isIOS();
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return ios
      ? 'A permissão da câmera foi negada. No iPhone, libere em Ajustes > Safari > Câmera '
        + '(ou toque em "aA" na barra do Safari > Ajustes do Site > Câmera > Permitir) '
        + 'e toque em Tentar novamente.'
      : 'A permissão da câmera foi negada. Libere o acesso à câmera nas configurações do navegador/aparelho e toque em Tentar novamente.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'Nenhuma câmera foi encontrada neste aparelho.';
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return 'A câmera está em uso por outro aplicativo ou não respondeu. Feche o outro aplicativo e toque em Tentar novamente.';
  }
  if (name === 'NotSupportedError') {
    return 'Este navegador não oferece acesso à câmera. No iPhone, abra pelo Safari (HTTPS) e adicione à Tela de Início.';
  }
  return 'Não foi possível abrir a câmera neste aparelho. Verifique a permissão e toque em Tentar novamente.';
}

/** Mensagem de GPS negado/indisponível, com o caminho certo no iPhone. */
export function geolocationErrorMessage(
  err: unknown,
  input: { secureContext?: boolean; ios?: boolean } = {},
): string {
  const secure = input.secureContext
    ?? (typeof window !== 'undefined' ? window.isSecureContext : true);
  if (!secure) {
    return 'A localização só funciona em conexão segura (HTTPS). Abra o aplicativo pelo endereço https oficial.';
  }
  const code = (err as { code?: number })?.code;
  const ios = input.ios ?? isIOS();
  if (code === 1) {
    return ios
      ? 'Permissão de localização negada. No iPhone, libere em Ajustes > Privacidade e Segurança > Serviços de Localização > Safari (ou "aA" > Ajustes do Site > Localização).'
      : 'Permissão de localização negada. Autorize o acesso ao GPS nas configurações do navegador/aparelho.';
  }
  return 'Sinal de GPS indisponível no momento. Verifique o GPS do aparelho e tente em área aberta.';
}
