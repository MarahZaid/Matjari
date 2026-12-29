// READ ONLY. Compares the metadata of a running server with ../expected-metadata.json (written by build.mjs).
// Result for the shared database: ../live-verification.json. Run it there only with the database owner's approval:
//   node compare-live.mjs --defaults-file=/path/client.cnf --database=matjari_shared --owner-approved [--report=FILE]
// client.cnf is an ordinary MySQL option file ([client] host, user, password, ssl settings) outside the repository.
// It reads information_schema, VERSION() and session settings only: no table data, no locks on tables, no writes.
// Every session is set to read only first.
//
// MySQL hides metadata from accounts without the matching privilege: a hidden trigger looks like no trigger. The report
// therefore separates verified metadata, confirmed differences, and absences that this account cannot confirm.
// No further privilege is needed or requested; a smaller account gets a smaller claim.
// Exit code: 0 everything verified, 1 confirmed differences, 2 not compared, 3 no difference seen but not everything was visible.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { counts, flatten, readModel, withoutCharsetLabels } from './model.mjs';

// What the account can see completely, from its own privileges. Tested on MySQL 8.0.46 and 8.4.13 (test.mjs).
// Doubtful cases count as not visible: privileges through roles, and overlapping schema grants, of which MySQL uses only one.
export function readVisibility(server, database) {
  const me = `CONCAT(QUOTE(LEFT(CURRENT_USER(), CHAR_LENGTH(CURRENT_USER()) - CHAR_LENGTH(SUBSTRING_INDEX(CURRENT_USER(), '@', -1)) - 1)), '@', QUOTE(SUBSTRING_INDEX(CURRENT_USER(), '@', -1)))`;
  const [{ partial, roles }] = server.rows("SELECT JSON_OBJECT('partial', @@GLOBAL.partial_revokes, 'roles', CURRENT_ROLE() <> 'NONE')");
  const global = partial ? [] : server.rows(`SELECT JSON_OBJECT('p', PRIVILEGE_TYPE) FROM information_schema.USER_PRIVILEGES WHERE GRANTEE = ${me}`).map(r => r.p);
  const grants = new Map(); // schema pattern -> privileges
  for (const r of server.rows(`SELECT JSON_OBJECT('s', TABLE_SCHEMA, 'p', PRIVILEGE_TYPE) FROM information_schema.SCHEMA_PRIVILEGES
    WHERE GRANTEE = ${me} AND ${partial ? `TABLE_SCHEMA = '${database}'` : `'${database}' LIKE TABLE_SCHEMA`}`)) grants.set(r.s, [...(grants.get(r.s) ?? []), r.p]);
  const lists = [...grants.values()], schema = lists.length ? lists[0].filter(p => lists.every(l => l.includes(p))) : [];
  const has = (anywhere, onServer = []) => global.some(p => [...anywhere, ...onServer].includes(p)) || schema.some(p => anywhere.includes(p));
  const readable = server.rows(`SELECT JSON_OBJECT('t', TABLE_NAME) FROM information_schema.TABLE_PRIVILEGES
    WHERE GRANTEE = ${me} AND TABLE_SCHEMA = '${database}' AND PRIVILEGE_TYPE = 'SELECT'`).map(r => r.t);
  return { allTables: has(['SELECT']), readable, views: has(['SELECT']), triggers: has(['TRIGGER']), events: has(['EVENT']),
    routines: has(['EXECUTE', 'CREATE ROUTINE', 'ALTER ROUTINE'], ['SELECT', 'SHOW_ROUTINE']), rolesActive: !!roles };
}

// Pure comparison, also used by test.mjs. Every expected object ends in exactly one of the three groups.
export function compare(expected, actual, visible) {
  const view = m => new Map([...flatten(m)].map(([k, v]) => [k, withoutCharsetLabels(v)])), a = view(expected), b = view(actual), raw = [flatten(expected), flatten(actual)];
  const verified = [], differences = { missing: [], unexpected: [...b.keys()].filter(k => !a.has(k)), different: [], otherObjects: {} }, unconfirmed = [];
  const complete = table => visible.allTables || visible.readable.includes(table);
  const unsure = (object, reason) => unconfirmed.push({ object, reason });
  for (const [k, value] of a) {
    const table = k.split(/[ .]/)[0], isColumn = k.startsWith(`${table}.`), isPart = / (index|foreign key) /.test(k);
    if (!b.has(k)) {
      if (complete(table)) differences.missing.push(k);
      else unsure(k, actual.tables[table] ? 'The account sees only part of this table.' : 'The table is not visible: it is missing or hidden.');
    } else if (value === b.get(k)) verified.push(k);
    else {
      const [x, y] = [JSON.parse(value), JSON.parse(b.get(k))];
      // Hidden columns shift the positions of the others and shorten keys, so neither is a proven difference.
      if (!complete(table) && (isPart || (isColumn && JSON.stringify(x[1]) === JSON.stringify(y[1])))) unsure(k, 'The account sees only part of this table.');
      else differences.different.push({ object: k, expected: x, actual: y });
    }
  }
  if (!visible.allTables) unsure('further tables', 'The account has no SELECT privilege on the whole schema, so tables that are not expected could be hidden.');
  const need = { views: 'SELECT', triggers: 'TRIGGER', routines: 'EXECUTE, CREATE ROUTINE or ALTER ROUTINE', events: 'EVENT' }, otherObjectsVerified = {};
  for (const [kind, privilege] of Object.entries(need)) {
    const want = expected.other[kind] ?? 0, seen = actual.other[kind];
    if (seen > want || (visible[kind] && seen !== want)) differences.otherObjects[kind] = { expected: want, seen };
    else if (visible[kind]) otherObjectsVerified[kind] = seen;
    if (!visible[kind]) unsure(kind === 'events' ? 'scheduled events' : kind, `${seen} visible, ${want} expected. The account has no proven ${privilege} privilege on the whole schema, so others could be hidden.`);
  }
  const different = differences.missing.length + differences.unexpected.length + differences.different.length + Object.keys(differences.otherObjects).length;
  return { result: different ? 'differences' : unconfirmed.length ? 'incomplete' : 'match', fullSchemaVerified: !different && !unconfirmed.length,
    summary: { verified: verified.length, expected: a.size, confirmedDifferences: different, unconfirmed: unconfirmed.length },
    verified: { objects: verified, otherObjects: otherObjectsVerified }, differences, unconfirmed,
    sameExceptCharsetLabel: verified.filter(k => raw[0].get(k) !== raw[1].get(k)) };
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  const stop = message => { console.error(message); process.exit(2); };
  const args = process.argv.slice(2), value = n => args.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  if (!args.every(a => /^--(defaults-file=.+|database=\w+|report=.+|owner-approved)$/.test(a))) stop('Known options: --defaults-file= --database= --owner-approved --report=');
  if (!args.includes('--owner-approved')) stop('Not started. This contacts a server: get the approval of its owner, then add --owner-approved.');
  const file = value('defaults-file'), database = value('database');
  if (!file || !existsSync(file) || !database) stop('Give an existing --defaults-file and a --database.');
  const client = [`--defaults-file=${resolve(file)}`, '--batch', '--raw', '--skip-column-names', '--default-character-set=utf8mb4', '--connect-timeout=10',
    '--init-command=SET SESSION transaction_read_only = 1, SESSION max_execution_time = 60000'];
  const run = sql => {
    if (!/^\s*SELECT\b/i.test(sql) || /\bINTO\s+(OUTFILE|DUMPFILE)\b|\bFOR\s+(UPDATE|SHARE)\b/i.test(sql)) stop('Only plain SELECT statements are allowed.');
    const r = spawnSync('mysql', client, { input: sql, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.error || r.status) stop(`The server could not be read: ${(r.stderr || String(r.error)).trim().split('\n').at(-1)}`);
    return r.stdout;
  };
  const session = run('SELECT @@session.transaction_read_only, VERSION()').trim().split('\t');
  if (session[0] !== '1') stop('The session is not read only.');
  const expected = JSON.parse(readFileSync(new URL('../expected-metadata.json', import.meta.url), 'utf8'));
  const server = { rows: sql => run(sql).split('\n').filter(Boolean).map(l => JSON.parse(l)) }, visibility = readVisibility(server, database), actual = readModel(server, database);
  if (!Object.keys(actual.tables).length) stop(`No table of ${database} is visible to this account.`);
  const result = compare(expected.model, actual, visibility);
  const report = { note: 'Read-only comparison of metadata with the expected deployed schema. "unconfirmed" lists what this account cannot see completely; it is neither verified nor different.',
    comparedAt: new Date().toISOString(), serverVersion: session[1], database, expectedFingerprint: expected.fingerprint, expected: counts(expected.model), visible: counts(actual), visibility, ...result };
  console.log(JSON.stringify(report, null, 2));
  if (value('report')) writeFileSync(value('report'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  const n = result.summary, open = `Not confirmed, because the account cannot see everything: ${result.unconfirmed.slice(0, 6).map(u => u.object).join(', ')}${n.unconfirmed > 6 ? ` and ${n.unconfirmed - 6} more` : ''}.`;
  console.log({ match: `MATCH: all ${n.expected} expected objects are verified, and the account could have seen any other table, view, trigger, routine or scheduled event.`,
    incomplete: `NO DIFFERENCE SEEN, NOT FULLY VERIFIED: ${n.verified} of ${n.expected} expected objects are verified. ${open}`,
    differences: `DIFFERENT: ${n.confirmedDifferences} confirmed differences, see the report. ${n.unconfirmed ? open : ''}`.trim() }[result.result]);
  process.exitCode = { match: 0, differences: 1, incomplete: 3 }[result.result];
}
