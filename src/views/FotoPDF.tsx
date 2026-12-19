import { useState, useRef, useEffect, useCallback, ChangeEvent, PointerEvent } from 'react';
import {
  FileImage,
  Upload,
  FileText,
  Download,
  Trash2,
  Camera,
  RotateCcw,
  RotateCw,
  Plus,
  Minus,
  Check,
  X,
  Share2,
  Maximize,
  ChevronLeft,
  ChevronUp,
  ChevronDown,
  Crop,
  Pencil,
  RectangleVertical,
  RectangleHorizontal
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import {
  computeFotoPdfLayout,
  resolveFotoPdfOrientation,
  isFotoPdfOrientation,
  jpegExifOrientation,
  stripJpegApp1Segments,
  FOTO_PDF_MAX_DIMENSION_PX,
  FOTO_PDF_JPEG_QUALITY,
  type FotoPdfOrientation,
} from '../utils/fotoPdf';
import { isNativeApp } from '../utils/native';
import {
  getCameraStream, cameraErrorMessage, shareOrDownloadFile, fileDeliveryMessage, isIOS,
} from '../utils/iosCompat';

interface FotoPDFProps {
  onBack: () => void;
}

type Mode = 'selection' | 'camera' | 'review' | 'pdf';

interface PdfSheet {
  id: string;
  slotCount: 1 | 2;
  photos: string[];
  // Orientação da folha escolhida pelo usuário (Retrato/Paisagem), por folha.
  // Ausente = automática/sugerida pelo formato da foto (e rascunhos antigos
  // sem o campo continuam abrindo com o comportamento de antes).
  orientation?: FotoPdfOrientation;
}

const makeSheetId = () => `sheet_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

// --- Draft persistence (IndexedDB: BpaFotoPdfDB / draft) ---
// The sheets array (photo dataURLs included) is saved automatically on every
// change and restored when the module reopens, so closing the app no longer
// loses the document being assembled. Writes resolve only when the
// transaction completes, so failures can be reported to the user.
const DRAFT_DB_NAME = 'BpaFotoPdfDB';
const DRAFT_STORE = 'draft';
const DRAFT_KEY = 'current';

interface DraftRecord {
  key: string;
  sheets: PdfSheet[];
  updatedAt: number;
}

function openDraftDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB indisponível neste navegador.'));
      return;
    }
    const request = indexedDB.open(DRAFT_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DRAFT_STORE)) {
        db.createObjectStore(DRAFT_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Erro ao abrir o banco do rascunho.'));
  });
}

async function idbDraftLoad(): Promise<PdfSheet[] | null> {
  const db = await openDraftDb();
  try {
    const record = await new Promise<DraftRecord | undefined>((resolve, reject) => {
      const request = db.transaction(DRAFT_STORE, 'readonly').objectStore(DRAFT_STORE).get(DRAFT_KEY);
      request.onsuccess = () => resolve(request.result as DraftRecord | undefined);
      request.onerror = () => reject(request.error ?? new Error('Erro ao ler o rascunho.'));
    });
    if (!record || !Array.isArray(record.sheets)) return null;
    // Validate the restored shape; drop anything malformed instead of breaking.
    const sheets: PdfSheet[] = [];
    for (const sheet of record.sheets) {
      if (!sheet || !Array.isArray(sheet.photos)) continue;
      const photos = sheet.photos.filter((photo): photo is string => typeof photo === 'string');
      if (photos.length === 0) continue;
      sheets.push({
        id: typeof sheet.id === 'string' && sheet.id ? sheet.id : makeSheetId(),
        slotCount: sheet.slotCount === 2 ? 2 : 1,
        photos,
        ...(isFotoPdfOrientation(sheet.orientation) ? { orientation: sheet.orientation } : {}),
      });
    }
    return sheets;
  } finally {
    db.close();
  }
}

async function idbDraftSave(sheets: PdfSheet[]): Promise<void> {
  const db = await openDraftDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DRAFT_STORE, 'readwrite');
      const store = tx.objectStore(DRAFT_STORE);
      if (sheets.length === 0) {
        store.delete(DRAFT_KEY);
      } else {
        const record: DraftRecord = { key: DRAFT_KEY, sheets, updatedAt: Date.now() };
        store.put(record);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Erro ao salvar o rascunho.'));
      tx.onabort = () => reject(tx.error ?? new Error('Gravação do rascunho cancelada.'));
    });
  } finally {
    db.close();
  }
}

const getDefaultPdfName = () => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `Documento_BPA_${y}-${m}-${day}`;
};

const sanitizePdfFileName = (raw: string): string => {
  const cleaned = raw
    .trim()
    .replace(/\.pdf$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim();
  return `${cleaned || 'Documento_BPA'}.pdf`;
};

const loadImage = (src: string): Promise<HTMLImageElement> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = src;
  });
};

const dataUrlToBytes = (dataUrl: string): Uint8Array | null => {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  try {
    const binary = atob(dataUrl.slice(commaIdx + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
};

const jpegBytesToDataUrl = (bytes: Uint8Array): string => {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:image/jpeg;base64,${btoa(binary)}`;
};

// Importação mantendo a qualidade: um JPEG já dentro do tamanho aceito e com
// orientação normal é guardado como veio (sem recompressão; só saem os
// metadados EXIF/XMP, que podem trazer GPS). Recodifica em canvas apenas
// quando precisa: foto maior que o teto (evita travar aparelhos fracos),
// EXIF indicando giro (o jsPDF embute o JPEG como está e ignoraria o giro)
// ou outro formato (PNG/WebP/HEIC...). A recodificação é em alta resolução
// e qualidade JPEG alta, para a foto preencher a folha do PDF nítida.
const resizeImageFile = (
  file: File,
  maxDim = FOTO_PDF_MAX_DIMENSION_PX,
  quality = FOTO_PDF_JPEG_QUALITY,
): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const src = e.target?.result as string;
      if (!src) return reject(new Error('Erro ao carregar arquivo'));
      const img = new Image();
      img.onload = () => {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;

        const isJpeg = /^data:image\/jpe?g;/i.test(src);
        if (isJpeg && width <= maxDim && height <= maxDim) {
          const bytes = dataUrlToBytes(src);
          const exifOrientation = bytes ? jpegExifOrientation(bytes) : null;
          if (bytes && (exifOrientation === null || exifOrientation === 1)) {
            resolve(jpegBytesToDataUrl(stripJpegApp1Segments(bytes)));
            return;
          }
        }

        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Não foi possível processar a imagem neste aparelho.'));
        // Fundo branco: PNG com transparência não vira preto no JPEG.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      // Formato que o navegador não decodifica (ex.: arquivo HEIC vindo
      // de Arquivos num aparelho sem suporte) não entra disfarçado de
      // JPEG no PDF: a importação avisa e as demais fotos continuam.
      img.onerror = () => reject(new Error(`Formato de imagem não suportado: ${file.name}`));
      img.src = src;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
};

// Alternância Retrato/Paisagem de uma folha, no mesmo padrão visual do
// seletor 1 Foto/2 Fotos (fundo branco, ativo azul-petróleo com texto branco).
function SheetOrientationToggle({
  value,
  onChange,
}: {
  value: FotoPdfOrientation;
  onChange: (orientation: FotoPdfOrientation) => void;
}) {
  const options: { orientation: FotoPdfOrientation; label: string; Icon: typeof RectangleVertical }[] = [
    { orientation: 'portrait', label: 'Retrato', Icon: RectangleVertical },
    { orientation: 'landscape', label: 'Paisagem', Icon: RectangleHorizontal },
  ];
  return (
    <div
      className="inline-flex rounded-xl bg-white border border-military-700 p-0.5 shadow-xs"
      role="group"
      aria-label="Orientação da folha"
    >
      {options.map(({ orientation, label, Icon }) => (
        <button
          key={orientation}
          type="button"
          aria-pressed={value === orientation}
          onClick={() => onChange(orientation)}
          className={`px-2.5 py-1 rounded-lg font-mono text-[10px] font-black uppercase transition-all cursor-pointer flex items-center gap-1 ${
            value === orientation
              ? 'bg-[#14707f] text-white shadow-xs'
              : 'text-military-200 hover:bg-military-850'
          }`}
          title={`Folha em ${label}`}
        >
          <Icon size={12} /> {label}
        </button>
      ))}
    </div>
  );
}

export default function FotoPDF({ onBack }: FotoPDFProps) {
  const [sheets, setSheets] = useState<PdfSheet[]>([]);
  const [mode, setMode] = useState<Mode>('selection');
  const [currentPhoto, setCurrentPhoto] = useState<string | null>(null);
  const [pendingTargetSheetId, setPendingTargetSheetId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [hasPermission, setHasPermission] = useState<boolean | null>(null);
  const [generatedPdfUrl, setGeneratedPdfUrl] = useState<string | null>(null);
  // Blob guardado para compartilhar/baixar sem fetch (gesto preservado no Safari).
  const generatedPdfBlobRef = useRef<Blob | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [pdfDeliveryMsg, setPdfDeliveryMsg] = useState<string | null>(null);
  const [pdfFileName, setPdfFileName] = useState<string>(getDefaultPdfName);
  const [draftError, setDraftError] = useState<string | null>(null);
  // Saving only starts after the saved draft has been loaded, so the initial
  // empty state can never overwrite a draft from a previous session.
  const [draftHydrated, setDraftHydrated] = useState(false);
  // Dimensões naturais das fotos das folhas (chave "sheetId:índice"), só para
  // mostrar a orientação efetiva quando ela é automática/sugerida.
  const [photoDims, setPhotoDims] = useState<
    Record<string, { src: string; width: number; height: number }>
  >({});

  // Detail modal state
  const [selectedPhotoLoc, setSelectedPhotoLoc] = useState<{ sheetId: string; photoIdx: number } | null>(null);

  // Interactive crop editor state
  const [cropTarget, setCropTarget] = useState<
    { type: 'sheet'; sheetId: string; photoIdx: number; src: string } | { type: 'review'; src: string } | null
  >(null);
  const [cropBox, setCropBox] = useState<{ x: number; y: number; w: number; h: number }>({
    x: 0.05,
    y: 0.05,
    w: 0.9,
    h: 0.9,
  });

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const slotFileInputRef = useRef<HTMLInputElement>(null);
  const slotTargetSheetRef = useRef<string | null>(null);
  // Serializes draft writes so a slow write can never overwrite a newer one.
  const draftSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const draftClearedRef = useRef(false);
  const draftErrorIsSaveRef = useRef(false);
  // The initial (empty) sheets array / last array queued for saving: the
  // autosave only writes real changes, so an unreadable saved draft is never
  // deleted by the initial empty state, photos added while the draft was
  // still loading are saved, and emptying the document later (a new array)
  // still deletes the draft as intended.
  const initialSheetsRef = useRef<PdfSheet[] | null>(null);
  if (initialSheetsRef.current === null) initialSheetsRef.current = sheets;
  const draftBaselineRef = useRef<PdfSheet[] | null>(null);
  const cropImgRef = useRef<HTMLImageElement>(null);
  const cropDragRef = useRef<{
    mode: 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e';
    startX: number;
    startY: number;
    startBox: { x: number; y: number; w: number; h: number };
    rectW: number;
    rectH: number;
  } | null>(null);

  // Restore the saved draft once, on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const restored = await idbDraftLoad();
        if (!cancelled && restored && restored.length > 0 && !draftClearedRef.current) {
          // Merge instead of overwriting anything added while loading.
          setSheets(prev => (prev.length === 0 ? restored : [...restored, ...prev]));
        }
      } catch (e) {
        console.error('Erro ao restaurar o rascunho (IndexedDB):', e);
        if (!cancelled) {
          draftErrorIsSaveRef.current = false;
          setDraftError('Não foi possível restaurar o rascunho salvo neste aparelho. Se havia um documento em montagem, ele pode não ter sido recuperado.');
        }
      } finally {
        if (!cancelled) {
          draftBaselineRef.current = initialSheetsRef.current;
          setDraftHydrated(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Autosave the draft on every change (empty sheets delete the draft, which
  // is what "Limpar e Novo Documento" and removing the last photo rely on).
  useEffect(() => {
    if (!draftHydrated) return;
    if (sheets === draftBaselineRef.current) return;
    const snapshot = sheets;
    draftBaselineRef.current = snapshot;
    draftSaveChainRef.current = draftSaveChainRef.current
      .catch(() => undefined)
      .then(() => idbDraftSave(snapshot))
      .then(() => {
        // A successful save clears only save errors, not the restore warning.
        if (draftErrorIsSaveRef.current) {
          draftErrorIsSaveRef.current = false;
          setDraftError(null);
        }
      })
      .catch(e => {
        console.error('Erro ao salvar o rascunho (IndexedDB):', e);
        draftErrorIsSaveRef.current = true;
        setDraftError('Não foi possível salvar o rascunho neste aparelho (armazenamento cheio ou indisponível). O documento continua na tela, mas pode se perder ao fechar o aplicativo — gere o PDF ou libere espaço no aparelho.');
      });
  }, [sheets, draftHydrated]);

  // Mede as fotos das folhas (para a orientação automática) e descarta
  // medidas de folhas/fotos que saíram do documento.
  const photoDimsRef = useRef(photoDims);
  useEffect(() => {
    photoDimsRef.current = photoDims;
  }, [photoDims]);
  useEffect(() => {
    let cancelled = false;
    const validKeys = new Set<string>();
    sheets.forEach(sheet => {
      sheet.photos.forEach((src, photoIdx) => {
        const key = `${sheet.id}:${photoIdx}`;
        validKeys.add(key);
        if (photoDimsRef.current[key]?.src === src) return;
        loadImage(src)
          .then(img => {
            if (cancelled) return;
            setPhotoDims(prev =>
              prev[key]?.src === src
                ? prev
                : {
                    ...prev,
                    [key]: {
                      src,
                      width: img.naturalWidth || img.width,
                      height: img.naturalHeight || img.height,
                    },
                  },
            );
          })
          .catch(() => undefined);
      });
    });
    setPhotoDims(prev => {
      const staleKeys = Object.keys(prev).filter(key => !validKeys.has(key));
      if (staleKeys.length === 0) return prev;
      const next = { ...prev };
      staleKeys.forEach(key => delete next[key]);
      return next;
    });
    return () => {
      cancelled = true;
    };
  }, [sheets]);

  // Orientação que a folha terá no PDF: escolha do usuário ou, sem escolha,
  // a sugerida pelo formato da foto (2 fotos = Retrato, como antes).
  const effectiveSheetOrientation = (sheet: PdfSheet): FotoPdfOrientation => {
    const firstSrc = sheet.photos[0];
    const firstDims = photoDims[`${sheet.id}:0`];
    return resolveFotoPdfOrientation(
      sheet.photos.length,
      firstDims?.src === firstSrc ? firstDims : null,
      sheet.orientation,
    );
  };

  const handleSetSheetOrientation = (sheetId: string, orientation: FotoPdfOrientation) => {
    setSheets(prev =>
      prev.map(s => (s.id === sheetId && s.orientation !== orientation ? { ...s, orientation } : s)),
    );
  };

  const appendPhotosToSheets = useCallback((newPhotos: string[], targetSheetId: string | null) => {
    if (newPhotos.length === 0) return;
    setSheets(prev => {
      const updated = prev.map(s => ({ ...s, photos: [...s.photos] }));
      let remaining = [...newPhotos];

      if (targetSheetId) {
        const target = updated.find(s => s.id === targetSheetId);
        if (target && target.photos.length < 2) {
          target.slotCount = 2;
          target.photos.push(remaining[0]);
          remaining = remaining.slice(1);
        }
      }

      for (const p of remaining) {
        updated.push({
          id: makeSheetId(),
          slotCount: 1,
          photos: [p],
        });
      }
      return updated;
    });
  }, []);

  const handleGalleryImport = (e: ChangeEvent<HTMLInputElement>, targetSheetId: string | null = null) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const fileList = Array.from(files) as File[];
    // Limpar o seletor já: escolher o mesmo arquivo de novo (ex.: após
    // excluir a folha) precisa disparar a importação outra vez.
    e.target.value = '';
    const readPromises = fileList.map((file: File) => resizeImageFile(file));

    // Uma foto ruim não derruba as outras: importa as boas e avisa as
    // que falharam, em vez de falhar em silêncio.
    Promise.allSettled(readPromises)
      .then(results => {
        const base64Images = results
          .filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled')
          .map(r => r.value);
        const failedCount = results.length - base64Images.length;
        if (base64Images.length > 0) {
          appendPhotosToSheets(base64Images, targetSheetId);
        }
        if (failedCount > 0) {
          draftErrorIsSaveRef.current = false;
          setDraftError(
            `${failedCount} ${failedCount === 1 ? 'foto não pôde ser importada' : 'fotos não puderam ser importadas'} `
            + '(formato não suportado neste aparelho). '
            + (base64Images.length > 0
              ? 'As demais foram adicionadas ao documento.'
              : 'Nenhuma foto foi adicionada; tente JPEG ou PNG da galeria.'),
          );
        }
        slotTargetSheetRef.current = null;
      })
      .catch(err => {
        console.error('Erro ao importar imagens da galeria:', err);
        draftErrorIsSaveRef.current = false;
        setDraftError('Não foi possível importar as fotos selecionadas. Tente de novo.');
        slotTargetSheetRef.current = null;
      });
  };

  // Start/Stop Camera, com recuperação ao voltar ao aplicativo: no
  // iPhone/Android o stream pode morrer ou congelar em segundo plano;
  // ao retornar, se a track não estiver viva ou o vídeo estiver
  // pausado, reacende a câmera em vez de capturar quadro congelado.
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const [cameraRestartNonce, setCameraRestartNonce] = useState(0);
  useEffect(() => {
    if (mode !== 'camera') return;
    let cancelled = false;
    let activeStream: MediaStream | null = null;
    async function startCamera() {
      try {
        const stream = await getCameraStream(1920, 1080);
        if (cancelled) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        activeStream = stream;
        cameraStreamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(err => console.error('Video play error:', err));
        }
        setHasPermission(true);
        setCameraError(null);
      } catch (err) {
        if (cancelled) return;
        console.error(err);
        setCameraError(cameraErrorMessage(err));
        setHasPermission(false);
      }
    }
    void startCamera();

    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      const stream = cameraStreamRef.current;
      const track = stream?.getVideoTracks()[0];
      const video = videoRef.current;
      if (!track || track.readyState !== 'live' || track.muted) {
        setCameraRestartNonce(n => n + 1);
      } else if (video && video.paused) {
        video.play().catch(() => setCameraRestartNonce(n => n + 1));
      }
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('pageshow', onReturn);
    window.addEventListener('focus', onReturn);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('pageshow', onReturn);
      window.removeEventListener('focus', onReturn);
      if (activeStream) {
        activeStream.getTracks().forEach(track => track.stop());
        if (cameraStreamRef.current === activeStream) cameraStreamRef.current = null;
      }
    };
  }, [mode, cameraRestartNonce]);

  const handleTakePhoto = useCallback(() => {
    if (!videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // Sem quadro real e vivo não captura (nada de foto preta/congelada
    // disfarçada): avisa e reacende a câmera.
    const track = cameraStreamRef.current?.getVideoTracks()[0];
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2
      || (track && (track.readyState !== 'live' || track.muted))) {
      setCameraError('A câmera ainda não respondeu ou congelou ao voltar ao aplicativo. Aguarde um instante e tente capturar de novo.');
      setHasPermission(false);
      setCameraRestartNonce(n => n + 1);
      return;
    }

    const width = video.videoWidth;
    const height = video.videoHeight;
    canvas.width = width;
    canvas.height = height;

    if (zoom > 1) {
      const zoomedWidth = width / zoom;
      const zoomedHeight = height / zoom;
      const sx = (width - zoomedWidth) / 2;
      const sy = (height - zoomedHeight) / 2;
      ctx.drawImage(video, sx, sy, zoomedWidth, zoomedHeight, 0, 0, width, height);
    } else {
      ctx.drawImage(video, 0, 0);
    }

    const dataUrl = canvas.toDataURL('image/jpeg', FOTO_PDF_JPEG_QUALITY);
    setCurrentPhoto(dataUrl);
    setMode('review');
  }, [zoom]);

  const handleSavePhoto = () => {
    if (currentPhoto) {
      appendPhotosToSheets([currentPhoto], pendingTargetSheetId);
      setCurrentPhoto(null);
      setPendingTargetSheetId(null);
      setMode('selection');
    }
  };

  const rotateImage = (direction: 'left' | 'right') => {
    if (!currentPhoto) return;
    const imgObj = new Image();
    imgObj.onload = () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      canvas.width = imgObj.height;
      canvas.height = imgObj.width;

      if (direction === 'right') {
        ctx.translate(canvas.width, 0);
        ctx.rotate(Math.PI / 2);
      } else {
        ctx.translate(0, canvas.height);
        ctx.rotate(-Math.PI / 2);
      }

      ctx.drawImage(imgObj, 0, 0);
      const rotatedDataUrl = canvas.toDataURL('image/jpeg', FOTO_PDF_JPEG_QUALITY);
      setCurrentPhoto(rotatedDataUrl);
    };
    imgObj.src = currentPhoto;
  };

  const handleRotateSheetPhoto = (sheetId: string, photoIdx: number, direction: 'left' | 'right') => {
    const targetSheet = sheets.find(s => s.id === sheetId);
    const targetImg = targetSheet?.photos[photoIdx];
    if (!targetImg) return;

    const imgObj = new Image();
    imgObj.onload = () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      canvas.width = imgObj.height;
      canvas.height = imgObj.width;

      if (direction === 'right') {
        ctx.translate(canvas.width, 0);
        ctx.rotate(Math.PI / 2);
      } else {
        ctx.translate(0, canvas.height);
        ctx.rotate(-Math.PI / 2);
      }

      ctx.drawImage(imgObj, 0, 0);
      const rotatedDataUrl = canvas.toDataURL('image/jpeg', FOTO_PDF_JPEG_QUALITY);

      setSheets(prev =>
        prev.map(s => {
          if (s.id !== sheetId) return s;
          const nextPhotos = [...s.photos];
          nextPhotos[photoIdx] = rotatedDataUrl;
          return { ...s, photos: nextPhotos };
        })
      );
    };
    imgObj.src = targetImg;
  };

  const handleDeleteSheetPhoto = (sheetId: string, photoIdx: number) => {
    setSheets(prev => {
      const next: PdfSheet[] = [];
      for (const s of prev) {
        if (s.id !== sheetId) {
          next.push(s);
          continue;
        }
        const remainingPhotos = s.photos.filter((_, idx) => idx !== photoIdx);
        if (remainingPhotos.length === 0) {
          // If sheet becomes empty, remove sheet
          continue;
        }
        next.push({
          ...s,
          photos: remainingPhotos,
        });
      }
      return next;
    });

    if (selectedPhotoLoc?.sheetId === sheetId && selectedPhotoLoc?.photoIdx === photoIdx) {
      setSelectedPhotoLoc(null);
    }
  };

  const handleSetSheetSlotCount = (sheetId: string, targetCount: 1 | 2) => {
    setSheets(prev => {
      const idx = prev.findIndex(s => s.id === sheetId);
      if (idx === -1) return prev;
      const current = prev[idx];
      if (current.slotCount === targetCount && (targetCount === 1 || current.photos.length === 2)) {
        return prev;
      }

      const next = prev.map(s => ({ ...s, photos: [...s.photos] }));

      if (targetCount === 2) {
        // Pull photo from immediate next 1-photo sheet if available so pairing existing photos takes 1 tap
        const nextSheet = next[idx + 1];
        if (current.photos.length === 1 && nextSheet && nextSheet.photos.length === 1) {
          next[idx] = {
            ...next[idx],
            slotCount: 2,
            photos: [current.photos[0], nextSheet.photos[0]],
          };
          next.splice(idx + 1, 1);
        } else {
          next[idx] = {
            ...next[idx],
            slotCount: 2,
          };
        }
        return next;
      }

      // Switching back to 1 photo per page: split 2nd photo into its own sheet immediately after
      if (current.photos.length === 2) {
        const secondPhoto = current.photos[1];
        next[idx] = {
          ...next[idx],
          slotCount: 1,
          photos: [current.photos[0]],
        };
        next.splice(idx + 1, 0, {
          id: makeSheetId(),
          slotCount: 1,
          photos: [secondPhoto],
          // A folha nova herda a orientação que o usuário tinha escolhido.
          ...(current.orientation ? { orientation: current.orientation } : {}),
        });
      } else {
        next[idx] = {
          ...next[idx],
          slotCount: 1,
        };
      }
      return next;
    });
  };

  const handleMoveSheet = (idx: number, direction: 'up' | 'down') => {
    setSheets(prev => {
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const updated = [...prev];
      const temp = updated[idx];
      updated[idx] = updated[targetIdx];
      updated[targetIdx] = temp;
      return updated;
    });
  };

  const openCropForSheetPhoto = (sheetId: string, photoIdx: number) => {
    const src = sheets.find(s => s.id === sheetId)?.photos[photoIdx];
    if (!src) return;
    setCropBox({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 });
    setCropTarget({ type: 'sheet', sheetId, photoIdx, src });
  };

  const openCropForReview = () => {
    if (!currentPhoto) return;
    setCropBox({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 });
    setCropTarget({ type: 'review', src: currentPhoto });
  };

  const rotateCropTarget = (direction: 'left' | 'right') => {
    if (!cropTarget) return;
    const imgObj = new Image();
    imgObj.onload = () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      canvas.width = imgObj.height;
      canvas.height = imgObj.width;

      if (direction === 'right') {
        ctx.translate(canvas.width, 0);
        ctx.rotate(Math.PI / 2);
      } else {
        ctx.translate(0, canvas.height);
        ctx.rotate(-Math.PI / 2);
      }

      ctx.drawImage(imgObj, 0, 0);
      const rotatedDataUrl = canvas.toDataURL('image/jpeg', FOTO_PDF_JPEG_QUALITY);
      setCropBox({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 });
      setCropTarget(prev => (prev ? { ...prev, src: rotatedDataUrl } : null));
    };
    imgObj.src = cropTarget.src;
  };

  const handleCropPointerDown = (
    e: PointerEvent<HTMLDivElement>,
    mode: 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e'
  ) => {
    e.stopPropagation();
    e.preventDefault();
    const imgEl = cropImgRef.current;
    if (!imgEl) return;
    const rect = imgEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if pointer capture is unsupported
    }

    cropDragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startBox: { ...cropBox },
      rectW: rect.width,
      rectH: rect.height,
    };
  };

  const handleCropPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = cropDragRef.current;
    if (!drag) return;
    e.preventDefault();

    const dx = (e.clientX - drag.startX) / drag.rectW;
    const dy = (e.clientY - drag.startY) / drag.rectH;
    const MIN_SIZE = 0.08;
    const sb = drag.startBox;

    let nx = sb.x;
    let ny = sb.y;
    let nw = sb.w;
    let nh = sb.h;

    if (drag.mode === 'move') {
      nx = Math.max(0, Math.min(1 - sb.w, sb.x + dx));
      ny = Math.max(0, Math.min(1 - sb.h, sb.y + dy));
    } else {
      if (drag.mode.includes('w')) {
        const right = sb.x + sb.w;
        nx = Math.max(0, Math.min(right - MIN_SIZE, sb.x + dx));
        nw = right - nx;
      }
      if (drag.mode.includes('e')) {
        nw = Math.max(MIN_SIZE, Math.min(1 - sb.x, sb.w + dx));
      }
      if (drag.mode.includes('n')) {
        const bottom = sb.y + sb.h;
        ny = Math.max(0, Math.min(bottom - MIN_SIZE, sb.y + dy));
        nh = bottom - ny;
      }
      if (drag.mode.includes('s')) {
        nh = Math.max(MIN_SIZE, Math.min(1 - sb.y, sb.h + dy));
      }
    }

    setCropBox({ x: nx, y: ny, w: nw, h: nh });
  };

  const handleCropPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (cropDragRef.current) {
      cropDragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleApplyCrop = async () => {
    if (!cropTarget) return;
    try {
      const imgObj = await loadImage(cropTarget.src);
      const natW = imgObj.naturalWidth || imgObj.width;
      const natH = imgObj.naturalHeight || imgObj.height;

      const sx = Math.max(0, Math.round(cropBox.x * natW));
      const sy = Math.max(0, Math.round(cropBox.y * natH));
      const sw = Math.max(1, Math.min(natW - sx, Math.round(cropBox.w * natW)));
      const sh = Math.max(1, Math.min(natH - sy, Math.round(cropBox.h * natH)));

      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.drawImage(imgObj, sx, sy, sw, sh, 0, 0, sw, sh);
      const croppedDataUrl = canvas.toDataURL('image/jpeg', FOTO_PDF_JPEG_QUALITY);

      if (cropTarget.type === 'sheet') {
        const { sheetId, photoIdx } = cropTarget;
        setSheets(prev =>
          prev.map(s => {
            if (s.id !== sheetId) return s;
            const nextPhotos = [...s.photos];
            nextPhotos[photoIdx] = croppedDataUrl;
            return { ...s, photos: nextPhotos };
          })
        );
      } else {
        setCurrentPhoto(croppedDataUrl);
      }

      setCropTarget(null);
    } catch (err) {
      console.error('Erro ao cortar imagem:', err);
      setCropTarget(null);
    }
  };

  const generatePDF = async () => {
    const validSheets = sheets.filter(s => s.photos.length > 0);
    if (validSheets.length === 0) return;

    const loadedSheets = await Promise.all(
      validSheets.map(async sheet => {
        const loadedPhotos = await Promise.all(
          sheet.photos.map(async img => {
            try {
              const loadedImg = await loadImage(img);
              const naturalWidth = loadedImg.naturalWidth || loadedImg.width || 1920;
              const naturalHeight = loadedImg.naturalHeight || loadedImg.height || 1080;
              return { img, naturalWidth, naturalHeight };
            } catch (err) {
              console.error('Failed to load image for PDF', err);
              return { img, naturalWidth: 1920, naturalHeight: 1080 };
            }
          })
        );
        return { orientation: sheet.orientation, loadedPhotos };
      })
    );

    let pdf: jsPDF | null = null;

    // Uma página A4 por folha, cada uma na sua orientação (Retrato/Paisagem
    // podem se misturar no mesmo documento). A foto ocupa o maior espaço
    // possível da página, com margem pequena, sem distorcer (contain) e
    // centralizada; com 2 fotos, cada uma ocupa metade da folha.
    loadedSheets.forEach((sheet, pageIdx) => {
      const layout = computeFotoPdfLayout(
        sheet.loadedPhotos.map(item => ({ width: item.naturalWidth, height: item.naturalHeight })),
        sheet.orientation,
      );

      if (pageIdx === 0) {
        pdf = new jsPDF({ orientation: layout.orientation, unit: 'mm', format: 'a4' });
      } else {
        pdf!.addPage('a4', layout.orientation);
      }

      sheet.loadedPhotos.forEach((item, slotIdx) => {
        const placement = layout.placements[slotIdx];
        // Formato pelo prefixo do dataURL (o base64 pode conter "png" por acaso).
        const format = /^data:image\/png;/i.test(item.img)
          ? 'PNG'
          : /^data:image\/webp;/i.test(item.img)
            ? 'WEBP'
            : 'JPEG';
        // JPEG entra no PDF como está, sem recompressão (o jsPDF embute os
        // bytes originais em DCTDecode); PNG usa compressão sem perda.
        pdf!.addImage(
          item.img,
          format,
          placement.xMm,
          placement.yMm,
          placement.widthMm,
          placement.heightMm,
          undefined,
          format === 'JPEG' ? 'NONE' : 'FAST',
        );
      });
    });

    if (!pdf) return;

    if (generatedPdfUrl) {
      URL.revokeObjectURL(generatedPdfUrl);
    }
    const blob = pdf.output('blob');
    generatedPdfBlobRef.current = blob;
    const url = URL.createObjectURL(blob);
    setGeneratedPdfUrl(url);
    setMode('pdf');
  };

  const deliverPdf = async (preferShare: boolean) => {
    const blob = generatedPdfBlobRef.current;
    if (!blob && !generatedPdfUrl) return;
    const finalName = sanitizePdfFileName(pdfFileName);
    try {
      const pdfBlob = blob ?? await (await fetch(generatedPdfUrl!)).blob();
      const outcome = await shareOrDownloadFile(pdfBlob, finalName, {
        title: finalName,
        text: 'PDF gerado via Aplicações BPA',
        preferShare,
        native: isNativeApp(),
      });
      setPdfDeliveryMsg(
        outcome === 'downloaded'
          ? `PDF ${finalName} baixado.`
          : fileDeliveryMessage(outcome, finalName),
      );
    } catch (err) {
      console.error('Falha ao entregar PDF:', err);
      setPdfDeliveryMsg('Não foi possível compartilhar/baixar o PDF. Tente de novo.');
    }
  };

  const handleShare = () => { void deliverPdf(true); };
  const handleDownload = () => { void deliverPdf(false); };

  const totalPhotosCount = sheets.reduce((acc, s) => acc + s.photos.length, 0);
  const selectedPhotoUrl = selectedPhotoLoc
    ? sheets.find(s => s.id === selectedPhotoLoc.sheetId)?.photos[selectedPhotoLoc.photoIdx] || null
    : null;
  const selectedSheetNumber = selectedPhotoLoc
    ? sheets.findIndex(s => s.id === selectedPhotoLoc.sheetId) + 1
    : 0;
  const selectedSheet = selectedPhotoLoc
    ? sheets.find(s => s.id === selectedPhotoLoc.sheetId) || null
    : null;

  const draftErrorElement = draftError ? (
    <div role="alert" className="bg-red-950/95 text-white border border-red-500 px-4 py-3 rounded-2xl shadow-2xl flex items-start gap-3">
      <p className="text-xs font-bold leading-snug flex-1">{draftError}</p>
      <button
        onClick={() => setDraftError(null)}
        className="p-1 bg-white/10 hover:bg-white/20 rounded-full shrink-0 cursor-pointer"
        title="Fechar aviso"
      >
        <X size={14} />
      </button>
    </div>
  ) : null;

  const cropModalElement = cropTarget ? (
    <div className="fixed inset-0 z-[140] bg-black/95 flex flex-col px-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-[calc(1rem+env(safe-area-inset-top,0px))] sm:px-6 select-none text-white">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Crop className="w-4 h-4 text-sky-400" />
          <span className="text-xs font-mono font-black tracking-wider text-white uppercase">
            Ajustar Corte da Imagem
          </span>
        </div>
        <button
          type="button"
          onClick={() => setCropTarget(null)}
          className="p-2 bg-military-800 hover:bg-military-850 border border-military-750 text-military-300 rounded-lg cursor-pointer transition-colors"
          title="Fechar corte"
        >
          <X size={20} />
        </button>
      </div>

      <p className="text-[11px] font-mono text-military-650 text-center mb-3">
        Arraste as bordas ou cantos para selecionar a área desejada
      </p>

      {/* Image Stage */}
      <div className="flex-1 min-h-0 flex items-center justify-center overflow-hidden">
        <div className="relative inline-block touch-none select-none shadow-2xl">
          <img
            ref={cropImgRef}
            src={cropTarget.src}
            alt="Cortar foto"
            className="block max-w-full max-h-[58dvh] w-auto h-auto pointer-events-none rounded-lg"
            draggable={false}
          />

          {/* Darkened areas outside crop rectangle */}
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              background: `linear-gradient(to bottom, rgba(0,0,0,0.62) 0%, rgba(0,0,0,0.62) 100%)`,
              clipPath: `polygon(
                0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%,
                ${cropBox.x * 100}% ${cropBox.y * 100}%,
                ${cropBox.x * 100}% ${(cropBox.y + cropBox.h) * 100}%,
                ${(cropBox.x + cropBox.w) * 100}% ${(cropBox.y + cropBox.h) * 100}%,
                ${(cropBox.x + cropBox.w) * 100}% ${cropBox.y * 100}%,
                ${cropBox.x * 100}% ${cropBox.y * 100}%
              )`,
            }}
          />

          {/* Active draggable & resizable crop frame */}
          <div
            onPointerDown={e => handleCropPointerDown(e, 'move')}
            onPointerMove={handleCropPointerMove}
            onPointerUp={handleCropPointerUp}
            onPointerCancel={handleCropPointerUp}
            style={{
              left: `${cropBox.x * 100}%`,
              top: `${cropBox.y * 100}%`,
              width: `${cropBox.w * 100}%`,
              height: `${cropBox.h * 100}%`,
            }}
            className="absolute border-2 border-sky-500 cursor-move touch-none"
          >
            {/* Rule-of-thirds guide lines */}
            <div className="absolute inset-0 pointer-events-none">
              <div className="absolute left-1/3 top-0 bottom-0 w-px bg-white/30" />
              <div className="absolute left-2/3 top-0 bottom-0 w-px bg-white/30" />
              <div className="absolute top-1/3 left-0 right-0 h-px bg-white/30" />
              <div className="absolute top-2/3 left-0 right-0 h-px bg-white/30" />
            </div>

            {/* Corner Handles */}
            <div
              onPointerDown={e => handleCropPointerDown(e, 'nw')}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              className="absolute -top-3 -left-3 w-7 h-7 flex items-center justify-center cursor-nwse-resize touch-none"
            >
              <span className="w-4 h-4 border-t-[3px] border-l-[3px] border-white rounded-tl-sm block shadow" />
            </div>
            <div
              onPointerDown={e => handleCropPointerDown(e, 'ne')}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              className="absolute -top-3 -right-3 w-7 h-7 flex items-center justify-center cursor-nesw-resize touch-none"
            >
              <span className="w-4 h-4 border-t-[3px] border-r-[3px] border-white rounded-tr-sm block shadow" />
            </div>
            <div
              onPointerDown={e => handleCropPointerDown(e, 'sw')}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              className="absolute -bottom-3 -left-3 w-7 h-7 flex items-center justify-center cursor-nesw-resize touch-none"
            >
              <span className="w-4 h-4 border-b-[3px] border-l-[3px] border-white rounded-bl-sm block shadow" />
            </div>
            <div
              onPointerDown={e => handleCropPointerDown(e, 'se')}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              className="absolute -bottom-3 -right-3 w-7 h-7 flex items-center justify-center cursor-nwse-resize touch-none"
            >
              <span className="w-4 h-4 border-b-[3px] border-r-[3px] border-white rounded-br-sm block shadow" />
            </div>

            {/* Edge Midpoint Handles */}
            <div
              onPointerDown={e => handleCropPointerDown(e, 'n')}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              className="absolute -top-2.5 left-1/2 -translate-x-1/2 w-10 h-5 flex items-center justify-center cursor-ns-resize touch-none"
            >
              <span className="w-6 h-1 bg-white rounded-full block shadow" />
            </div>
            <div
              onPointerDown={e => handleCropPointerDown(e, 's')}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              className="absolute -bottom-2.5 left-1/2 -translate-x-1/2 w-10 h-5 flex items-center justify-center cursor-ns-resize touch-none"
            >
              <span className="w-6 h-1 bg-white rounded-full block shadow" />
            </div>
            <div
              onPointerDown={e => handleCropPointerDown(e, 'w')}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              className="absolute top-1/2 -left-2.5 -translate-y-1/2 w-5 h-10 flex items-center justify-center cursor-ew-resize touch-none"
            >
              <span className="w-1 h-6 bg-white rounded-full block shadow" />
            </div>
            <div
              onPointerDown={e => handleCropPointerDown(e, 'e')}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              className="absolute top-1/2 -right-2.5 -translate-y-1/2 w-5 h-10 flex items-center justify-center cursor-ew-resize touch-none"
            >
              <span className="w-1 h-6 bg-white rounded-full block shadow" />
            </div>
          </div>
        </div>
      </div>

      {/* Crop Actions */}
      <div className="mt-4 space-y-2.5 w-full max-w-md mx-auto">
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => rotateCropTarget('left')}
            className="py-2.5 bg-military-800 hover:bg-military-850 text-military-300 rounded-xl font-black text-[10px] border border-military-750 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <RotateCcw size={14} /> GIRAR ESQ
          </button>
          <button
            type="button"
            onClick={() => rotateCropTarget('right')}
            className="py-2.5 bg-military-800 hover:bg-military-850 text-military-300 rounded-xl font-black text-[10px] border border-military-750 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <RotateCw size={14} /> GIRAR DIR
          </button>
          <button
            type="button"
            onClick={() => setCropBox({ x: 0, y: 0, w: 1, h: 1 })}
            className="py-2.5 bg-military-800 hover:bg-military-850 text-military-300 rounded-xl font-black text-[10px] border border-military-750 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Maximize size={14} /> INTEIRA
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => setCropTarget(null)}
            className="py-3 bg-military-800 hover:bg-military-850 border border-military-750 text-military-100 font-bold rounded-xl text-xs uppercase cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleApplyCrop}
            className="py-3 bg-[#14707f] hover:bg-[#123c4d] text-white font-black rounded-xl text-xs uppercase flex items-center justify-center gap-1.5 shadow-lg cursor-pointer"
          >
            <Check size={16} /> Aplicar Corte
          </button>
        </div>
      </div>
    </div>
  ) : null;

  if (mode === 'camera') {
    return (
      <div className="fixed inset-0 z-[100] bg-black overflow-hidden flex items-center justify-center">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          className="w-full h-full object-cover transition-transform duration-200"
          style={{ transform: `scale(${zoom})` }}
        />

        {/* Floating Back Button */}
        <div className="absolute top-[calc(1.5rem+env(safe-area-inset-top,0px))] left-6 z-[110]">
          <button
            onClick={() => {
              setPendingTargetSheetId(null);
              setMode('selection');
            }}
            className="p-3 bg-black/50 backdrop-blur-md rounded-full text-white pointer-events-auto active:scale-95 transition-transform flex items-center gap-1.5 shadow border border-white/20 cursor-pointer"
          >
            <ChevronLeft className="w-6 h-6" />
            <span className="text-xs font-mono font-bold tracking-wider pr-1">VOLTAR</span>
          </button>
        </div>

        {/* Focus Ring */}
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-20 h-20 border-2 border-emerald-400 rounded-full opacity-40 animate-pulse pointer-events-none" />

        {hasPermission === false && (
          <div className="absolute inset-x-6 top-[calc(6rem+env(safe-area-inset-top,0px))] bg-red-950/90 border border-red-500 text-white p-4 rounded-2xl text-center text-xs font-mono">
            <p>{cameraError || 'Permissão de câmera negada ou indisponível.'} Use Importar Galeria.</p>
            <button
              type="button"
              onClick={() => setCameraRestartNonce(n => n + 1)}
              className="mt-3 px-4 py-2 bg-white text-red-950 rounded-xl font-black uppercase tracking-wider cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        )}

        {/* Zoom Controls */}
        <div className="absolute right-6 top-1/2 -translate-y-1/2 z-[110] flex flex-col items-center gap-2 bg-black/70 px-2 py-3 rounded-2xl backdrop-blur-md border border-white/15 shadow-2xl">
          <button
            onClick={() => setZoom(z => Math.min(z + 0.2, 3))}
            className="w-8 h-8 bg-white/15 hover:bg-white/25 active:scale-90 text-white rounded-full flex items-center justify-center font-black transition-all cursor-pointer border border-white/10"
            title="Aumentar Zoom (+)"
          >
            <Plus size={14} />
          </button>
          <span className="text-[10px] font-black font-mono text-emerald-300 tracking-tight min-w-[28px] text-center">
            {zoom.toFixed(1)}x
          </span>
          <button
            onClick={() => setZoom(z => Math.max(z - 0.2, 1))}
            className="w-8 h-8 bg-white/15 hover:bg-white/25 active:scale-90 text-white rounded-full flex items-center justify-center font-black transition-all cursor-pointer border border-white/10"
            title="Diminuir Zoom (-)"
          >
            <Minus size={14} />
          </button>
        </div>

        {/* Capture Button */}
        <div className="absolute bottom-[calc(1.5rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-[110]">
          <button
            onClick={handleTakePhoto}
            className="w-18 h-18 bg-white hover:bg-neutral-100 rounded-full p-1 shadow-2xl active:scale-90 transition-transform relative cursor-pointer"
            title="Capturar Foto"
          >
            <div className="w-full h-full rounded-full border border-black/10 flex items-center justify-center">
              <div className="w-12 h-12 rounded-full bg-emerald-600 hover:bg-emerald-700 transition-colors" />
            </div>
          </button>
        </div>

        <canvas ref={canvasRef} className="hidden" />
      </div>
    );
  }

  if (mode === 'review') {
    return (
      <div className="fixed inset-0 z-[100] bg-military-900 flex flex-col px-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] pt-[calc(1.5rem+env(safe-area-inset-top,0px))] text-military-100">
        <h2 className="text-xl font-bold mb-4 uppercase tracking-tight text-center text-military-300">Conferir Foto</h2>

        <div className="flex-1 bg-military-850 rounded-3xl overflow-hidden shadow-2xl relative border border-military-750 flex items-center justify-center">
          <img src={currentPhoto!} className="max-w-full max-h-full object-contain" alt="Review" />
        </div>

        {/* Rotate & Crop controls row - High contrast dark buttons with white icons */}
        <div className="grid grid-cols-3 gap-2.5 mt-5 mb-2 max-w-md mx-auto w-full">
          <button
            onClick={() => rotateImage('left')}
            className="flex items-center justify-center gap-1.5 px-3 py-3.5 bg-military-800 hover:bg-military-850 text-military-300 rounded-xl font-black text-[11px] active:scale-95 transition-all cursor-pointer shadow-md border border-military-750"
            title="Girar para Esquerda"
          >
            <RotateCcw size={15} /> GIRAR ESQ
          </button>
          <button
            onClick={() => rotateImage('right')}
            className="flex items-center justify-center gap-1.5 px-3 py-3.5 bg-military-800 hover:bg-military-850 text-military-300 rounded-xl font-black text-[11px] active:scale-95 transition-all cursor-pointer shadow-md border border-military-750"
            title="Girar para Direita"
          >
            <RotateCw size={15} /> GIRAR DIR
          </button>
          <button
            onClick={openCropForReview}
            className="flex items-center justify-center gap-1.5 px-3 py-3.5 bg-[#14707f] hover:bg-[#123c4d] text-white rounded-xl font-black text-[11px] active:scale-95 transition-all cursor-pointer shadow-md border border-sky-500"
            title="Cortar Imagem"
          >
            <Crop size={15} /> CORTAR
          </button>
        </div>

        <div className="py-4 grid grid-cols-2 gap-4 max-w-md mx-auto w-full">
          <button
            onClick={() => {
              setCurrentPhoto(null);
              setMode('camera');
            }}
            className="flex items-center justify-center gap-2 bg-red-900/60 border border-red-500/60 text-red-100 p-4 rounded-2xl font-bold cursor-pointer hover:bg-red-800/80 active:scale-95 transition-transform"
          >
            <Trash2 size={20} /> EXCLUIR
          </button>
          <button
            onClick={handleSavePhoto}
            className="flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white p-4 rounded-2xl font-black shadow-xl cursor-pointer"
          >
            <Check size={24} /> SALVAR
          </button>
        </div>
        {cropModalElement}
      </div>
    );
  }

  if (mode === 'pdf') {
    return (
      <div className="fixed inset-0 z-[100] bg-military-900 flex flex-col px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] pt-[calc(1.25rem+env(safe-area-inset-top,0px))] sm:px-6 overflow-hidden text-military-100">
        {draftErrorElement && <div className="mb-3">{draftErrorElement}</div>}
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg sm:text-xl font-black uppercase tracking-tight text-military-300">PDF GERADO</h2>
          <button
            onClick={() => setMode('selection')}
            className="p-2 bg-military-800 border border-military-750 rounded-lg cursor-pointer hover:bg-military-850 text-military-300"
            title="Voltar para edição"
          >
            <X size={22} />
          </button>
        </div>

        <div className="flex-1 bg-white rounded-2xl shadow-2xl overflow-hidden relative border border-military-750 min-h-0">
          <iframe src={generatedPdfUrl!} className="w-full h-full border-none" title="PDF Preview" />
        </div>
        {isIOS() && (
          <p className="text-[11px] font-bold text-military-400 mt-2 text-center">
            No iPhone a prévia pode mostrar só a primeira página ou ficar em branco; o PDF está completo ao Compartilhar/Baixar.
          </p>
        )}
        {pdfDeliveryMsg && (
          <p role="status" className="text-[11px] font-bold text-emerald-700 mt-2 text-center">{pdfDeliveryMsg}</p>
        )}

        <div className="pt-4 pb-2 flex flex-col gap-3">
          {/* Rename generated PDF input */}
          <div className="bg-military-850 border border-military-750 rounded-xl p-2.5">
            <label className="flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider text-military-400 mb-1.5">
              <Pencil size={12} className="text-sky-700" />
              <span>Renomear arquivo para salvar / baixar</span>
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={pdfFileName}
                onChange={e => setPdfFileName(e.target.value)}
                placeholder="Nome do arquivo PDF..."
                className="flex-1 min-w-0 bg-military-800 border border-military-750 focus:border-emerald-500 rounded-lg px-3 py-2 text-xs font-mono font-bold text-military-100 outline-none"
              />
              <span className="px-2.5 py-2 rounded-lg bg-military-800 border border-military-750 font-mono text-xs font-black text-military-400 shrink-0">
                .pdf
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={handleShare}
              className="bg-emerald-600 hover:bg-emerald-700 text-white p-3.5 rounded-xl font-black flex items-center justify-center gap-2 shadow-lg text-xs uppercase cursor-pointer active:scale-95 transition-all"
              title="Compartilhar pelo WhatsApp, Telegram, etc."
            >
              <Share2 size={18} /> Compartilhar
            </button>

            <button
              onClick={handleDownload}
              className="bg-[#14707f] hover:bg-[#123c4d] text-white p-3.5 rounded-xl font-black flex items-center justify-center gap-2 shadow-lg text-xs uppercase cursor-pointer active:scale-95 transition-all"
              title="Baixar arquivo PDF no dispositivo"
            >
              <Download size={18} /> Baixar PDF
            </button>
          </div>

          <button
            onClick={() => {
              // Empty sheets delete the saved draft in the autosave effect.
              draftClearedRef.current = true;
              setSheets([]);
              setPdfFileName(getDefaultPdfName());
              setMode('selection');
            }}
            className="text-military-400 hover:text-military-300 text-xs font-bold flex items-center justify-center gap-2 mt-1 cursor-pointer uppercase tracking-wider font-mono transition-colors"
          >
            <RotateCcw size={14} /> Limpar e Novo Documento
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 px-4 pb-[calc(2rem+env(safe-area-inset-bottom,0px))] pt-[calc(0.5rem+env(safe-area-inset-top,0px))]">
      {draftErrorElement}
      {/* Hidden input for adding photo into a specific 2nd slot */}
      <input
        type="file"
        ref={slotFileInputRef}
        onChange={e => handleGalleryImport(e, slotTargetSheetRef.current)}
        accept="image/*"
        className="hidden"
      />

      {/* Header with only Back button */}
      <div className="flex items-center justify-between pt-2 pb-2">
        <button
          onClick={onBack}
          className="p-2 hover:bg-military-800 rounded-lg flex items-center gap-2 group transition-colors cursor-pointer"
        >
          <ChevronLeft className="w-5 h-5 group-hover:-translate-x-1 transition-transform" />
          <span className="font-bold text-sm uppercase tracking-tight">Voltar</span>
        </button>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div
          onClick={() => {
            setPendingTargetSheetId(null);
            setMode('camera');
          }}
          className="cursor-pointer text-center px-4 py-6 bg-military-800/30 border-2 border-dashed border-military-700 rounded-3xl group hover:border-military-500 transition-all active:scale-95 flex flex-col justify-center items-center"
        >
          <div className="w-14 h-14 bg-military-800 rounded-full flex items-center justify-center mb-3 border border-military-700 shadow-xl group-hover:scale-110 transition-transform">
            <Camera className="w-5 h-5 text-military-400 group-hover:text-military-300" />
          </div>
          <h3 className="text-xs font-black uppercase tracking-tight">CÂMERA PDF</h3>
        </div>

        <div
          onClick={() => fileInputRef.current?.click()}
          className="cursor-pointer text-center px-4 py-6 bg-military-800/30 border-2 border-dashed border-military-700 rounded-3xl group hover:border-military-500 transition-all active:scale-95 flex flex-col justify-center items-center relative"
        >
          <input
            type="file"
            ref={fileInputRef}
            onChange={e => handleGalleryImport(e, null)}
            accept="image/*"
            multiple
            className="hidden"
          />
          <div className="w-14 h-14 bg-military-800 rounded-full flex items-center justify-center mb-3 border border-military-700 shadow-xl group-hover:scale-110 transition-transform">
            <Upload className="w-5 h-5 text-military-400 group-hover:text-military-300" />
          </div>
          <h3 className="text-xs font-black uppercase tracking-tight">IMPORTAR GALERIA</h3>
        </div>
      </div>

      <div className="bg-military-800 rounded-3xl p-4 sm:p-6 border border-military-700 shadow-xl">
        <div className="flex items-center justify-between mb-5 gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <FileImage className="w-5 h-5 text-military-300" />
            <h2 className="font-bold text-lg uppercase tracking-tight">Folhas do PDF</h2>
          </div>
          <span className="text-[10px] font-mono bg-military-900 border border-military-700 px-2.5 py-1 rounded font-bold text-military-200">
            {sheets.length} {sheets.length === 1 ? 'FOLHA' : 'FOLHAS'} • {totalPhotosCount} {totalPhotosCount === 1 ? 'FOTO' : 'FOTOS'}
          </span>
        </div>

        {sheets.length === 0 ? (
          <div className="py-12 flex flex-col items-center justify-center text-military-600 opacity-60">
            <FileImage size={48} strokeWidth={1} />
            <p className="mt-4 text-xs font-mono uppercase tracking-[0.2em]">Aguardando Captura</p>
          </div>
        ) : (
          <div className="space-y-4">
            {sheets.map((sheet, sheetIdx) => (
              <div
                key={sheet.id}
                className="rounded-2xl border-2 border-military-700 bg-military-900/60 overflow-hidden shadow-md"
              >
                {/* Sheet Header: Page Number + Per-Page 1 or 2 Photos Selector + Order/Delete */}
                <div className="bg-military-850 border-b border-military-700 px-3 py-2.5 flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <span className="px-2 py-1 rounded-lg bg-military-300 text-white font-mono text-[10px] font-black uppercase tracking-wider">
                      FOLHA {sheetIdx + 1}
                    </span>

                    {sheets.length > 1 && (
                      <div className="flex items-center gap-1 ml-1">
                        <button
                          type="button"
                          onClick={() => handleMoveSheet(sheetIdx, 'up')}
                          disabled={sheetIdx === 0}
                          className="p-1 rounded-md bg-white border border-military-700 text-military-100 disabled:opacity-35 hover:bg-military-850 cursor-pointer"
                          title="Mover folha para cima"
                        >
                          <ChevronUp size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveSheet(sheetIdx, 'down')}
                          disabled={sheetIdx === sheets.length - 1}
                          className="p-1 rounded-md bg-white border border-military-700 text-military-100 disabled:opacity-35 hover:bg-military-850 cursor-pointer"
                          title="Mover folha para baixo"
                        >
                          <ChevronDown size={14} />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Per-Sheet 1 Foto vs 2 Fotos Selector */}
                  <div className="flex items-center gap-1.5 flex-wrap justify-end">
                    <div className="inline-flex rounded-xl bg-white border border-military-700 p-0.5 shadow-xs">
                      <button
                        type="button"
                        onClick={() => handleSetSheetSlotCount(sheet.id, 1)}
                        className={`px-2.5 py-1 rounded-lg font-mono text-[10px] font-black uppercase transition-all cursor-pointer ${
                          sheet.slotCount === 1
                            ? 'bg-[#14707f] text-white shadow-xs'
                            : 'text-military-200 hover:bg-military-850'
                        }`}
                      >
                        1 Foto
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSetSheetSlotCount(sheet.id, 2)}
                        className={`px-2.5 py-1 rounded-lg font-mono text-[10px] font-black uppercase transition-all cursor-pointer ${
                          sheet.slotCount === 2
                            ? 'bg-[#14707f] text-white shadow-xs'
                            : 'text-military-200 hover:bg-military-850'
                        }`}
                      >
                        2 Fotos
                      </button>
                    </div>

                    {/* Per-Sheet Retrato vs Paisagem Selector */}
                    <SheetOrientationToggle
                      value={effectiveSheetOrientation(sheet)}
                      onChange={orientation => handleSetSheetOrientation(sheet.id, orientation)}
                    />
                  </div>
                </div>

                {/* Sheet Body: 1 or 2 Photo Slots */}
                <div className={`p-3 grid gap-3 ${sheet.slotCount === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  {(sheet.slotCount === 2 ? [0, 1] : [0]).map(photoIdx => {
                    const img = sheet.photos[photoIdx];

                    if (!img) {
                      return (
                        <div
                          key={`empty_${sheet.id}_${photoIdx}`}
                          className="aspect-[3/4] rounded-xl border-2 border-dashed border-military-600/70 bg-white/75 flex flex-col items-center justify-center gap-2.5 p-3 text-center"
                        >
                          <span className="font-mono text-[10px] font-black uppercase text-military-300">
                            2ª Foto da Folha {sheetIdx + 1}
                          </span>
                          <div className="flex flex-col gap-1.5 w-full max-w-[140px]">
                            <button
                              type="button"
                              onClick={() => {
                                setPendingTargetSheetId(sheet.id);
                                setMode('camera');
                              }}
                              className="w-full py-2 px-2.5 rounded-lg bg-[#14707f] hover:bg-[#123c4d] text-white font-mono text-[10px] font-bold uppercase flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                            >
                              <Camera size={12} /> Câmera
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                slotTargetSheetRef.current = sheet.id;
                                slotFileInputRef.current?.click();
                              }}
                              className="w-full py-2 px-2.5 rounded-lg bg-[#14707f] hover:bg-[#123c4d] text-white font-mono text-[10px] font-bold uppercase flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                            >
                              <Upload size={12} /> Galeria
                            </button>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={`photo_${sheet.id}_${photoIdx}`}
                        onClick={() => setSelectedPhotoLoc({ sheetId: sheet.id, photoIdx })}
                        className={`relative group ${
                          sheet.slotCount === 2 ? 'aspect-[3/4]' : 'aspect-[4/3] max-h-[280px] mx-auto w-full'
                        } rounded-xl overflow-hidden border-2 border-military-700 shadow-md cursor-pointer hover:border-sky-600 transition-all bg-military-850`}
                      >
                        <img src={img} className="w-full h-full object-cover" alt={`Folha ${sheetIdx + 1} - Foto ${photoIdx + 1}`} />

                        {/* High-contrast action buttons: Rotate Left, Rotate Right, Crop, Delete */}
                        <div className="absolute top-2 right-2 flex gap-1.5 z-10">
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              handleRotateSheetPhoto(sheet.id, photoIdx, 'left');
                            }}
                            className="p-2 bg-military-300/95 hover:bg-black border border-white/40 text-white rounded-lg shadow-lg active:scale-90 transition-transform cursor-pointer"
                            title="Girar para Esquerda"
                          >
                            <RotateCcw size={14} strokeWidth={2.5} />
                          </button>
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              handleRotateSheetPhoto(sheet.id, photoIdx, 'right');
                            }}
                            className="p-2 bg-military-300/95 hover:bg-black border border-white/40 text-white rounded-lg shadow-lg active:scale-90 transition-transform cursor-pointer"
                            title="Girar para Direita"
                          >
                            <RotateCw size={14} strokeWidth={2.5} />
                          </button>
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              openCropForSheetPhoto(sheet.id, photoIdx);
                            }}
                            className="p-2 bg-[#14707f] hover:bg-[#123c4d] border border-blue-300/70 text-white rounded-lg shadow-lg active:scale-90 transition-transform cursor-pointer"
                            title="Cortar Imagem"
                          >
                            <Crop size={14} strokeWidth={2.5} />
                          </button>
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              handleDeleteSheetPhoto(sheet.id, photoIdx);
                            }}
                            className="p-2 bg-red-600 hover:bg-red-700 border border-red-300/70 text-white rounded-lg shadow-lg active:scale-90 transition-transform cursor-pointer"
                            title="Excluir Imagem"
                          >
                            <Trash2 size={14} strokeWidth={2.5} />
                          </button>
                        </div>

                        <div className="absolute bottom-0 left-0 right-0 px-2.5 py-1.5 bg-black/80 backdrop-blur-sm flex justify-between items-center">
                          <span className="text-[10px] font-mono text-white font-bold">
                            {sheet.slotCount === 2 ? `FOTO ${photoIdx + 1}` : 'FOLHA INTEIRA'}
                          </span>
                          <span className="text-[9px] font-bold text-white/90 font-mono uppercase tracking-wider">
                            Ampliar
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {totalPhotosCount > 0 && (
          <div className="mt-6 space-y-3">
            {/* PDF File Name Input */}
            <div className="bg-military-900 border border-military-700 rounded-2xl p-3">
              <label className="flex items-center gap-1.5 text-[10px] font-mono font-black uppercase tracking-wider text-military-200 mb-1.5">
                <Pencil size={12} className="text-blue-600" />
                <span>Nome do arquivo PDF</span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={pdfFileName}
                  onChange={e => setPdfFileName(e.target.value)}
                  placeholder="Digite o nome do PDF..."
                  className="flex-1 min-w-0 bg-white border border-military-700 focus:border-blue-600 rounded-xl px-3 py-2 text-xs font-mono font-bold text-military-100 outline-none"
                />
                <span className="px-2.5 py-2 rounded-xl bg-military-850 border border-military-700 font-mono text-xs font-black text-military-200 shrink-0">
                  .pdf
                </span>
              </div>
            </div>

            <button
              onClick={generatePDF}
              className="w-full bg-military-300 hover:bg-military-200 text-white font-black py-4 rounded-2xl shadow-xl flex items-center justify-center gap-3 transition-all active:scale-[0.98] cursor-pointer"
            >
              <FileText className="w-6 h-6" />
              GERAR DOCUMENTO PDF
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-3 p-4 bg-military-700/20 border border-military-700 rounded-2xl">
        <Download className="w-5 h-5 text-military-300" />
        <p className="text-[10px] text-military-400 uppercase font-bold tracking-wider">Compilação de páginas para PDF oficial.</p>
      </div>

      {/* Detailed page image preview modal */}
      {selectedPhotoLoc && selectedPhotoUrl && (
        <div className="fixed inset-0 z-[120] bg-black/95 flex flex-col px-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] pt-[calc(1.5rem+env(safe-area-inset-top,0px))] text-white">
          <div className="flex items-center justify-between mb-4">
            <span className="text-xs font-mono font-bold tracking-widest text-military-650 uppercase">
              Folha {selectedSheetNumber} — Foto {selectedPhotoLoc.photoIdx + 1}
            </span>
            <button
              onClick={() => setSelectedPhotoLoc(null)}
              className="p-2 bg-military-800 hover:bg-military-850 border border-military-750 text-military-300 rounded-lg cursor-pointer transition-colors"
            >
              <X size={20} />
            </button>
          </div>

          <div className="flex-1 bg-military-850 rounded-3xl overflow-hidden shadow-2xl border border-military-750 flex items-center justify-center p-2">
            <img src={selectedPhotoUrl} className="max-w-full max-h-[65dvh] object-contain rounded-xl" alt="Page Detail" />
          </div>

          {/* Controls: Orientação da folha, Girar Esq, Girar Dir, Cortar, Excluir, Concluir */}
          <div className="mt-5 space-y-2.5 w-full max-w-md mx-auto">
            {selectedSheet && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono font-black uppercase tracking-wider text-military-650">
                  Orientação da folha
                </span>
                <SheetOrientationToggle
                  value={effectiveSheetOrientation(selectedSheet)}
                  onChange={orientation => handleSetSheetOrientation(selectedSheet.id, orientation)}
                />
              </div>
            )}
            <div className="grid grid-cols-3 gap-2.5">
              <button
                onClick={() => handleRotateSheetPhoto(selectedPhotoLoc.sheetId, selectedPhotoLoc.photoIdx, 'left')}
                className="py-3 bg-military-800 hover:bg-military-850 text-military-300 font-black rounded-xl flex flex-col items-center justify-center gap-1 border border-military-750 active:scale-95 transition-all text-[10px] cursor-pointer shadow-md"
                title="Girar para Esquerda"
              >
                <RotateCcw size={16} />
                <span>GIRAR ESQ</span>
              </button>
              <button
                onClick={() => handleRotateSheetPhoto(selectedPhotoLoc.sheetId, selectedPhotoLoc.photoIdx, 'right')}
                className="py-3 bg-military-800 hover:bg-military-850 text-military-300 font-black rounded-xl flex flex-col items-center justify-center gap-1 border border-military-750 active:scale-95 transition-all text-[10px] cursor-pointer shadow-md"
                title="Girar para Direita"
              >
                <RotateCw size={16} />
                <span>GIRAR DIR</span>
              </button>
              <button
                onClick={() => openCropForSheetPhoto(selectedPhotoLoc.sheetId, selectedPhotoLoc.photoIdx)}
                className="py-3 bg-[#14707f] hover:bg-[#123c4d] text-white font-black rounded-xl flex flex-col items-center justify-center gap-1 border border-sky-500 active:scale-95 transition-all text-[10px] cursor-pointer shadow-md"
                title="Cortar Imagem"
              >
                <Crop size={16} />
                <span>CORTAR</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                onClick={() => handleDeleteSheetPhoto(selectedPhotoLoc.sheetId, selectedPhotoLoc.photoIdx)}
                className="py-3 bg-red-900/60 hover:bg-red-800/80 border border-red-500/60 text-red-100 font-bold rounded-xl flex items-center justify-center gap-1.5 active:scale-95 transition-all text-xs cursor-pointer"
                title="Excluir esta foto"
              >
                <Trash2 size={16} />
                <span>EXCLUIR</span>
              </button>
              <button
                onClick={() => setSelectedPhotoLoc(null)}
                className="py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-xl flex items-center justify-center gap-1.5 active:scale-95 transition-all text-xs cursor-pointer shadow-md"
                title="Confirmar e voltar"
              >
                <Check size={16} />
                <span>CONCLUIR</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Interactive Image Crop Modal */}
      {cropModalElement}
    </div>
  );
}
