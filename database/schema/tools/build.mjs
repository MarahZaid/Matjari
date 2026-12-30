// Manifest -> disposable MySQL -> DDL, diagrams, expected metadata and validation report.
//   node build.mjs            write everything
//   node build.mjs --check    write nothing; fail if the committed files are out of date
//   --api                     also run the API integration suite on a database created from the DDL (needs redis-server or the redis:7.4 image)
//   --no-container            skip the MySQL 8.0.46 container
//   --out=DIR                 write to another folder
// Every server is private, has no network and is removed afterwards. Nothing here can reach the shared database.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkErd } from './check-erd.mjs';
import { showCreate, writeDdl } from './ddl.mjs';
import { inspect, layout, toDrawio, toSvg } from './erd.mjs';
import { checkpoint } from './evidence.mjs';
import { startContainer, startLocal } from './lab.mjs';
import { counts, diff, fingerprint, flatten, primaryKey, readModel, tenantScope } from './model.mjs';
import { runProbes } from './probes.mjs';

const args = process.argv.slice(2), known = /^--(check|api|no-container|out=.+)$/;
assert(args.every(a => known.test(a)), 'Unknown option. Known: --check --api --no-container --out=');
const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../../..'), target = resolve(args.find(a => a.startsWith('--out='))?.slice(6) ?? join(here, '..'));
const config = JSON.parse(readFileSync(join(here, '../schema.config.json'), 'utf8')), manifest = JSON.parse(readFileSync(join(here, '../deployed-manifest.json'), 'utf8'));
const read = file => readFileSync(join(root, file), 'utf8'), log = message => console.log(message);
const same = { removed: [], added: [], changed: [] }, none = m => assert(Object.values(m.other).every(c => c === 0), 'The manifest creates views, triggers, routines or events. The DDL writer does not support them.');

// --- 1. inputs: only the files of the manifest, unchanged since they were deployed ---------------
for (const s of manifest.steps) {
  assert.equal(createHash('sha256').update(read(s.file)).digest('hex'), s.sha256, `${s.file} is not the recorded file`);
  for (const e of s.evidence) assert(existsSync(join(root, e)), `Evidence ${e} of step ${s.id} is missing`);
}
const numbered = readdirSync(join(root, 'database/migrations')).filter(f => f.endsWith('.sql')).map(f => `database/migrations/${f}`), listed = [...manifest.steps, ...manifest.excluded].map(s => s.file);
for (const f of numbered) assert(listed.includes(f), `${f} is neither deployed nor excluded in deployed-manifest.json`);
const bare = sql => sql.replace(/^--.*$/gm, '').replace(/\s+/g, ' ').replace(/ ?([(),;]) ?/g, '$1').trim().replace(/;$/, '');
const loader = read('apps/api/scripts/shared-seed.mjs').match(/`(CREATE TABLE IF NOT EXISTS \$\{CONTROL\}[^`]+)`/)[1].replace('${CONTROL}', 'db102_shared_seed_runs');
assert.equal(bare(read(manifest.steps.find(s => s.id === 'SEED').file)), bare(loader), 'The checkpoint table differs from the statement of the bulk loader');

function apply(server, database, step) {
  let text = read(step.file);
  if (step.id === '001') text = text.replaceAll('matjari_shared', database); // 001 names its own database
  else assert(!/^\s*(USE|CREATE\s+DATABASE)\s/im.test(text), `${step.file} selects a database itself`);
  server.run(text, step.id === '001' ? undefined : database);
}

// --- 2. reconstruction, step by step, compared with every recorded state --------------------------
const container = args.includes('--no-container') ? null : startContainer('docker.io/library/mysql:8.0.46');
const servers = [startLocal(), ...(container ? [container()] : [])], [local] = servers;
log(`Servers: ${servers.map(s => `${s.version} (${s.name})`).join(', ')}`);
const origin = { tables: {} }, runs = []; let model;
for (const server of servers) {
  let before = { tables: {} }; const records = [];
  for (const step of manifest.steps) {
    apply(server, 'reconstruction', step);
    const after = readModel(server, 'reconstruction'), d = diff(before, after);
    assert(d.added.length + d.changed.length + d.removed.length, `Step ${step.id} changes nothing`);
    if (server === local) for (const t of new Set([...d.added, ...d.changed, ...d.removed].map(k => k.split(/[ .]/)[0]))) (origin.tables[t] ??= []).push(step.id);
    before = after;
    const due = manifest.checkpoints.filter(c => c.after === step.id);
    if (due.length) { const creates = showCreate(server, 'reconstruction', Object.keys(after.tables)); for (const c of due) records.push(checkpoint(root, c, { model: after, creates })); }
  }
  none(before);
  const objects = flatten(before);
  for (const e of manifest.excluded) for (const o of e.absent) assert(!objects.has(o), `${o} of ${e.id} must not exist`);
  assert.equal(records.length, manifest.checkpoints.length);
  if (server === local) model = before; else assert.deepEqual(diff(model, before), same, `${server.version} and ${local.version} give different schemas`);
  runs.push({ server: `MySQL ${server.version}`, recordedStates: records });
  log(`${server.version}: reconstruction equals ${records.length} recorded states`);
}
const placed = Object.values(config.domains).flatMap(d => d.tables), print = fingerprint(model), total = counts(model);
assert.deepEqual([...placed].sort(), Object.keys(model.tables).sort(), 'schema.config.json: domains and tables differ');
for (const t of placed) assert(config.descriptions[t], `Table ${t} needs a description in schema.config.json`);
for (const l of config.logicalReferences) for (const [t, list] of [[l.table, l.columns], [l.ref, l.refColumns]]) for (const c of list) assert(model.tables[t].columns.some(x => x.name === c), `logicalReferences names ${t}.${c}, which does not exist`);
for (const l of [...config.logicalReferences, ...config.derivations]) assert(existsSync(join(root, l.source)), `${l.source} is missing`);

// --- 3. DDL: executed alone on every server, then compared with the reconstruction ----------------
const outputs = new Map(), ddl = writeDdl({ server: local, database: 'reconstruction', model, config, manifest, origin, fingerprint: print });
outputs.set('ddl/matjari-schema.sql', ddl);
const dataOf = (server, database) => server.run(Object.values(model.tables).map(t => `SELECT '${t.name}'; SELECT * FROM \`${t.name}\` ORDER BY ${primaryKey(t).map(c => `\`${c}\``).join(', ')};`).join('\n'), database);
let fromDdl;
for (const [i, server] of servers.entries()) {
  assert.equal(server.run(`SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${config.databaseName}'`).trim(), '0');
  server.run(ddl); // exactly the file, unchanged
  fromDdl = readModel(server, config.databaseName); none(fromDdl);
  assert.deepEqual(diff(readModel(server, 'reconstruction'), fromDdl), same, `${server.version}: the DDL differs from the reconstruction`);
  const names = Object.keys(fromDdl.tables), expected = showCreate(server, 'reconstruction', names);
  for (const [t, text] of showCreate(server, config.databaseName, names)) assert.equal(text, expected.get(t), `${server.version}: SHOW CREATE TABLE ${t} differs`);
  assert.equal(dataOf(server, config.databaseName), dataOf(server, 'reconstruction'), 'Reference data differs');
  assert.equal(fingerprint(fromDdl), print);
  const again = server.attempt(ddl); assert(!again.ok && /database exists/.test(again.error), 'A second run must stop at CREATE DATABASE');
  const redundant = server.rows(`SELECT JSON_OBJECT('table', table_name, 'index', redundant_index_name, 'columns', redundant_index_columns, 'by', dominant_index_name)
    FROM sys.schema_redundant_indexes WHERE table_schema = '${config.databaseName}' ORDER BY table_name, redundant_index_name`);
  Object.assign(runs[i], { ddl: { objectsCompared: flatten(fromDdl).size, differences: 0, showCreateTable: 'same', referenceRows: 'same', secondRun: 'stops, changes nothing' }, redundantIndexes: redundant, probes: runProbes(server, config.databaseName, fromDdl) });
  log(`${server.version}: DDL equals the reconstruction (${flatten(fromDdl).size} objects)`);
}
outputs.set('expected-metadata.json', `${JSON.stringify({ note: 'Metadata of the deployed schema for tools/compare-live.mjs. Written by tools/build.mjs.', fingerprint: print, model: { tables: model.tables, other: model.other } }, null, 1)}\n`);

// --- 4. diagrams, then read back and compared with the database made from the DDL ------------------
const list = Object.values(model.tables), source = `Deployed schema, 28 December 2026 · fingerprint ${print}`;
const without = list.filter(t => t.columns.some(c => c.name === 'tenant_id') && !t.fks.some(f => f.columns.includes('tenant_id'))).map(t => t.name);
const skipped = list.filter(t => t.fks.some(f => f.columns.length > 1 && f.columns.every(c => t.columns.find(x => x.name === c).nullable))).map(t => t.name);
const globals = list.filter(t => tenantScope(t, model) === 'GLOBAL').map(t => t.name), operations = config.domains.operations.tables;
const fill = s => s.replace('{tables}', total.tables).replace('{columns}', total.columns).replace('{relations}', total.foreignKeys);
const drawn = [];
for (const d of config.diagrams) {
  const about = d.domain && config.domains[d.domain], panel = d.tenantOnly ? [
    `Composite keys: a child names tenant, store and row of its parent together. A line, cart item or stock row can therefore not point to another tenant; MySQL rejects it.`,
    `Limits: ${without.join(', ')} has tenant_id but no foreign key. In ${skipped.join(', ')} the tenant is not checked when the store is empty. payments reaches its tenant through orders.`,
    `Without a tenant by design: ${globals.filter(t => !operations.includes(t)).join(', ')}. One shopper account buys from many tenants.`,
    `Platform-wide and not shown: ${globals.filter(t => operations.includes(t)).join(', ')}. MySQL has no row-level security: which tenant a request may read is decided by the API.`] : d.domain ? [
    ...config.undrawn.filter(u => about.tables.includes(u.where.split('.')[0])).map(u => `Not drawn: ${u.where}. ${u.why}`)] : [];
  const page = layout({ ...d, title: d.title, subtitle: fill(d.subtitle ?? about.about), ...(panel.length ? { panel } : {}) }, { model, config }), geometry = inspect(page);
  assert.deepEqual(geometry.violations, [], `${d.id}: layout rules broken`);
  drawn.push(Object.assign(page, { geometry }));
  outputs.set(`erd/${d.id}.svg`, toSvg(page, { config, source }));
  log(`${d.id}: ${page.boxes.length} tables, ${page.edges.length} lines, ${geometry.crossings} crossings, ${d.paper}, scale ${page.scale.toFixed(2)}, names ${page.points.column.toFixed(1)} pt, smallest ${page.points.small.toFixed(1)} pt`);
}
outputs.set('erd/matjari-erd.drawio', toDrawio(drawn, { source }));
const shown = checkErd({ model: fromDdl, config, pages: config.diagrams.map(d => ({ diagram: d, svg: outputs.get(`erd/${d.id}.svg`) })), drawio: outputs.get('erd/matjari-erd.drawio') });
log(`ERD equals the DDL on ${shown.length} pages (SVG and draw.io)`);

// --- 5. API integration suite on the DDL (optional) ------------------------------------------------
let api = null;
if (args.includes('--api')) {
  const name = 'matjari_final_backend_test', socket = join(local.lab, 'redis.sock');
  local.run(ddl.replaceAll(`\`${config.databaseName}\``, `\`${name}\``));
  const options = ['--port', '0', '--unixsocketperm', '700', '--save', '', '--appendonly', 'no'];
  const installed = spawnSync('redis-server', ['--version']).status === 0, name2 = `matjari-schema-redis-${process.pid}`;
  let redis;
  if (installed) redis = spawn('redis-server', [...options, '--unixsocket', socket, '--dir', local.lab], { stdio: 'ignore' });
  else { // only the socket folder is shared with the container
    mkdirSync(join(local.lab, 'redis')); symlinkSync(join(local.lab, 'redis/redis.sock'), socket);
    redis = spawn('podman', ['run', '--rm', '--pull=never', '--network=none', '--entrypoint=redis-server', '--name', name2, `--volume=${join(local.lab, 'redis')}:/run/lab:Z`,
      'docker.io/library/redis:7.4', ...options, '--unixsocket', '/run/lab/redis.sock', '--dir', '/tmp'], { stdio: 'ignore' });
  }
  try {
    for (let i = 0; !existsSync(socket); i++) { assert(i < 100, 'Redis did not start'); await new Promise(done => setTimeout(done, 100)); }
    const run = spawnSync('node', [join(root, 'apps/api/scripts/verify-final-backend.mjs')], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, MATJARI_FINAL_LAB: local.lab } });
    api = { passed: (run.stdout.match(/^PASS /gm) ?? []).length };
    assert.equal(run.status, 0, `API suite failed after ${api.passed} checks:\n${run.stdout.slice(-1500)}\n${run.stderr.slice(-3000)}`);
    log(`API integration suite on the DDL: ${api.passed} checks passed`);
  } finally { if (installed) redis.kill('SIGTERM'); else spawnSync('podman', ['rm', '--force', name2], { stdio: 'ignore' }); }
}
for (const s of servers) s.stop();

// --- 6. files ----------------------------------------------------------------------------------------
const validation = { note: 'Written by database/schema/tools/build.mjs. All servers were disposable and had no network. The shared server was not contacted.',
  schema: { fingerprint: print, ...total }, steps: manifest.steps.map(s => ({ id: s.id, file: s.file, sha256: s.sha256 })), excluded: manifest.excluded.map(e => e.id), runs,
  diagrams: shown.map((s, i) => ({ ...s, paper: drawn[i].paper, crossings: drawn[i].geometry.crossings, layoutViolations: 0, nameTextPt: Math.round(drawn[i].points.column * 10) / 10 })),
  apiSuite: api ? { database: 'created from ddl/matjari-schema.sql', server: `MySQL ${local.version}`, checksPassed: api.passed } : 'not run' };
if (args.includes('--check')) {
  const stale = [...outputs].filter(([f, text]) => !existsSync(join(target, f)) || readFileSync(join(target, f), 'utf8') !== text).map(([f]) => f);
  if (stale.length) { console.error(`Out of date: ${stale.join(', ')}. Run: npm run build`); process.exit(1); }
  log('All generated files are up to date.');
} else {
  outputs.set('validation.json', `${JSON.stringify(validation, null, 2)}\n`);
  for (const dir of ['ddl', 'erd', 'erd/png']) mkdirSync(join(target, dir), { recursive: true });
  for (const [f, text] of outputs) writeFileSync(join(target, f), text);
  const convert = (...a) => execFileSync('rsvg-convert', a), svg = d => join(target, `erd/${d.id}.svg`);
  for (const d of drawn) {
    convert('--format=pdf', `--output=${join(target, `erd/${d.id}.pdf`)}`, svg(d));
    convert('--format=png', `--width=${d.paper === 'A1' ? 6000 : 3600}`, '--keep-aspect-ratio', `--output=${join(target, `erd/png/${d.id}.png`)}`, svg(d));
  }
  convert('--format=pdf', `--output=${join(target, 'erd/matjari-erd.pdf')}`, ...drawn.map(svg));
  log(`Written to ${target}`);
}
process.exit(0);
