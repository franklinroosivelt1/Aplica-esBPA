// Funções puras da Cubagem de Madeiras: leitura de número digitado,
// validação de campo e cálculo de volume (Smalian para tora, direto para
// bloco). Sem dependência de tela/armazenamento, para poderem ser testadas
// isoladamente. O cálculo e o formato salvo dos registros não mudaram.

export type CubagemFieldKind = 'comprimentoM' | 'diametroCm' | 'dimensaoBlocoM';

export interface CubagemFieldSpec {
  /** Rótulo usado nas mensagens, ex.: "Comprimento da tora". */
  label: string;
  kind: CubagemFieldKind;
}

export interface CubagemFieldResult {
  /** Valor numérico quando válido; null quando há erro. */
  value: number | null;
  /** Mensagem clara para o usuário quando inválido. */
  error: string | null;
}

/**
 * Faixas plausíveis (generosas, para não barrar caso real de campo):
 * servem para pegar erro de digitação/unidade, ex.: comprimento em cm
 * digitado no campo em metros.
 */
export const CUBAGEM_LIMITS: Record<CubagemFieldKind, { min: number; max: number; unit: string }> = {
  comprimentoM: { min: 0.05, max: 50, unit: 'm' },
  diametroCm: { min: 1, max: 400, unit: 'cm' },
  dimensaoBlocoM: { min: 0.01, max: 5, unit: 'm' },
};

const formatLimit = (value: number): string =>
  value.toLocaleString('pt-BR', { maximumFractionDigits: 2 });

/**
 * Lê um número digitado aceitando vírgula ou ponto decimal ("5,40" e
 * "5.40"), espaços nas pontas e separador de milhar pt-BR ("1.234,5").
 * Retorna null para vazio ou texto que não é número.
 */
export function parseDecimalInput(raw: string): number | null {
  const text = raw.trim().replace(/\s+/g, '');
  if (!text) return null;

  let normalized = text;
  if (text.includes(',') && text.includes('.')) {
    // Formato pt-BR com milhar: 1.234,56 -> 1234.56
    normalized = text.replace(/\./g, '').replace(',', '.');
  } else if (text.includes(',')) {
    normalized = text.replace(',', '.');
  }

  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/** Valida um campo da cubagem e devolve valor ou mensagem de erro clara. */
export function validateCubagemField(raw: string, spec: CubagemFieldSpec): CubagemFieldResult {
  const { label, kind } = spec;
  const limits = CUBAGEM_LIMITS[kind];

  if (!raw.trim()) {
    return { value: null, error: `Informe ${label.toLowerCase()} (em ${limits.unit}).` };
  }

  const value = parseDecimalInput(raw);
  if (value === null) {
    return {
      value: null,
      error: `${label}: "${raw.trim()}" não é um número válido. Use só números, com vírgula ou ponto decimal (ex.: 5,40).`,
    };
  }
  if (value === 0) {
    return { value: null, error: `${label} não pode ser zero. Confira a medida em ${limits.unit}.` };
  }
  if (value < 0) {
    return { value: null, error: `${label} não pode ser negativo. Confira a medida em ${limits.unit}.` };
  }
  if (value < limits.min || value > limits.max) {
    const unitHint =
      kind !== 'diametroCm' && value > limits.max
        ? ' Confira se a medida não foi digitada em centímetros.'
        : kind === 'diametroCm' && value < limits.min
          ? ' Confira se a medida não foi digitada em metros.'
          : '';
    return {
      value: null,
      error: `${label} fora da faixa plausível: ${formatLimit(value)} ${limits.unit}. O aceito é de ${formatLimit(limits.min)} a ${formatLimit(limits.max)} ${limits.unit}.${unitHint}`,
    };
  }

  return { value, error: null };
}

export interface CubagemValidation<T extends string> {
  /** Valores válidos por campo (só os campos sem erro). */
  values: Partial<Record<T, number>>;
  /** Mensagem de erro por campo inválido. */
  errors: Partial<Record<T, string>>;
  /** true quando todos os campos estão válidos. */
  isValid: boolean;
}

/** Valida um conjunto de campos de uma vez (tora ou bloco). */
export function validateCubagemFields<T extends string>(
  fields: Record<T, { raw: string; spec: CubagemFieldSpec }>,
): CubagemValidation<T> {
  const values: Partial<Record<T, number>> = {};
  const errors: Partial<Record<T, string>> = {};

  (Object.keys(fields) as T[]).forEach((key) => {
    const result = validateCubagemField(fields[key].raw, fields[key].spec);
    if (result.error) {
      errors[key] = result.error;
    } else if (result.value !== null) {
      values[key] = result.value;
    }
  });

  return { values, errors, isValid: Object.keys(errors).length === 0 };
}

/** Diâmetros médios do topo e da base da tora, em cm. */
export function toraMeanDiameters(d1: number, d2: number, d3: number, d4: number): { dTop: number; dBase: number } {
  return { dTop: (d1 + d2) / 2, dBase: (d3 + d4) / 2 };
}

/**
 * Volume da tora pelo método de Smalian, em m³.
 * Comprimento em metros; diâmetros D1–D4 em centímetros.
 */
export function calculateToraVolume(lengthM: number, d1: number, d2: number, d3: number, d4: number): number {
  const { dTop, dBase } = toraMeanDiameters(d1, d2, d3, d4);
  const areaTop = Math.PI * Math.pow((dTop / 100) / 2, 2);
  const areaBase = Math.PI * Math.pow((dBase / 100) / 2, 2);
  return ((areaTop + areaBase) / 2) * lengthM;
}

/** Volume do bloco / madeira serrada, em m³ (dimensões em metros). */
export function calculateBlocoVolume(lengthM: number, widthM: number, heightM: number): number {
  return lengthM * widthM * heightM;
}

/**
 * Volume após desconto percentual (ex.: 10% e 30% exibidos na tela,
 * este último da Resol. CONAMA 411/09, art. 9º, § 7º).
 */
export function volumeWithDiscount(volumeM3: number, discountPercent: number): number {
  return volumeM3 * (1 - discountPercent / 100);
}
