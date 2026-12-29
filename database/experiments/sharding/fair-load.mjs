// Scaled deterministic data for the private lab. Same generator and placement as the smoke
// profile. Digests are sums of row hashes, so they do not depend on read order and the two
// shards can be reconciled with the unsharded server without another copy of the data.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fixtures} from './fixtures.mjs';
import {destinations} from './placement.mjs';
import {ensure} from './queries.mjs';
import {Connection} from './mysql-lite.mjs';
import {SQL, checkSession, verifyKernel} from './attest.mjs';

const MOD = 1n << 256n;
const PAGE = 5000;
export const ROLES = ['baseline', 'shard0', 'shard1'];
const DDL = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8').replaceAll('`', '');
export const TABLES = [...DDL.matchAll(/^CREATE TABLE (\w+)/gm)].map(m => m[1]);
const KEYS = Object.fromEntries(TABLES.map(t => [t,
  DDL.match(new RegExp(`CREATE TABLE ${t} [\\s\\S]*?PRIMARY KEY \\(([^)]+)\\)`))[1].split(',')]));

function canonical(value, column) {
  if (value === null) return null;
  if (column !== 'metadata') return String(value);
  const {source, orderId, ...rest} = JSON.parse(value);
  ensure(!Object.keys(rest).length, 'Unexpected metadata');
  return JSON.stringify({source, orderId});
}

export function accumulator() {
  const tables = {};
  return {
    add(table, row) {
      const entry = tables[table] ??= {rows: 0, sum: 0n};
      const text = JSON.stringify([table, ...Object.keys(row).sort().map(k => [k, canonical(row[k], k)])]);
      entry.sum = (entry.sum + BigInt('0x' + createHash('sha256').update(text).digest('hex'))) % MOD;
      entry.rows++;
    },
    finish: () => Object.fromEntries(Object.entries(tables).sort().map(([t, v]) =>
      [t, {rows: v.rows, sum: v.sum.toString(16).padStart(64, '0')}])),
  };
}

export function* routed(orders, role) {
  let order;
  for (const [table, row] of fixtures(orders)) {
    if (table === 'orders') order = row;
    if (role === 'baseline' || destinations(table, row, order).includes(ROLES.indexOf(role) - 1)) yield [table, row];
  }
}

export function manifest(orders) {
  const parts = ROLES.map(accumulator);
  let order;
  for (const [table, row] of fixtures(orders)) {
    if (table === 'orders') order = row;
    parts[0].add(table, row);
    for (const shard of destinations(table, row, order)) parts[shard + 1].add(table, row);
  }
  return Object.fromEntries(ROLES.map((r, i) => [r, parts[i].finish()]));
}

async function load({pin, orders, role}) {
  verifyKernel(pin);
  const db = await Connection.open(pin.socket, pin.database, 120000);
  const check = async () => {
    verifyKernel(pin);
    id = checkSession((await db.query(SQL)).rows[0], pin, id, false);
    verifyKernel(pin);
  };
  let id = null;
  await check();
  let window = new Map(), count = 0, batches = 0;
  async function flush() {
    for (const table of TABLES) { // topological order, foreign key checks stay enabled
      const rows = window.get(table) ?? [];
      while (rows.length) {
        const size = 2 ** Math.min(7, Math.floor(Math.log2(rows.length)));
        const batch = rows.splice(0, size), columns = Object.keys(batch[0]);
        const group = '(' + columns.map(() => '?').join() + ')';
        const {affected} = await db.execute(`INSERT INTO ${table} (${columns.join()}) VALUES ` +
          Array(size).fill(group).join(), batch.flatMap(r => columns.map(k => r[k])));
        ensure(affected === size, 'Insert count in ' + table);
      }
    }
    window = new Map();
    if (++batches % 20 === 0) {
      await db.query('COMMIT');
      await db.query('START TRANSACTION');
    }
  }
  await db.query('START TRANSACTION');
  for (const [table, row] of routed(orders, role)) {
    // Flush only before an order, never between an order and its dependent rows.
    if (count >= 900 && (table === 'orders' || table === 'stores')) { await flush(); count = 0; }
    if (!window.has(table)) window.set(table, []);
    window.get(table).push(row);
    count++;
  }
  await flush();
  await db.query('COMMIT');
  await check();
  await db.query('ANALYZE TABLE ' + TABLES.join());
  // Read every stored column back, in primary-key pages.
  const stored = accumulator();
  for (const table of TABLES) {
    const key = KEYS[table];
    let last = null;
    for (;;) {
      const where = last ? ` WHERE (${key.join()}) > (${key.map(() => 'CAST(? AS UNSIGNED)').join()})` : '';
      const {rows, columns} = await db.execute(`SELECT * FROM ${table}${where} ORDER BY ${key.join()} LIMIT ${PAGE}`, last ?? []);
      for (const cells of rows) stored.add(table, Object.fromEntries(columns.map((c, i) => [c.name, cells[i]])));
      if (rows.length < PAGE) break;
      last = key.map(k => rows.at(-1)[columns.findIndex(c => c.name === k)]);
    }
  }
  await check();
  db.close();
  return stored.finish();
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  if (process.argv[2] === '--manifest') {
    process.stdout.write(JSON.stringify(manifest(Number(process.argv[3]))) + '\n');
  } else {
    ensure(process.argv[2] === '--load', 'Invalid loader mode');
    let body = '';
    for await (const chunk of process.stdin) body += chunk;
    process.stdout.write(JSON.stringify(await load(JSON.parse(body))) + '\n');
  }
}
