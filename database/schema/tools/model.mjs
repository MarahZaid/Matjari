// Reads a schema from information_schema and compares two of them.
import { createHash } from 'node:crypto';

const group = (rows, key) => rows.reduce((map, row) => map.set(row[key], [...(map.get(row[key]) ?? []), row]), new Map());

export function readModel(server, database) {
  const q = sql => server.rows(sql.replaceAll('$DB', `'${database}'`));
  const tables = q(`SELECT JSON_OBJECT('name', TABLE_NAME, 'engine', ENGINE, 'collation', TABLE_COLLATION, 'rowFormat', ROW_FORMAT, 'comment', TABLE_COMMENT)
    FROM information_schema.TABLES WHERE TABLE_SCHEMA = $DB AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`);
  const columns = group(q(`SELECT JSON_OBJECT('table', TABLE_NAME, 'name', COLUMN_NAME, 'type', COLUMN_TYPE, 'nullable', IS_NULLABLE = 'YES',
      'default', COLUMN_DEFAULT, 'extra', EXTRA, 'charset', CHARACTER_SET_NAME, 'collation', COLLATION_NAME, 'generated', GENERATION_EXPRESSION)
    FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = $DB ORDER BY TABLE_NAME, ORDINAL_POSITION`), 'table');
  const indexes = group(q(`SELECT JSON_OBJECT('table', TABLE_NAME, 'index', INDEX_NAME, 'unique', NON_UNIQUE = 0, 'column', COLUMN_NAME,
      'expression', EXPRESSION, 'desc', COLLATION = 'D', 'prefix', SUB_PART, 'type', INDEX_TYPE, 'visible', IS_VISIBLE)
    FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = $DB ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`), 'table');
  const fks = group(q(`SELECT JSON_OBJECT('table', k.TABLE_NAME, 'name', k.CONSTRAINT_NAME, 'column', k.COLUMN_NAME, 'ref', k.REFERENCED_TABLE_NAME,
      'refSchema', IF(k.REFERENCED_TABLE_SCHEMA = $DB, 'same', k.REFERENCED_TABLE_SCHEMA), 'refColumn', k.REFERENCED_COLUMN_NAME,
      'onDelete', r.DELETE_RULE, 'onUpdate', r.UPDATE_RULE)
    FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r
      ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
    WHERE k.TABLE_SCHEMA = $DB AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION`), 'table');
  const checks = group(q(`SELECT JSON_OBJECT('table', t.TABLE_NAME, 'name', t.CONSTRAINT_NAME, 'enforced', t.ENFORCED, 'clause', c.CHECK_CLAUSE)
    FROM information_schema.TABLE_CONSTRAINTS t JOIN information_schema.CHECK_CONSTRAINTS c
      ON c.CONSTRAINT_SCHEMA = t.CONSTRAINT_SCHEMA AND c.CONSTRAINT_NAME = t.CONSTRAINT_NAME
    WHERE t.TABLE_SCHEMA = $DB AND t.CONSTRAINT_TYPE = 'CHECK' ORDER BY t.TABLE_NAME, t.CONSTRAINT_NAME`), 'table');
  const partitions = group(q(`SELECT JSON_OBJECT('table', TABLE_NAME, 'name', PARTITION_NAME, 'method', PARTITION_METHOD,
      'expression', PARTITION_EXPRESSION, 'value', PARTITION_DESCRIPTION)
    FROM information_schema.PARTITIONS WHERE TABLE_SCHEMA = $DB AND PARTITION_NAME IS NOT NULL ORDER BY TABLE_NAME, PARTITION_ORDINAL_POSITION`), 'table');
  // Object types the generator does not write. The build stops if a migration ever adds one.
  const [other] = q(`SELECT JSON_OBJECT(
    'views', (SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA = $DB),
    'triggers', (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = $DB),
    'routines', (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = $DB),
    'events', (SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA = $DB))`);
  const strip = ({ table, ...rest }) => rest;
  const model = {};
  for (const t of tables) {
    const fkGroups = group((fks.get(t.name) ?? []).map(strip), 'name');
    const ixGroups = group((indexes.get(t.name) ?? []).map(strip), 'index');
    model[t.name] = {
      ...t,
      columns: (columns.get(t.name) ?? []).map(strip),
      indexes: [...ixGroups].map(([name, parts]) => ({ name, unique: !!parts[0].unique, type: parts[0].type, visible: parts[0].visible,
        columns: parts.map(p => ({ name: p.column ?? p.expression, desc: !!p.desc, prefix: p.prefix })) })),
      fks: [...fkGroups].map(([name, parts]) => ({ name, ref: parts[0].ref, refSchema: parts[0].refSchema, onDelete: parts[0].onDelete,
        onUpdate: parts[0].onUpdate, columns: parts.map(p => p.column), refColumns: parts.map(p => p.refColumn) })),
      checks: (checks.get(t.name) ?? []).map(strip),
      partitions: (partitions.get(t.name) ?? []).map(strip),
    };
  }
  return { tables: model, other };
}

// One entry per table, column, index, foreign key and check, so that differences can be named.
export function flatten(model) {
  const out = new Map();
  for (const t of Object.values(model.tables)) {
    out.set(t.name, JSON.stringify([t.engine, t.collation, t.rowFormat, t.comment, t.partitions]));
    t.columns.forEach((c, i) => out.set(`${t.name}.${c.name}`, JSON.stringify([i, c])));
    for (const [kind, list] of [['index', t.indexes], ['foreign key', t.fks], ['check', t.checks]])
      for (const x of list) out.set(`${t.name} ${kind} ${x.name}`, JSON.stringify(x));
  }
  return out;
}

export function diff(a, b) {
  const x = flatten(a), y = flatten(b);
  return {
    removed: [...x.keys()].filter(k => !y.has(k)),
    added: [...y.keys()].filter(k => !x.has(k)),
    changed: [...y.keys()].filter(k => x.has(k) && x.get(k) !== y.get(k)),
  };
}

export const fingerprint = model => createHash('sha256').update(JSON.stringify([...flatten(model)].sort((a, b) => (a[0] < b[0] ? -1 : 1)))).digest('hex').slice(0, 12);

export const primaryKey = t => t.indexes.find(i => i.name === 'PRIMARY')?.columns.map(c => c.name) ?? [];
export const uniqueKeys = t => t.indexes.filter(i => i.unique).map(i => i.columns.map(c => c.name));

// Cardinality follows from the declared keys: the child side is "0..1" when its foreign key columns contain a whole
// unique key, and the parent side is "0..1" when any foreign key column may be NULL.
export function cardinality(t, columns) {
  return {
    child: uniqueKeys(t).some(key => key.every(c => columns.includes(c))) ? '0..1' : '0..N',
    parent: columns.some(c => t.columns.find(x => x.name === c).nullable) ? '0..1' : '1',
  };
}

export function tenantScope(t, model) {
  const column = t.columns.find(c => c.name === 'tenant_id');
  if (t.name === 'tenants') return 'TENANT ROOT';
  if (column) return column.nullable ? 'TENANT OPTIONAL' : 'TENANT';
  const via = t.fks.find(f => model.tables[f.ref].columns.some(c => c.name === 'tenant_id' && !c.nullable));
  return via ? `TENANT VIA ${via.ref.toUpperCase()}` : 'GLOBAL';
}

// Parents before children; tables at the same depth keep the order of the domains.
export function dependencyOrder(model, preferred) {
  const names = [...preferred.filter(n => model.tables[n]), ...Object.keys(model.tables).filter(n => !preferred.includes(n))];
  const done = [];
  while (done.length < names.length) {
    const next = names.find(n => !done.includes(n) && model.tables[n].fks.every(f => f.ref === n || done.includes(f.ref)));
    if (!next) throw new Error('Foreign keys form a cycle; the DDL writer needs ALTER TABLE support first');
    done.push(next);
  }
  return done;
}

// Numbers a table's foreign keys and unique keys, so that a diagram can show which columns form one composite key.
// A table with a single key of a kind gets no number.
const label = keys => {
  const names = {}, columns = {};
  keys.forEach(({ name, columns: list }, i) => { names[name] = keys.length > 1 ? String(i + 1) : ''; for (const c of list) (columns[c] ??= []).push(names[name]); });
  return { names, columns };
};
export const foreignKeyLabels = t => label(t.fks.map(f => ({ name: f.name, columns: f.columns })));
export const uniqueKeyLabels = t => label(t.indexes.filter(i => i.unique && i.name !== 'PRIMARY').map(i => ({ name: i.name, columns: i.columns.map(c => c.name) })));

export function counts(model) {
  const t = Object.values(model.tables), sum = f => t.reduce((n, x) => n + f(x), 0);
  return { tables: t.length, columns: sum(x => x.columns.length), generatedColumns: sum(x => x.columns.filter(c => c.generated).length),
    foreignKeys: sum(x => x.fks.length), compositeForeignKeys: sum(x => x.fks.filter(f => f.columns.length > 1).length), tenantForeignKeys: sum(x => x.fks.filter(f => f.columns.includes('tenant_id')).length),
    primaryKeys: sum(x => (primaryKey(x).length ? 1 : 0)), compositePrimaryKeys: sum(x => (primaryKey(x).length > 1 ? 1 : 0)),
    uniqueConstraints: sum(x => x.indexes.filter(i => i.unique && i.name !== 'PRIMARY').length), otherIndexes: sum(x => x.indexes.filter(i => !i.unique).length), indexes: sum(x => x.indexes.length),
    checks: sum(x => x.checks.length), partitionedTables: t.filter(x => x.partitions.length).length };
}

// The same CHECK is stored with the character set of the client that created it: 'x', _utf8mb4'x' or _latin1'x'.
// For these ASCII literals the difference has no effect. Used only when a schema is compared with another server.
export const withoutCharsetLabels = text => text.replace(/_(utf8mb4|utf8mb3|latin1|ascii)(?=\\*')/g, '');
