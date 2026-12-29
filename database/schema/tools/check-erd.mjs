// Reads the finished SVG and draw.io text back and compares what they show with a schema model.
// The model comes from a database that was created from the DDL file, so this compares ERD and DDL.
import assert from 'node:assert/strict';
import { cardinality, foreignKeyLabels, primaryKey, uniqueKeyLabels } from './model.mjs';

const plain = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const shape = c => `${c.type.replace('tinyint(1)', 'boolean').replace(/^enum\(.*$/, 'enum')}${/auto_increment/.test(c.extra) ? ' AI' : ''}${c.nullable ? ' NULL' : ''}`;
const flagsOf = t => { const fk = foreignKeyLabels(t).columns, uk = uniqueKeyLabels(t).columns, pk = primaryKey(t);
  return c => [pk.includes(c) ? 'PK' : '', fk[c] ? `FK${fk[c].join(',')}` : '', uk[c] ? `UK${uk[c].join(',')}` : ''].filter(Boolean).join(' '); };

function fromSvg(svg) {
  const tables = new Map(), edges = [];
  for (const [, name, stub, body] of svg.matchAll(/<g class="table" data-table="(\w+)"( data-stub="1")?[^>]*>(.*?)<\/g>/g)) {
    const rows = [];
    for (const [, cls, value] of body.matchAll(/<text class="(\w+)"[^>]*>([^<]*)<\/text>/g)) {
      if (cls === 'name') assert.equal(value, name);
      if (cls === 'flags') rows.push({ flags: value });
      if (cls === 'column') { if (rows.at(-1)?.flags && !rows.at(-1).name) rows.at(-1).name = value; else rows.push({ flags: '', name: value }); }
      if (cls === 'type') rows.at(-1).type = plain(value);
      if (cls === 'null') rows.at(-1).type += ' NULL';
    }
    tables.set(name, { stub: !!stub, rows, text: plain(body.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ') });
  }
  for (const [, id, kind, from, to, columns, parent, child] of svg.matchAll(/<g class="relationship" data-id="(\w+)" data-kind="(\w+)" data-from="(\w+)" data-to="(\w+)" data-columns="([\w,]+)" data-parent="([^"]*)" data-child="([^"]*)"/g)) edges.push({ id, kind, from, to, columns, parent, child });
  return { tables, edges };
}
function fromDrawio(page, id) {
  const ends = { ERmandOne: '1', ERzeroToOne: '0..1', ERzeroToMany: '0..N' }, tables = new Map(), edges = [], ids = new Set();
  for (const [, cell, value, style, rest] of page.matchAll(/<mxCell id="([^"]+)" value="([^"]*)" style="([^"]*)"([^>]*)>/g)) {
    assert(!ids.has(cell), `draw.io: cell ${cell} exists twice`); ids.add(cell);
    const name = cell.slice(id.length + 1), text = plain(plain(value).replace(/<[^>]+>/g, ''));
    if (/^swimlane|^rounded=1;arcSize=10/.test(style)) { tables.set(name, []); continue; }
    const row = name.match(/^(\w+)-(\d+)([knt])$/);
    if (row) { const list = tables.get(row[1]), r = list.find(x => x.i === row[2]) ?? (list.push({ i: row[2], flags: '' }), list.at(-1)); r[{ k: 'flags', n: 'name', t: 'type' }[row[3]]] = text; }
    if (/ edge="1"/.test(rest)) { const [, from, to] = rest.match(/source="([^"]+)" target="([^"]+)"/), s = style.match(/startArrow=(\w+);endArrow=(\w+)/);
      assert(ids.has(from) && ids.has(to), `draw.io: ${name} has no table at one end`);
      edges.push({ id: name, from: from.slice(id.length + 1), to: to.slice(id.length + 1), parent: ends[s[1]] ?? '', child: ends[s[2]] ?? '' }); }
  }
  return { tables, edges };
}

export function checkErd({ model, config, pages, drawio }) {
  const all = Object.keys(model.tables), detailed = new Set(), result = [];
  for (const { diagram: d, svg } of pages) {
    const s = fromSvg(svg), x = fromDrawio(drawio.split('<diagram ').find(p => p.startsWith(`id="${d.id}"`)), d.id);
    assert.deepEqual([...x.tables.keys()].sort(), [...s.tables.keys()].sort(), `${d.id}: SVG and draw.io show other tables`);
    let columns = 0;
    for (const [name, box] of s.tables) {
      const t = model.tables[name]; assert(t, `${d.id}: ${name} is not in the DDL`);
      if (d.mode === 'entity') continue;
      const flags = flagsOf(t), want = t.columns.map(c => ({ flags: flags(c.name), name: c.name, type: shape(c) }));
      const full = !box.stub && (d.mode === 'columns' || d.mode === 'detail'), expected = full ? want : want.filter(c => box.rows.some(r => r.name === c.name));
      assert.deepEqual(box.rows, expected, `${d.id}: columns of ${name} differ from the DDL`);
      assert.deepEqual(x.tables.get(name).map(({ i, ...r }) => r), expected, `${d.id}: draw.io columns of ${name} differ from the DDL`);
      if (!full) assert(want.filter(c => c.flags.startsWith('PK')).every(c => box.rows.some(r => r.name === c.name)), `${d.id}: ${name} lacks its primary key`);
      columns += box.rows.length;
      if (d.mode === 'detail' && !box.stub) {
        detailed.add(name);
        for (const i of t.indexes) assert(box.text.includes(i.name === 'PRIMARY' ? 'KEYS AND INDEXES PK (' : `${i.name} (`), `${d.id}: index ${i.name} of ${name} is missing`);
        for (const f of t.fks) assert(box.text.includes(`${f.name} (`) && box.text.includes(`ON DELETE ${f.onDelete}`), `${d.id}: foreign key ${f.name} is missing`);
        for (const c of t.checks) assert(box.text.includes(`${c.name}: `), `${d.id}: check ${c.name} is missing`);
      }
    }
    // Lines: every foreign key of the shown (not dashed) tables, and nothing else.
    const own = [...s.tables].filter(([, b]) => !b.stub).map(([n]) => n), want = [];
    for (const n of own) for (const f of model.tables[n].fks) if (s.tables.has(f.ref) && (!d.tenantOnly || f.columns.includes('tenant_id') || f.ref === 'orders'))
      want.push({ id: f.name, kind: 'fk', from: f.ref, to: n, columns: f.columns.join(','), ...cardinality(model.tables[n], f.columns) });
    const order = (a, b) => (a.id < b.id ? -1 : 1), pick = l => l.map(({ id, kind, from, to, columns: c, parent, child }) => ({ id, kind, from, to, columns: c, parent, child })).sort(order);
    assert.deepEqual(pick(s.edges.filter(e => e.kind === 'fk')), pick(want), `${d.id}: lines differ from the foreign keys of the DDL`);
    const known = [...config.logicalReferences, ...config.derivations].map(l => l.id), soft = s.edges.filter(e => e.kind !== 'fk');
    assert(soft.every(e => known.includes(e.id)), `${d.id}: unknown dashed line`);
    const ends = l => l.map(({ id, from, to, parent, child }) => ({ id, from, to, parent, child })).sort(order);
    assert.deepEqual(ends(x.edges), ends(s.edges), `${d.id}: SVG and draw.io show other lines`);
    if (!d.domain && !d.tenantOnly) assert.deepEqual([...s.tables.keys()].sort(), all.sort(), `${d.id}: not every table is shown`);
    result.push({ page: d.id, tables: s.tables.size, columns, foreignKeys: want.length, logicalReferences: soft.filter(e => e.kind === 'logical').length, derivations: soft.filter(e => e.kind === 'derived').length });
  }
  assert.deepEqual([...detailed].sort(), all.sort(), 'Some tables have no detailed page');
  return result;
}
