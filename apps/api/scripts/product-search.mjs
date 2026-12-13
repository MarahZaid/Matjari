import { setTimeout as sleep } from 'node:timers/promises';
import { assertLocalElastic, openElastic, openLocalDb } from '../src/search/local-config.js';
import { claim, deliver, removeDelivered, replayDead } from '../src/search/worker.js';
import { rebuild } from '../src/search/rebuild.js';

const args = process.argv.slice(2);
const shared = args[0] === '--shared';
if (shared) args.shift();
const [command, argument, extra] = args;
const transientDbErrors = new Set(['PROTOCOL_CONNECTION_LOST', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE']);
let db;
let client;
try {
  if (extra !== undefined || !['work', 'rebuild', 'replay', 'retain'].includes(command)
    || (['work', 'retain'].includes(command) && argument !== undefined)) throw new Error('Invalid command');
  if (command === 'rebuild' && process.env.SEARCH_REBUILD_QUIESCED !== '1') throw new Error('Rebuild requires quiesced product writers and workers');
  if (shared) {
    const approval = { work: 'SHARED_WORKER_APPROVED', rebuild: 'SHARED_REBUILD_APPROVED',
      replay: 'SHARED_OUTBOX_MAINTENANCE_APPROVED', retain: 'SHARED_OUTBOX_MAINTENANCE_APPROVED' }[command];
    if (process.env.MATJARI_SHARED_APPROVED !== '1' || process.env[approval] !== '1') {
      throw Object.assign(new Error('Shared command requires separate operation approval'),
        { code: 'SHARED_OPERATION_NOT_APPROVED' });
    }
    const { openSharedDb, openSharedElastic, assertSharedElastic, assertSharedAliases } =
      await import('../src/search/shared-config.js');
    const role = { work: 'worker', rebuild: 'rebuild', replay: 'maintenance', retain: 'maintenance' }[command];
    if (['work', 'rebuild'].includes(command)) {
      client = openSharedElastic(process.env);
      await assertSharedElastic(client);
      if (command === 'work') await assertSharedAliases(client);
    }
    db = await openSharedDb(process.env, role);
  } else {
    db = await openLocalDb(process.env);
    if (['work', 'rebuild'].includes(command)) {
      client = openElastic(process.env);
      await assertLocalElastic(client);
    }
  }
  if (command === 'work') {
    let stopping = false;
    process.on('SIGINT', () => { stopping = true; });
    process.on('SIGTERM', () => { stopping = true; });
    let consecutiveDisconnects = 0;
    if (shared) console.log('Shared worker ready');
    while (!stopping) {
      try {
        const rows = await claim(db);
        const result = rows.length ? await deliver(db, client, rows) : null;
        if (consecutiveDisconnects) console.log('Shared worker database connection recovered');
        consecutiveDisconnects = 0;
        if (result) console.log(JSON.stringify(result));
        if (!stopping && (result?.outage || !rows.length)) await sleep(result?.outage ? 3000 : 1000);
      } catch (error) {
        if (!shared || !transientDbErrors.has(error.code) || consecutiveDisconnects >= 6) throw error;
        // Start a fresh claim on recovery. Any interrupted claim or acknowledgement
        // remains governed by its committed lease, revision, and expiry.
        consecutiveDisconnects++;
        const delay = Math.min(1000 * 2 ** (consecutiveDisconnects - 1), 10000);
        console.warn('Shared worker database transport interrupted', error.code, 'retry', consecutiveDisconnects);
        if (!stopping) await sleep(delay);
      }
    }
  } else if (command === 'rebuild') {
    console.log(JSON.stringify(await rebuild(db, client, argument)));
  } else if (command === 'replay') {
    console.log(JSON.stringify({ requeued: await replayDead(db, argument) }));
  } else {
    console.log(JSON.stringify({ removed: await removeDelivered(db) }));
  }
} catch (error) {
  // Driver diagnostics may contain SQL values or authorization headers.
  console.error('Search command failed. Check target prerequisites, arguments, and sanitized diagnostics.');
  if (typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)) console.error(error.code);
  process.exitCode = 1;
} finally {
  await client?.close();
  await db?.end();
}
