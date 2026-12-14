import * as utm from 'utm';

export interface DmsParts {
  degrees: number;
  minutes: number;
  /** Segundos com 2 casas, sempre abaixo de 60 (excesso vira minuto/grau). */
  seconds: number;
  direction: 'N' | 'S' | 'E' | 'W';
}

/**
 * Converte grau decimal para graus/minutos/segundos sem gerar segundos
 * "60.00" por arredondamento: o total é arredondado em centésimos de
 * segundo antes de separar, então 59.999" vira +1 minuto (e 59'60" vira
 * +1 grau) corretamente.
 */
export function decimalToDMSParts(decimal: number, type: 'lat' | 'lng'): DmsParts {
  const direction = type === 'lat' ? (decimal >= 0 ? 'N' : 'S') : decimal >= 0 ? 'E' : 'W';
  const totalCentiseconds = Math.round(Math.abs(decimal) * 3600 * 100);
  const degrees = Math.floor(totalCentiseconds / 360000);
  const remainder = totalCentiseconds - degrees * 360000;
  const minutes = Math.floor(remainder / 6000);
  const seconds = (remainder - minutes * 6000) / 100;
  return { degrees, minutes, seconds, direction };
}

export function decimalToDMS(decimal: number, type: 'lat' | 'lng'): string {
  if (!Number.isFinite(decimal)) return '—';
  const { degrees, minutes, seconds, direction } = decimalToDMSParts(decimal, type);
  return `${degrees}°${minutes}'${seconds.toFixed(2)}" ${direction}`;
}

export function decimalToUTM(lat: number, lng: number): string {
  try {
    const converted = utm.fromLatLon(lat, lng);
    return `${converted.zoneNum}${converted.zoneLetter} E: ${Math.round(converted.easting)} N: ${Math.round(converted.northing)}`;
  } catch (e) {
    return "UTM Indisponível";
  }
}

// --- Qualidade do sinal GPS (usado na Foto Georreferenciada) ---

/** Idade máxima da posição, em segundos, para capturar sem aviso. */
export const GPS_MAX_AGE_SECONDS = 30;
/** Precisão máxima aceita sem aviso, em metros (raio ±). */
export const GPS_MAX_ACCURACY_METERS = 50;

export interface GpsFixQualityInput {
  /** Precisão informada pelo aparelho em metros (±), ou null se desconhecida. */
  accuracyMeters: number | null;
  /** Segundos desde a última posição recebida. */
  ageSeconds: number;
}

export interface GpsFixQuality {
  level: 'ok' | 'warn' | 'missing';
  /** Motivos do aviso, em linguagem simples (vazio quando ok). */
  reasons: string[];
}

/**
 * Avalia se a posição atual serve para registrar uma foto sem aviso.
 * `null` = nenhuma posição recebida ainda.
 */
export function assessGpsFix(fix: GpsFixQualityInput | null): GpsFixQuality {
  if (!fix) {
    return { level: 'missing', reasons: ['Sem posição GPS ainda (buscando satélites).'] };
  }
  const reasons: string[] = [];
  if (fix.ageSeconds > GPS_MAX_AGE_SECONDS) {
    reasons.push(`Posição GPS desatualizada: última leitura há ${Math.round(fix.ageSeconds)}s (limite ${GPS_MAX_AGE_SECONDS}s).`);
  }
  if (fix.accuracyMeters === null || !Number.isFinite(fix.accuracyMeters)) {
    reasons.push('Precisão do GPS desconhecida neste aparelho.');
  } else if (fix.accuracyMeters > GPS_MAX_ACCURACY_METERS) {
    reasons.push(`GPS impreciso: ±${Math.round(fix.accuracyMeters)} m (limite ±${GPS_MAX_ACCURACY_METERS} m).`);
  }
  return { level: reasons.length > 0 ? 'warn' : 'ok', reasons };
}
