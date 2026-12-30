import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { invalidateOrderTotals, orderTotalsCheck, orderTotalsReady, rebuildOrderTotals, refreshOrderTotals, triggers, verifyOrderTotals } from '../src/order-totals.js';

// The behaviour on a real server is tested by database/experiments/advanced-report-optimization/safety.mjs and correctness.mjs.
const release = new URL('../../../database/releases/advanced-report-optimization/', import.meta.url), sql = readFileSync(new URL('020_order_report_totals.sql', release), 'utf8').replace(/^--.*$/gm, '');
const sha256 = text => createHash('sha256').update(text).digest('hex');
const all = Object.entries(triggers).map(([name, [tableName, event, body]]) => ({ name, tableName, event, timing: 'AFTER', body }));

// A connection that answers what order-totals.js asks for, and records everything it sends.
function fake({ found = all, fingerprint = 'f', rebuiltAt = 'x', guard = 'f' } = {}) {
  const sent = [];
  const query = async text => {
    sent.push(text);
    if (text.includes('GET_LOCK')) return [[{ taken: 1 }]];
    if (text.includes('information_schema.triggers')) return [found];
    if (text.startsWith('SELECT order_totals_guard')) return [[{ guard }]];
    if (text.includes('FROM order_totals_state')) return [[{ fingerprint, rebuiltAt, guard }]];
    return [[]];
  };
  return { sent, query, execute: query, commit: async () => {}, rollback: async () => {}, writes: () => sent.filter(q => /\b(INSERT|UPDATE|DELETE|DROP|CREATE|ALTER)\b/.test(q)) };
}

test('the triggers known to the API are exactly those of the released SQL file', () => {
  const inFile = [...sql.matchAll(/CREATE TRIGGER (\w+) AFTER (\w+) ON (\w+) FOR EACH ROW\n(.*?);\n/gs)].map(([, name, event, table, body]) => [name, [table, event, sha256(body.trim())]]);
  assert.equal(inFile.length, sql.match(/CREATE TRIGGER/g).length);
  assert.deepEqual(Object.fromEntries(inFile), triggers);
  for (const name of Object.keys(triggers)) assert.equal(sql.split(`'${name}'`).length, 2, `${name} is part of order_totals_guard`);
});

test('release.sh accepts only the present SQL files, and rollback names every object of 020', () => {
  const script = readFileSync(new URL('release.sh', release), 'utf8'), undo = readFileSync(new URL('020_rollback.sql', release), 'utf8');
  for (const file of ['020_order_report_totals.sql', '020_rollback.sql']) assert(script.includes(`[${file}]=${sha256(readFileSync(new URL(file, release)))}`), file);
  for (const [, kind, name] of sql.matchAll(/CREATE (TABLE|TRIGGER|FUNCTION) (\w+)/g)) { assert.match(undo, new RegExp(`DROP ${kind} IF EXISTS [^;]*\\b${name}\\b`)); assert(script.includes(`${kind.toLowerCase()} ${name}`), name); }
  assert.equal(sql.match(/COMMENT='Matjari proposal 020'/g).length, 4);
});

test('the totals are used only with a matching fingerprint; without 020 or its rights the reports read orders', async () => {
  const conn = answer => ({ execute: async text => { assert.match(text, /fingerprint = order_totals_guard\(\)/); return answer(); } });
  assert.equal(await orderTotalsReady(conn(() => [[{ id: 1 }]])), true);
  assert.equal(await orderTotalsReady(conn(() => [[]])), false);
  for (const code of ['ER_NO_SUCH_TABLE', 'ER_TABLEACCESS_DENIED_ERROR', 'ER_SP_DOES_NOT_EXIST', 'ER_PROCACCESS_DENIED_ERROR', 'ER_NO_SUCH_USER']) assert.equal(await orderTotalsReady(conn(() => { throw Object.assign(new Error(code), { code }); })), false);
  await assert.rejects(orderTotalsReady(conn(() => { throw Object.assign(new Error('lost'), { code: 'PROTOCOL_CONNECTION_LOST' }); })), /lost/);
});

test('verify never writes, whatever it finds', async () => {
  for (const state of [{}, { found: [] }, { found: all.slice(1) }, { fingerprint: null }, { fingerprint: null, rebuiltAt: null }, { guard: 'other' }]) {
    const conn = fake(state), result = await verifyOrderTotals(conn);
    assert.deepEqual(conn.writes(), []); assert(conn.sent.some(q => q.includes('READ ONLY')));
    assert.equal(result.ready, (state.fingerprint !== null) && !state.guard); assert.equal(result.reason === null, Object.keys(state).length === 0);
  }
});

test('refresh and rebuild change nothing when a trigger is missing or different; refresh never repairs', async () => {
  const different = all.map((row, i) => i ? row : { ...row, body: 'x' }), moved = all.map((row, i) => i ? row : { ...row, tableName: 'payments' });
  for (const [work, states] of [[refreshOrderTotals, [{ found: [] }, { found: all.slice(1) }, { found: different }, { found: moved }, { fingerprint: null }, { fingerprint: null, rebuiltAt: null }, { guard: 'other' }, { guard: null }]], [rebuildOrderTotals, [{ found: [] }, { found: all.slice(1) }, { found: different }, { found: moved }, { guard: null }]]]) {
    for (const state of states) { const conn = fake(state); await assert.rejects(work(conn), /not in use, reports read orders: .*Nothing was changed/); assert.deepEqual(conn.writes(), []); assert(conn.sent.some(q => q.includes('RELEASE_LOCK'))); }
  }
});

test('invalidate only clears the fingerprint', async () => {
  const sent = [], conn = { query: async text => { sent.push(text); return [{ affectedRows: 1 }]; } };
  assert.deepEqual(await invalidateOrderTotals(conn), { invalidated: true });
  assert.deepEqual(sent, ['UPDATE order_totals_state SET fingerprint = NULL WHERE id = 1 AND fingerprint IS NOT NULL']);
});

// The totals join the items of a changed order when they are read, so an item must be written with its order and never change.
// Triggers catch an update or a deletion, but not a later insert: a new write path must be reviewed together with 020.
test('the API writes order items in one place, with their order, and never changes or deletes orders otherwise', () => {
  const folder = new URL('../src/', import.meta.url), found = [];
  for (const file of readdirSync(folder, { recursive: true }).filter(name => name.endsWith('.js'))) {
    const text = readFileSync(new URL(file, folder), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    for (const [match] of text.matchAll(/\b(?:INSERT(?:\s+IGNORE)?\s+INTO|REPLACE(?:\s+INTO)?|UPDATE|DELETE(?:\s+\w+)?\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+(?:orders|order_items)\b/gi)) found.push(`${file}: ${match.replace(/\s+/g, ' ')}`);
  }
  assert.deepEqual(found.sort(), ['checkout.js: INSERT INTO order_items', 'checkout.js: INSERT INTO orders', 'orders.js: UPDATE orders']);
  const grants = readFileSync(new URL('../docs/runtime-grants.sql', import.meta.url), 'utf8');
  assert.match(grants, /^GRANT SELECT, INSERT ON order_items TO/m); assert.match(grants, /^GRANT SELECT, INSERT, UPDATE ON orders TO/m);
});

test('while 020 is absent a running API asks once a minute, without a failing statement, and then uses it', async () => {
  let now = 0, deployed = false, ready = true, broken = null; const sent = [];
  const conn = { async execute(sql) {
    sent.push(sql.includes('information_schema') ? 'present?' : 'fingerprint');
    if (sql.includes('information_schema')) return [deployed ? [{ present: 1 }] : []];
    if (!deployed || broken) throw Object.assign(new Error('x'), { code: broken ?? 'ER_NO_SUCH_TABLE' });
    return [ready ? [{ id: 1 }] : []];
  } };
  const check = orderTotalsCheck({ clock: () => now }), asked = async expected => { sent.length = 0; assert.equal(await check(conn), expected); return [...sent]; };
  assert.deepEqual(await asked(false), ['present?']); assert.deepEqual(await asked(false), []);
  now = 60_000; assert.deepEqual(await asked(false), ['present?']);
  deployed = true; assert.deepEqual(await asked(false), [], 'orders are read a little longer, which is slower but right');
  now = 120_000; assert.deepEqual(await asked(true), ['present?', 'fingerprint']);
  // Switching the totals off must be seen by the very next report, and switching them on again too.
  ready = false; assert.deepEqual(await asked(false), ['fingerprint']); ready = true; assert.deepEqual(await asked(true), ['fingerprint']);
  // Rolled back while the API runs: one failed statement, then none.
  deployed = false; assert.deepEqual(await asked(false), ['fingerprint']); assert.deepEqual(await asked(false), []);
  // Each API has its own memory, and an unknown error is never taken for "absent".
  deployed = true; now = 180_000; broken = 'ER_LOCK_WAIT_TIMEOUT';
  await assert.rejects(check(conn)); broken = null; assert.deepEqual(await asked(true), ['fingerprint']);
  assert.equal(await orderTotalsCheck()(conn), true);
});
