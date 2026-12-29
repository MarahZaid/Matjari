import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { authFailure, checkCredentials, passwordLength, passwordStrength } from '../src/auth/credentials.js';

const good = { fullName: 'Lina Qasem', email: 'lina@example.test', password: 'a quiet river 7', passwordConfirmation: 'a quiet river 7' };
const wrong = (changes, register = true) => Object.keys(checkCredentials({ ...good, ...changes }, register));

test('the form refuses exactly what POST /api/auth/register refuses', () => {
  assert.deepEqual(wrong({}), []);
  assert.deepEqual(wrong({ fullName: '  ' }), ['fullName']);
  assert.deepEqual([wrong({ fullName: '😀'.repeat(160) }), wrong({ fullName: 'a'.repeat(161) })], [[], ['fullName']]);
  for (const email of ['', 'lina', 'lina@example', 'li na@example.test', `${'a'.repeat(250)}@b.co`]) assert.deepEqual(wrong({ email }), ['email'], email);
  const both = password => wrong({ password, passwordConfirmation: password });
  assert.deepEqual([both('a'.repeat(11)), both('a'.repeat(12)), both('a'.repeat(72)), both('a'.repeat(73))], [['password'], [], [], ['password']]);
  assert.deepEqual([both('م'.repeat(6)), both('م'.repeat(37))], [[], ['password']], 'the limits count bytes, as on the server');
  assert.deepEqual(wrong({ passwordConfirmation: 'different' }), ['passwordConfirmation']);
  const server = readFileSync(new URL('../../api/src/app.js', import.meta.url), 'utf8');
  assert.ok(server.includes(`Buffer.byteLength(password, 'utf8') < ${passwordLength.min} || Buffer.byteLength(password, 'utf8') > ${passwordLength.max}`), 'the server rule has changed');
});

test('signing in asks only for an address and a password, so older accounts keep working', () => {
  assert.deepEqual(wrong({ password: 'short', email: 'admin@localhost' }, false), []);
  assert.deepEqual(wrong({ password: '', email: '' }, false), ['email', 'password']);
});

test('strength is advice about guessable passwords', () => {
  const level = password => passwordStrength(password, good);
  assert.equal(level('short'), 0);
  for (const weak of ['aaaaaaaaaaaaaa', 'abcabcabcabcabc', '123456789012', 'mypassword2026', 'lina qasem shop!', 'abcdefghijklmnop']) assert.equal(level(weak), 1, weak);
  assert.equal(level('greentable wk'), 2);
  assert.equal(level('Quiet river, 7 boats'), 3);
});

test('a refusal is explained without saying whether an account exists', () => {
  assert.match(authFailure({ status: 401, message: 'Invalid credentials' }, false).message, /do not match/);
  assert.equal(authFailure({ status: 409 }, true).field, 'email');
  assert.equal(authFailure({ status: 429, message: 'Too many login attempts. Please try again later.' }, false).message, 'Too many login attempts. Please try again later.');
  assert.match(authFailure(new TypeError('Failed to fetch'), false).message, /could not be reached/);
  assert.ok(!/undefined|SQL/.test(authFailure({ status: 500, message: 'SQL' }, true).message));
});
