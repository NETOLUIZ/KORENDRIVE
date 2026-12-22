import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePlate, validDriverPhoto } from '../server/utils/photo.js';
import { normalizePhone } from '../server/routes/auth.js';

test('placa: aceita Mercosul e antiga, com ou sem hífen', () => {
  assert.equal(normalizePlate('abc1d23'), 'ABC1D23');
  assert.equal(normalizePlate('ABC-1234'), 'ABC1234');
  assert.equal(normalizePlate(' abc 1d23 '), 'ABC1D23');
  assert.equal(normalizePlate('AB1234'), null);
  assert.equal(normalizePlate('ABCDEFG'), null);
  assert.equal(normalizePlate(''), null);
});

test('foto: só data URL de imagem e de tamanho razoável', () => {
  assert.equal(validDriverPhoto('data:image/jpeg;base64,/9j/4AAQSkZJRg=='), true);
  assert.equal(validDriverPhoto('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert.equal(validDriverPhoto('data:text/html;base64,PGgxPg=='), false);
  assert.equal(validDriverPhoto('https://exemplo.com/a.jpg'), false);
  assert.equal(validDriverPhoto('data:image/jpeg;base64,' + 'A'.repeat(700_000)), false);
  assert.equal(validDriverPhoto(undefined), false);
});

test('celular: só dígitos, sem 55, 10 ou 11 dígitos', () => {
  assert.equal(normalizePhone('(11) 99999-1234'), '11999991234');
  assert.equal(normalizePhone('+55 11 99999-1234'), '11999991234');
  assert.equal(normalizePhone('123'), null);
});
