// Maintains the daily event totals (migration 018), the product word index (migration 019) and the daily order totals (proposal 020).
//   refresh     once a day, orders better every 15 minutes; adds what is new. The API stays correct without it, only slower.
//               orders: fails, and changes nothing, while the totals are not in use
//   rebuild     after a bulk load, or after rows were changed or deleted by hand. orders: also the first fill, and the only repair
//   verify      compares everything with the original tables; exit code 1 when something differs. orders: changes nothing, and
//               also ends with 1 when the totals are not in use or a trigger is not the released one
//   invalidate  orders only: switches the totals off, so that reports read orders until the next rebuild
//   DERIVED_DB_HOST=... DERIVED_DB_PORT=... DERIVED_DB_USER=... DERIVED_DB_PASSWORD=... DERIVED_DB_NAME=... \
//   node apps/api/scripts/derived-data.mjs refresh|rebuild|verify|invalidate --approved [events|search|orders]
// Without a part it runs events and search. orders must be named, because 020 may not be applied. It also needs the TRIGGER right on orders and order_items.
// DERIVED_DB_SOCKET may replace the host. Over TCP, DERIVED_DB_SERVER_PUBLIC_KEY_PATH names the server's trusted public key. It reads no .env file, and writes only to the tables of those three migrations.
import mysql from 'mysql2/promise';
import { dbTarget } from '../src/db-target.js';
import { refreshEventRollup, rebuildEventRollup, verifyEventRollup } from '../src/event-rollup.js';
import { invalidateOrderTotals, refreshOrderTotals, rebuildOrderTotals, verifyOrderTotals } from '../src/order-totals.js';
import { refreshSearchWords, rebuildSearchWords, verifySearchWords } from '../src/search-words.js';

const [command, approval, only, extra] = process.argv.slice(2), env = process.env;
const work = { refresh: { events: refreshEventRollup, search: refreshSearchWords, orders: refreshOrderTotals }, rebuild: { events: rebuildEventRollup, search: rebuildSearchWords, orders: rebuildOrderTotals }, verify: { events: verifyEventRollup, search: verifySearchWords, orders: verifyOrderTotals }, invalidate: { orders: invalidateOrderTotals } }[command];
if (!work || extra !== undefined || approval !== '--approved' || (only === undefined ? command === 'invalidate' : !Object.hasOwn(work, only))) {
  console.error('Usage: derived-data.mjs refresh|rebuild|verify --approved [events|search|orders], or invalidate --approved orders (the database owner must approve the target)'); process.exit(2);
}
for (const name of ['USER', 'NAME', ...(env.DERIVED_DB_SOCKET ? [] : ['HOST'])]) if (!env[`DERIVED_DB_${name}`]) { console.error(`Set DERIVED_DB_${name}`); process.exit(2); }
const conn = await mysql.createConnection({ ...dbTarget(env, 'DERIVED_DB'),
  user: env.DERIVED_DB_USER, password: env.DERIVED_DB_PASSWORD ?? '', database: env.DERIVED_DB_NAME, supportBigNumbers: true, bigNumberStrings: true });
try {
  for (const part of only ? [only] : ['events', 'search']) {
    const started = Date.now(), result = await work[part](conn); console.log(JSON.stringify({ part, command, seconds: (Date.now() - started) / 1000, ...result }));
    if (result.differences?.length || result.reason) process.exitCode = 1;
  }
} finally { await conn.end(); }
