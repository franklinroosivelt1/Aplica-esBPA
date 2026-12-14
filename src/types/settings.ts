
export type CoordFormat = 'DMS' | 'UTM';
export type InfoPosition = 'TopLeft' | 'TopRight' | 'BottomLeft' | 'BottomRight';
// Valores internos mantidos como estavam (ajustes já salvos no aparelho
// continuam válidos); só o rótulo exibido é em português.
export type FontSize = 'Small' | 'Medium' | 'Large';

export interface CameraSettings {
  coordFormat: CoordFormat;
  fontSize: FontSize;
  customText: string;
  position: InfoPosition;
  showDateTime: boolean;
}

export const DEFAULT_SETTINGS: CameraSettings = {
  coordFormat: 'DMS',
  fontSize: 'Medium',
  customText: 'BPA - MONITORAMENTO',
  position: 'BottomLeft',
  showDateTime: true,
};

export const FONT_SIZE_OPTIONS: ReadonlyArray<{ value: FontSize; label: string }> = [
  { value: 'Small', label: 'Pequena' },
  { value: 'Medium', label: 'Média' },
  { value: 'Large', label: 'Grande' },
];

const FONT_SIZE_BY_LABEL: Record<string, FontSize> = {
  Small: 'Small',
  Medium: 'Medium',
  Large: 'Large',
  Pequena: 'Small',
  'Média': 'Medium',
  Media: 'Medium',
  Grande: 'Large',
};

/** Aceita o valor interno antigo e também o rótulo em português. */
export function normalizeFontSize(value: unknown): FontSize {
  return typeof value === 'string' && value in FONT_SIZE_BY_LABEL
    ? FONT_SIZE_BY_LABEL[value]
    : DEFAULT_SETTINGS.fontSize;
}

/**
 * Normaliza ajustes lidos do armazenamento: campos ausentes/inválidos voltam
 * ao padrão em vez de quebrar a tela, e os válidos são preservados.
 */
export function normalizeCameraSettings(raw: unknown): CameraSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
  const saved = raw as Partial<Record<keyof CameraSettings, unknown>>;
  const positions: InfoPosition[] = ['TopLeft', 'TopRight', 'BottomLeft', 'BottomRight'];
  return {
    coordFormat: saved.coordFormat === 'UTM' ? 'UTM' : 'DMS',
    fontSize: normalizeFontSize(saved.fontSize),
    customText: typeof saved.customText === 'string' ? saved.customText : DEFAULT_SETTINGS.customText,
    position: positions.includes(saved.position as InfoPosition)
      ? (saved.position as InfoPosition)
      : DEFAULT_SETTINGS.position,
    showDateTime: typeof saved.showDateTime === 'boolean' ? saved.showDateTime : DEFAULT_SETTINGS.showDateTime,
  };
}
