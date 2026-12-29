// Compares the reconstruction with what was recorded about the shared server. Reads files of this repository only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { counts, withoutCharsetLabels } from './model.mjs';

const indexLines = model => Object.values(model.tables).flatMap(t => t.indexes.map(i => `${t.name}.${i.name}(${i.columns.map(c => c.name).join(',')})`)).sort();
// A rebuilt index changes the order of the lines in SHOW CREATE TABLE, not the table.
const lines = ddl => withoutCharsetLabels(ddl).replace(/ AUTO_INCREMENT=\d+/, '').split('\n').map(l => l.replace(/,$/, '')).sort();

export function checkpoint(root, c, { model, creates }) {
  const names = Object.keys(model.tables).sort(), read = () => JSON.parse(readFileSync(join(root, c.file), 'utf8'));
  let compared;
  if (c.kind === 'counts') {
    const now = counts(model);
    for (const [k, v] of Object.entries(c.expect)) assert.equal(now[k], v, `After ${c.after}: ${k} is ${now[k]}, recorded ${v}`);
    compared = c.expect;
  } else if (c.kind === 'indexes') {
    const e = read(), recorded = e.indexes.map(i => (typeof i === 'string' ? i : `${i.tableName}.${i.indexName}(${i.columnList})`)).sort();
    assert.deepEqual(names, e.tables.map(t => t.name).sort(), `After ${c.after}: other tables than recorded`);
    assert.deepEqual(indexLines(model), recorded, `After ${c.after}: other indexes than recorded`);
    compared = { tables: names.length, indexes: recorded.length };
  } else {
    const recorded = c.path.split('.').reduce((o, k) => o[k], read()), tables = Object.keys(recorded).sort();
    if (!c.partial) assert.deepEqual(names, tables, `After ${c.after}: other tables than recorded`);
    for (const t of tables) assert.deepEqual(lines(creates.get(t)), lines(recorded[t].ddl ?? recorded[t]), `After ${c.after}: ${t} differs from the recorded definition`);
    compared = { definitions: tables.length };
  }
  return { after: c.after, what: c.what, file: c.file, compared, result: 'same' };
}
