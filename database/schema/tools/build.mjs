// Migrations -> disposable MySQL -> DDL, diagrams and validation report.
//   node build.mjs            write everything
//   node build.mjs --check    write nothing; fail if the committed files are out of date
//   --api                     also run the API integration suite on a database created from the DDL (needs redis-server or the redis:7.4 image)
//   --no-container            skip the MySQL 8.0.46 container
//   --migrations=DIR --config=FILE --out=DIR   other inputs and output, for a rehearsal
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { showCreate, writeDdl } from './ddl.mjs';
import { layout, toDrawio, toSvg } from './erd.mjs';
import { startContainer, startLocal } from './lab.mjs';
import { diff, fingerprint, flatten, primaryKey, readModel, tenantScope } from './model.mjs';
import { runProbes } from './probes.mjs';

const args = process.argv.slice(2);
const value = name => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const known = /^--(check|api|no-container|(migrations|config|out)=.+)$/;
assert(args.every(a => known.test(a)), `Unknown option. Known: --check --api --no-container --migrations= --config= --out=`);
const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../../..');
const migrationsDir = resolve(value('migrations') ?? join(root, 'database/migrations'));
const config = JSON.parse(readFileSync(resolve(value('config') ?? join(here, '../schema.config.json')), 'utf8'));
const target = resolve(value('out') ?? join(here, '..'));
const image = 'docker.io/library/mysql:8.0.46';
const log = message => console.log(message);
const pad = n => String(n).padStart(3, '0');

// --- inputs -------------------------------------------------------------------------------------
const files = readdirSync(migrationsDir).filter(f => /^\d{3}_.+\.sql$/.test(f)).sort();
const { current, proposed } = config.layers;
const layerOf = n => (n >= current.from && n <= current.to ? 'current' : proposed && n >= proposed.from && n <= proposed.to ? 'proposed' : null);
for (const f of files) assert(layerOf(Number(f.slice(0, 3))), `${f} belongs to no layer. Add its number to "layers" in schema.config.json.`);
assert.equal(new Set(files.map(f => f.slice(0, 3))).size, files.length, 'Two migrations have the same number');
const layerFiles = layer => files.filter(f => layerOf(Number(f.slice(0, 3))) === layer);
const sql = f => readFileSync(join(migrationsDir, f), 'utf8');

function applyMigration(server, database, file) {
  let text = sql(file);
  if (/^001_/.test(file)) { text = text.replaceAll('matjari_shared', database); } // 001 names its own database
  else assert(!/^\s*(USE|CREATE\s+DATABASE)\s/im.test(text), `${file} selects a database itself`);
  server.run(text, /^001_/.test(file) ? undefined : database);
}

// --- 1. schema from the migrations, one at a time, to learn where every object comes from ---------
const container = args.includes('--no-container') ? null : startContainer(image);
const servers = [startLocal(), ...(container ? [container()] : [])];
const [local] = servers;
log(`Servers: ${servers.map(s => `${s.version} (${s.name})`).join(', ')}`);

const origin = { tables: {}, changes: [], objects: {} };
let before = { tables: {} }, models = {};
for (const file of files) {
  const n = file.slice(0, 3);
  applyMigration(local, 'from_migrations', file);
  const after = readModel(local, 'from_migrations'), d = diff(before, after);
  for (const key of [...d.added, ...d.changed, ...d.removed]) {
    const table = key.split(/[ .]/)[0];
    if (d.added.includes(key)) origin.objects[key] = n;
    if (after.tables[table] && !(origin.tables[table] ??= []).includes(n)) origin.tables[table].push(n);
    if (before.tables[table] && key !== table) {
      const what = `${d.added.includes(key) ? 'adds' : d.removed.includes(key) ? 'drops' : 'changes'} ${key.slice(table.length + 1)}`;
      origin.changes.push({ table, migration: n, what: /^\w+ \w+$/.test(what) ? what.replace(' ', ' column ') : what });
    }
  }
  before = after;
  models[layerOf(Number(n))] = after;
}
models.proposed ??= models.current;
const hasProposals = layerFiles('proposed').length > 0;
for (const model of Object.values(models)) assert(Object.values(model.other).every(c => c === 0), 'The migrations now create views, triggers, routines or events. The DDL writer does not support them yet.');
const placed = Object.values(config.domains).flatMap(d => d.tables);
for (const t of Object.keys(models.proposed.tables)) {
  assert(placed.includes(t), `Table ${t} is new. Add it to a domain in schema.config.json.`);
  assert(config.descriptions[t], `Table ${t} needs a description in schema.config.json.`);
}
for (const l of config.logicalReferences) for (const [t, list] of [[l.table, l.columns], [l.ref, l.refColumns]])
  for (const c of list) assert(models.proposed.tables[t]?.columns.some(x => x.name === c), `logicalReferences names ${t}.${c}, which does not exist`);

// --- 2. DDL -------------------------------------------------------------------------------------
const outputs = new Map();
const layers = [{ kind: 'current', database: 'm_current', files: layerFiles('current'), ddl: 'ddl/matjari-schema.sql' },
  ...(hasProposals ? [{ kind: 'proposed', database: 'm_proposed', files, ddl: 'ddl/matjari-schema-with-proposals.sql' }] : [])];
for (const layer of layers) {
  for (const f of layer.files) applyMigration(local, layer.database, f);
  layer.model = readModel(local, layer.database);
  assert.deepEqual(diff(layer.model, models[layer.kind]), { removed: [], added: [], changed: [] });
  layer.print = fingerprint(layer.model);
  layer.text = writeDdl({ server: local, database: layer.database, model: layer.model, config, origin, fingerprint: layer.print, kind: layer.kind });
  outputs.set(layer.ddl, layer.text);
}

// --- 3. validation: DDL against migrations, on every server -------------------------------------
const report = [];
const dataOf = (server, database, model) => server.run(Object.values(model.tables).map(t =>
  `SELECT '${t.name}'; SELECT * FROM \`${t.name}\` ORDER BY ${primaryKey(t).map(c => `\`${c}\``).join(', ')};`).join('\n'), database);
for (const server of servers) for (const layer of layers) {
  if (server !== local) for (const f of layer.files) applyMigration(server, layer.database, f);
  const name = `ddl_${layer.kind}`, rename = text => text.replaceAll(`\`${config.databaseName}\`;`, `\`${name}\`;`).replace(`DATABASE \`${config.databaseName}\``, `DATABASE \`${name}\``);
  server.run(rename(layer.text));
  const fromMigrations = readModel(server, layer.database), fromDdl = readModel(server, name);
  const d = diff(fromMigrations, fromDdl), objects = flatten(fromDdl).size;
  assert.deepEqual(d, { removed: [], added: [], changed: [] }, `${server.version}: the DDL differs from the migrations`);
  const names = Object.keys(fromDdl.tables), expected = showCreate(server, layer.database, names);
  for (const [t, ddl] of showCreate(server, name, names)) assert.equal(ddl, expected.get(t), `${server.version}: SHOW CREATE TABLE ${t} differs`);
  assert.equal(dataOf(server, name, fromDdl), dataOf(server, layer.database, fromMigrations), 'Reference data differs');
  assert.equal(fingerprint(fromDdl), layer.print, `${server.version}: the schema differs from the one of ${local.version}`);
  const again = server.attempt(rename(layer.text));
  assert(!again.ok && /database exists/.test(again.error), 'A second run must stop at CREATE DATABASE');
  const redundant = server.rows(`SELECT JSON_OBJECT('table', table_name, 'index', redundant_index_name, 'columns', redundant_index_columns, 'by', dominant_index_name)
    FROM sys.schema_redundant_indexes WHERE table_schema = '${name}' ORDER BY table_name, redundant_index_name`);
  report.push({ server: `MySQL ${server.version}`, layer: layer.kind, tables: Object.keys(fromDdl.tables).length, objects, redundant, probes: runProbes(server, name, layer.kind, fromDdl) });
  log(`${server.version}, ${layer.kind}: DDL equals migrations (${objects} objects compared)`);
}

// --- 4. diagrams --------------------------------------------------------------------------------
const model = models.current, all = Object.values(model.tables);
const globals = all.filter(t => tenantScope(t, model) === 'GLOBAL').map(t => t.name);
const source = m => `Migrations ${pad(current.from)}–${pad(m === 'current' ? current.to : proposed.to)} · schema ${fingerprint(models[m])}`;
const drawn = [];
const notDeployed = new Set(Object.keys(origin.objects).filter(k => config.notDeployed[origin.objects[k]]));
const unenforced = all.filter(t => t.columns.some(c => c.name === 'tenant_id') && !t.fks.some(f => f.columns.includes('tenant_id'))).map(t => t.name);
const unchecked = all.filter(t => t.fks.some(f => f.columns.length > 1 && f.columns.every(c => t.columns.find(x => x.name === c).nullable))).map(t => t.name);
for (const d of config.diagrams) {
  if (d.layer === 'proposed' ? !hasProposals : d.domain && !config.domains[d.domain].tables.some(t => model.tables[t])) continue;
  const m = d.layer ?? 'current';
  let change;
  if (m === 'proposed') {
    const delta = diff(models.current, models.proposed), tables = new Map(), marks = {};
    for (const key of [...delta.added, ...delta.changed, ...delta.removed]) {
      const t = key.split(/[ .]/)[0], isNew = !models.current.tables[t];
      if (!tables.has(t)) tables.set(t, isNew ? { isNew, migration: origin.tables[t][0] } : { partial: true, migration: origin.tables[t].at(-1), removed: [] });
      const index = key.match(/ index (.+)$/)?.[1];
      if (!isNew && index && delta.added.includes(key)) marks[index] = 'added';
      if (!isNew && index && delta.removed.includes(key)) tables.get(t).removed.push(models.current.tables[t].indexes.find(i => i.name === index));
    }
    for (const l of config.logicalReferences) if (tables.has(l.table) && !tables.has(l.ref)) tables.set(l.ref, { partial: true, removed: [] });
    change = { tables, marks };
  }
  const fill = text => text.replace('{tables}', all.length).replace('{relations}', all.reduce((n, t) => n + t.fks.length, 0)).replace('{proposed}', proposed ? `${pad(proposed.from)} to ${pad(proposed.to)}` : '');
  const page = await layout({ ...d, title: fill(d.title), subtitle: fill(d.subtitle), ...(d.scoped ? { panel: [
    'Every blue line carries tenant_id. A row can therefore only point to a store, category, product or order of its own tenant; MySQL rejects anything else.',
    [unenforced.length && `No foreign key on tenant_id, so only the API keeps it right: ${unenforced.join(', ')}.`, unchecked.length && `Not checked when the store is empty: ${unchecked.join(', ')}.`].filter(Boolean).join(' '),
    `Global by design: ${globals.join(', ')}. A shopper buys from many tenants with one account.`,
    'MySQL has no row-level security. Which tenant a request may read is decided by the API, which checks the membership and adds tenant_id to its queries.'] } : {}) }, { model: models[m], config, change, notDeployed });
  drawn.push(page);
  outputs.set(`erd/${d.id}.svg`, toSvg(page, { config, source: source(m) }));
  log(`${d.id}: ${page.boxes.length} tables, ${page.edges.length} lines, ${d.paper}, column text ${page.bodyPt.toFixed(1)} pt, small text ${page.textPt.toFixed(1)} pt`);
}
outputs.set('erd/matjari-erd.drawio', toDrawio(drawn, { source, config }));

// --- 5. API integration suite on the generated DDL (optional) -----------------------------------
let api = null;
if (args.includes('--api')) {
  const name = 'matjari_final_backend_test', socket = join(local.lab, 'redis.sock');
  local.run(layers[0].text.replaceAll(`\`${config.databaseName}\``, `\`${name}\``));
  const options = ['--port', '0', '--unixsocketperm', '700', '--save', '', '--appendonly', 'no'];
  const installed = spawnSync('redis-server', ['--version']).status === 0, box = `matjari-schema-redis-${process.pid}`;
  let redis;
  if (installed) redis = spawn('redis-server', [...options, '--unixsocket', socket, '--dir', local.lab], { stdio: 'ignore' });
  else { // only the socket folder is shared with the container
    mkdirSync(join(local.lab, 'redis')); symlinkSync(join(local.lab, 'redis/redis.sock'), socket);
    redis = spawn('podman', ['run', '--rm', '--pull=never', '--network=none', '--entrypoint=redis-server', '--name', box, `--volume=${join(local.lab, 'redis')}:/run/lab:Z`,
      'docker.io/library/redis:7.4', ...options, '--unixsocket', '/run/lab/redis.sock', '--dir', '/tmp'], { stdio: 'ignore' });
  }
  try {
    for (let i = 0; !existsSync(socket); i++) { assert(i < 100, 'Redis did not start'); await new Promise(done => setTimeout(done, 100)); }
    const run = spawnSync('node', [join(root, 'apps/api/scripts/verify-final-backend.mjs')], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, MATJARI_FINAL_LAB: local.lab } });
    api = { passed: (run.stdout.match(/^PASS /gm) ?? []).length };
    assert.equal(run.status, 0, `API suite failed after ${api.passed} checks:\n${run.stdout.slice(-1500)}\n${run.stderr.slice(-3000)}`);
    log(`API integration suite on the generated DDL: ${api.passed} checks passed`);
  } finally { if (installed) redis.kill('SIGTERM'); else spawnSync('podman', ['rm', '--force', box], { stdio: 'ignore' }); }
}

// --- 6. report and files ------------------------------------------------------------------------
const stats = m => { const t = Object.values(models[m].tables), sum = f => t.reduce((n, x) => n + f(x), 0);
  return { fingerprint: fingerprint(models[m]), tables: t.length, columns: sum(x => x.columns.length), foreignKeys: sum(x => x.fks.length),
    tenantForeignKeys: sum(x => x.fks.filter(f => f.columns.includes('tenant_id')).length), primaryKeys: sum(x => (primaryKey(x).length ? 1 : 0)), uniqueConstraints: sum(x => x.indexes.filter(i => i.unique && i.name !== 'PRIMARY').length),
    otherIndexes: sum(x => x.indexes.filter(i => !i.unique).length), checks: sum(x => x.checks.length), partitionedTables: t.filter(x => x.partitions.length).length }; };
const validation = { note: 'Written by database/schema/tools/build.mjs. All servers were disposable and had no network.',
  schema: { current: stats('current'), ...(hasProposals ? { withProposals: stats('proposed') } : {}) },
  logicalReferences: config.logicalReferences.map(l => `${l.table} (${l.columns.join(', ')}) -> ${l.ref}`),
  migrations: files.map(f => ({ file: f, layer: layerOf(Number(f.slice(0, 3))) })), runs: report,
  apiSuite: api ? { database: 'created from ddl/matjari-schema.sql', server: `MySQL ${local.version}`, checksPassed: api.passed } : 'not run' };
if (!args.includes('--check')) outputs.set('validation.json', `${JSON.stringify(validation, null, 2)}\n`);
for (const s of servers) s.stop();

if (args.includes('--check')) {
  const stale = [...outputs].filter(([f, text]) => !existsSync(join(target, f)) || readFileSync(join(target, f), 'utf8') !== text).map(([f]) => f);
  if (stale.length) { console.error(`Out of date: ${stale.join(', ')}. Run: npm run build`); process.exit(1); }
  log('All generated files are up to date.');
} else {
  for (const dir of ['ddl', 'erd']) mkdirSync(join(target, dir), { recursive: true });
  for (const [f, text] of outputs) writeFileSync(join(target, f), text);
  // Files of an earlier build that no longer apply, such as the proposed layer after its approval.
  const gone = [...(hasProposals ? [] : ['ddl/matjari-schema-with-proposals.sql']),
    ...config.diagrams.filter(d => !drawn.some(x => x.id === d.id)).flatMap(d => [`erd/${d.id}.svg`, `erd/${d.id}.pdf`])];
  for (const f of gone) rmSync(join(target, f), { force: true });
  const svgs = drawn.map(d => join(target, `erd/${d.id}.svg`));
  for (const s of svgs) execFileSync('rsvg-convert', ['--format=pdf', `--output=${s.replace(/\.svg$/, '.pdf')}`, s]);
  execFileSync('rsvg-convert', ['--format=pdf', `--output=${join(target, 'erd/matjari-erd.pdf')}`, ...svgs]);
  log(`Written to ${target}`);
}
process.exit(0);
