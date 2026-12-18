import React, { useState, useRef, useEffect, useCallback } from 'react';
import { 
  Camera as CameraIcon, 
  MapPin, 
  RefreshCcw, 
  ShieldAlert, 
  Image,
  ChevronLeft,
  Settings as SettingsIcon,
  X,
  Check,
  Signal,
  Eye,
  Type,
  Trash2,
  FolderOpen,
  Download,
  Share2,
  Plus,
  Minus,
  Copy,
  ExternalLink
} from 'lucide-react';
import {
  assessGpsFix,
  decimalToDMS,
  decimalToUTM,
  GPS_MAX_ACCURACY_METERS,
  GPS_MAX_AGE_SECONDS,
} from '../utils/coords';
import { assessCameraHealth, gpsWarningDisplayReasons } from '../utils/camStampResume';
import { isNativeApp, savePhotoToGallery } from '../utils/native';
import { captureSaveOutcome, photoFilename, type PublicGalleryStatus } from '../utils/photoSave';
import {
  CameraSettings,
  CoordFormat,
  InfoPosition,
  FONT_SIZE_OPTIONS,
  normalizeCameraSettings,
} from '../types/settings';

interface CamStampProps {
  onBack: () => void;
}

interface GalleryPhoto {
  id: string;
  url: string;
  timestamp: string;
  // Internal ordering key (newest first). Optional so photos migrated from the
  // old localStorage format ({ id, url, timestamp }) remain valid.
  savedAt?: number;
}

// --- IndexedDB gallery storage (BpaCamStampDB / gallery, keyPath: id) ---
// The full gallery lives here with no item limit. Writes resolve only when the
// transaction completes, so callers know the photo was really persisted.
const GALLERY_DB_NAME = 'BpaCamStampDB';
const GALLERY_STORE = 'gallery';
const LEGACY_GALLERY_KEY = 'bpa_camera_gallery';

function openGalleryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB indisponível neste navegador.'));
      return;
    }
    const request = indexedDB.open(GALLERY_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(GALLERY_STORE)) {
        db.createObjectStore(GALLERY_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Erro ao abrir o banco da galeria.'));
  });
}

async function idbGalleryGetAll(): Promise<GalleryPhoto[]> {
  const db = await openGalleryDb();
  try {
    return await new Promise<GalleryPhoto[]>((resolve, reject) => {
      const request = db.transaction(GALLERY_STORE, 'readonly').objectStore(GALLERY_STORE).getAll();
      request.onsuccess = () => resolve((request.result ?? []) as GalleryPhoto[]);
      request.onerror = () => reject(request.error ?? new Error('Erro ao ler a galeria.'));
    });
  } finally {
    db.close();
  }
}

async function idbGalleryPutMany(photos: GalleryPhoto[]): Promise<void> {
  if (photos.length === 0) return;
  const db = await openGalleryDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(GALLERY_STORE, 'readwrite');
      const store = tx.objectStore(GALLERY_STORE);
      photos.forEach(photo => store.put(photo));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Erro ao salvar na galeria.'));
      tx.onabort = () => reject(tx.error ?? new Error('Gravação na galeria cancelada.'));
    });
  } finally {
    db.close();
  }
}

async function idbGalleryDelete(id: string): Promise<void> {
  const db = await openGalleryDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(GALLERY_STORE, 'readwrite');
      tx.objectStore(GALLERY_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Erro ao excluir da galeria.'));
      tx.onabort = () => reject(tx.error ?? new Error('Exclusão na galeria cancelada.'));
    });
  } finally {
    db.close();
  }
}

const gallerySortKey = (photo: GalleryPhoto): number =>
  typeof photo.savedAt === 'number' ? photo.savedAt : (parseInt(photo.id, 10) || 0);

const sortGalleryNewestFirst = (photos: GalleryPhoto[]): GalleryPhoto[] =>
  [...photos].sort((a, b) => gallerySortKey(b) - gallerySortKey(a));

export default function CamStamp({ onBack }: CamStampProps) {
  const [hasPermission, setHasPermission] = useState<boolean | null>(null);
  // Posição com precisão e instante da leitura: uso INTERNO (proteção de
  // captura e carimbo na foto). Precisão/idade não são exibidas na tela.
  const [coords, setCoords] = useState<{ lat: number; lng: number; accuracy: number | null; fixAt: number } | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [pendingGpsWarning, setPendingGpsWarning] = useState<string[] | null>(null);
  const [timestamp, setTimestamp] = useState<string>(() => new Date().toLocaleString('pt-BR'));
  const [settings, setSettings] = useState<CameraSettings>(() => {
    try {
      const saved = localStorage.getItem('bpa_camera_settings');
      return normalizeCameraSettings(saved ? JSON.parse(saved) : null);
    } catch {
      return normalizeCameraSettings(null);
    }
  });
  const [showSettings, setShowSettings] = useState(false);
  const [showGallery, setShowGallery] = useState(false);
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [sharingPhotoUrl, setSharingPhotoUrl] = useState<string | null>(null);
  const [gallery, setGallery] = useState<GalleryPhoto[]>([]);
  const [isCapturing, setIsCapturing] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [galleryError, setGalleryError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Confirmação discreta da captura; fotos em sequência renovam o prazo em
  // vez de um temporizador antigo apagar a confirmação da foto nova.
  const showToast = useCallback((message: string, durationMs = 2200) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMsg(message);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), durationMs);
  }, []);
  
  const [zoom, setZoom] = useState<number>(1);
  const zoomRef = useRef<number>(1);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    hasPermissionRef.current = hasPermission;
  }, [hasPermission]);

  // Touch-pinch zoom support with browser zoom prevention
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let startDistance = 0;
    let startZoom = 1;

    const getDistance = (touches: TouchList) => {
      if (touches.length < 2) return 0;
      const dx = touches[0].clientX - touches[1].clientX;
      const dy = touches[0].clientY - touches[1].clientY;
      return Math.sqrt(dx * dx + dy * dy);
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        startDistance = getDistance(e.touches);
        startZoom = zoomRef.current;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const distance = getDistance(e.touches);
        if (distance > 0 && startDistance > 0) {
          const ratio = distance / startDistance;
          const targetZoom = startZoom * ratio;
          // Clamp between 1.0x and 4.0x, rounding to avoid performance issues on minor jitter
          const roundedZoom = Math.min(Math.max(Math.round(targetZoom * 10) / 10, 1), 4);
          setZoom(roundedZoom);
        }
      }
    };

    const handleGesture = (e: Event) => {
      e.preventDefault();
    };

    container.addEventListener('touchstart', handleTouchStart, { passive: false });
    container.addEventListener('touchmove', handleTouchMove, { passive: false });
    container.addEventListener('gesturestart', handleGesture, { passive: false });
    container.addEventListener('gesturechange', handleGesture, { passive: false });

    return () => {
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('gesturestart', handleGesture);
      container.removeEventListener('gesturechange', handleGesture);
    };
  }, []);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  // Incremented on every start/cleanup so a late getUserMedia resolution from a
  // superseded attempt (retry, unmount) stops its tracks instead of leaking.
  const cameraAttemptRef = useRef(0);
  // --- Recuperação da câmera ao sair do app e retornar ---
  // Ao voltar do segundo plano o stream pode estar congelado (último quadro
  // parado). Estes refs evitam reacendimentos duplicados/concorrentes entre
  // os vários eventos de retorno (visibilitychange, focus, pageshow e os
  // eventos resume/appStateChange do Capacitor disparam quase juntos).
  const mountedRef = useRef(false);
  const hasPermissionRef = useRef<boolean | null>(null);
  const cameraStartingRef = useRef(false);
  const cameraStartAtRef = useRef(0);
  const recoveryCheckInFlightRef = useRef(false);
  const recoveryCheckPendingRef = useRef(false);
  const recoveryDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchdogSampleRef = useRef<{ stream: MediaStream; currentTime: number; at: number } | null>(null);
  // Indireção para as tracks chamarem a verificação de recuperação sem
  // dependência circular (startCamera -> verificação -> startCamera).
  const scheduleRecoveryRef = useRef<(() => void) | null>(null);
  // Reacendimentos automáticos seguidos por congelamento, sem uma
  // verificação saudável no meio. No limite, para de tentar sozinho e
  // mostra a tela de câmera indisponível (Tentar novamente zera).
  const frozenRestartCountRef = useRef(0);
  const deletedPhotoIdsRef = useRef<Set<string>>(new Set());
  // Serializes gallery writes so a delete can never be undone by a slower
  // capture/migration write landing after it.
  const galleryWriteChainRef = useRef<Promise<void>>(Promise.resolve());
  const enqueueGalleryWrite = (write: () => Promise<void>): Promise<void> => {
    const queued = galleryWriteChainRef.current.catch(() => undefined).then(write);
    galleryWriteChainRef.current = queued.catch(() => undefined);
    return queued;
  };

  // Persistence
  useEffect(() => {
    try {
      localStorage.setItem('bpa_camera_settings', JSON.stringify(settings));
    } catch (e) {
      console.warn("localStorage setItem failed:", e);
      setGalleryError('Não foi possível salvar os ajustes da câmera neste aparelho (armazenamento cheio ou indisponível).');
    }
  }, [settings]);

  // Load the full gallery from IndexedDB, migrating any photos still in the old
  // localStorage format. The legacy key is removed only after every legacy photo
  // is confirmed written to IndexedDB; on any failure the legacy copy is kept
  // and the user is warned, so no photo is lost silently.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let legacyPhotos: GalleryPhoto[] = [];
      let legacyRaw: string | null = null;
      let legacyParseFailed = false;
      try {
        legacyRaw = localStorage.getItem(LEGACY_GALLERY_KEY);
        if (legacyRaw) {
          const parsed = JSON.parse(legacyRaw);
          if (Array.isArray(parsed)) {
            legacyPhotos = parsed.filter(
              (item): item is GalleryPhoto =>
                !!item && typeof item.id === 'string' && typeof item.url === 'string'
            ).map(item => ({
              id: item.id,
              url: item.url,
              timestamp: typeof item.timestamp === 'string' ? item.timestamp : '',
              savedAt: typeof item.savedAt === 'number' ? item.savedAt : undefined,
            }));
          } else {
            legacyParseFailed = true;
          }
        }
      } catch (e) {
        console.warn('Erro ao ler galeria antiga (localStorage):', e);
        legacyParseFailed = true;
      }

      try {
        const storedPhotos = (await idbGalleryGetAll()).filter(
          item => !!item && typeof item.id === 'string' && typeof item.url === 'string'
        );
        const storedIds = new Set(storedPhotos.map(photo => photo.id));
        // Preserve the old newest-first order for migrated photos.
        const migrationBase = Date.now();
        const toMigrate = legacyPhotos
          .filter(photo => !storedIds.has(photo.id) && !deletedPhotoIdsRef.current.has(photo.id))
          .map((photo, index) => ({
            ...photo,
            // Legacy ids are capture timestamps; keep the real age/order.
            savedAt: typeof photo.savedAt === 'number'
              ? photo.savedAt
              : (parseInt(photo.id, 10) || migrationBase - index),
          }));
        if (toMigrate.length > 0) {
          await enqueueGalleryWrite(() => idbGalleryPutMany(toMigrate));
        }
        // Migration confirmed in IndexedDB: the legacy copy can go. A corrupt
        // legacy value is kept untouched for possible recovery.
        if (legacyRaw && !legacyParseFailed) {
          try {
            localStorage.removeItem(LEGACY_GALLERY_KEY);
          } catch (e) {
            console.warn('Erro ao remover galeria antiga (localStorage):', e);
          }
        }
        if (cancelled) return;
        const loaded = sortGalleryNewestFirst([...storedPhotos, ...toMigrate]);
        // Merge with anything captured while loading instead of overwriting it.
        setGallery(prev => {
          const loadedIds = new Set(loaded.map(photo => photo.id));
          const fresh = prev.filter(
            photo => !loadedIds.has(photo.id) && !deletedPhotoIdsRef.current.has(photo.id)
          );
          return sortGalleryNewestFirst([
            ...loaded.filter(photo => !deletedPhotoIdsRef.current.has(photo.id)),
            ...fresh,
          ]);
        });
        if (legacyParseFailed) {
          setGalleryError('A galeria antiga salva neste aparelho está ilegível e não pôde ser migrada. Ela foi mantida sem alteração.');
        }
      } catch (e) {
        console.error('Erro ao carregar/migrar a galeria (IndexedDB):', e);
        if (cancelled) return;
        // Keep showing whatever the legacy copy has; nothing is deleted.
        if (legacyPhotos.length > 0) {
          setGallery(prev => {
            const prevIds = new Set(prev.map(photo => photo.id));
            return sortGalleryNewestFirst([
              ...prev,
              ...legacyPhotos.filter(photo => !prevIds.has(photo.id)),
            ]);
          });
        }
        setGalleryError('Não foi possível abrir a galeria salva neste aparelho. Fotos novas podem não ficar salvas na galeria — baixe/compartilhe as importantes.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Mesmas configurações em toda (re)abertura: câmera traseira na mesma
  // resolução. O zoom é transformação CSS sobre o <video>, então ele se
  // mantém sozinho ao reacender o stream.
  const stopCurrentStream = useCallback(() => {
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    const video = videoRef.current;
    const attached = video?.srcObject as MediaStream | null;
    attached?.getTracks().forEach(track => track.stop());
    if (video) video.srcObject = null;
    watchdogSampleRef.current = null;
  }, []);

  // Real camera only: if getUserMedia fails there is no simulated fallback —
  // capture stays blocked and an error screen offers retry/back.
  const startCamera = useCallback(async () => {
    const attempt = ++cameraAttemptRef.current;
    cameraStartingRef.current = true;
    cameraStartAtRef.current = Date.now();
    setHasPermission(null);
    setCameraError(null);
    // Liberar o stream antigo ANTES de reacender: no Android, segurar a
    // câmera (mesmo congelada) faz o novo getUserMedia falhar com
    // NotReadableError. O stream antigo já não serve para capturar.
    stopCurrentStream();
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw Object.assign(new Error('getUserMedia indisponível'), { name: 'NotSupportedError' });
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      if (attempt !== cameraAttemptRef.current) {
        // Superseded by a retry or unmount while waiting: don't leak the stream.
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current = stream;
      // Se a track morrer/mutar com o módulo aberto (outro app pegou a
      // câmera, retorno do segundo plano), agenda a verificação de
      // recuperação. track.stop() nosso não dispara 'ended'.
      stream.getVideoTracks().forEach(track => {
        track.addEventListener('ended', () => scheduleRecoveryRef.current?.());
        track.addEventListener('mute', () => scheduleRecoveryRef.current?.());
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(err => console.error("Video play error:", err));
      }
      setHasPermission(true);
    } catch (err) {
      if (attempt !== cameraAttemptRef.current) return;
      console.error("Camera error:", err);
      const name = (err as { name?: string })?.name;
      setCameraError(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'A permissão da câmera foi negada. Libere o acesso à câmera nas configurações do navegador/aparelho e toque em Tentar novamente.'
          : name === 'NotFoundError' || name === 'OverconstrainedError'
            ? 'Nenhuma câmera foi encontrada neste aparelho.'
            : name === 'NotReadableError'
              ? 'A câmera está em uso por outro aplicativo ou não respondeu. Feche o outro aplicativo e toque em Tentar novamente.'
              : 'Não foi possível abrir a câmera neste aparelho. Verifique a permissão e toque em Tentar novamente.'
      );
      setHasPermission(false);
    } finally {
      // Só a tentativa vigente limpa a trava; uma substituída não pode
      // liberar a trava da tentativa nova.
      if (attempt === cameraAttemptRef.current) {
        cameraStartingRef.current = false;
      }
    }
  }, [stopCurrentStream]);

  // Verificação de recuperação ao voltar ao aplicativo: amostra o vídeo,
  // espera ~700ms e amostra de novo. Saudável (currentTime avançando) não
  // mexe em nada; pausado tenta play(); morto/congelado (track ended/muted,
  // readyState baixo, currentTime parado) libera o stream e reacende com as
  // mesmas configurações, sem sair do módulo. Se reacender falhar, cai na
  // tela "Câmera indisponível" com Tentar novamente (sem foto simulada).
  const runCameraRecoveryCheck = useCallback(async () => {
    if (recoveryCheckInFlightRef.current) {
      // Outro retorno enquanto já verificamos: repete ao terminar, em vez
      // de perder o evento ou rodar duas verificações ao mesmo tempo.
      recoveryCheckPendingRef.current = true;
      return;
    }
    recoveryCheckInFlightRef.current = true;
    const restartAfterFreeze = async () => {
      if (frozenRestartCountRef.current >= 3) {
        stopCurrentStream();
        setCameraError('A câmera travou e não respondeu às tentativas automáticas de recuperação. Toque em Tentar novamente.');
        setHasPermission(false);
        return;
      }
      frozenRestartCountRef.current++;
      await startCamera();
    };
    try {
      do {
        recoveryCheckPendingRef.current = false;
        if (!mountedRef.current || document.hidden) return;

        const sinceStartMs = Date.now() - cameraStartAtRef.current;
        if (cameraStartingRef.current && sinceStartMs < 4000) {
          // Já há uma (re)abertura em andamento: ela é a recuperação.
          return;
        }
        if (cameraStartingRef.current) {
          // getUserMedia travado há mais de 4s (ex.: pedido feito ao ir
          // para o segundo plano): substitui a tentativa pendurada.
          await startCamera();
          continue;
        }
        if (hasPermissionRef.current === false) {
          // Estava na tela de erro (ex.: usuário foi liberar a permissão
          // nas configurações e voltou): tenta de novo automaticamente,
          // com intervalo mínimo para não repetir o pedido em rajada.
          if (sinceStartMs >= 3000) await startCamera();
          continue;
        }

        const video = videoRef.current;
        const stream = streamRef.current;
        if (!video || !stream) {
          if (hasPermissionRef.current === true) await startCamera();
          continue;
        }

        const snapshot = (previousCurrentTime: number | null, sampleElapsedMs: number, playAttempted: boolean) => {
          const tracks = stream.getVideoTracks();
          return assessCameraHealth({
            hasStream: streamRef.current === stream,
            trackStates: tracks.map(track => track.readyState),
            trackMuted: tracks.map(track => track.muted),
            readyState: video.readyState,
            paused: video.paused,
            currentTime: video.currentTime,
            previousCurrentTime,
            sampleElapsedMs,
            playAttempted,
          });
        };

        const firstTime = video.currentTime;
        const firstHealth = snapshot(null, 0, false);
        if (firstHealth === 'dead') {
          await restartAfterFreeze();
          continue;
        }
        let playAttempted = false;
        if (firstHealth === 'needs-play') {
          playAttempted = true;
          try {
            await video.play();
          } catch (err) {
            console.warn('play() ao retornar ao aplicativo falhou:', err);
          }
        }

        const sampledAt = Date.now();
        await new Promise(resolve => setTimeout(resolve, 700));
        // Saiu de novo, desmontou ou o stream foi trocado durante a espera:
        // o próximo retorno (ou a nova abertura) cuida disso.
        if (!mountedRef.current || document.hidden || streamRef.current !== stream) return;
        if (cameraStartingRef.current) return;

        const health = snapshot(firstTime, Date.now() - sampledAt, playAttempted);
        if (health === 'healthy') {
          frozenRestartCountRef.current = 0;
          watchdogSampleRef.current = { stream, currentTime: video.currentTime, at: Date.now() };
          continue;
        }
        if (Date.now() - cameraStartAtRef.current < 3000) {
          // Stream recém-aberto ainda sem quadros: não reacende em cima;
          // agenda nova verificação para daqui a pouco.
          recoveryCheckPendingRef.current = true;
          await new Promise(resolve => setTimeout(resolve, 1500));
          continue;
        }
        await restartAfterFreeze();
      } while (recoveryCheckPendingRef.current && mountedRef.current && !document.hidden);
    } finally {
      recoveryCheckInFlightRef.current = false;
    }
  }, [startCamera, stopCurrentStream]);

  // Debounce: visibilitychange + focus + pageshow + resume/appStateChange
  // do Capacitor disparam quase juntos no mesmo retorno; vira uma
  // verificação só.
  const scheduleCameraRecoveryCheck = useCallback(() => {
    if (recoveryDebounceRef.current) clearTimeout(recoveryDebounceRef.current);
    recoveryDebounceRef.current = setTimeout(() => {
      recoveryDebounceRef.current = null;
      void runCameraRecoveryCheck();
    }, 250);
  }, [runCameraRecoveryCheck]);

  useEffect(() => {
    scheduleRecoveryRef.current = scheduleCameraRecoveryCheck;
    return () => {
      scheduleRecoveryRef.current = null;
    };
  }, [scheduleCameraRecoveryCheck]);

  // Listeners de retorno ao aplicativo. Todos removidos no cleanup.
  useEffect(() => {
    mountedRef.current = true;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        scheduleCameraRecoveryCheck();
      } else {
        // Indo para o segundo plano: cancela verificação pendente e zera a
        // amostra do watchdog para não acusar congelamento falso na volta.
        if (recoveryDebounceRef.current) {
          clearTimeout(recoveryDebounceRef.current);
          recoveryDebounceRef.current = null;
        }
        watchdogSampleRef.current = null;
      }
    };
    const onReturn = () => scheduleCameraRecoveryCheck();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onReturn);
    window.addEventListener('pageshow', onReturn);

    // APK (Capacitor): resume/appStateChange são o sinal mais confiável de
    // retorno no Android. Na web/PWA os listeners acima já cobrem.
    let cancelled = false;
    const removeCapacitorListeners: Array<() => void> = [];
    if (isNativeApp()) {
      void (async () => {
        try {
          const { App: CapacitorApp } = await import('@capacitor/app');
          const handles = await Promise.all([
            CapacitorApp.addListener('resume', onReturn),
            CapacitorApp.addListener('appStateChange', ({ isActive }) => {
              if (isActive) onReturn();
            }),
          ]);
          handles.forEach(handle => {
            const remove = () => void handle.remove();
            if (cancelled) {
              remove();
            } else {
              removeCapacitorListeners.push(remove);
            }
          });
        } catch (err) {
          console.warn('Listeners de retorno do Capacitor indisponíveis:', err);
        }
      })();
    }

    // Watchdog discreto com o módulo visível: se algum retorno escapar dos
    // eventos acima e a imagem estiver congelada, a verificação de
    // recuperação é agendada do mesmo jeito. Não roda em segundo plano.
    const watchdog = setInterval(() => {
      if (document.hidden || cameraStartingRef.current || recoveryCheckInFlightRef.current) return;
      if (hasPermissionRef.current !== true) return;
      const video = videoRef.current;
      const stream = streamRef.current;
      if (!video || !stream) return;
      const now = Date.now();
      const previous = watchdogSampleRef.current;
      watchdogSampleRef.current = { stream, currentTime: video.currentTime, at: now };
      if (!previous || previous.stream !== stream) return;
      const tracks = stream.getVideoTracks();
      const health = assessCameraHealth({
        hasStream: true,
        trackStates: tracks.map(track => track.readyState),
        trackMuted: tracks.map(track => track.muted),
        readyState: video.readyState,
        paused: video.paused,
        currentTime: video.currentTime,
        previousCurrentTime: previous.currentTime,
        sampleElapsedMs: now - previous.at,
        playAttempted: false,
      });
      if (health === 'healthy') {
        frozenRestartCountRef.current = 0;
      } else if (health === 'dead' || health === 'needs-play') {
        scheduleCameraRecoveryCheck();
      }
    }, 3000);

    return () => {
      mountedRef.current = false;
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pageshow', onReturn);
      removeCapacitorListeners.forEach(remove => remove());
      clearInterval(watchdog);
      if (recoveryDebounceRef.current) {
        clearTimeout(recoveryDebounceRef.current);
        recoveryDebounceRef.current = null;
      }
    };
  }, [scheduleCameraRecoveryCheck]);

  useEffect(() => {
    let watchId: number | null = null;
    if ("geolocation" in navigator) {
      watchId = navigator.geolocation.watchPosition((position) => {
        setCoords({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: typeof position.coords.accuracy === 'number' ? position.coords.accuracy : null,
          fixAt: position.timestamp || Date.now(),
        });
        setGpsError(null);
      }, (err) => {
        console.warn("GPS indisponível ou permissão negada:", err?.message || err?.code || "erro");
        setGpsError(
          err?.code === 1
            ? 'Permissão de localização negada — a foto sairá sem coordenada.'
            : err?.code === 3
              ? 'GPS demorando para responder — aguardando sinal.'
              : 'GPS indisponível no momento — aguardando sinal.'
        );
      }, { enableHighAccuracy: true, maximumAge: 0 });
    }

    const timer = setInterval(() => {
      setTimestamp(new Date().toLocaleString('pt-BR'));
      setNowMs(Date.now());
    }, 1000);

    startCamera();
    return () => {
      clearInterval(timer);
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
      }
      cameraAttemptRef.current++;
      streamRef.current?.getTracks().forEach(track => track.stop());
      streamRef.current = null;
      const stream = videoRef.current?.srcObject as MediaStream | null;
      stream?.getTracks().forEach(track => track.stop());
    };
  }, [startCamera]);

  const gpsAgeSeconds = coords ? Math.max(0, (nowMs - coords.fixAt) / 1000) : null;
  const gpsQuality = assessGpsFix(
    coords ? { accuracyMeters: coords.accuracy, ageSeconds: gpsAgeSeconds ?? 0 } : null,
  );

  const handleCapture = useCallback(async () => {
    if (!canvasRef.current) return;
    const video = videoRef.current;
    // Never capture without a real, live camera frame.
    if (hasPermission !== true || !video || !video.videoWidth || !video.videoHeight) {
      setToastMsg('Câmera indisponível — captura bloqueada.');
      setTimeout(() => setToastMsg(null), 2500);
      return;
    }
    setIsCapturing(true);

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setIsCapturing(false);
      return;
    }

    if (video) {
      const vWidth = video.videoWidth || 1280;
      const vHeight = video.videoHeight || 720;
      canvas.width = vWidth;
      canvas.height = vHeight;
      
      // Draw video frame with zoom crop
      if (zoom > 1) {
        const sWidth = vWidth / zoom;
        const sHeight = vHeight / zoom;
        const sx = (vWidth - sWidth) / 2;
        const sy = (vHeight - sHeight) / 2;
        ctx.drawImage(video, sx, sy, sWidth, sHeight, 0, 0, vWidth, vHeight);
      } else {
        ctx.drawImage(video, 0, 0, vWidth, vHeight);
      }
    }

    // Prepare overlay data
    const coordStr = settings.coordFormat === 'DMS' 
      ? (coords ? `${decimalToDMS(coords.lat, 'lat')} ${decimalToDMS(coords.lng, 'lng')}` : 'Buscando satélites...')
      : (coords ? decimalToUTM(coords.lat, coords.lng) : 'Buscando satélites...');
    
    // Marca na foto quando o GPS está ausente, velho ou impreciso, para o
    // registro não parecer mais confiável do que é.
    const captureAgeSeconds = coords ? Math.max(0, (Date.now() - coords.fixAt) / 1000) : null;
    const captureQuality = assessGpsFix(
      coords ? { accuracyMeters: coords.accuracy, ageSeconds: captureAgeSeconds ?? 0 } : null,
    );
    const gpsWarningLine =
      captureQuality.level === 'missing'
        ? '⚠ SEM GPS'
        : captureQuality.level === 'warn'
          ? `⚠ GPS ${coords?.accuracy != null ? `±${Math.round(coords.accuracy)} m` : 'precisão desconhecida'} • há ${Math.round(captureAgeSeconds ?? 0)}s`
          : '';

    // Order requested: Data/Hora, Coordenada, Texto personalizado (caso haja)
    const infoText = [
      settings.showDateTime ? new Date().toLocaleString('pt-BR') : '',
      coordStr,
      gpsWarningLine,
      settings.customText,
    ].filter(Boolean);

    // Font styles based on setting
    const baseFontSize = settings.fontSize === 'Small' ? 20 : settings.fontSize === 'Medium' ? 30 : 40;
    ctx.font = `bold ${baseFontSize}px Inter, sans-serif`;
    ctx.fillStyle = 'white';
    ctx.shadowColor = 'black';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 2;

    const padding = 40;
    const lineHeight = baseFontSize * 1.3;

    // Calculate position
    let x = padding;
    let y = padding + baseFontSize;

    if (settings.position.includes('Right')) {
      x = canvas.width - padding;
      ctx.textAlign = 'right';
    } else {
      ctx.textAlign = 'left';
    }

    if (settings.position.includes('Bottom')) {
      y = canvas.height - (infoText.length * lineHeight) - padding;
    }

    // Draw background for info
    const bgPadding = 15;
    const maxWidth = Math.max(...infoText.map(t => ctx.measureText(t).width));
    const bgX = settings.position.includes('Right') ? x - maxWidth - bgPadding : x - bgPadding;
    const bgY = y - baseFontSize;
    
    ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillRect(bgX, bgY, maxWidth + (bgPadding * 2), (infoText.length * lineHeight) + bgPadding);
    
    // Draw text
    ctx.fillStyle = 'white';
    infoText.forEach((line, i) => {
      ctx.fillText(line, x, y + (i * lineHeight));
    });

    // Save/Download
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    
    // Add to gallery (IndexedDB, no item limit) and confirm the write.
    const now = Date.now();
    const newPhoto: GalleryPhoto = {
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
      url: dataUrl,
      timestamp: new Date(now).toLocaleString('pt-BR'),
      savedAt: now
    };
    setGallery(prev => [newPhoto, ...prev]);
    let gallerySaved = true;
    try {
      await enqueueGalleryWrite(() => idbGalleryPutMany([newPhoto]));
    } catch (e) {
      console.error('Erro ao salvar foto na galeria (IndexedDB):', e);
      gallerySaved = false;
    }

    // Galeria pública do aparelho (só no APK Android, via MediaStore).
    // Capturar nunca compartilha nem baixa: compartilhar/baixar são só os
    // botões explícitos da galeria. Na web/PWA fica só a galeria interna.
    let publicStatus: PublicGalleryStatus = isNativeApp() ? 'failed' : 'not-applicable';
    if (isNativeApp()) {
      try {
        const blob = await (await fetch(dataUrl)).blob();
        await savePhotoToGallery(blob, photoFilename(now));
        publicStatus = 'saved';
      } catch (e) {
        console.error('Erro ao salvar foto na galeria do aparelho:', e);
        publicStatus = 'failed';
      }
    }

    const outcome = captureSaveOutcome({ internalSaved: gallerySaved, publicStatus });
    // Falha em qualquer cópia avisa na tela (sem bloquear as próximas fotos);
    // sucesso limpa aviso anterior.
    setGalleryError(outcome.warning);
    showToast(outcome.toast, outcome.warning ? 3500 : 2200);
    setTimeout(() => {
      setIsCapturing(false);
    }, 300);
  }, [coords, settings, zoom, hasPermission, showToast]);

  // Capturar com GPS ausente/velho/impreciso exige confirmação explícita.
  const requestCapture = () => {
    if (hasPermission !== true) {
      handleCapture();
      return;
    }
    if (gpsQuality.level !== 'ok') {
      // Confirmação mantida, mas sem exibir precisão/idade na tela: os
      // valores seguem só na avaliação interna e no carimbo da foto.
      setPendingGpsWarning(gpsWarningDisplayReasons({
        level: gpsQuality.level,
        isStale: gpsAgeSeconds !== null && gpsAgeSeconds > GPS_MAX_AGE_SECONDS,
        isImprecise: !!coords && (
          coords.accuracy === null
          || !Number.isFinite(coords.accuracy)
          || coords.accuracy > GPS_MAX_ACCURACY_METERS
        ),
      }));
      return;
    }
    handleCapture();
  };

  // Delete persists in IndexedDB (and in any not-yet-migrated legacy copy, so a
  // deleted photo cannot resurrect on the next load). On failure the photo stays
  // in the gallery and the user is warned.
  const handleDeletePhoto = async (photoId: string) => {
    deletedPhotoIdsRef.current.add(photoId);
    try {
      await enqueueGalleryWrite(() => idbGalleryDelete(photoId));
      try {
        const legacyRaw = localStorage.getItem(LEGACY_GALLERY_KEY);
        if (legacyRaw) {
          const parsed = JSON.parse(legacyRaw);
          if (Array.isArray(parsed) && parsed.some(item => item?.id === photoId)) {
            const remaining = parsed.filter(item => item?.id !== photoId);
            if (remaining.length === 0) {
              localStorage.removeItem(LEGACY_GALLERY_KEY);
            } else {
              localStorage.setItem(LEGACY_GALLERY_KEY, JSON.stringify(remaining));
            }
          }
        }
      } catch (e) {
        console.warn('Erro ao excluir foto da galeria antiga (localStorage):', e);
      }
      setGallery(prev => prev.filter(photo => photo.id !== photoId));
    } catch (e) {
      console.error('Erro ao excluir foto da galeria (IndexedDB):', e);
      deletedPhotoIdsRef.current.delete(photoId);
      setGalleryError('Não foi possível excluir a foto da galeria salva neste aparelho. Ela continua na galeria.');
    }
  };

  const copyImageToClipboard = async (url: string) => {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      
      const img = new Image();
      img.src = url;
      await new Promise((resolve) => { img.onload = resolve; });
      
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not get 2D context');
      
      ctx.drawImage(img, 0, 0);
      canvas.toBlob(async (pngBlob) => {
        if (!pngBlob) {
          setToastMsg('Erro ao processar imagem para cópia.');
          return;
        }
        try {
          await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': pngBlob })
          ]);
          setToastMsg('Copiado! Basta colar no WhatsApp ou outro app.');
        } catch (clipErr) {
          console.error(clipErr);
          setToastMsg('Erro ao copiar automaticamente. Use Abrir em Nova Guia ou Baixar.');
        }
      }, 'image/png');
    } catch (err) {
      console.error(err);
      setToastMsg('Erro ao copiar imagem.');
    }
  };

  const handleSharePhoto = async (photoUrl: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    
    // Try native share first
    if (navigator.share) {
      try {
        const response = await fetch(photoUrl);
        const blob = await response.blob();
        const file = new File([blob], `FOTO_${Date.now()}.jpeg`, { type: 'image/jpeg' });

        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: 'Foto Georreferenciada',
            text: 'Compartilhado via Aplicações BPA'
          });
          return;
        }
      } catch (err) {
        console.log('Compartilhamento nativo falhou, abrindo painel personalizado:', err);
      }
    }
    
    // Open the custom high-fidelity share drawer
    setSharingPhotoUrl(photoUrl);
  };

  const renderOverlay = () => {
    const coordStr = settings.coordFormat === 'DMS' 
      ? (coords ? `${decimalToDMS(coords.lat, 'lat')} ${decimalToDMS(coords.lng, 'lng')}` : 'Localizando...')
      : (coords ? decimalToUTM(coords.lat, coords.lng) : 'Localizando...');

    const posClasses = {
      TopLeft: 'top-16 left-4 z-[50]',
      TopRight: 'top-16 right-4 text-right z-[50]',
      BottomLeft: 'bottom-28 left-4 z-[50]',
      BottomRight: 'bottom-28 right-4 text-right z-[50]'
    };

    const sizeClasses = {
      Small: 'text-[10px]',
      Medium: 'text-[12px]',
      Large: 'text-[14px]'
    };

    return (
      <div className={`absolute ${posClasses[settings.position]} bg-black/50 backdrop-blur-sm p-3 rounded-lg border border-white/10 text-white font-mono pointer-events-none transition-all`}>
        <div className="flex flex-col gap-0.5">
          {settings.showDateTime && <div className={sizeClasses[settings.fontSize]}>{timestamp}</div>}
          <div className={sizeClasses[settings.fontSize]}>{coordStr}</div>
          <div className={`${sizeClasses[settings.fontSize]} ${gpsQuality.level === 'ok' ? 'text-emerald-300' : 'text-amber-300'} font-bold`}>
            {coords
              ? `GPS ativo${gpsQuality.level !== 'ok' ? ' ⚠' : ''}`
              : `GPS sem sinal${gpsError ? ` — ${gpsError}` : ' — buscando satélites...'}`}
          </div>
          {settings.customText && (
            <div className={`font-bold flex items-center gap-1 ${sizeClasses[settings.fontSize]} text-military-300 ${settings.position.includes('Right') ? 'justify-end text-right' : ''}`}>
              {settings.customText}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 h-screen w-screen bg-black overflow-hidden">
      {/* Full Screen Camera */}
      <div ref={containerRef} className="absolute inset-0 touch-none">
          <>
              <video 
                ref={videoRef} 
                autoPlay 
                playsInline 
                muted
                className="w-full h-full object-cover transition-transform duration-100 ease-out origin-center"
                style={{ transform: `scale(${zoom})` }}
              />

            {hasPermission === true && renderOverlay()}
            <canvas ref={canvasRef} className="hidden" />

            {/* Floating Zoom Controls (Plus/Minus buttons) - Vertical on the Right Side, Smaller */}
            {hasPermission === true && (
            <div className="absolute right-4 top-1/2 -translate-y-1/2 z-[110] flex flex-col items-center gap-2.5 bg-black/65 px-2 py-3.5 rounded-full backdrop-blur-md border border-white/10 shadow-2xl pointer-events-auto">
              <button 
                onClick={() => setZoom(z => Math.min(z + 0.2, 4))} 
                className="w-8 h-8 bg-white/10 hover:bg-white/20 active:scale-90 text-white rounded-full flex items-center justify-center font-black transition-all cursor-pointer border border-white/5"
                title="Aumentar zoom (+)"
              >
                <Plus size={14} />
              </button>
              <span className="text-[10px] font-black font-mono text-military-300 tracking-tighter w-8 text-center select-none leading-none">
                {zoom.toFixed(1)}x
              </span>
              <button 
                onClick={() => setZoom(z => Math.max(z - 0.2, 1))} 
                className="w-8 h-8 bg-white/10 hover:bg-white/20 active:scale-90 text-white rounded-full flex items-center justify-center font-black transition-all cursor-pointer border border-white/5"
                title="Diminuir zoom (-)"
              >
                <Minus size={14} />
              </button>
            </div>
            )}
          </>

        {hasPermission === null && (
          <div className="absolute inset-0 z-[50] flex flex-col items-center justify-center p-8 text-center bg-black/80">
            <RefreshCcw className="w-10 h-10 text-military-300 mb-4 animate-spin" />
            <p className="text-sm font-bold text-white">Abrindo a câmera...</p>
          </div>
        )}

        {hasPermission === false && (
          <div className="absolute inset-0 z-[50] flex flex-col items-center justify-center p-8 text-center bg-military-900">
            <ShieldAlert className="w-12 h-12 text-red-500 mb-4" />
            <h3 className="text-xl font-bold mb-2 text-white">Câmera indisponível</h3>
            <p className="text-sm text-military-400 max-w-sm">
              {cameraError ?? 'Não foi possível abrir a câmera neste aparelho.'}
            </p>
            <p className="text-xs text-military-500 mt-3 max-w-sm">
              Sem câmera, a captura fica bloqueada — nenhuma foto simulada é gerada. As fotos já salvas continuam na galeria.
            </p>
            <div className="mt-6 flex items-center gap-3">
              <button
                onClick={() => {
                  frozenRestartCountRef.current = 0;
                  void startCamera();
                }}
                className="px-6 py-2.5 bg-military-300 text-military-950 font-black rounded-full flex items-center gap-2 active:scale-95 transition-transform"
              >
                <RefreshCcw size={18} /> Tentar novamente
              </button>
              <button
                onClick={onBack}
                className="px-6 py-2.5 bg-military-800 rounded-full text-military-100 flex items-center gap-2 active:scale-95 transition-transform"
              >
                <ChevronLeft size={18} /> Voltar
              </button>
            </div>
          </div>
        )}

        {isCapturing && (
          <div className="absolute inset-0 bg-white/20 animate-pulse pointer-events-none" />
        )}

        {galleryError && (
          <div role="alert" className="absolute top-20 left-4 right-4 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:max-w-md z-[450] bg-red-950/95 backdrop-blur-md text-white border border-red-500 px-4 py-3 rounded-2xl shadow-2xl flex items-start gap-3">
            <ShieldAlert size={18} className="text-red-400 shrink-0 mt-0.5" />
            <p className="text-xs font-bold leading-snug flex-1">{galleryError}</p>
            <button
              onClick={() => setGalleryError(null)}
              className="p-1 bg-white/10 hover:bg-white/20 rounded-full shrink-0"
              title="Fechar aviso"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {pendingGpsWarning && (
          <div className="absolute inset-0 z-[460] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
            <div role="alertdialog" aria-label="Confirmar captura com GPS ruim" className="w-full max-w-sm rounded-2xl bg-military-850 border border-amber-500/60 p-5 shadow-2xl text-military-100">
              <div className="flex items-start gap-3">
                <ShieldAlert size={22} className="text-amber-500 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-black uppercase tracking-wider">GPS sem qualidade para registro</h3>
                  <ul className="text-xs text-military-300 leading-snug mt-2 space-y-1 list-disc list-inside">
                    {pendingGpsWarning.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                  <p className="text-xs text-military-300 leading-snug mt-2">
                    Se capturar agora, a foto sai marcada com o aviso de GPS. Aguardar alguns segundos em área aberta
                    costuma melhorar o sinal.
                  </p>
                </div>
              </div>
              <div className="flex gap-2 mt-4">
                <button
                  onClick={() => setPendingGpsWarning(null)}
                  className="flex-1 py-3 rounded-xl bg-military-300 hover:bg-military-200 text-military-950 font-black text-xs uppercase tracking-wider cursor-pointer"
                >
                  Aguardar GPS
                </button>
                <button
                  onClick={() => { setPendingGpsWarning(null); handleCapture(); }}
                  className="flex-1 py-3 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-black text-xs uppercase tracking-wider cursor-pointer"
                >
                  Capturar mesmo assim
                </button>
              </div>
            </div>
          </div>
        )}

        {toastMsg && (
          <div className="absolute top-28 left-1/2 -translate-x-1/2 z-[100] bg-emerald-800/90 backdrop-blur-md text-white border border-emerald-500/50 px-5 py-2.5 rounded-full shadow-2xl flex items-center gap-2 font-sans text-xs font-bold uppercase tracking-wider animate-bounce">
            <Check size={14} className="text-white animate-pulse" />
            <span>{toastMsg}</span>
          </div>
        )}
      </div>

      {/* Título em pílula clara (Estilo 5) */}
      <div className="absolute top-6 left-1/2 -translate-x-1/2 pointer-events-none z-[60]">
        <span className="px-4 py-1.5 rounded-full bg-white/85 backdrop-blur-md border border-white/60 shadow-lg text-[11px] font-black uppercase tracking-widest text-[#123c4d]">
          Foto Georreferenciada
        </span>
      </div>

      {/* Floating Controls - Back Button */}
      <div className="absolute top-6 left-6 pointer-events-none">
        <button 
          onClick={onBack}
          className="p-3 bg-black/40 backdrop-blur-md rounded-full text-white pointer-events-auto active:scale-95 transition-transform"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
      </div>

      {/* Floating Bottom Controls (Transparent, elements only) */}
      <div className="absolute bottom-6 left-6 right-6 pointer-events-none flex items-center justify-between z-[60]">
        {/* Gallery Preview as a floating circular button */}
        <button 
          onClick={() => setShowGallery(true)}
          className="w-12 h-12 rounded-full border border-white/20 overflow-hidden active:scale-95 transition-transform bg-black/40 backdrop-blur-md flex items-center justify-center text-white pointer-events-auto shadow-lg"
        >
          {gallery.length > 0 ? (
            <img src={gallery[0].url} alt="Galeria" className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-white/80">
              <FolderOpen size={18} />
            </div>
          )}
        </button>

        {/* Capture Button as a floating circular action button */}
        <button
          onClick={requestCapture}
          disabled={isCapturing || hasPermission !== true}
          title={hasPermission !== true ? 'Câmera indisponível — captura bloqueada' : 'Capturar foto'}
          className="w-16 h-16 bg-white/90 hover:bg-white rounded-full p-1 shadow-xl disabled:opacity-50 active:scale-90 transition-transform relative pointer-events-auto"
        >
          <div className="w-full h-full rounded-full border border-black/10 flex items-center justify-center">
            <div className={`w-10 h-10 rounded-full ${isCapturing ? 'bg-red-500 animate-pulse' : 'bg-emerald-500'} transition-colors`} />
          </div>
        </button>

        {/* Settings Button as a floating circular button */}
        <button 
          onClick={() => setShowSettings(true)}
          className="w-12 h-12 bg-black/40 hover:bg-black/60 backdrop-blur-md rounded-full border border-white/20 flex items-center justify-center text-white active:scale-95 transition-all pointer-events-auto shadow-lg"
        >
          <SettingsIcon className="w-5 h-5" />
        </button>
      </div>

      {/* Gallery Modal */}
      {showGallery && (
        <div className="fixed inset-0 z-[200] bg-military-900 p-0 flex flex-col">
          <header className="p-6 bg-military-900 border-b border-military-800 flex items-center justify-between">
            <h2 className="text-xl font-bold uppercase tracking-tight flex items-center gap-2">
              <FolderOpen className="text-military-400" /> Galeria de Fotos
            </h2>
            <button onClick={() => setShowGallery(false)} className="p-2 hover:bg-military-800 rounded-lg">
              <X className="w-6 h-6" />
            </button>
          </header>

          <div className="flex-1 overflow-y-auto p-4 content-start">
            {gallery.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-military-500 opacity-50">
                <Image className="w-16 h-16 mb-4" />
                <p className="font-mono uppercase tracking-widest text-xs">Nenhuma foto encontrada</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4">
                {gallery.map(item => (
                  <div key={item.id} className="relative group rounded-xl overflow-hidden border border-military-800 active:scale-95 transition-transform" onClick={() => setSelectedImage(item.url)}>
                    <img src={item.url} alt={item.timestamp} className="w-full aspect-[3/4] object-cover" />
                    <div className="absolute inset-x-0 bottom-0 p-2 bg-black/60 backdrop-blur-sm">
                      <p className="text-[10px] font-mono text-white truncate">{item.timestamp}</p>
                    </div>
                    {/* Share icon on item top-left */}
                    <button 
                      onClick={(e) => handleSharePhoto(item.url, e)}
                      className="absolute top-2 left-2 p-2 bg-[#14707f]/80 hover:bg-[#14707f] rounded-lg text-white shadow active:scale-95 transition-all"
                      title="Compartilhar imagem"
                    >
                      <Share2 size={16} />
                    </button>
                    {/* Trash icon on item top-right */}
                    <button 
                      onClick={(e) => { e.stopPropagation(); handleDeletePhoto(item.id); }}
                      className="absolute top-2 right-2 p-2 bg-red-500/80 hover:bg-red-600 rounded-lg text-white shadow active:scale-95 transition-transform"
                      title="Excluir imagem"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {selectedImage && (
            <div className="fixed inset-0 z-[300] bg-black flex flex-col items-center justify-center p-4">
              <button 
                onClick={() => setSelectedImage(null)}
                className="absolute top-6 right-6 p-3 bg-white/10 backdrop-blur-md rounded-full text-white"
              >
                <X size={24} />
              </button>
              <img src={selectedImage} className="max-w-full max-h-[80vh] rounded-xl shadow-2xl" alt="Foto ampliada" />
              <div className="mt-8 flex gap-4">
                <button 
                  onClick={() => handleSharePhoto(selectedImage)}
                  className="px-6 py-3 bg-[#14707f] hover:bg-[#14707f] text-white font-extrabold uppercase tracking-wide rounded-xl flex items-center gap-2 shadow-md active:scale-95 transition-all"
                >
                  <Share2 size={20} /> Compartilhar
                </button>
                <button 
                  onClick={async () => {
                    try {
                      const response = await fetch(selectedImage);
                      const blob = await response.blob();
                      const objectUrl = URL.createObjectURL(blob);
                      
                      const link = document.createElement('a');
                      link.download = `FOTO_${Date.now()}.jpeg`;
                      link.href = objectUrl;
                      document.body.appendChild(link);
                      link.click();
                      document.body.removeChild(link);
                      
                      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
                    } catch (e) {
                      console.error("Gallery download fallback:", e);
                      const link = document.createElement('a');
                      link.download = `FOTO_${Date.now()}.jpeg`;
                      link.href = selectedImage;
                      link.click();
                    }
                  }}
                  className="px-6 py-3 bg-military-300 hover:bg-military-200 text-military-950 font-bold rounded-xl flex items-center gap-2 active:scale-95 transition-transform"
                >
                  <Download size={20} /> Baixar Foto
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {showSettings && (
        <div className="fixed inset-0 z-[100] bg-military-900/95 backdrop-blur-md p-6 overflow-y-auto text-military-100">
          <div className="flex items-center justify-between mb-8">
            <div className="flex items-center gap-2">
              <SettingsIcon className="w-5 h-5 text-military-300" />
              <h2 className="text-xl font-bold uppercase tracking-tight">AJUSTES DA CÂMERA</h2>
            </div>
            <button
              onClick={() => setShowSettings(false)}
              aria-label="Fechar ajustes da câmera"
              title="Fechar ajustes"
              className="w-11 h-11 shrink-0 bg-military-300 hover:bg-military-350 text-white rounded-full shadow-lg flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
            >
              <X className="w-6 h-6" strokeWidth={2.5} />
            </button>
          </div>

          <div className="space-y-8">
            <div className="space-y-3">
              <label className="text-[10px] font-bold text-military-400 uppercase tracking-widest flex items-center gap-2">
                <MapPin size={10} /> Formato Coordenada
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['DMS', 'UTM'] as CoordFormat[]).map(f => (
                  <button
                    key={f}
                    onClick={() => setSettings({ ...settings, coordFormat: f })}
                    className={`py-3 rounded-xl border-2 font-bold transition-all ${
                      settings.coordFormat === f ? 'bg-military-300 text-military-950 border-military-300' : 'bg-military-800 border-military-700 text-military-400'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <label className="text-[10px] font-bold text-military-400 uppercase tracking-widest flex items-center gap-2">
                <Type size={10} /> Tamanho da Fonte
              </label>
              <div className="grid grid-cols-3 gap-2">
                {FONT_SIZE_OPTIONS.map(({ value, label }) => (
                  <button
                    key={value}
                    onClick={() => setSettings({ ...settings, fontSize: value })}
                    className={`py-3 rounded-xl border-2 font-bold text-xs transition-all ${
                      settings.fontSize === value ? 'bg-military-300 text-military-950 border-military-300' : 'bg-military-800 border-military-700 text-military-400'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <label className="text-[10px] font-bold text-military-400 uppercase tracking-widest flex items-center gap-2">
                 Legenda Personalizada
              </label>
              <input 
                type="text"
                value={settings.customText}
                onChange={(e) => setSettings({ ...settings, customText: e.target.value })}
                className="w-full bg-military-800 border-2 border-military-700 rounded-xl px-4 py-3 focus:outline-none focus:border-military-500"
              />
            </div>

            <div className="space-y-3">
              <label className="text-[10px] font-bold text-military-400 uppercase tracking-widest">
                Posição das Informações
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(['TopLeft', 'TopRight', 'BottomLeft', 'BottomRight'] as InfoPosition[]).map(p => (
                  <button
                    key={p}
                    onClick={() => setSettings({ ...settings, position: p })}
                    className={`py-3 rounded-xl border-2 font-bold text-[10px] transition-all ${
                      settings.position === p ? 'bg-military-300 text-military-950 border-military-300' : 'bg-military-800 border-military-700 text-military-400'
                    }`}
                  >
                    {p === 'TopLeft' && 'SUP. ESQUERDO'}
                    {p === 'TopRight' && 'SUP. DIREITO'}
                    {p === 'BottomLeft' && 'INF. ESQUERDO'}
                    {p === 'BottomRight' && 'INF. DIREITO'}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between p-4 bg-military-800 rounded-2xl border border-military-700">
              <div className="flex items-center gap-3">
                <Eye className="w-5 h-5 text-military-400" />
                <span className="font-bold text-sm">Exibir Data e Hora</span>
              </div>
              <button 
                onClick={() => setSettings({ ...settings, showDateTime: !settings.showDateTime })}
                className={`w-12 h-6 rounded-full relative transition-colors ${settings.showDateTime ? 'bg-military-300' : 'bg-military-700'}`}
              >
                <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-all ${settings.showDateTime ? 'right-1' : 'left-1'}`} />
              </button>
            </div>

            <button 
              onClick={() => {
                try {
                  localStorage.setItem('bpa_camera_settings', JSON.stringify(settings));
                } catch (e) {
                  console.warn("localStorage setItem failed:", e);
                  setGalleryError('Não foi possível salvar os ajustes da câmera neste aparelho (armazenamento cheio ou indisponível).');
                }
                setShowSettings(false);
              }}
              className="w-full py-4 bg-military-300 text-military-950 font-black rounded-2xl shadow-xl flex items-center justify-center gap-2"
            >
              <Check size={20} /> SALVAR CONFIGURAÇÕES
            </button>
          </div>
        </div>
      )}

      {/* High-Fidelity Custom Share Drawer */}
      {sharingPhotoUrl && (
        <div 
          className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[400] flex items-end justify-center transition-all duration-300 animate-fade-in"
          onClick={() => setSharingPhotoUrl(null)}
        >
          <div 
            className="bg-military-800 border-t border-military-750 rounded-t-[2.5rem] w-full max-w-md p-6 pb-8 text-military-100 shadow-2xl transition-transform duration-300 transform translate-y-0"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Pull tab handle */}
            <div className="w-12 h-1 bg-military-700 rounded-full mx-auto mb-5" />
            
            {/* Header */}
            <div className="flex justify-between items-center mb-5">
              <h3 className="text-base font-black tracking-tight text-military-100 uppercase">Compartilhar imagem</h3>
              <button 
                onClick={() => setSharingPhotoUrl(null)}
                className="p-1.5 bg-military-900 hover:bg-military-850 text-military-400 rounded-full transition-all"
              >
                <X size={16} />
              </button>
            </div>

            {/* Info card of photo */}
            <div className="bg-military-900 border border-military-750 rounded-2xl p-3 flex items-center gap-3.5 mb-6">
              <div className="relative w-12 h-12 bg-black rounded-xl overflow-hidden border border-zinc-700 flex-shrink-0">
                <img src={sharingPhotoUrl} className="w-full h-full object-cover" alt="Compartilhamento" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-military-100 truncate">Foto Georreferenciada</p>
                <p className="text-[10px] font-mono text-military-400 mt-0.5">FOTO_GEORREFERENCIADA.jpeg</p>
              </div>
            </div>

            {/* Subtitle */}
            <p className="text-[10px] font-bold text-military-400 uppercase tracking-widest mb-4">Enviar Diretamente para</p>

            {/* Grid of Apps (Simulated Native Experience) */}
            <div className="grid grid-cols-4 gap-y-5 gap-x-2 mb-6 pb-6 border-b border-zinc-800/60">
              {[
                { name: 'WhatsApp', color: '#25D366', icon: '💬', url: 'whatsapp://send' },
                { name: 'Telegram', color: '#0088cc', icon: '✈️', url: 'tg://msg' },
                { name: 'Compart. rápido', color: '#0066ff', icon: '⚡' },
                { name: 'Gmail', color: '#EA4335', icon: '✉️', url: 'mailto:' },
                { name: 'Instagram', color: '#E1306C', icon: '📸' },
                { name: 'Bluetooth', color: '#0082FC', icon: '📡' },
                { name: 'Mensagens', color: '#0b84ff', icon: '💬' },
                { name: 'Google Drive', color: '#34A853', icon: '📁' },
              ].map((app) => (
                <button
                  key={app.name}
                  onClick={async () => {
                    await copyImageToClipboard(sharingPhotoUrl);
                    if (app.url) {
                      setTimeout(() => {
                        window.open(app.url, '_blank');
                      }, 1000);
                    }
                  }}
                  className="flex flex-col items-center gap-1.5 group active:scale-95 transition-transform"
                >
                  <div 
                    style={{ backgroundColor: `${app.color}20`, borderColor: `${app.color}35` }}
                    className="w-12 h-12 rounded-2xl flex items-center justify-center text-xl border transition-all group-hover:scale-105"
                  >
                    <span className="filter drop-shadow-sm">{app.icon}</span>
                  </div>
                  <span className="text-[10px] text-military-400 font-bold text-center truncate w-full">{app.name}</span>
                </button>
              ))}
            </div>

            {/* Direct Tactical Actions */}
            <div className="space-y-3">
              {/* Copy button */}
              <button
                onClick={() => {
                  copyImageToClipboard(sharingPhotoUrl);
                }}
                className="w-full flex items-center gap-3 px-4 py-3 bg-military-900 hover:bg-military-850 text-military-100 rounded-2xl border border-military-750 text-sm font-bold active:scale-[0.98] transition-all"
              >
                <Copy size={16} className="text-sky-700" />
                <div className="text-left min-w-0 flex-1">
                  <p className="text-xs font-black">Copiar Imagem</p>
                  <p className="text-[10px] text-military-400 font-normal">Copia para colar no WhatsApp ou Telegram</p>
                </div>
              </button>

              {/* New Tab button */}
              <button
                onClick={() => {
                  const newWindow = window.open();
                  if (newWindow) {
                    newWindow.document.write(`<img src="${sharingPhotoUrl}" style="max-width:100%; height:auto; display:block; margin:20px auto; border-radius:12px; box-shadow:0 10px 25px rgba(0,0,0,0.5);" />`);
                    newWindow.document.title = "Foto Georreferenciada";
                    newWindow.document.body.style.backgroundColor = "#000000";
                    newWindow.document.body.style.margin = "0";
                    newWindow.document.body.style.padding = "10px";
                  } else {
                    setToastMsg("Bloqueador de popups ativo. Permita popups para abrir a imagem.");
                  }
                }}
                className="w-full flex items-center gap-3 px-4 py-3 bg-military-900 hover:bg-military-850 text-military-100 rounded-2xl border border-military-750 text-sm font-bold active:scale-[0.98] transition-all"
              >
                <ExternalLink size={16} className="text-teal-400" />
                <div className="text-left min-w-0 flex-1">
                  <p className="text-xs font-black">Abrir em Nova Guia</p>
                  <p className="text-[10px] text-military-400 font-normal">Ativa o menu de compartilhamento nativo do sistema</p>
                </div>
              </button>

              {/* Direct Download button */}
              <button
                onClick={async () => {
                  try {
                    const response = await fetch(sharingPhotoUrl);
                    const blob = await response.blob();
                    const objectUrl = URL.createObjectURL(blob);
                    
                    const link = document.createElement('a');
                    link.download = `FOTO_${Date.now()}.jpeg`;
                    link.href = objectUrl;
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                    
                    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
                    setToastMsg("Imagem baixada com sucesso!");
                  } catch (err) {
                    console.error(err);
                    const link = document.createElement('a');
                    link.download = `FOTO_${Date.now()}.jpeg`;
                    link.href = sharingPhotoUrl;
                    link.click();
                    setToastMsg("Imagem baixada com sucesso!");
                  }
                }}
                className="w-full flex items-center gap-3 px-4 py-3 bg-military-900 hover:bg-military-850 text-military-100 rounded-2xl border border-military-750 text-sm font-bold active:scale-[0.98] transition-all"
              >
                <Download size={16} className="text-emerald-400" />
                <div className="text-left min-w-0 flex-1">
                  <p className="text-xs font-black">Baixar Foto</p>
                  <p className="text-[10px] text-military-400 font-normal">Salva a foto no dispositivo</p>
                </div>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
