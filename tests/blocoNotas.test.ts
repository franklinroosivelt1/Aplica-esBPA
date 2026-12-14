import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBlocoNotas,
  serializeBlocoNotas,
  sortBlocoNotas,
  filterBlocoNotas,
  formatBlocoNotaText,
  formatBlocoNotaDateTime,
  type BlocoNota,
} from '../src/utils/blocoNotas';

const notaAntiga = {
  id: 'note-1',
  title: 'Patrulhamento',
  content: 'Sem alterações no trajeto.',
  createdAt: 1_700_000_000_000,
};

test('sem conteúdo salvo abre bloco vazio, sem nota de exemplo', () => {
  assert.deepEqual(parseBlocoNotas(null), { status: 'empty', notes: [] });
  assert.deepEqual(parseBlocoNotas(''), { status: 'empty', notes: [] });
});

test('array vazio continua vazio: apagar todas não ressuscita exemplo', () => {
  assert.deepEqual(parseBlocoNotas('[]'), { status: 'legacy', notes: [] });
});

test('nota antiga (formato original) abre igual', () => {
  const result = parseBlocoNotas(JSON.stringify([notaAntiga]));
  assert.equal(result.status, 'legacy');
  assert.deepEqual(result.notes, [notaAntiga]);
});

test('registro estruturado da etapa 3 vira nota de texto sem perder campos', () => {
  const structured = {
    version: 2,
    customTypes: ['Plantão'],
    records: [
      {
        id: 'note-2',
        title: 'Fiscalização no ramal',
        content: 'Madeira apreendida e lacrada.',
        createdAt: 1_700_000_100_000,
        updatedAt: 1_700_000_200_000,
        eventAt: 1_700_000_050_000,
        recordType: 'Fiscalização',
        vehicle: 'VTR 1234',
        team: 'Equipe Alfa',
        location: 'Ramal do km 12',
        latitude: -9.97499,
        longitude: -67.8243,
        gpsAccuracyMeters: 8.4,
        coordSource: 'gps',
      },
    ],
  };
  const result = parseBlocoNotas(JSON.stringify(structured));
  assert.equal(result.status, 'structured');
  assert.equal(result.notes.length, 1);
  const [note] = result.notes;
  assert.equal(note.id, 'note-2');
  assert.equal(note.title, 'Fiscalização no ramal');
  assert.equal(note.createdAt, 1_700_000_100_000);
  assert.equal(note.updatedAt, 1_700_000_200_000);
  assert.match(note.content, /Data e hora: /);
  assert.match(note.content, /Tipo: Fiscalização/);
  assert.match(note.content, /Viatura: VTR 1234/);
  assert.match(note.content, /Equipe\/Responsável: Equipe Alfa/);
  assert.match(note.content, /Local: Ramal do km 12/);
  assert.match(note.content, /Coordenada: -9\.974990, -67\.824300 \(GPS ±8 m\)/);
  assert.match(note.content, /Madeira apreendida e lacrada\./);
});

test('registro estruturado só com campos (sem relato) não some', () => {
  const structured = {
    version: 2,
    records: [{ id: 'note-3', title: '', content: '', createdAt: 5, vehicle: 'VTR 9' }],
    customTypes: [],
  };
  const result = parseBlocoNotas(JSON.stringify(structured));
  assert.equal(result.status, 'structured');
  assert.equal(result.notes.length, 1);
  assert.equal(result.notes[0].content, 'Viatura: VTR 9');
});

test('dado ilegível é corrupt e não vira bloco vazio', () => {
  assert.equal(parseBlocoNotas('{quebrado').status, 'corrupt');
  assert.equal(parseBlocoNotas('{"version":9}').status, 'corrupt');
  assert.equal(parseBlocoNotas('[42, "x"]').status, 'corrupt');
  assert.equal(
    parseBlocoNotas(JSON.stringify({ version: 2, records: [42], customTypes: [] })).status,
    'corrupt',
  );
});

test('salvar e reler mantém as notas (formato array do original)', () => {
  const notes: BlocoNota[] = [
    { id: 'a', title: 'Um', content: 'Texto um', createdAt: 100 },
    { id: 'b', title: '', content: 'Texto dois', createdAt: 200, updatedAt: 300 },
  ];
  const raw = serializeBlocoNotas(notes);
  assert.ok(Array.isArray(JSON.parse(raw)));
  assert.deepEqual(parseBlocoNotas(raw), { status: 'legacy', notes });
});

test('ordenação: mais recentes primeiro', () => {
  const notes: BlocoNota[] = [
    { id: 'a', title: '', content: 'a', createdAt: 100 },
    { id: 'b', title: '', content: 'b', createdAt: 300 },
    { id: 'c', title: '', content: 'c', createdAt: 200 },
  ];
  assert.deepEqual(sortBlocoNotas(notes).map((n) => n.id), ['b', 'c', 'a']);
});

test('busca simples por título e conteúdo', () => {
  const notes: BlocoNota[] = [
    { id: 'a', title: 'Ramal', content: 'ponte quebrada', createdAt: 100 },
    { id: 'b', title: 'Base', content: 'viatura abastecida', createdAt: 200 },
  ];
  assert.deepEqual(filterBlocoNotas(notes, 'ponte').map((n) => n.id), ['a']);
  assert.deepEqual(filterBlocoNotas(notes, 'BASE').map((n) => n.id), ['b']);
  assert.equal(filterBlocoNotas(notes, '').length, 2);
  assert.equal(filterBlocoNotas(notes, 'nada').length, 0);
});

test('texto de copiar/compartilhar usa o nome Bloco de Notas', () => {
  const text = formatBlocoNotaText({
    id: 'a',
    title: 'Ramal',
    content: 'ponte quebrada',
    createdAt: 1_700_000_000_000,
  });
  assert.match(text, /^\[BLOCO DE NOTAS - /);
  assert.match(text, /RAMAL\n\nponte quebrada$/);
  assert.doesNotMatch(text, /DIÁRIO/);
});

test('data/hora formatada em pt-BR', () => {
  const formatted = formatBlocoNotaDateTime(new Date(2026, 11, 12, 9, 5).getTime());
  assert.equal(formatted, '12/12/2026 às 09:05');
});
