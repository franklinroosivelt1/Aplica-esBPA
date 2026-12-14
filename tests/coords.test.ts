import { test } from 'node:test';
import assert from 'node:assert/strict';
import proj4 from 'proj4';
import {
  decimalToDMS,
  decimalToDMSParts,
  decimalToUTM,
  assessGpsFix,
  GPS_MAX_AGE_SECONDS,
  GPS_MAX_ACCURACY_METERS,
} from '../src/utils/coords';

// Rio Branco-AC (referência conhecida)
const RB_LAT = -9.97499;
const RB_LNG = -67.8243;

test('DMS de Rio Branco', () => {
  assert.equal(decimalToDMS(RB_LAT, 'lat'), `9°58'29.96" S`);
  assert.equal(decimalToDMS(RB_LNG, 'lng'), `67°49'27.48" W`);
});

test('DMS: hemisférios N/S/E/W e zero', () => {
  assert.equal(decimalToDMSParts(9.5, 'lat').direction, 'N');
  assert.equal(decimalToDMSParts(-9.5, 'lat').direction, 'S');
  assert.equal(decimalToDMSParts(67.5, 'lng').direction, 'E');
  assert.equal(decimalToDMSParts(-67.5, 'lng').direction, 'W');
  assert.deepEqual(decimalToDMSParts(0, 'lat'), { degrees: 0, minutes: 0, seconds: 0, direction: 'N' });
});

test('DMS: arredondamento nunca gera 60.00" (carry para minuto/grau)', () => {
  // 9°59'59.999" arredonda para 10°00'00.00"
  const almostTen = -(9 + 59 / 60 + 59.999 / 3600);
  assert.deepEqual(decimalToDMSParts(almostTen, 'lat'), {
    degrees: 10,
    minutes: 0,
    seconds: 0,
    direction: 'S',
  });
  // 9°58'59.999" arredonda para 9°59'00.00"
  const almostMinute = -(9 + 58 / 60 + 59.999 / 3600);
  assert.deepEqual(decimalToDMSParts(almostMinute, 'lat'), {
    degrees: 9,
    minutes: 59,
    seconds: 0,
    direction: 'S',
  });
  // Varredura: segundos sempre < 60 e minutos sempre < 60
  for (let i = 0; i <= 3600; i++) {
    const parts = decimalToDMSParts(-9 - i / 3600, 'lat');
    assert.ok(parts.seconds < 60, `segundos ${parts.seconds}`);
    assert.ok(parts.minutes < 60, `minutos ${parts.minutes}`);
  }
});

test('UTM de Rio Branco: zona 19L e E/N conferem com proj4 (EPSG:32719)', () => {
  proj4.defs('EPSG:32719', '+proj=utm +zone=19 +south +datum=WGS84 +units=m +no_defs');
  const [easting, northing] = proj4('EPSG:4326', 'EPSG:32719', [RB_LNG, RB_LAT]);
  assert.equal(
    decimalToUTM(RB_LAT, RB_LNG),
    `19L E: ${Math.round(easting)} N: ${Math.round(northing)}`,
  );
  assert.equal(decimalToUTM(RB_LAT, RB_LNG), '19L E: 628870 N: 8897124');
});

test('assessGpsFix: sem posição = missing', () => {
  const quality = assessGpsFix(null);
  assert.equal(quality.level, 'missing');
  assert.ok(quality.reasons.length > 0);
});

test('assessGpsFix: posição velha gera aviso', () => {
  const quality = assessGpsFix({ accuracyMeters: 5, ageSeconds: GPS_MAX_AGE_SECONDS + 30 });
  assert.equal(quality.level, 'warn');
  assert.match(quality.reasons.join(' '), /desatualizada/);
});

test('assessGpsFix: posição imprecisa ou sem precisão gera aviso', () => {
  const imprecise = assessGpsFix({ accuracyMeters: GPS_MAX_ACCURACY_METERS + 40, ageSeconds: 2 });
  assert.equal(imprecise.level, 'warn');
  assert.match(imprecise.reasons.join(' '), /impreciso/);
  const unknown = assessGpsFix({ accuracyMeters: null, ageSeconds: 2 });
  assert.equal(unknown.level, 'warn');
  assert.match(unknown.reasons.join(' '), /desconhecida/);
});

test('assessGpsFix: posição recente e precisa = ok (limites inclusive)', () => {
  assert.deepEqual(assessGpsFix({ accuracyMeters: 8, ageSeconds: 3 }), { level: 'ok', reasons: [] });
  assert.equal(
    assessGpsFix({ accuracyMeters: GPS_MAX_ACCURACY_METERS, ageSeconds: GPS_MAX_AGE_SECONDS }).level,
    'ok',
  );
});

