// Draws the diagrams. ELK places the tables and routes the lines; this file writes the same result as SVG and as draw.io.
import ELK from 'elkjs';
import { cardinality, primaryKey, tenantScope, uniqueKeys } from './model.mjs';

const MM = 96 / 25.4;
const paper = { A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594] };
const FONT = "Arial, 'Liberation Sans', Helvetica, sans-serif"; // same character widths everywhere
const NOTE = 9; // size of index, constraint and enum text
const INK = '#1E293B', MUTED = '#64748B', RULE = '#CBD5E1', TENANT = '#1D4ED8', PLAIN = '#64748B', CHANGE = '#B45309';
const regular = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, ...Array(10).fill(556), 278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const width = (text, size, bold) => [...String(text)].reduce((n, c) => n + (regular[c.charCodeAt(0) - 32] ?? 600), 0) * size / 1000 * (bold ? 1.09 : 1);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const r1 = n => Math.round(n * 10) / 10;

function wrap(text, size, max, bold) {
  const lines = ['']; // break after commas and spaces only
  for (const word of text.match(/[^\s,]+,?\s*|\s+/g) ?? []) {
    const line = lines.at(-1);
    if (line && width(line + word.trimEnd(), size, bold) > max) lines.push(word); else lines[lines.length - 1] += word;
  }
  return lines.map(l => l.trimEnd());
}

const cleanCheck = clause => {
  const text = clause.replace(/`/g, '').replace(/\\'/g, "'").replace(/_(utf8mb4|binary)(?=')/g, '');
  let depth = 0; // drop the outer brackets when they enclose the whole expression
  const whole = text.startsWith('(') && [...text].every((c, i) => { depth += c === '(' ? 1 : c === ')' ? -1 : 0; return depth > 0 || i === text.length - 1; });
  return whole ? text.slice(1, -1) : text;
};
const cols = list => list.map(c => c.name + (c.prefix ? `(${c.prefix})` : '') + (c.desc ? ' DESC' : '')).join(', ');

// mode: keys (key columns only), columns (all columns), detail (all columns, indexes, constraints)
function box(t, { mode, model, config, stub, changes, marks = {}, notDeployed = new Set() }) {
  const domain = Object.entries(config.domains).find(([, d]) => d.tables.includes(t.name));
  const pk = primaryKey(t), fk = new Set(t.fks.flatMap(f => f.columns)), uq = new Set(uniqueKeys(t).flat());
  const only = mode === 'keys' || stub;
  const rows = [];
  const wanted = stub ? new Set([...pk, ...stub]) : new Set([...pk, ...fk, ...uq, ...(mode === 'keys' && !changes ? ['tenant_id'] : []), ...(changes?.columns ?? [])]);
  const shown = t.columns.filter(c => !only || wanted.has(c.name));
  for (const c of shown) {
    const flags = [pk.includes(c.name) && 'PK', fk.has(c.name) && 'FK', uq.has(c.name) && !pk.includes(c.name) && 'UQ'].filter(Boolean);
    if (pk.includes(c.name) && !stub && uniqueKeys(t).some(k => k.length > 1 && k.join() !== pk.join() && k.includes(c.name))) flags.push('UQ');
    const type = c.type.replace('tinyint(1)', 'boolean'), long = /^enum\(/.test(type);
    rows.push({ kind: 'col', flags: flags.join(' '), name: c.name, type: (long ? 'enum' : type) + (/auto_increment/.test(c.extra) ? ' AI' : ''), nullable: c.nullable, tenant: c.name === 'tenant_id' });
    if (long && !stub) rows.push({ kind: 'sub', text: type.slice(5, -1).replace(/'/g, '').replace(/,/g, ', ') });
  }
  const hidden = t.columns.length - shown.length;
  if (hidden > 0) rows.push({ kind: 'more', text: `+ ${hidden} more column${hidden > 1 ? 's' : ''}` });
  if (mode === 'detail' && !stub) {
    const section = (title, list) => { if (list.length) rows.push({ kind: 'section', text: title }, ...list.map(n => ({ kind: 'note', ...n }))); };
    const index = i => ({ tag: i.name === 'PRIMARY' ? 'PK' : i.unique ? 'UQ' : 'IX', text: `${i.name === 'PRIMARY' ? '' : `${i.name} `}(${cols(i.columns)})${notDeployed.has(`${t.name} index ${i.name}`) ? ' *' : ''}`, state: marks[i.name] });
    const removed = (changes?.removed ?? []).map(i => ({ ...index(i), state: 'removed' }));
    const rankOf = i => (i.name === 'PRIMARY' ? 0 : i.unique ? 1 : 2);
    const list = (changes?.partial ? t.indexes.filter(i => marks[i.name]) : [...t.indexes]).sort((a, b) => rankOf(a) - rankOf(b));
    section(changes?.partial ? 'INDEX CHANGES' : 'KEYS AND INDEXES', [...list.map(index), ...removed]);
    if (!changes?.partial) {
      section('FOREIGN KEYS', t.fks.map(f => ({ tag: 'FK', text: `(${f.columns.join(', ')}) → ${f.ref} (${f.refColumns.join(', ')}) ON DELETE ${f.onDelete}` })));
      section('CHECKS', t.checks.map(c => ({ tag: 'CK', text: cleanCheck(c.clause) })));
    }
    if (t.partitions.length) section('PARTITIONS', [{ tag: 'PT', text: `${t.partitions[0].method} (${t.partitions[0].expression.replace(/`/g, '')}): ${t.partitions.length} partitions` }]);
  }
  const tag = stub ? 'OTHER DIAGRAM' : changes?.isNew ? `PROPOSED ${changes.migration}` : tenantScope(t, model);
  const nameW = Math.max(...rows.filter(r => r.kind === 'col').map(r => width(r.name, 10.5, r.flags.includes('PK'))));
  const flagW = Math.max(20, ...rows.filter(r => r.kind === 'col').map(r => width(r.flags, 7.5, true) + 7));
  const typeW = Math.max(...rows.filter(r => r.kind === 'col').map(r => width(r.type, 9.5) + (r.nullable ? 27 : 0)));
  const w = Math.ceil(Math.max(flagW + nameW + typeW + 34, width(t.name, 12.5, true) + width(tag, 7, true) + 42, mode === 'detail' && !stub ? 310 : 0));
  let y = 25;
  const out = [];
  for (const r of rows) {
    if (r.kind === 'col') { out.push({ ...r, y, h: 15.5 }); y += 15.5; }
    else if (r.kind === 'section') { out.push({ ...r, y: y + 3, h: 14 }); y += 17; }
    else if (r.kind === 'more') { out.push({ ...r, y, h: 14 }); y += 14; }
    else {
      const size = NOTE, left = r.kind === 'sub' ? flagW + 8 : 27;
      wrap(r.text, size, w - left - 8, r.state === 'added').forEach((text, i) => { out.push({ ...r, tag: i ? '' : r.tag, text, y, h: 12, left }); y += 12; });
      if (r.kind === 'note') y += 1.5;
    }
  }
  return { id: t.name, w, h: Math.ceil(y + 5), rows: out, tag, flagW, color: stub ? '#94A3B8' : domain[1].color, stub: !!stub, isNew: !!changes?.isNew };
}

function relations(model, names, config, { logical = true, filter = () => true } = {}) {
  const list = [];
  for (const n of names) for (const f of model.tables[n].fks) {
    if (names.includes(f.ref) && filter(f)) list.push({ id: f.name, from: f.ref, to: n, ...cardinality(model.tables[n], f.columns), tenant: f.columns.includes('tenant_id') });
  }
  if (logical) config.logicalReferences.forEach((l, i) => {
    if (names.includes(l.table) && names.includes(l.ref)) list.push({ id: `logical_${i + 1}`, from: l.ref, to: l.table, ...cardinality(model.tables[l.table], l.columns), logical: true });
  });
  return list;
}

export async function layout(diagram, { model, config, change, notDeployed }) {
  const mode = diagram.mode;
  let boxes, edges, own;
  if (change) { // the proposed layer: new tables in full, changed tables with their changes only
    own = [...change.tables.keys()];
    boxes = own.map(n => (change.tables.get(n).partial ? partialBox : box)(model.tables[n], { mode: 'detail', model, config, changes: change.tables.get(n), marks: change.marks }));
    edges = relations(model, own, config);
  } else {
    own = diagram.domain ? config.domains[diagram.domain].tables.filter(n => model.tables[n]) : Object.values(config.domains).flatMap(d => d.tables).filter(n => model.tables[n]);
    if (diagram.scoped) own = own.filter(n => tenantScope(model.tables[n], model) !== 'GLOBAL');
    const stubs = new Map();
    if (diagram.domain) for (const n of own) {
      const refs = [...model.tables[n].fks, ...config.logicalReferences.filter(l => l.table === n)];
      for (const f of refs) if (!own.includes(f.ref)) stubs.set(f.ref, [...(stubs.get(f.ref) ?? []), ...f.refColumns]);
    }
    boxes = [...[...stubs].map(([n, c]) => box(model.tables[n], { mode, model, config, stub: c })), ...own.map(n => box(model.tables[n], { mode, model, config, notDeployed }))];
    edges = relations(model, [...stubs.keys(), ...own], config, { filter: f => !diagram.scoped || f.columns.includes('tenant_id') || f.ref === 'orders' });
    if (diagram.domain) edges = edges.filter(e => own.includes(e.to));
  }
  const ranks = diagram.columns ?? [];
  const rank = id => ranks.findIndex(list => list.includes(id));
  const ordered = [...boxes].sort((a, b) => (rank(a.id) - rank(b.id)) || (ranks[rank(a.id)]?.indexOf(a.id) ?? 0) - (ranks[rank(b.id)]?.indexOf(b.id) ?? 0));
  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL', 'elk.randomSeed': '1',
      'elk.spacing.nodeNode': String(diagram.gap ?? 26), 'elk.layered.spacing.nodeNodeBetweenLayers': String(diagram.layerGap ?? 60),
      'elk.spacing.edgeEdge': '11', 'elk.spacing.edgeNode': '16', 'elk.layered.spacing.edgeEdgeBetweenLayers': '11', 'elk.layered.spacing.edgeNodeBetweenLayers': '26',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF', 'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED', 'elk.layered.thoroughness': '60',
      'elk.separateConnectedComponents': 'false',
      ...(ranks.length ? { 'elk.partitioning.activate': 'true', ...(diagram.keepOrder ? { 'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES', 'elk.layered.crossingMinimization.forceNodeModelOrder': 'true' } : {}) } : {}),
    },
    children: ordered.map(b => ({ id: b.id, width: b.w, height: b.h, ...(ranks.length ? { layoutOptions: { 'elk.partitioning.partition': String(Math.max(0, rank(b.id))) } } : {}) })),
    edges: edges.map(e => ({ id: e.id, sources: [e.from], targets: [e.to] })),
  };
  const placed = await new ELK().layout(graph);
  const byId = new Map(boxes.map(b => [b.id, b]));
  for (const c of placed.children) Object.assign(byId.get(c.id), { x: c.x, y: c.y });
  for (const e of placed.edges) {
    const s = e.sections[0];
    edges.find(x => x.id === e.id).points = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
  }
  const frame = { A1: 1.9, A2: 1.4 }[diagram.paper] ?? 1; // title and legend grow with the sheet
  const [pw, ph] = paper[diagram.paper].map(v => v * MM / frame);
  const area = { x: 26, y: 58, w: pw - 52, h: ph - 58 - 62 - (diagram.panel ? 60 : 0) };
  const scale = Math.min(area.w / placed.width, area.h / placed.height, 1.35 / frame);
  return { ...diagram, boxes, edges, own, pw, ph, area, scale, dx: area.x + (area.w - placed.width * scale) / 2, dy: area.y + (area.h - placed.height * scale) / 2, frame, textPt: NOTE * scale * frame * 0.75, bodyPt: 10.5 * scale * frame * 0.75 };
}

function partialBox(t, { model, config, changes, marks }) {
  const used = new Set([...t.indexes.filter(i => marks[i.name]), ...(changes.removed ?? [])].flatMap(i => i.columns.map(c => c.name)));
  const view = { ...t, columns: t.columns.filter(c => used.has(c.name) || primaryKey(t).includes(c.name)) };
  const b = box(view, { mode: 'detail', model, config, changes, marks });
  const at = b.rows.find(r => r.kind === 'section');
  const hidden = t.columns.length - view.columns.length;
  if (at && hidden) { // say that the box does not show the whole table
    for (const r of b.rows) if (r.y >= at.y) r.y += 14;
    b.rows.splice(b.rows.indexOf(at), 0, { kind: 'more', text: `+ ${hidden} columns, unchanged`, y: at.y - 17, h: 14 });
    b.h += 14;
  }
  b.tag = 'EXISTING TABLE';
  return b;
}

const text = (x, y, size, value, { fill = INK, bold, anchor, italic, strike } = {}) =>
  `<text x="${r1(x)}" y="${r1(y)}" font-size="${size}"${bold ? ' font-weight="bold"' : ''}${italic ? ' font-style="italic"' : ''}${anchor ? ` text-anchor="${anchor}"` : ''}${strike ? ' text-decoration="line-through"' : ''} fill="${fill}">${esc(value)}</text>`;

// Crow's foot at point p of the line; d is the direction from the table outwards.
function endMark(p, next, kind, color) {
  const len = Math.hypot(next.x - p.x, next.y - p.y) || 1, d = { x: (next.x - p.x) / len, y: (next.y - p.y) / len }, n = { x: -d.y, y: d.x };
  const at = (a, b) => `${r1(p.x + d.x * a + n.x * b)} ${r1(p.y + d.y * a + n.y * b)}`;
  const bar = a => `M${at(a, -5)}L${at(a, 5)}`;
  const ring = a => `<circle cx="${r1(p.x + d.x * a)}" cy="${r1(p.y + d.y * a)}" r="3.4" fill="#fff" stroke="${color}" stroke-width="1.2"/>`;
  const path = v => `<path d="${v}" fill="none" stroke="${color}" stroke-width="1.2"/>`;
  if (kind === '0..N') return path(`M${at(0, -5)}L${at(10, 0)}L${at(0, 5)}`) + ring(13.5);
  if (kind === '0..1') return path(bar(5)) + ring(11);
  return path(bar(5) + bar(9));
}

function drawBox(b) {
  const out = [`<g transform="translate(${r1(b.x)} ${r1(b.y)})">`,
    `<rect width="${b.w}" height="${b.h}" rx="4" fill="#fff" stroke="${b.isNew ? CHANGE : b.color}" stroke-width="${b.isNew ? 1.6 : 1.1}"${b.stub || b.isNew ? ' stroke-dasharray="5 3"' : ''}/>`,
    `<path d="M0 21V4a4 4 0 0 1 4-4H${b.w - 4}a4 4 0 0 1 4 4V21Z" fill="${b.color}"/>`,
    text(9, 15, 12.5, b.id, { fill: '#fff', bold: true }),
    text(b.w - 9, 14, 7, b.tag, { fill: '#fff', bold: true, anchor: 'end' })];
  for (const r of b.rows) {
    if (r.kind === 'col') {
      if (r.tenant) out.push(`<rect x="1" y="${r1(r.y)}" width="${b.w - 2}" height="15.5" fill="#DBEAFE"/>`);
      if (r.flags) out.push(text(7, r.y + 11, 7.5, r.flags, { bold: true, fill: r.flags.startsWith('PK') ? '#A16207' : MUTED }));
      out.push(text(b.flagW + 6, r.y + 11.3, 10.5, r.name, { bold: r.flags.includes('PK') }));
      out.push(text(b.w - 9 - (r.nullable ? 27 : 0), r.y + 11.2, 9.5, r.type, { anchor: 'end', fill: '#475569' }));
      if (r.nullable) out.push(text(b.w - 9, r.y + 11, 8, 'NULL', { anchor: 'end', fill: '#94A3B8' }));
    } else if (r.kind === 'sub') out.push(text(r.left, r.y + 8.8, NOTE, r.text, { fill: MUTED, italic: true }));
    else if (r.kind === 'more') out.push(text(b.flagW + 6, r.y + 10, NOTE, r.text, { fill: MUTED, italic: true }));
    else if (r.kind === 'section') out.push(`<path d="M0 ${r1(r.y)}H${b.w}" stroke="${RULE}"/>`, text(7, r.y + 10.5, 7, r.text, { bold: true, fill: MUTED }));
    else {
      const color = r.state === 'added' ? CHANGE : r.state === 'removed' ? '#94A3B8' : INK;
      if (r.tag) out.push(text(7, r.y + 8.8, 7.5, r.state === 'added' ? `+${r.tag}` : r.state === 'removed' ? `−${r.tag}` : r.tag, { bold: true, fill: r.state ? color : MUTED }));
      out.push(text(r.left, r.y + 9, NOTE, r.text, { fill: color, bold: r.state === 'added', strike: r.state === 'removed' }));
    }
  }
  return `${out.join('')}</g>`;
}

const edgeColor = e => (e.logical ? '#94A3B8' : e.tenant ? TENANT : PLAIN);
function drawEdge(e) {
  const p = e.points, color = edgeColor(e);
  return `<g><title>${esc(`${e.id}: ${e.from} ${e.parent} to ${e.to} ${e.child}`)}</title><path d="M${p.map(q => `${r1(q.x)} ${r1(q.y)}`).join('L')}" fill="none" stroke="${color}" stroke-width="1.2"${e.logical ? ' stroke-dasharray="4 3"' : ''}/>` +
    endMark(p[0], p[1], e.parent, color) + endMark(p.at(-1), p.at(-2), e.child, color) + '</g>';
}

function legend(d, config) {
  const y = d.ph - 34, out = [`<path d="M26 ${r1(y - 18)}H${r1(d.pw - 26)}" stroke="${RULE}"/>`];
  let x = 26;
  const item = (draw, label) => { out.push(`<g transform="translate(${r1(x)} ${r1(y)})">${draw}</g>`); out.push(text(x + 40, y + 3.5, 9, label)); x += 40 + width(label, 9) + 16; };
  const line = (e, a, b) => `<path d="M0 0H34" stroke="${edgeColor(e)}" stroke-width="1.2"${e.logical ? ' stroke-dasharray="4 3"' : ''}/>` + (a ? endMark({ x: 34, y: 0 }, { x: 0, y: 0 }, a, edgeColor(e)) : '') + (b ?? '');
  const some = f => d.edges.some(f);
  item(line({}, '1'), 'exactly one'); item(line({}, '0..1'), 'zero or one'); item(line({}, '0..N'), 'zero or more');
  if (some(e => e.tenant)) item(line({ tenant: true }), 'foreign key that includes tenant_id');
  if (some(e => !e.tenant && !e.logical)) item(line({}), 'other foreign key');
  if (some(e => e.logical)) item(line({ logical: true }), 'reference in code, no foreign key');
  const starred = d.boxes.some(b => b.rows.some(r => r.kind === 'note' && r.text.endsWith(' *')));
  if (starred) out.push(text(d.pw - 26, y + 3.5, 9, `* migration ${Object.keys(config.notDeployed).join(', ')}: not yet on the shared server`, { anchor: 'end', bold: true }));
  const y2 = y + 17;
  out.push(text(26, y2 + 3, 9, `PK primary key · FK foreign key · UQ part of a unique key · ${d.mode === 'detail' ? 'IX index · CK check · ' : ''}AI auto increment · NOT NULL unless marked NULL · blue row: tenant_id`, { fill: MUTED }));
  const domains = Object.values(config.domains).filter(c => d.own.some(n => c.tables.includes(n)));
  if (domains.length > 1) {
    x = d.pw - 26;
    for (const c of [...domains].reverse()) { x -= width(c.title, 9); out.push(text(x, y2 + 3, 9, c.title)); x -= 13; out.push(`<rect x="${r1(x)}" y="${r1(y2 - 5)}" width="9" height="9" rx="2" fill="${c.color}"/>`); x -= 12; }
  }
  return out.join('');
}

export function toSvg(d, { config, source }) {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${paper[d.paper][0]}mm" height="${paper[d.paper][1]}mm" viewBox="0 0 ${r1(d.pw)} ${r1(d.ph)}" font-family="${FONT}">`,
    `<title>${esc(d.title)}</title>`, `<rect width="100%" height="100%" fill="#fff"/>`,
    text(26, 32, 18, d.title, { bold: true }), text(26, 48, 10.5, d.subtitle, { fill: MUTED }),
    text(d.pw - 26, 30, 10, 'Matjari · DB-102 · Group 04', { anchor: 'end', bold: true }), text(d.pw - 26, 45, 9, source, { anchor: 'end', fill: MUTED }),
    `<g transform="translate(${r1(d.dx)} ${r1(d.dy)}) scale(${Math.round(d.scale * 1e4) / 1e4})">`,
    ...d.edges.map(drawEdge), ...d.boxes.map(drawBox), '</g>'];
  if (d.panel) d.panel.forEach((l, i) => out.push(text(26, d.ph - 60 - (d.panel.length - i) * 14, 10, l)));
  out.push(legend(d, config), '</svg>');
  return `${out.join('\n')}\n`;
}

// One draw.io file with one page per diagram. Tables are containers, so a table moves with its rows and lines.
export function toDrawio(diagrams, { source, config }) {
  const arrow = { 1: 'ERmandOne', '0..1': 'ERzeroToOne', '0..N': 'ERzeroToMany' };
  const pages = diagrams.map(d => {
    const cells = [], cell = (id, value, style, geometry, parent = '1') =>
      cells.push(`<mxCell id="${id}" value="${esc(value)}" style="${style}" vertex="1" parent="${parent}"><mxGeometry ${geometry} as="geometry"/></mxCell>`);
    const ox = 30, oy = 70, geo = (x, y, w, h) => `x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}"`;
    const base = 'text;html=1;strokeColor=none;fillColor=none;verticalAlign=middle;fontFamily=Arial;';
    cell(`${d.id}-title`, `<b style="font-size:18px">${esc(d.title)}</b><br>${esc(d.subtitle)}<br>${esc(source(d.layer ?? 'current'))}`, `${base}align=left;`, geo(ox, 5, 900, 55));
    for (const b of d.boxes) {
      const id = `${d.id}-${b.id}`;
      cell(id, `${b.id} <font style="font-size:7px">${esc(b.tag)}</font>`, `swimlane;html=1;align=left;spacingLeft=6;startSize=21;horizontal=1;collapsible=0;rounded=1;arcSize=4;fontSize=12;fontFamily=Arial;fontColor=#FFFFFF;fillColor=${b.color};strokeColor=${b.isNew ? CHANGE : b.color};swimlaneFillColor=#FFFFFF;${b.stub || b.isNew ? 'dashed=1;' : ''}`, geo(b.x + ox, b.y + oy, b.w, b.h));
      b.rows.forEach((r, i) => {
        const style = `${base}align=left;spacingLeft=4;spacingTop=0;spacingBottom=0;whiteSpace=nowrap;`;
        if (r.kind === 'col') {
          if (r.tenant) cell(`${id}-${i}s`, '', 'rect;strokeColor=none;fillColor=#DBEAFE;', geo(1, r.y, b.w - 2, r.h), id);
          cell(`${id}-${i}`, `${r.flags ? `<b style="font-size:7.5px;color:#A16207">${r.flags}</b>` : ''}`, style, geo(0, r.y, b.flagW + 2, r.h), id);
          cell(`${id}-${i}n`, r.flags.includes('PK') ? `<b>${r.name}</b>` : r.name, `${style}fontSize=10.5;spacingLeft=2;`, geo(b.flagW + 2, r.y, width(r.name, 10.5, true) + 8, r.h), id);
          cell(`${id}-${i}t`, `${esc(r.type)}${r.nullable ? ' <font color="#94A3B8">NULL</font>' : ''}`, `${base}align=right;spacingRight=6;fontSize=9.5;fontColor=#475569;whiteSpace=nowrap;`, geo(b.w - width(r.type, 9.5) - 46, r.y, width(r.type, 9.5) + 46, r.h), id);
        } else {
          const mark = r.state === 'added' ? '+' : r.state === 'removed' ? '−' : '';
          const value = r.kind === 'section' ? `<b>${r.text}</b>` : r.kind === 'note' ? (r.state === 'removed' ? `<s>${esc(r.text)}</s>` : esc(r.text)) : `<i>${esc(r.text)}</i>`;
          if (r.kind === 'note' && r.tag) cell(`${id}-${i}g`, `<b>${mark}${r.tag}</b>`, `${style}fontSize=7.5;fontColor=${r.state === 'added' ? CHANGE : MUTED};`, geo(0, r.y, 27, r.h), id);
          const left = r.kind === 'section' ? 0 : (r.left ?? b.flagW + 6) - 4;
          cell(`${id}-${i}`, value, `${style}fontSize=${r.kind === 'section' ? 7 : NOTE};fontColor=${r.state === 'added' ? CHANGE : r.kind === 'note' ? INK : MUTED};`, geo(left, r.y, b.w - left, r.h), id);
        }
      });
    }
    for (const e of d.edges) {
      const a = d.boxes.find(b => b.id === e.from), z = d.boxes.find(b => b.id === e.to), p = e.points, last = p.at(-1);
      const rel = (b, q) => [Math.min(1, Math.max(0, (q.x - b.x) / b.w)), Math.min(1, Math.max(0, (q.y - b.y) / b.h))].map(v => Math.round(v * 1e4) / 1e4);
      const [ex, ey] = rel(a, p[0]), [nx, ny] = rel(z, last);
      cells.push(`<mxCell id="${d.id}-${e.id}" value="" tooltip="${esc(e.id)}" style="edgeStyle=orthogonalEdgeStyle;html=1;rounded=0;strokeColor=${edgeColor(e)};strokeWidth=1.2;${e.logical ? 'dashed=1;' : ''}startArrow=${arrow[e.parent]};endArrow=${arrow[e.child]};startFill=0;endFill=0;startSize=9;endSize=9;exitX=${ex};exitY=${ey};exitDx=0;exitDy=0;entryX=${nx};entryY=${ny};entryDx=0;entryDy=0;" edge="1" parent="1" source="${d.id}-${e.from}" target="${d.id}-${e.to}"><mxGeometry relative="1" as="geometry"><Array as="points">${p.slice(1, -1).map(q => `<mxPoint x="${r1(q.x + ox)}" y="${r1(q.y + oy)}"/>`).join('')}</Array></mxGeometry></mxCell>`);
    }
    if (d.boxes.some(b => b.rows.some(r => r.kind === 'note' && r.text.endsWith(' *')))) cell(`${d.id}-star`, `* migration ${Object.keys(config.notDeployed).join(', ')}: not yet on the shared server`, `${base}align=left;`, geo(ox, Math.max(...d.boxes.map(b => b.y + b.h)) + oy + 10, 500, 20));
    if (d.panel) cell(`${d.id}-panel`, d.panel.map(esc).join('<br>'), `${base}align=left;verticalAlign=top;fontSize=10;`, geo(ox, Math.max(...d.boxes.map(b => b.y + b.h)) + oy + 25, 1100, 50));
    return `<diagram id="${d.id}" name="${esc(d.title)}"><mxGraphModel grid="0" page="0" background="#FFFFFF" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/>\n${cells.join('\n')}\n</root></mxGraphModel></diagram>`;
  });
  return `<mxfile host="matjari-schema-tools">\n${pages.join('\n')}\n</mxfile>\n`;
}
