// Shows that the checks fail when they should. Uses two private MySQL servers without a network and the generated files.
//   node --test test.mjs                       (needs podman with the mysql:8.0.46 image)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkErd } from './check-erd.mjs';
import { compare, readVisibility } from './compare-live.mjs';
import { layout, inspect } from './erd.mjs';
import { startContainer, startLocal } from './lab.mjs';
import { readModel } from './model.mjs';

const at = p => fileURLToPath(new URL(p, import.meta.url)), text = p => readFileSync(at(p), 'utf8');
const config = JSON.parse(text('../schema.config.json')), expected = JSON.parse(text('../expected-metadata.json')).model, ddl = text('../ddl/matjari-schema.sql');
const pages = () => config.diagrams.map(d => ({ diagram: d, svg: text(`../erd/${d.id}.svg`) })), drawio = text('../erd/matjari-erd.drawio');
// Accounts with different views of the metadata. auditor sees everything, the others only a part.
const accounts = { reader: ['SELECT ON matjari.*'], auditor: ['SELECT, TRIGGER, EXECUTE, EVENT ON matjari.*'], single: ['SELECT ON matjari.users'], part: ['SELECT (id, status) ON matjari.users'],
  overlap: ['SELECT ON matjari.*', 'TRIGGER, EVENT, EXECUTE ON `matjar%`.*'], byrole: [] };
const prepare = s => { s.run(ddl); for (const [name, list] of Object.entries(accounts)) s.run([`CREATE USER ${name}@localhost IDENTIFIED BY 'lab-only'`, ...list.map(g => `GRANT ${g} TO ${name}@localhost`)].join(';'));
  s.run("CREATE ROLE watcher; GRANT SELECT, TRIGGER, EXECUTE, EVENT ON matjari.* TO watcher; GRANT watcher TO byrole@localhost; SET DEFAULT ROLE watcher TO byrole@localhost"); return s; };
const container = startContainer('docker.io/library/mysql:8.0.46'); // the shared version
let server, other; before(() => { server = prepare(startLocal()); other = prepare(container()); }); after(() => { server.stop(); other.stop(); });
const look = (s, user) => { const as = { rows: sql => { const r = s.attempt(sql, undefined, [`--user=${user}`, '--password=lab-only']); assert(r.ok, r.error); return r.out.split('\n').filter(Boolean).map(l => JSON.parse(l)); } };
  return compare(expected, readModel(as, 'matjari'), readVisibility(as, 'matjari')); };
const everything = { allTables: true, readable: [], views: true, triggers: true, routines: true, events: true };

function live(user, ...extra) {
  const file = join(server.lab, 'client.cnf'); writeFileSync(file, `[client]\nsocket=${server.lab}/mysql.sock\nuser=${user}\npassword=lab-only\n`, { mode: 0o600 });
  const r = spawnSync(process.execPath, [at('compare-live.mjs'), `--defaults-file=${file}`, '--database=matjari', ...extra], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, error: r.stderr, report: r.stdout.startsWith('{') ? JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf('}') + 1)) : null };
}

test('compare-live needs the approval switch', () => { const r = live('reader'); assert.equal(r.code, 2); assert.match(r.error, /approval/); });
test('compare-live verifies the executed DDL and sends only read statements', () => {
  server.run("SET GLOBAL log_output = 'TABLE'; TRUNCATE mysql.general_log; SET GLOBAL general_log = ON");
  const r = live('auditor', '--owner-approved'); server.run('SET GLOBAL general_log = OFF');
  assert.equal(r.code, 0, r.error); assert.equal(r.report.fullSchemaVerified, true); assert.match(r.out, /^MATCH: all 347 /m); assert.deepEqual(r.report.unconfirmed, []);
  const sent = server.run("SELECT REGEXP_REPLACE(CONVERT(argument USING utf8mb4), '\\\\s+', ' ') FROM mysql.general_log WHERE user_host LIKE 'auditor%' AND command_type = 'Query'").trim().split('\n');
  assert(sent.length > 14); for (const s of sent) assert.match(s, /^(SELECT |SET SESSION transaction_read_only = 1, SESSION max_execution_time)/i);
});
test('with SELECT rights only, compare-live makes no claim about triggers, routines and events', () => {
  const r = live('reader', '--owner-approved'); assert.equal(r.code, 3, r.error);
  assert.equal(r.report.result, 'incomplete'); assert.equal(r.report.fullSchemaVerified, false); assert.equal(r.report.summary.verified, 347); assert.equal(r.report.summary.confirmedDifferences, 0);
  assert.deepEqual(r.report.unconfirmed.map(u => u.object), ['triggers', 'routines', 'scheduled events']); assert.deepEqual(r.report.verified.otherObjects, { views: 0 });
  assert.match(r.out, /NOT FULLY VERIFIED/); assert.doesNotMatch(r.out, /^MATCH/m);
});
test('hidden objects are unconfirmed, visible ones are differences, on both MySQL versions', () => {
  for (const s of [server, other]) {
    assert.equal(look(s, 'auditor').result, 'match', s.version); assert.equal(look(s, 'reader').result, 'incomplete', s.version);
    s.run('CREATE TRIGGER hidden_t BEFORE INSERT ON carts FOR EACH ROW SET NEW.id = NEW.id; CREATE PROCEDURE hidden_p() SELECT 1; CREATE EVENT hidden_e ON SCHEDULE EVERY 1 YEAR DISABLE DO SELECT 1', 'matjari');
    const all = look(s, 'auditor'), some = look(s, 'reader'), one = { expected: 0, seen: 1 };
    assert.equal(all.result, 'differences'); assert.deepEqual(all.differences.otherObjects, { triggers: one, routines: one, events: one });
    assert.equal(some.result, 'incomplete'); assert.equal(some.unconfirmed.length, 3);
    s.run('DROP TRIGGER hidden_t; DROP PROCEDURE hidden_p; DROP EVENT hidden_e', 'matjari');
    // One table, or two columns of it: everything else is unconfirmed, never "missing".
    for (const user of ['single', 'part']) { const r = look(s, user); assert.equal(r.result, 'incomplete', JSON.stringify(r.differences)); assert.equal(r.summary.confirmedDifferences, 0); assert(r.unconfirmed.some(u => u.object === 'orders') && r.unconfirmed.some(u => u.object === 'further tables')); }
    const single = look(s, 'single'), part = look(s, 'part');
    assert(single.verified.objects.includes('users.email') && !single.unconfirmed.some(u => u.object.startsWith('users'))); assert(part.unconfirmed.some(u => u.object === 'users.email') && part.verified.objects.includes('users.id'));
    // A change inside the visible part is still found.
    s.run("ALTER TABLE users ALTER status SET DEFAULT 'disabled'", 'matjari'); for (const user of ['single', 'part']) assert.equal(look(s, user).differences.different[0]?.object, 'users.status');
    s.run("ALTER TABLE users ALTER status SET DEFAULT 'active'", 'matjari');
    // MySQL uses one of two overlapping grants, and rights through a role are not evaluated: no full claim in either case.
    for (const user of ['overlap', 'byrole']) assert.equal(look(s, user).result, 'incomplete', `${user} on ${s.version}`);
  }
});
test('compare-live names every kind of change', () => {
  const changes = [
    ['ALTER TABLE users DROP INDEX ix_users_platform_role', 'ALTER TABLE users ADD INDEX ix_users_platform_role (platform_role, id)', r => r.differences.missing.includes('users index ix_users_platform_role')],
    ['CREATE INDEX ix_audit_time_id ON audit_logs (created_at, id)', 'DROP INDEX ix_audit_time_id ON audit_logs', r => r.differences.unexpected.includes('audit_logs index ix_audit_time_id')],
    ['ALTER TABLE customers MODIFY phone VARCHAR(40) NULL', 'ALTER TABLE customers MODIFY phone VARCHAR(30) NULL', r => r.differences.different[0].object === 'customers.phone'],
    ['ALTER TABLE payments ALTER method SET DEFAULT \'manual\'', 'ALTER TABLE payments ALTER method SET DEFAULT \'demo\'', r => r.differences.different[0].object === 'payments.method'],
    ['ALTER TABLE carts DROP FOREIGN KEY fk_carts_customer; ALTER TABLE carts ADD CONSTRAINT fk_carts_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE RESTRICT', null, r => r.differences.different[0].object === 'carts foreign key fk_carts_customer'],
    ['ALTER TABLE inventory ALTER CHECK chk_inventory_reserved NOT ENFORCED', 'ALTER TABLE inventory ALTER CHECK chk_inventory_reserved ENFORCED', r => r.differences.different.some(d => d.object === 'inventory check chk_inventory_reserved')],
    ['CREATE TABLE extra (id INT PRIMARY KEY)', 'DROP TABLE extra', r => r.differences.unexpected.includes('extra')],
    ['CREATE VIEW v AS SELECT 1 AS one', 'DROP VIEW v', r => r.differences.otherObjects.views.seen === 1]];
  for (const [change, undo, found] of changes) {
    server.run(change, 'matjari'); const r = live('auditor', '--owner-approved');
    assert.equal(r.code, 1, change); assert(found(r.report), `${change}: ${JSON.stringify(r.report.differences)}`);
    if (undo) server.run(undo, 'matjari'); else server.run('ALTER TABLE carts DROP FOREIGN KEY fk_carts_customer; ALTER TABLE carts ADD CONSTRAINT fk_carts_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE', 'matjari');
  }
  const end = live('auditor', '--owner-approved'); assert.equal(end.code, 0, JSON.stringify(end.report));
});
test('a character set label alone is not a difference', () => {
  const other = JSON.parse(JSON.stringify(expected).replaceAll('_utf8mb4', '_latin1')), r = compare(expected, other, everything);
  assert.equal(r.result, 'match'); assert(r.sameExceptCharsetLabel.length > 0);
});
test('the ERD check accepts the files and rejects changed ones', () => {
  checkErd({ model: expected, config, pages: pages(), drawio });
  const broken = (name, from, to) => { const list = pages(), p = list.find(x => x.diagram.id === name); assert(p.svg.includes(from), from); p.svg = p.svg.replace(from, to); assert.throws(() => checkErd({ model: expected, config, pages: list, drawio }), `${from} was not noticed`); };
  broken('02-physical-erd', '>reserved_quantity<', '>reserved_qty<');
  broken('02-physical-erd', '>varchar(254)<', '>varchar(255)<');
  broken('02-physical-erd', 'data-id="fk_orders_store"', 'data-id="fk_orders_shop"');
  broken('05-catalogue', 'data-parent="0..1"', 'data-parent="1"');
  broken('08-orders', 'ix_orders_placed_report (', 'ix_orders_other (');
  assert(drawio.includes('id="02-physical-erd-fk_orders_store"'));
  assert.throws(() => checkErd({ model: expected, config, pages: pages(), drawio: drawio.replace('02-physical-erd-fk_orders_store"', '02-physical-erd-fk_x"') }));
});
test('the layout rules notice overlaps', () => {
  const page = layout({ ...config.diagrams.find(d => d.id === '08-orders'), subtitle: '' }, { model: expected, config }); assert.deepEqual(inspect(page).violations, []);
  const box = page.boxes.find(b => b.id === 'payments'), other = page.boxes.find(b => b.id === 'orders'); box.x = other.x + 20; box.y = other.y + 20;
  assert(inspect(page).violations.length > 0);
});
