// Lista única de itens salvos dos Mapas Georreferenciados (aba
// Pontos Salvos): reúne, sem duplicar nem mudar o armazenamento,
// os pontos/marcadores e trilhas (savedPoints, trilhas com isTrack),
// as medições de distância (savedDistances) e as áreas calculadas
// (savedAreas). Cada entrada apenas referencia o objeto original da
// sua fonte — editar/excluir continua agindo no estado de origem.

import type { SavedArea, SavedDistance, SavedPoint } from './mapTypes';

export type SavedItemKind = 'ponto' | 'distancia' | 'area' | 'trilha';

export type SavedItemFilter = 'todos' | SavedItemKind;

export type SavedItemEntry =
  | { kind: 'ponto'; key: string; createdAt: number; name: string; item: SavedPoint }
  | { kind: 'trilha'; key: string; createdAt: number; name: string; item: SavedPoint }
  | { kind: 'distancia'; key: string; createdAt: number; name: string; item: SavedDistance }
  | { kind: 'area'; key: string; createdAt: number; name: string; item: SavedArea };

export const SAVED_ITEM_KIND_LABEL: Record<SavedItemKind, string> = {
  ponto: 'Ponto',
  distancia: 'Distância',
  area: 'Área',
  trilha: 'Trilha',
};

export const SAVED_ITEM_FILTERS: Array<{ value: SavedItemFilter; label: string }> = [
  { value: 'todos', label: 'Todos' },
  { value: 'ponto', label: 'Pontos' },
  { value: 'distancia', label: 'Distâncias' },
  { value: 'area', label: 'Áreas' },
  { value: 'trilha', label: 'Trilhas' },
];

// Data de criação defensiva: registros antigos/sem data vão para o
// fim da lista (0), nunca somem nem quebram a ordenação.
const safeCreatedAt = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * Une as quatro fontes numa lista só, mais recentes primeiro.
 * A chave inclui o tipo porque ids podem se repetir entre fontes
 * diferentes (ex.: um ponto e uma área com o mesmo id).
 */
export function buildSavedItems(
  savedPoints: SavedPoint[],
  savedDistances: SavedDistance[],
  savedAreas: SavedArea[],
): SavedItemEntry[] {
  const entries: SavedItemEntry[] = [];

  for (const item of savedPoints ?? []) {
    const kind = item.isTrack ? 'trilha' : 'ponto';
    entries.push({
      kind,
      key: `${kind}:${item.id}`,
      createdAt: safeCreatedAt(item.createdAt),
      name: item.name,
      item,
    } as SavedItemEntry);
  }
  for (const item of savedDistances ?? []) {
    entries.push({
      kind: 'distancia',
      key: `distancia:${item.id}`,
      createdAt: safeCreatedAt(item.createdAt),
      name: item.name,
      item,
    });
  }
  for (const item of savedAreas ?? []) {
    entries.push({
      kind: 'area',
      key: `area:${item.id}`,
      createdAt: safeCreatedAt(item.createdAt),
      name: item.name,
      item,
    });
  }

  // Ordenação estável: empate de data mantém a ordem das fontes.
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => (b.entry.createdAt - a.entry.createdAt) || (a.index - b.index))
    .map(({ entry }) => entry);
}

export function filterSavedItems(
  entries: SavedItemEntry[],
  filter: SavedItemFilter,
): SavedItemEntry[] {
  if (filter === 'todos') return entries;
  return entries.filter(entry => entry.kind === filter);
}

export function countSavedItemsByKind(
  entries: SavedItemEntry[],
): Record<SavedItemFilter, number> {
  const counts: Record<SavedItemFilter, number> = {
    todos: entries.length,
    ponto: 0,
    distancia: 0,
    area: 0,
    trilha: 0,
  };
  for (const entry of entries) counts[entry.kind] += 1;
  return counts;
}

/** "18/12/2026 15:22" (pt-BR); vazio quando não há data válida. */
export function formatSavedItemDate(createdAt: number): string {
  if (!createdAt || !Number.isFinite(createdAt)) return '';
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
