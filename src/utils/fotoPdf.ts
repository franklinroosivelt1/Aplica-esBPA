// Fotos em PDF: cálculo puro de layout das folhas e leitura/remoção de
// metadados EXIF de JPEGs. Funções testáveis, sem DOM.
//
// Layout: página A4 (Retrato 210×297mm ou Paisagem 297×210mm) com margem
// pequena; cada foto é encaixada (contain, sem distorcer/esticar) no maior
// tamanho possível do seu espaço e centralizada nele. Com 2 fotos, a folha
// é dividida ao meio: empilhadas no Retrato, lado a lado na Paisagem.

export type FotoPdfOrientation = 'portrait' | 'landscape';

export interface FotoPdfPhotoSize {
  width: number;
  height: number;
}

export interface FotoPdfPlacement {
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
}

export interface FotoPdfLayout {
  orientation: FotoPdfOrientation;
  pageWidthMm: number;
  pageHeightMm: number;
  marginMm: number;
  placements: FotoPdfPlacement[];
}

/** Margem pequena da folha A4, em mm. */
export const FOTO_PDF_MARGIN_MM = 5;
/** Espaço entre as duas fotos de uma folha, em mm. */
export const FOTO_PDF_GAP_MM = 4;
/** Maior dimensão (px) mantida ao importar; acima disso reduz p/ não travar aparelhos fracos. */
export const FOTO_PDF_MAX_DIMENSION_PX = 3200;
/** Qualidade JPEG quando é preciso recodificar (corte, giro, redução). */
export const FOTO_PDF_JPEG_QUALITY = 0.92;

const A4_SHORT_MM = 210;
const A4_LONG_MM = 297;

export function isFotoPdfOrientation(value: unknown): value is FotoPdfOrientation {
  return value === 'portrait' || value === 'landscape';
}

export function fotoPdfPageSizeMm(orientation: FotoPdfOrientation): { widthMm: number; heightMm: number } {
  return orientation === 'landscape'
    ? { widthMm: A4_LONG_MM, heightMm: A4_SHORT_MM }
    : { widthMm: A4_SHORT_MM, heightMm: A4_LONG_MM };
}

/**
 * Orientação sugerida (automática) de uma folha nova/sem escolha do usuário:
 * 1 foto segue o formato dela (larga → Paisagem, alta → Retrato);
 * 2 fotos ficam em Retrato (empilhadas), como sempre foi no módulo.
 */
export function suggestFotoPdfOrientation(
  photoCount: number,
  firstPhoto?: FotoPdfPhotoSize | null,
): FotoPdfOrientation {
  if (photoCount !== 1 || !firstPhoto) return 'portrait';
  const { width, height } = sanitizeSize(firstPhoto);
  return width >= height ? 'landscape' : 'portrait';
}

/**
 * Orientação efetiva da folha: a escolha explícita do usuário manda;
 * sem escolha (folha nova ou rascunho antigo sem o campo), vale a sugestão.
 */
export function resolveFotoPdfOrientation(
  photoCount: number,
  firstPhoto: FotoPdfPhotoSize | null | undefined,
  explicitOrientation?: unknown,
): FotoPdfOrientation {
  if (isFotoPdfOrientation(explicitOrientation)) return explicitOrientation;
  return suggestFotoPdfOrientation(photoCount, firstPhoto);
}

function sanitizeSize(size: FotoPdfPhotoSize): FotoPdfPhotoSize {
  const width = Number.isFinite(size?.width) && size.width > 0 ? size.width : 1;
  const height = Number.isFinite(size?.height) && size.height > 0 ? size.height : 1;
  return { width, height };
}

const roundMm = (value: number) => Math.round(value * 100) / 100;

/**
 * Layout de uma folha com 1 ou 2 fotos. Cada foto ocupa o máximo do seu
 * espaço (página menos a margem; metade da página quando são 2), mantendo
 * a proporção original (contain) e centralizada no espaço.
 */
export function computeFotoPdfLayout(
  photos: FotoPdfPhotoSize[],
  explicitOrientation?: unknown,
): FotoPdfLayout {
  if (photos.length > 2) {
    throw new RangeError(`Folha de Fotos em PDF aceita no máximo 2 fotos (recebeu ${photos.length}).`);
  }
  const orientation = resolveFotoPdfOrientation(photos.length, photos[0], explicitOrientation);
  const { widthMm: pageWidthMm, heightMm: pageHeightMm } = fotoPdfPageSizeMm(orientation);
  const marginMm = FOTO_PDF_MARGIN_MM;
  const usableWidthMm = pageWidthMm - marginMm * 2;
  const usableHeightMm = pageHeightMm - marginMm * 2;

  const slots = photos.map((_, idx) => {
    if (photos.length === 1) {
      return { xMm: marginMm, yMm: marginMm, widthMm: usableWidthMm, heightMm: usableHeightMm };
    }
    if (orientation === 'landscape') {
      const slotWidthMm = (usableWidthMm - FOTO_PDF_GAP_MM) / 2;
      return {
        xMm: marginMm + idx * (slotWidthMm + FOTO_PDF_GAP_MM),
        yMm: marginMm,
        widthMm: slotWidthMm,
        heightMm: usableHeightMm,
      };
    }
    const slotHeightMm = (usableHeightMm - FOTO_PDF_GAP_MM) / 2;
    return {
      xMm: marginMm,
      yMm: marginMm + idx * (slotHeightMm + FOTO_PDF_GAP_MM),
      widthMm: usableWidthMm,
      heightMm: slotHeightMm,
    };
  });

  const placements = photos.map((photo, idx) => {
    const slot = slots[idx];
    const { width, height } = sanitizeSize(photo);
    const scale = Math.min(slot.widthMm / width, slot.heightMm / height);
    const widthMm = roundMm(width * scale);
    const heightMm = roundMm(height * scale);
    return {
      xMm: roundMm(slot.xMm + (slot.widthMm - widthMm) / 2),
      yMm: roundMm(slot.yMm + (slot.heightMm - heightMm) / 2),
      widthMm,
      heightMm,
    };
  });

  return { orientation, pageWidthMm, pageHeightMm, marginMm, placements };
}

// --- JPEG: EXIF (orientação) e remoção de metadados sem recodificar ---
//
// Ao importar um JPEG que já está no tamanho aceito e com orientação normal,
// o arquivo original é mantido byte a byte na imagem (sem recompressão),
// removendo só os segmentos APP1 (EXIF/XMP, que podem trazer GPS) — os
// dados da imagem (DCT) não são tocados. Se o EXIF indicar giro, a foto
// precisa ser recodificada em canvas para o giro ficar gravado nos pixels,
// pois o jsPDF embute o JPEG como está, ignorando o EXIF.

interface JpegSegment {
  marker: number;
  start: number; // índice do 0xFF
  end: number; // índice logo após o segmento
  dataStart: number; // índice logo após o campo de tamanho (se houver)
}

/** Percorre os segmentos de cabeçalho do JPEG até o SOS (início dos dados). */
function jpegHeaderSegments(bytes: Uint8Array): JpegSegment[] | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const segments: JpegSegment[] = [];
  let pos = 2;
  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff) return null;
    // Pula bytes de preenchimento 0xFF repetidos.
    let markerPos = pos;
    while (markerPos + 1 < bytes.length && bytes[markerPos + 1] === 0xff) markerPos++;
    if (markerPos + 1 >= bytes.length) return null;
    const marker = bytes[markerPos + 1];
    if (marker === 0xda) {
      // SOS: daqui em diante são os dados comprimidos da imagem.
      segments.push({ marker, start: pos, end: bytes.length, dataStart: pos });
      return segments;
    }
    if (marker === 0xd9) {
      segments.push({ marker, start: pos, end: markerPos + 2, dataStart: markerPos + 2 });
      return segments;
    }
    // Marcadores sem campo de tamanho: TEM (0x01) e RST0–RST7 (0xD0–0xD7).
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      segments.push({ marker, start: pos, end: markerPos + 2, dataStart: markerPos + 2 });
      pos = markerPos + 2;
      continue;
    }
    if (markerPos + 3 >= bytes.length) return null;
    const length = (bytes[markerPos + 2] << 8) | bytes[markerPos + 3];
    if (length < 2) return null;
    const end = markerPos + 2 + length;
    if (end > bytes.length) return null;
    segments.push({ marker, start: pos, end, dataStart: markerPos + 4 });
    pos = end;
  }
  return null;
}

/**
 * Orientação EXIF (tag 0x0112) de um JPEG: 1 = normal, 3/6/8 = girada,
 * etc. Retorna null se não houver EXIF legível.
 */
export function jpegExifOrientation(bytes: Uint8Array): number | null {
  const segments = jpegHeaderSegments(bytes);
  if (!segments) return null;
  for (const segment of segments) {
    if (segment.marker !== 0xe1) continue; // APP1
    const data = bytes.subarray(segment.dataStart, segment.end);
    // "Exif\0\0"
    if (data.length < 14 || data[0] !== 0x45 || data[1] !== 0x78 || data[2] !== 0x69 || data[3] !== 0x66) {
      continue;
    }
    const tiff = data.subarray(6);
    const littleEndian = tiff[0] === 0x49 && tiff[1] === 0x49; // "II"
    const bigEndian = tiff[0] === 0x4d && tiff[1] === 0x4d; // "MM"
    if (!littleEndian && !bigEndian) return null;
    const u16 = (offset: number) =>
      littleEndian ? tiff[offset] | (tiff[offset + 1] << 8) : (tiff[offset] << 8) | tiff[offset + 1];
    const u32 = (offset: number) =>
      littleEndian
        ? (tiff[offset] | (tiff[offset + 1] << 8) | (tiff[offset + 2] << 16) | (tiff[offset + 3] << 24)) >>> 0
        : ((tiff[offset] << 24) | (tiff[offset + 1] << 16) | (tiff[offset + 2] << 8) | tiff[offset + 3]) >>> 0;
    if (tiff.length < 8 || u16(2) !== 42) return null;
    const ifdOffset = u32(4);
    if (ifdOffset + 2 > tiff.length) return null;
    const entryCount = u16(ifdOffset);
    for (let i = 0; i < entryCount; i++) {
      const entryOffset = ifdOffset + 2 + i * 12;
      if (entryOffset + 12 > tiff.length) return null;
      if (u16(entryOffset) === 0x0112) {
        const value = u16(entryOffset + 8);
        return value >= 1 && value <= 8 ? value : null;
      }
    }
    return null;
  }
  return null;
}

/**
 * Remove os segmentos APP1 (EXIF/XMP) de um JPEG sem tocar nos dados da
 * imagem. Se o arquivo não puder ser interpretado, retorna os bytes
 * originais intactos.
 */
export function stripJpegApp1Segments(bytes: Uint8Array): Uint8Array {
  const segments = jpegHeaderSegments(bytes);
  if (!segments || !segments.some(segment => segment.marker === 0xe1)) return bytes;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)]; // SOI
  for (const segment of segments) {
    if (segment.marker === 0xe1) continue;
    parts.push(bytes.subarray(segment.start, segment.end));
  }
  const totalLength = parts.reduce((acc, part) => acc + part.length, 0);
  const result = new Uint8Array(totalLength);
  let pos = 0;
  for (const part of parts) {
    result.set(part, pos);
    pos += part.length;
  }
  return result;
}
