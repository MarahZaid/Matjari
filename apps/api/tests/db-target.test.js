// The command-line tools log in with the server's trusted key and never ask an unverified server for one.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dbTarget } from '../src/db-target.js';

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const server = pair(), other = pair(), dir = mkdtempSync(join(tmpdir(), 'matjari-key-test-'));
const file = (name, text) => { const path = join(dir, name); writeFileSync(path, text); return path; };
const trusted = file('trusted.pem', server.publicKey), wrong = file('wrong.pem', other.publicKey);
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('database target: socket, defaults, and a pinned key without key retrieval', () => {
  assert.deepEqual(dbTarget({ X_SOCKET: '/run/x.sock', X_HOST: 'ignored' }, 'X'), { socketPath: '/run/x.sock' });
  assert.deepEqual(dbTarget({ X_HOST: 'db' }, 'X'), { host: 'db', port: 3306, allowPublicKeyRetrieval: false });
  assert.deepEqual(dbTarget({ X_HOST: 'db', X_PORT: '3307', X_SERVER_PUBLIC_KEY_PATH: trusted }, 'X'),
    { host: 'db', port: 3307, allowPublicKeyRetrieval: false, serverPublicKey: server.publicKey });
  assert.throws(() => dbTarget({}, 'X'), /Set X_HOST/);
});

test('database target: a missing, private or invalid key file is refused', () => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256', publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  for (const [path, message] of [[join(dir, 'none.pem'), /ENOENT/], [file('private.pem', server.privateKey), /not a private key/],
    [file('text.pem', 'no key'), /RSA public key/], [file('ec.pem', ec.publicKey), /RSA public key/]])
    assert.throws(() => dbTarget({ X_HOST: 'db', X_SERVER_PUBLIC_KEY_PATH: path }, 'X'), message);
});

// Speaks just enough of the MySQL protocol to demand a full caching_sha2_password login over plain TCP.
async function fakeMysql(t) {
  const seen = { keyRequests: 0, passwords: [] }, nonce = Buffer.from('abcdefghijklmnopqrst'), plugin = 'caching_sha2_password\0';
  const tcp = createServer(socket => {
    const send = (sequence, body) => { const head = Buffer.alloc(4); head.writeUIntLE(body.length, 0, 3); head[3] = sequence; socket.write(Buffer.concat([head, body])); };
    // Flags: long password, protocol 41, secure connection, plugin authentication, connect with database.
    const flags = 0x1 | 0x8 | 0x200 | 0x8000 | 0x80000, low = Buffer.alloc(2), high = Buffer.alloc(2); low.writeUInt16LE(flags & 0xffff); high.writeUInt16LE(flags >>> 16);
    send(0, Buffer.concat([Buffer.from([10]), Buffer.from('8.0.46\0'), Buffer.from([1, 0, 0, 0]), nonce.subarray(0, 8), Buffer.from([0]), low, Buffer.from([45, 2, 0]), high, Buffer.from([21]), Buffer.alloc(10), nonce.subarray(8), Buffer.from([0]), Buffer.from(plugin)]));
    let data = Buffer.alloc(0), step = 0;
    socket.on('error', () => {});
    socket.on('data', chunk => {
      data = Buffer.concat([data, chunk]);
      while (data.length >= 4 && data.length >= 4 + data.readUIntLE(0, 3)) {
        const length = data.readUIntLE(0, 3), sequence = data[3], body = data.subarray(4, 4 + length); data = data.subarray(4 + length);
        if (step++ === 0) { send(sequence + 1, Buffer.from([1, 4])); continue; } // "full authentication, please"
        if (length === 1 && body[0] === 2) seen.keyRequests++;
        else if (length === 256) {
          try {
            const plain = privateDecrypt({ key: server.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, body);
            seen.passwords.push(Buffer.from(plain.map((b, i) => b ^ nonce[i % 20])).toString().replace(/\0$/, ''));
          } catch { seen.passwords.push(null); }
        }
        send(sequence + 1, Buffer.concat([Buffer.from([255, 0x15, 0x04]), Buffer.from('#28000Access denied')])); socket.end();
      }
    });
  });
  await new Promise(done => tcp.listen(0, '127.0.0.1', done)); t.after(() => tcp.close());
  return { seen, port: tcp.address().port };
}
const tools = { DERIVED_DB: ['../scripts/derived-data.mjs', 'verify', '--approved'], FINAL_DB: ['../../../database/experiments/t01-t05/measure-final.mjs', '--approved', '--label=key-test'] };
async function runTool(prefix, port, key) {
  const [script, ...args] = tools[prefix], set = { HOST: '127.0.0.1', PORT: port, USER: 'tool', PASSWORD: 'test-password', NAME: 'none', ...(key && { SERVER_PUBLIC_KEY_PATH: key }) };
  const child = spawn(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], { env: { PATH: process.env.PATH, MATJARI_DB102_EVIDENCE: dir, ...Object.fromEntries(Object.entries(set).map(([k, v]) => [`${prefix}_${k}`, String(v)])) } });
  let output = ''; child.stdout.on('data', d => output += d); child.stderr.on('data', d => output += d);
  return { code: await new Promise(done => child.once('close', done)), output };
}

for (const prefix of Object.keys(tools)) test(`${prefix} tool: uses the trusted key, and never asks the server for one`, async t => {
  const { seen, port } = await fakeMysql(t);
  const pinned = await runTool(prefix, port, trusted);
  assert.notEqual(pinned.code, 0); assert.match(pinned.output, /Access denied/); assert.deepEqual(seen.passwords, ['test-password']);
  const without = await runTool(prefix, port);
  assert.notEqual(without.code, 0); assert.match(without.output, /PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED/); assert.equal(seen.passwords.length, 1);
  await runTool(prefix, port, wrong);
  assert.equal(seen.passwords[1], null, 'Another key must not reveal the password');
  assert.equal(seen.keyRequests, 0);
  for (const { output } of [pinned, without]) assert(!output.includes('test-password'));
});
