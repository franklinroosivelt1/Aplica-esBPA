// Funções puras do Bloco de Notas: formato salvo, migração segura das
// notas antigas e dos registros estruturados (etapa 3, revertida a pedido
// de Franklin) de volta para notas de texto simples.
//
// Formato salvo (o mesmo do módulo original): localStorage
// 'bpa_diario_de_bordo_notes' com um array de notas
// { id, title, content, createdAt, updatedAt? }. A chave antiga é mantida
// de propósito para as notas já salvas nos aparelhos continuarem abrindo.
// Formato estruturado (v2, etapa 3): mesma chave, objeto
// { version: 2, records: [...], customTypes: [...] } — cada registro é
// convertido em nota de texto, com os campos preenchidos virando linhas
// legíveis no conteúdo, sem perder nada.
// Dado ilegível nunca é apagado por estas funções: quem chama decide,
// com o conteúdo original em mãos.

export const BLOCO_NOTAS_STORAGE_KEY = 'bpa_diario_de_bordo_notes';
/** Cópia do conteúdo ilegível, guardada antes de começar um bloco novo. */
export const BLOCO_NOTAS_CORRUPT_BACKUP_KEY = 'bpa_diario_de_bordo_notes_ilegivel_backup';

export interface BlocoNota {
  id: string;
  title: string;
  content: string;
  createdAt: number;
  updatedAt?: number;
}

export type BlocoNotasLoadStatus = 'empty' | 'legacy' | 'structured' | 'corrupt';

export interface BlocoNotasLoadResult {
  status: BlocoNotasLoadStatus;
  notes: BlocoNota[];
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const optionalText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

export function formatBlocoNotaDateTime(timestamp: number): string {
  const d = new Date(timestamp);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${day}/${month}/${year} às ${hours}:${minutes}`;
}

/**
 * Converte um item salvo (nota antiga ou registro estruturado da etapa 3)
 * em nota de texto simples, preservando tudo o que existe: os campos
 * estruturados preenchidos viram linhas "Rótulo: valor" no início do
 * conteúdo, seguidas do relato original. Retorna null para item que não
 * é uma nota aproveitável.
 */
export function normalizeBlocoNota(raw: unknown): BlocoNota | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const title = typeof item.title === 'string' ? item.title : '';
  const content = typeof item.content === 'string' ? item.content : '';
  const createdAt = isFiniteNumber(item.createdAt) ? item.createdAt : null;

  const metaLines: string[] = [];
  if (isFiniteNumber(item.eventAt) && item.eventAt !== createdAt) {
    metaLines.push(`Data e hora: ${formatBlocoNotaDateTime(item.eventAt)}`);
  }
  const recordType = optionalText(item.recordType);
  if (recordType) metaLines.push(`Tipo: ${recordType}`);
  const vehicle = optionalText(item.vehicle);
  if (vehicle) metaLines.push(`Viatura: ${vehicle}`);
  const team = optionalText(item.team);
  if (team) metaLines.push(`Equipe/Responsável: ${team}`);
  const location = optionalText(item.location);
  if (location) metaLines.push(`Local: ${location}`);
  if (
    isFiniteNumber(item.latitude) && Math.abs(item.latitude) <= 90 &&
    isFiniteNumber(item.longitude) && Math.abs(item.longitude) <= 180
  ) {
    const base = `${item.latitude.toFixed(6)}, ${item.longitude.toFixed(6)}`;
    const parts: string[] = [];
    if (item.coordSource === 'gps') {
      parts.push(
        isFiniteNumber(item.gpsAccuracyMeters) && item.gpsAccuracyMeters >= 0
          ? `GPS ±${Math.round(item.gpsAccuracyMeters)} m`
          : 'GPS',
      );
    } else if (item.coordSource === 'manual') {
      parts.push('digitada manualmente');
    }
    metaLines.push(`Coordenada: ${parts.length > 0 ? `${base} (${parts.join(', ')})` : base}`);
  }

  if (!title && !content && metaLines.length === 0 && createdAt === null) return null;

  const finalContent = metaLines.length > 0
    ? [metaLines.join('\n'), content.trim()].filter(Boolean).join('\n\n')
    : content;

  const note: BlocoNota = {
    id: typeof item.id === 'string' && item.id
      ? item.id
      : `note-${createdAt ?? 0}-${Math.random().toString(36).substring(2, 7)}`,
    title,
    content: finalContent,
    createdAt: createdAt ?? (isFiniteNumber(item.eventAt) ? item.eventAt : Date.now()),
  };
  if (isFiniteNumber(item.updatedAt)) note.updatedAt = item.updatedAt;
  return note;
}

/**
 * Lê o conteúdo salvo do Bloco de Notas sem apagar nada:
 * - sem conteúdo -> 'empty' (bloco novo, sem nota de exemplo);
 * - array -> notas antigas ('legacy'), inclusive array vazio (apagar
 *   todas as notas não ressuscita exemplo nenhum);
 * - objeto version 2 -> registros estruturados convertidos ('structured');
 * - qualquer outra coisa -> 'corrupt', com zero notas: o chamador NÃO
 *   deve sobrescrever o conteúdo original sem decisão do usuário.
 */
export function parseBlocoNotas(raw: string | null): BlocoNotasLoadResult {
  if (raw === null || raw.trim() === '') {
    return { status: 'empty', notes: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 'corrupt', notes: [] };
  }
  if (Array.isArray(parsed)) {
    const notes = parsed
      .map(normalizeBlocoNota)
      .filter((note): note is BlocoNota => note !== null);
    // Array com itens, mas nenhum aproveitável: trata como ilegível para
    // não sobrescrever o original em silêncio.
    if (parsed.length > 0 && notes.length === 0) {
      return { status: 'corrupt', notes: [] };
    }
    return { status: 'legacy', notes };
  }
  if (parsed && typeof parsed === 'object') {
    const store = parsed as Record<string, unknown>;
    if (store.version === 2 && Array.isArray(store.records)) {
      const notes = store.records
        .map(normalizeBlocoNota)
        .filter((note): note is BlocoNota => note !== null);
      if (store.records.length > 0 && notes.length === 0) {
        return { status: 'corrupt', notes: [] };
      }
      return { status: 'structured', notes };
    }
  }
  return { status: 'corrupt', notes: [] };
}

/** Formato salvo: o array de notas do módulo original. */
export function serializeBlocoNotas(notes: BlocoNota[]): string {
  return JSON.stringify(notes);
}

/** Mais recentes primeiro, como no módulo original. */
export function sortBlocoNotas(notes: BlocoNota[]): BlocoNota[] {
  return [...notes].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

/** Busca simples por título/conteúdo, como no módulo original. */
export function filterBlocoNotas(notes: BlocoNota[], query: string): BlocoNota[] {
  const sorted = sortBlocoNotas(notes);
  const q = query.trim().toLowerCase();
  if (!q) return sorted;
  return sorted.filter(
    (note) =>
      (note.title && note.title.toLowerCase().includes(q)) ||
      (note.content && note.content.toLowerCase().includes(q)),
  );
}

/** Uma nota em texto puro (copiar/compartilhar). */
export function formatBlocoNotaText(note: BlocoNota): string {
  const titleHeader = note.title ? `${note.title.toUpperCase()}\n\n` : '';
  return `[BLOCO DE NOTAS - ${formatBlocoNotaDateTime(note.createdAt)}]\n${titleHeader}${note.content}`;
}
