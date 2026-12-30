// What the API and the checkout benchmark share: options, clients, results that are never overwritten.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
export function options(args, defaults) {
  const out = { ...defaults };
  for (const a of args) { const [, k, v] = /^--([a-z]+)=(.+)$/.exec(a) ?? []; if (!(k in defaults)) throw new Error(`Unknown option ${a}. Known: ${Object.keys(defaults).map(x => `--${x}=`).join(' ')}`); out[k] = typeof defaults[k] === 'number' ? Number(v) : v; }
  if (!/^[a-z0-9-]+$/.test(out.label ?? '')) throw new Error('Give this run a name: --label=before-020 (small letters, digits, dashes)');
  if (!out.out) throw new Error('Give the folder for the results: --out=<folder>');
  return out;
}
export const numbers = (text, allowed) => String(text).split(',').map(Number).map(n => { if (!allowed.includes(n)) throw new Error(`Use ${allowed.join(', ')}`); return n; });
// Reserved before the first request, so that a long run cannot end by overwriting or losing results.
export function reserve(out, name) {
  mkdirSync(out, { recursive: true }); const file = join(out, `${name}.json`); if (existsSync(file)) throw new Error(`${file} exists. Results are never overwritten; choose another --label`);
  writeFileSync(file, '{"unfinished":true}\n', { flag: 'wx' }); return value => { writeFileSync(file, JSON.stringify(value, null, 1) + '\n'); console.log(`Saved ${file}`); };
}
const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
export async function context(target) {
  const [[size]] = await target.admin.query("SELECT CAST(COALESCE(SUM(data_length+index_length),0) AS CHAR) AS bytes FROM information_schema.tables WHERE table_schema=DATABASE()");
  const [tables] = await target.admin.query("SELECT table_name AS name, CAST(table_rows AS CHAR) AS estimatedRows FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('orders','order_items','products','stores','events','customers','event_daily_counts','order_daily_totals','search_words') ORDER BY 1");
  return { startedAt: new Date().toISOString(), commit: git('rev-parse', 'HEAD'), uncommittedApiFiles: git('status', '--porcelain', '--', 'apps/api/src').split('\n').filter(Boolean).map(l => l.trim().split(/\s+/).pop()),
    computer: { cpu: cpus()[0].model, cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30) }, mysql: target.server.version, bufferPoolMiB: Number(target.server.bufferPool) / 2 ** 20,
    apiConnections: target.connections, data: target.authorization.data, databaseMiB: Math.round(Number(size.bytes) / 2 ** 20), tables: Object.fromEntries(tables.map(t => [t.name, Number(t.estimatedRows)])) };
}
// Runs work(client) again and again until there are enough samples and the time is over. One slow case cannot block the rest for ever.
export async function drive(clients, { samples, seconds }, work) {
  let done = 0; const began = performance.now(), spent = () => (performance.now() - began) / 1000;
  await Promise.all(Array.from({ length: clients }, async (_, client) => { while ((done < samples || spent() < seconds) && spent() < seconds * 10) { done++; await work(client); } }));
  return spent();
}
