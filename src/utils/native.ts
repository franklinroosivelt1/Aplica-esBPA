// Ponte Android (Capacitor). Na web/PWA nada aqui altera o comportamento:
// todas as adaptações só entram quando o app roda dentro do APK.
import { Capacitor, registerPlugin } from '@capacitor/core';

export const isNativeApp = (): boolean => Capacitor.isNativePlatform();

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.includes(',') ? result.split(',')[1] : result);
    };
    reader.readAsDataURL(blob);
  });

/** Grava o arquivo no cache do app e abre a folha nativa de compartilhar/salvar. */
export async function shareBlobNative(blob: Blob, filename: string, title?: string): Promise<void> {
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([
    import('@capacitor/filesystem'),
    import('@capacitor/share'),
  ]);
  const safeName = filename.replace(/[\\/:*?"<>|]/g, '_') || 'arquivo';
  const written = await Filesystem.writeFile({
    path: safeName,
    data: await blobToBase64(blob),
    directory: Directory.Cache,
  });
  await Share.share({
    title: title || safeName,
    files: [written.uri],
    dialogTitle: 'Compartilhar ou salvar',
  });
}

/**
 * Plugin local Android (PhotoGalleryPlugin.java): grava a foto na galeria
 * pública do aparelho via MediaStore (Pictures/Aplicações BPA), visível fora
 * do aplicativo, SEM abrir folha de compartilhar. Só existe no APK.
 */
interface PhotoGalleryPlugin {
  savePhoto(options: { data: string; filename: string; mimeType?: string }): Promise<{ uri?: string; path?: string }>;
}

const PhotoGallery = registerPlugin<PhotoGalleryPlugin>('PhotoGallery');

/**
 * Salva a foto na galeria pública do Android. Na web/PWA não faz nada e
 * retorna false (a captura fica só na galeria interna). Lança em falha no
 * APK para a tela avisar — nunca perda silenciosa.
 */
export async function savePhotoToGallery(blob: Blob, filename: string): Promise<boolean> {
  if (!isNativeApp()) return false;
  const data = await blobToBase64(blob);
  // Tempo limite: se o plugin não responder, a câmera não fica travada e a
  // tela avisa que a cópia pública não salvou (a interna já está salva).
  await Promise.race([
    PhotoGallery.savePhoto({ data, filename, mimeType: blob.type || 'image/jpeg' }),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Tempo esgotado ao salvar na galeria do aparelho.')), 15000),
    ),
  ]);
  return true;
}

async function shareDataNative(data: ShareData): Promise<void> {
  const { Share } = await import('@capacitor/share');
  const files = (data as ShareData & { files?: File[] }).files;
  if (files && files.length > 0) {
    // Um arquivo por vez na folha nativa (fluxos do app geram um arquivo).
    await shareBlobNative(files[0], files[0].name, data.title);
    return;
  }
  await Share.share({
    title: data.title,
    text: data.text,
    url: data.url,
    dialogTitle: 'Compartilhar',
  });
}

let initialized = false;

export function initNativeBridge(): void {
  if (initialized || !isNativeApp()) return;
  initialized = true;

  // Barra de status discreta no visual claro do app.
  void (async () => {
    try {
      const { StatusBar, Style } = await import('@capacitor/status-bar');
      await StatusBar.setStyle({ style: Style.Light });
      await StatusBar.setBackgroundColor({ color: '#edf2f5' });
    } catch {
      // Barra de status é cosmética; nunca bloquear a abertura.
    }
    try {
      const { SplashScreen } = await import('@capacitor/splash-screen');
      await SplashScreen.hide();
    } catch {
      // Splash some sozinha pelo launchAutoHide.
    }
  })();

  // navigator.share não existe na WebView do Android: fornece a folha nativa
  // para os fluxos existentes (PDF, foto, KML, nota) sem mudar as telas.
  if (typeof navigator !== 'undefined' && !navigator.share) {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: (data: ShareData) => shareDataNative(data),
    });
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: () => true,
    });
  }

  // Downloads por <a download href="blob:/data:"> não funcionam na WebView:
  // intercepta e entrega pela folha nativa de compartilhar/salvar.
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.('a[download]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute('href') || '';
      if (!href.startsWith('blob:') && !href.startsWith('data:')) return;
      event.preventDefault();
      event.stopPropagation();
      const filename = anchor.getAttribute('download') || 'arquivo';
      void (async () => {
        try {
          const blob = await (await fetch(href)).blob();
          await shareBlobNative(blob, filename);
        } catch (err) {
          console.warn('[BPA APK] Falha ao compartilhar/salvar arquivo', err);
        }
      })();
    },
    true,
  );

  // Links externos (DOF/IBAMA, Portal BNMP, SICAR) abrem no navegador do
  // aparelho, sem tirar o usuário de dentro do app.
  const originalOpen = window.open.bind(window);
  window.open = ((url?: string | URL, target?: string, features?: string) => {
    const href = url ? String(url) : '';
    if (/^https?:\/\//i.test(href)) {
      void import('@capacitor/browser')
        .then(({ Browser }) => Browser.open({ url: href }))
        .catch(() => originalOpen(href, target, features));
      return null;
    }
    if (href && !href.startsWith('blob:') && !href.startsWith('data:')) {
      // Esquemas de outros apps (whatsapp://, tg://, mailto:) via sistema.
      window.location.href = href;
      return null;
    }
    return originalOpen(url as string, target, features);
  }) as typeof window.open;
}

/**
 * Plugin local Android (TrackRecorderPlugin + serviço em primeiro plano):
 * grava a trilha GPS mesmo com a tela bloqueada, com notificação
 * persistente, até Pausar/Parar/Cancelar. Na web/PWA não existe — a
 * gravação segue pelo navegador enquanto a página estiver aberta.
 */
export interface NativeTrackPoint { lat: number; lng: number; time?: number; accuracy?: number }
export interface NativeTrackState {
  state: 'idle' | 'recording' | 'paused';
  name?: string;
  startTime?: number;
  pausedTotalMs?: number;
  pausedAt?: number;
  points: NativeTrackPoint[];
}

interface TrackRecorderPlugin {
  start(options: { name: string }): Promise<NativeTrackState>;
  pause(): Promise<NativeTrackState>;
  resume(): Promise<NativeTrackState>;
  stop(): Promise<NativeTrackState>;
  cancel(): Promise<NativeTrackState>;
  getState(): Promise<NativeTrackState>;
}

const TrackRecorder = registerPlugin<TrackRecorderPlugin>('TrackRecorder');

export const nativeTrackStart = (name: string) =>
  isNativeApp() ? TrackRecorder.start({ name }) : Promise.resolve(null);
export const nativeTrackPause = () =>
  isNativeApp() ? TrackRecorder.pause() : Promise.resolve(null);
export const nativeTrackResume = () =>
  isNativeApp() ? TrackRecorder.resume() : Promise.resolve(null);
export const nativeTrackStop = () =>
  isNativeApp() ? TrackRecorder.stop() : Promise.resolve(null);
export const nativeTrackCancel = () =>
  isNativeApp() ? TrackRecorder.cancel() : Promise.resolve(null);
export const nativeTrackGetState = () =>
  isNativeApp() ? TrackRecorder.getState() : Promise.resolve(null);
