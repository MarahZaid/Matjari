// Draws the diagrams: places the tables, routes the lines (route.mjs) and writes the same result as SVG and as draw.io.
import { cardinality, foreignKeyLabels, primaryKey, tenantScope, uniqueKeyLabels } from './model.mjs';
import { G, crossings, route, segments } from './route.mjs';

const MM = 96 / 25.4;
const paper = { A4: [297, 210], A3: [420, 297], A1: [841, 594] };
const FONT = "Arial, 'Liberation Sans', Helvetica, sans-serif"; // same character widths everywhere
const HEAD = 24, ROW = 16;
// Text sizes; a page may change them with "text" in schema.config.json. tag: table label and section titles, flag: PK/FK/UK, verb: relationship names, legend: legend and source.
const TEXT = { tag: 7, flag: 7.5, note: 9, type: 9.5, nul: 8, verb: 9.5, legend: 9 };
const INK = '#1E293B', MUTED = '#5B6779', RULE = '#CBD5E1', TENANT = '#2158C7', PLAIN = '#5B6779', KEY = '#8A5A0B';
const regular = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, ...Array(10).fill(556), 278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const width = (text, size, bold) => [...String(text)].reduce((n, c) => n + (regular[c.charCodeAt(0) - 32] ?? (c === '→' ? 1000 : 600)), 0) * size / 1000 * (bold ? 1.09 : 1);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const r1 = n => Math.round(n * 10) / 10, up = (n, step = G) => Math.ceil(n / step - 1e-9) * step;
const domainOf = (config, name) => Object.values(config.domains).find(d => d.tables.includes(name));

function wrap(text, size, max) {
  const lines = ['']; // break after commas and spaces only
  for (const word of text.match(/[^\s,]+,?\s*|\s+/g) ?? []) {
    const line = lines.at(-1);
    if (line && width(line + word.trimEnd(), size) > max) lines.push(word); else lines[lines.length - 1] += word;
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

// mode: entity (name and purpose), keys (key columns), columns (all columns), detail (all columns, indexes, constraints)
function box(t, { mode, model, config, stub, page, size, minWidth = 296 }) {
  const domain = domainOf(config, t.name), name = t.name;
  if (mode === 'entity') return { id: name, w: up(width(name, 12.5, true) + 24), h: 40, rows: [], solid: true, tag: '', color: domain.color };
  const pk = primaryKey(t), fks = foreignKeyLabels(t), uks = uniqueKeyLabels(t), rows = [];
  const wanted = new Set(stub ? [...pk, ...stub] : [...pk, 'tenant_id', ...t.fks.flatMap(f => f.columns), ...Object.keys(uks.columns)]);
  const shown = t.columns.filter(c => (mode !== 'keys' && !stub) || wanted.has(c.name));
  const join = (kind, labels) => labels?.length ? kind + labels.join(',') : '';
  for (const c of shown) {
    const flags = [pk.includes(c.name) ? 'PK' : '', join('FK', fks.columns[c.name]), join('UK', uks.columns[c.name])].filter(Boolean).join(' ');
    const type = c.type.replace('tinyint(1)', 'boolean'), long = /^enum\(/.test(type);
    rows.push({ kind: 'col', flags, pk: pk.includes(c.name), name: c.name, type: (long ? 'enum' : type) + (/auto_increment/.test(c.extra) ? ' AI' : ''), nullable: c.nullable, tenant: c.name === 'tenant_id' });
    if (long && !stub) rows.push({ kind: 'sub', text: type.slice(5, -1).replace(/'/g, '').replace(/,/g, ', ') });
  }
  const hidden = t.columns.length - shown.length;
  if (hidden > 0) rows.push({ kind: 'more', text: `+ ${hidden} more column${hidden > 1 ? 's' : ''}` });
  if (mode === 'detail' && !stub) {
    const section = (title, list) => { if (list.length) rows.push({ kind: 'section', text: title }, ...list.map(n => ({ kind: 'note', ...n }))); };
    const rank = i => (i.name === 'PRIMARY' ? 0 : i.unique ? 1 : 2);
    section('KEYS AND INDEXES', [...t.indexes].sort((a, b) => rank(a) - rank(b)).map(i => ({ tag: i.name === 'PRIMARY' ? 'PK' : i.unique ? `UK${uks.names[i.name]}` : 'IX', text: `${i.name === 'PRIMARY' ? '' : `${i.name} `}(${cols(i.columns)})` })));
    section('FOREIGN KEYS', t.fks.map(f => ({ tag: `FK${fks.names[f.name]}`, text: `${f.name} (${f.columns.join(', ')}) → ${f.ref} (${f.refColumns.join(', ')}) ON DELETE ${f.onDelete}${f.onUpdate === 'NO ACTION' ? '' : ` ON UPDATE ${f.onUpdate}`}` })));
    section('CHECKS', t.checks.map(c => ({ tag: 'CK', text: `${c.name}: ${cleanCheck(c.clause)}` })));
  }
  const tag = stub ? `SEE PAGE ${page}` : tenantScope(t, model), list = rows.filter(r => r.kind === 'col');
  const nameW = Math.max(...list.map(r => width(r.name, 10.5, r.pk))), flagW = Math.max(20, ...list.map(r => width(r.flags, size.flag, true) + 8));
  const typeW = Math.max(...list.map(r => width(r.type, size.type) + (r.nullable ? 27 : 0)));
  const w = up(Math.max(flagW + nameW + typeW + 34, width(name, 12.5, true) + width(tag, size.tag, true) + 36, mode === 'detail' && !stub ? minWidth : 0));
  return finish({ id: name, size, w, rows, tag, flagW, color: stub ? '#8792A2' : domain.color, stub: !!stub });
}

// Sets the rows once the width is known. Column rows sit on the grid, so that lines can end exactly on them.
function finish(b) {
  if (b.solid) return b;
  let y = HEAD; const out = [];
  for (const r of b.source ?? b.rows) {
    if (r.kind === 'col') { out.push({ ...r, y, h: ROW }); y += ROW; }
    else if (r.kind === 'section') { out.push({ ...r, y: y + 3, h: 14 }); y += 17; }
    else if (r.kind === 'more') { out.push({ ...r, y, h: 16 }); y += 16; }
    else {
      const left = r.kind === 'sub' ? b.flagW + 8 : Math.max(29, Math.ceil(width('UK2', b.size.flag, true) + 12)), lines = wrap(r.text, b.size.note, b.w - left - 8);
      lines.forEach((text, i) => out.push({ ...r, tag: i ? '' : r.tag, text, y: y + i * 12, h: 12, left }));
      y += r.kind === 'sub' ? up(lines.length * 12) : lines.length * 12 + 1.5;
    }
  }
  const key = out.find(r => r.kind === 'col' && r.pk);
  return { ...b, source: b.source ?? b.rows, rows: out, h: up(y + 4), keyRow: key ? key.y + ROW / 2 : undefined };
}

function relations(model, names, config, { keep = () => true, rows }) {
  const list = [], add = (table, columns, e) => list.push({ ...e, to: table, columns, rowColumn: rows ? columns.at(-1) : undefined, verb: config.verbs[e.id] ?? e.verb });
  for (const n of names) for (const f of model.tables[n].fks)
    if (names.includes(f.ref) && keep(n, f)) add(n, f.columns, { id: f.name, from: f.ref, ...cardinality(model.tables[n], f.columns), tenant: f.columns.includes('tenant_id'), kind: 'fk' });
  for (const l of config.logicalReferences) if (names.includes(l.table) && names.includes(l.ref) && keep(l.table, { logical: true }))
    add(l.table, l.columns, { id: l.id, from: l.ref, verb: l.verb, parent: l.parent, child: l.child ?? cardinality(model.tables[l.table], l.columns).child, kind: 'logical' });
  for (const l of config.derivations) if (names.includes(l.from) && names.includes(l.to) && keep(l.to, { logical: true })) add(l.to, [l.column], { id: l.id, from: l.from, verb: l.verb, kind: 'derived' });
  return list;
}

export function layout(d, { model, config }) {
  const { mode } = d, size = { ...TEXT, ...d.text }, zones = d.zones ?? [[{ cols: d.cols }]];
  const placedNames = zones.flat().flatMap(z => z.cols.flat());
  const own = d.domain ? config.domains[d.domain].tables : placedNames;
  if (new Set(placedNames).size !== placedNames.length) throw new Error(`${d.id}: a table is placed twice`);
  const expected = d.domain ? [...own, ...own.flatMap(n => [...model.tables[n].fks.map(f => f.ref), ...config.logicalReferences.filter(l => l.table === n).map(l => l.ref)])]
    : Object.keys(model.tables).filter(n => !d.tenantOnly || tenantScope(model.tables[n], model) !== 'GLOBAL');
  const wrong = [...new Set(expected)].filter(n => !placedNames.includes(n)).concat(placedNames.filter(n => !expected.includes(n)));
  if (wrong.length) throw new Error(`${d.id}: placement and schema differ for ${wrong.join(', ')}. Correct schema.config.json.`);
  const needed = n => [...own.flatMap(o => [...model.tables[o].fks, ...config.logicalReferences.filter(l => l.table === o)]).filter(f => f.ref === n).flatMap(f => f.refColumns)];
  const pageOf = n => config.diagrams.find(x => x.domain && config.domains[x.domain].tables.includes(n)).id.slice(0, 2);
  const boxes = new Map(placedNames.map(n => [n, box(model.tables[n], { mode, model, config, stub: own.includes(n) ? null : needed(n), page: pageOf(n), size, minWidth: d.minWidth })]));
  for (const z of zones.flat()) for (const c of z.cols) { // one width per column
    const w = Math.max(...c.map(n => boxes.get(n).w));
    for (const n of c) boxes.set(n, finish({ ...boxes.get(n), w }));
  }
  const edges = relations(model, placedNames, config, { rows: mode !== 'entity', keep: (n, f) => own.includes(n) && (!d.tenantOnly || f.logical || f.columns.includes('tenant_id') || f.ref === 'orders') });
  for (const e of edges) if (e.rowColumn) e.row = boxes.get(e.to).rows.find(r => r.kind === 'col' && r.name === e.rowColumn).y + ROW / 2;

  // Placement: rows of zones, columns inside a zone. Spare width goes between columns, spare height between tables.
  const framed = !!d.zones, pad = framed ? 32 : 0, top = framed ? 40 : 0, foot = framed ? 24 : 0, { gx = 96, gy = 40, zx = 40, zy = 48 } = d.gaps ?? {};
  const extent = z => { const ws = z.cols.map(c => boxes.get(c[0]).w), hs = z.cols.map(c => c.reduce((n, t) => n + boxes.get(t).h, 0) + gy * (c.length - 1)); return { ws, hs, w: ws.reduce((a, b) => a + b, 0) + gx * (ws.length - 1) + 2 * pad, h: Math.max(...hs) + top + foot }; };
  // The drawing takes the proportions of the sheet: spare room becomes distance between tables, within limits.
  const frame = d.paper === 'A1' ? 1.9 : 1, [pw, ph] = paper[d.paper].map(v => v * MM / frame), panel = (d.panel?.length ?? 0) * 14 + (d.panel ? 8 : 0); // title and legend grow with the sheet
  const area = { x: 26, y: 64, w: pw - 52, h: ph - 64 - 66 - panel }, ratio = area.w / area.h;
  const sizes = zones.map(r => r.map(extent)), natural = { w: Math.max(...sizes.map(r => r.reduce((n, s) => n + s.w, 0) + zx * (r.length - 1))), h: sizes.reduce((n, r) => n + Math.max(...r.map(s => s.h)), 0) + zy * (zones.length - 1) };
  const total = up(Math.min(Math.max(natural.w, natural.h * ratio), natural.w * 1.5)), taller = up(Math.max(0, Math.min(natural.w / ratio, natural.h * 1.4) - natural.h) / zones.length);
  const areas = []; let y = 0;
  zones.forEach((rowZones, ri) => {
    const s = sizes[ri], h = Math.max(...s.map(v => v.h)) + taller, slots = s.reduce((n, v) => n + v.ws.length + (framed ? 1 : -1), 0);
    const spare = Math.floor((total - s.reduce((n, v) => n + v.w, 0) - zx * (s.length - 1)) / Math.max(1, slots) / G) * G; let x = 0;
    rowZones.forEach((z, zi) => {
      const v = s[zi], last = zi === rowZones.length - 1, x0 = x; let cx = x + pad + (framed ? spare : 0);
      z.cols.forEach((c, ci) => {
        const free = h - top - foot - v.hs[ci], gap = Math.floor(free / (c.length + 1) / G) * G; let cy = y + top + gap;
        for (const n of c) { const b = boxes.get(n); Object.assign(b, { x: cx, y: cy }); cy += b.h + gy + gap; }
        cx += v.ws[ci] + gx + spare;
      });
      x = last && framed ? total : cx - gx + pad;
      if (framed) areas.push({ ...config.domains[z.d], key: z.d, x: x0, y, w: x - x0, h });
      x += zx;
    });
    y += h + zy;
  });
  const list = [...boxes.values()], w = total, h = y - zy;
  const options = { width: w, height: h, borders: areas, blocked: areas.map(a => ({ x: a.x, y: a.y, w: width(a.title, 13, true) + 28, h: 28 })) };
  if (mode !== 'entity') route(list, edges, options);
  else { // names need room beside the lines: try several distances and keep the drawing with the fewest crossings
    let best;
    for (const near of d.tries ?? [2.5]) for (const reach of [3, 5, 7]) for (const cross of [36, 80]) {
      try { for (const e of edges) delete e.label; route(list, edges, { ...options, near, reach, cross }); placeVerbs(edges, list, areas, size.verb); } catch { continue; }
      const cost = crossings(edges).length * 40 + edges.flatMap(segments).reduce((n, s) => n + (s.x1 - s.x0 + s.y1 - s.y0) / G / 8 + 2, 0);
      if (!best || cost < best.cost) best = { cost, kept: edges.map(({ points, label }) => ({ points, label })) };
    }
    if (!best) throw new Error(`${d.id}: no room for the relationship names; give the tables more space`);
    edges.forEach((e, i) => Object.assign(e, best.kept[i]));
  }
  const tags = edges.filter(e => e.label).map(e => labelBox(e.label));
  const xs = [0, w, ...tags.flatMap(t => [t.x, t.x + t.w]), ...edges.flatMap(e => e.points.map(p => p.x))], ys = [0, h, ...edges.flatMap(e => e.points.map(p => p.y))];
  const bounds = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };

  const scale = Math.min(area.w / bounds.w, area.h / bounds.h, 1.45 / frame);
  return { ...d, size, boxes: list, edges, own, areas, pw, ph, scale, bounds, dx: area.x + (area.w - bounds.w * scale) / 2 - bounds.x * scale, dy: area.y + (area.h - bounds.h * scale) / 2 - bounds.y * scale,
    points: { column: (mode === 'entity' ? 12.5 : 10.5) * scale * frame * 0.75, small: (mode === 'entity' ? size.verb : Math.min(size.tag, size.flag, size.note)) * scale * frame * 0.75 } };
}

const labelBox = l => { const h = Math.max(14, l.size + 3); return { x: l.x - l.w / 2, y: l.y - h / 2, w: l.w, h }; };
const overlap = (a, b, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
const lineBox = s => ({ x: s.x0, y: s.y0, w: s.x1 - s.x0, h: s.y1 - s.y0 });
function placeVerbs(edges, boxes, areas, size) {
  const placed = [], titles = areas.map(a => ({ x: a.x, y: a.y, w: width(a.title, 13, true) + 28, h: 26 }));
  const length = s => s.x1 - s.x0 + s.y1 - s.y0;
  for (const e of [...edges].sort((a, b) => segments(a).reduce((n, s) => n + length(s), 0) - segments(b).reduce((n, s) => n + length(s), 0))) {
    const w = Math.ceil(width(e.verb, size) + 6), mine = segments(e), others = edges.filter(o => o !== e).flatMap(segments).map(lineBox), options = [];
    for (const s of mine) for (let o = 0; o <= length(s); o += 4) {
      const flat = s.y0 === s.y1, l = { x: flat ? s.x0 + o : s.x0, y: flat ? s.y0 : s.y0 + o, w, size, text: e.verb };
      options.push({ l, cost: Math.abs(o - length(s) / 2) - (flat ? 1.2 : 0.6) * length(s) + (o < (flat ? w / 2 : 7) + 3 || length(s) - o < (flat ? w / 2 : 7) + 3 ? 400 : 0) }); // do not hide a corner
    }
    const ends = [e.points[0], e.points.at(-1)].map(p => ({ x: p.x - 20, y: p.y - 7, w: 40, h: 14 }));
    const fits = ({ l }) => { const b = labelBox(l); return !boxes.some(x => overlap(b, x, 3)) && !others.some(x => overlap(b, x, 2)) && !placed.some(x => overlap(b, x, 2)) && !titles.some(x => overlap(b, x)) && !ends.some(x => overlap(b, x)); };
    const best = options.sort((a, b) => a.cost - b.cost).find(fits);
    if (!best) throw new Error(`No room for the name of ${e.id}; give the tables more space`);
    e.label = best.l; placed.push(labelBox(best.l));
  }
}

// Geometry rules of every diagram. Returns the violations, which must be none, and the number of crossings.
export function inspect(d) {
  const bad = [], hit = crossings(d.edges);
  d.boxes.forEach((a, i) => d.boxes.slice(i + 1).forEach(b => { if (overlap(a, b, 16)) bad.push(`${a.id} and ${b.id} are too close`); }));
  for (const e of d.edges) for (const s of segments(e)) for (const b of d.boxes) if (overlap({ ...lineBox(s) }, { x: b.x, y: b.y, w: b.w, h: b.h }, 0)) bad.push(`${e.id} passes ${b.id}`);
  d.edges.forEach((a, i) => d.edges.slice(i + 1).forEach(b => { for (const s of segments(a)) for (const t of segments(b)) {
    const same = (s.y0 === s.y1 && t.y0 === t.y1 && s.y0 === t.y0 && s.x0 <= t.x1 && t.x0 <= s.x1) || (s.x0 === s.x1 && t.x0 === t.x1 && s.x0 === t.x0 && s.y0 <= t.y1 && t.y0 <= s.y1);
    if (same) bad.push(`${a.id} and ${b.id} share a line`);
  } }));
  for (const a of d.edges) for (const b of d.edges) if (a !== b) for (const s of segments(a)) for (const [p, q] of [[b.points[0], b.points[1]], [b.points.at(-1), b.points.at(-2)]]) { // crow's feet stay clear
    const len = Math.hypot(q.x - p.x, q.y - p.y), m = { x: p.x + (q.x - p.x) / len * 17, y: p.y + (q.y - p.y) / len * 17 };
    if (overlap(lineBox(s), { x: Math.min(p.x, m.x), y: Math.min(p.y, m.y), w: Math.abs(p.x - m.x), h: Math.abs(p.y - m.y) }, 5)) bad.push(`${a.id} passes the end of ${b.id}`);
  }
  for (const b of d.boxes) {
    for (const r of b.rows) {
      const used = r.kind === 'col' ? b.flagW + 6 + width(r.name, 10.5, r.pk) + 6 + width(r.type, b.size.type) + 9 + (r.nullable ? 27 : 0) : (r.left ?? 9) + width(r.text, r.kind === 'section' ? b.size.tag : b.size.note);
      if (used > b.w) bad.push(`Text too wide in ${b.id}: ${r.name ?? r.text}`);
      if (r.y + r.h > b.h) bad.push(`Text below ${b.id}`);
    }
    for (const e of d.edges) if (e.to === b.id && e.row !== undefined && e.points.at(-1).y !== b.y + e.row) bad.push(`${e.id} does not end on its column`);
  }
  for (const a of d.areas) for (const b of d.boxes) { const inside = domainHas(a, b.id); if (inside && !(b.x >= a.x && b.y >= a.y + 28 && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h)) bad.push(`${b.id} leaves ${a.title}`); if (!inside && overlap(a, b)) bad.push(`${b.id} lies in ${a.title}`); }
  return { violations: bad, crossings: hit.length };
}
const domainHas = (a, id) => a.tables.includes(id);

const text = (x, y, size, value, { fill = INK, bold, anchor, italic, cls } = {}) =>
  `<text${cls ? ` class="${cls}"` : ''} x="${r1(x)}" y="${r1(y)}" font-size="${size}"${bold ? ' font-weight="bold"' : ''}${italic ? ' font-style="italic"' : ''}${anchor ? ` text-anchor="${anchor}"` : ''} fill="${fill}">${esc(value)}</text>`;

// Crow's foot at point p of the line; next gives the direction away from the table.
function endMark(p, next, kind, color) {
  const len = Math.hypot(next.x - p.x, next.y - p.y) || 1, d = { x: (next.x - p.x) / len, y: (next.y - p.y) / len }, n = { x: -d.y, y: d.x };
  const at = (a, b) => `${r1(p.x + d.x * a + n.x * b)} ${r1(p.y + d.y * a + n.y * b)}`;
  const bar = a => `M${at(a, -5)}L${at(a, 5)}`;
  const ring = a => `<circle cx="${r1(p.x + d.x * a)}" cy="${r1(p.y + d.y * a)}" r="3.4" fill="#fff" stroke="${color}" stroke-width="1.3"/>`;
  const path = v => `<path d="${v}" fill="none" stroke="${color}" stroke-width="1.3"/>`;
  if (kind === 'arrow') return `<path d="M${at(0, 0)}L${at(9, 4)}L${at(9, -4)}Z" fill="${color}"/>`;
  if (kind === '0..N') return path(`M${at(0, -5)}L${at(10, 0)}L${at(0, 5)}`) + ring(13.5);
  if (kind === '0..1') return path(bar(5)) + ring(11);
  return path(bar(5) + bar(9));
}
function drawBox(b) {
  if (b.solid) return `<g class="table" data-table="${b.id}" transform="translate(${r1(b.x)} ${r1(b.y)})"><rect width="${b.w}" height="${b.h}" rx="5" fill="${b.color}"/>${text(b.w / 2, b.h / 2 + 4.5, 12.5, b.id, { fill: '#fff', bold: true, anchor: 'middle', cls: 'name' })}</g>`;
  const out = [`<g class="table" data-table="${b.id}"${b.stub ? ' data-stub="1"' : ''} transform="translate(${r1(b.x)} ${r1(b.y)})">`,
    `<rect width="${b.w}" height="${b.h}" rx="4" fill="#fff" stroke="${b.color}" stroke-width="1.2"${b.stub ? ' stroke-dasharray="5 3"' : ''}/>`,
    `<path d="M0 22V4a4 4 0 0 1 4-4H${b.w - 4}a4 4 0 0 1 4 4V22Z" fill="${b.color}"/>`,
    text(9, 15.5, 12.5, b.id, { fill: '#fff', bold: true, cls: 'name' }), ...(b.tag ? [text(b.w - 9, 14.5, b.size.tag, b.tag, { fill: '#fff', bold: true, anchor: 'end' })] : [])];
  for (const r of b.rows) {
    if (r.kind === 'col') {
      if (r.tenant) out.push(`<rect x="1" y="${r1(r.y)}" width="${b.w - 2}" height="${ROW}" fill="#DCE8FB"/>`);
      if (r.flags) out.push(text(7, r.y + 11.2, b.size.flag, r.flags, { bold: true, fill: r.pk ? KEY : MUTED, cls: 'flags' }));
      out.push(text(b.flagW + 6, r.y + 11.6, 10.5, r.name, { bold: r.pk, cls: 'column' }), text(b.w - 9 - (r.nullable ? 27 : 0), r.y + 11.5, b.size.type, r.type, { anchor: 'end', fill: '#475569', cls: 'type' }));
      if (r.nullable) out.push(text(b.w - 9, r.y + 11.3, b.size.nul, 'NULL', { anchor: 'end', fill: MUTED, cls: 'null' }));
    } else if (r.kind === 'sub') out.push(text(r.left, r.y + 8.8, b.size.note, r.text, { fill: MUTED, italic: true }));
    else if (r.kind === 'more') out.push(text(b.flagW + 6, r.y + 11, b.size.note, r.text, { fill: MUTED, italic: true }));
    else if (r.kind === 'section') out.push(`<path d="M0 ${r1(r.y)}H${b.w}" stroke="${RULE}"/>`, text(7, r.y + 10.5, b.size.tag, r.text, { bold: true, fill: MUTED }));
    else { if (r.tag) out.push(text(7, r.y + 8.8, b.size.flag, r.tag, { bold: true, fill: MUTED })); out.push(text(r.left, r.y + 9, b.size.note, r.text)); }
  }
  return `${out.join('')}</g>`;
}
const edgeColor = e => (e.kind === 'fk' ? (e.tenant ? TENANT : PLAIN) : '#8A6D3B');
const dash = e => (e.kind === 'logical' ? '6 3' : e.kind === 'derived' ? '1.5 3' : '');
const stroke = e => `stroke="${edgeColor(e)}" stroke-width="1.3"${dash(e) ? ` stroke-dasharray="${dash(e)}"` : ''}`;
function drawEdge(e) {
  const p = e.points, color = edgeColor(e), about = e.kind === 'derived' ? `${e.to} is calculated from ${e.from}` : `${e.id}: ${e.from} ${e.parent} to ${e.to} ${e.child}`;
  return `<g class="relationship" data-id="${e.id}" data-kind="${e.kind}" data-from="${e.from}" data-to="${e.to}" data-columns="${e.columns.join(',')}" data-parent="${e.parent ?? ''}" data-child="${e.child ?? ''}"><title>${esc(about)}</title>` +
    `<path d="M${p.map(q => `${r1(q.x)} ${r1(q.y)}`).join('L')}" fill="none" ${stroke(e)}/>` +
    (e.kind === 'derived' ? endMark(p.at(-1), p.at(-2), 'arrow', color) : endMark(p[0], p[1], e.parent, color) + endMark(p.at(-1), p.at(-2), e.child, color)) + '</g>';
}
const drawVerb = e => { const b = labelBox(e.label); return `<rect x="${r1(b.x)}" y="${r1(b.y)}" width="${b.w}" height="${b.h}" rx="3" fill="#fff" fill-opacity="0.94"/>${text(e.label.x, r1(e.label.y + e.label.size * 0.35), e.label.size, e.verb, { anchor: 'middle', fill: edgeColor(e), italic: true })}`; };

const keyLine = d => (d.mode === 'entity' ? 'Blue lines carry tenant_id: the database itself keeps both ends in one tenant. Tables without a line have no foreign key.'
  : `PK primary key · FK foreign key · UK unique key · the same label on several columns is one composite key; numbers tell several keys apart · AI auto increment · NOT NULL unless marked NULL · blue row: tenant_id${d.mode === 'detail' ? ' · IX index · CK check · ON UPDATE is NO ACTION everywhere' : ''}`);
function legend(d, config) {
  const y = d.ph - 36, out = [`<path d="M26 ${r1(y - 18)}H${r1(d.pw - 26)}" stroke="${RULE}"/>`]; let x = 26;
  const item = (draw, label) => { out.push(`<g transform="translate(${r1(x)} ${r1(y)})">${draw}</g>`, text(x + 40, y + 3.5, d.size.legend, label)); x += 40 + width(label, d.size.legend) + 16; };
  const line = (e, a) => `<path d="M0 0H34" ${stroke(e)}/>` + (a ? endMark({ x: 34, y: 0 }, { x: 0, y: 0 }, a, edgeColor(e)) : '');
  const plain = { kind: 'fk' }, some = f => d.edges.some(f);
  item(line(plain, '1'), 'exactly one'); item(line(plain, '0..1'), 'zero or one'); item(line(plain, '0..N'), 'zero or more');
  if (some(e => e.tenant)) item(line({ kind: 'fk', tenant: true }), 'foreign key with tenant_id');
  if (some(e => e.kind === 'fk' && !e.tenant)) item(line(plain), 'other foreign key');
  if (some(e => e.kind === 'logical')) item(line({ kind: 'logical' }), 'logical reference, kept by the application only');
  if (some(e => e.kind === 'derived')) item(line({ kind: 'derived' }, 'arrow'), 'calculated from');
  out.push(text(26, y + 21, d.size.legend, keyLine(d), { fill: MUTED }));
  return out.join('');
}

export function toSvg(d, { config, source }) {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${paper[d.paper][0]}mm" height="${paper[d.paper][1]}mm" viewBox="0 0 ${r1(d.pw)} ${r1(d.ph)}" font-family="${FONT}">`,
    `<title>${esc(`Matjari: ${d.title}`)}</title>`, '<rect width="100%" height="100%" fill="#fff"/>',
    text(26, 32, 18, d.title, { bold: true }), text(26, 49, 10.5, d.subtitle, { fill: MUTED }),
    text(d.pw - 26, 30, 10, 'Matjari · DB-102 · Group 04', { anchor: 'end', bold: true }), text(d.pw - 26, 45, d.size.legend, source, { anchor: 'end', fill: MUTED }),
    `<g transform="translate(${r1(d.dx)} ${r1(d.dy)}) scale(${Math.round(d.scale * 1e4) / 1e4})">`,
    ...d.areas.map(a => `<rect x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" rx="8" fill="${a.tint}" stroke="${a.color}" stroke-opacity="0.35"/>${text(a.x + 14, a.y + 19, 13, a.title, { bold: true, fill: a.color })}`),
    ...d.edges.map(drawEdge), ...d.boxes.map(drawBox), ...d.edges.filter(e => e.label).map(drawVerb), '</g>'];
  d.panel?.forEach((l, i) => out.push(text(26, d.ph - 62 - (d.panel.length - i) * 14 + 6, 10, l)));
  return `${[...out, legend(d, config), '</svg>'].join('\n')}\n`;
}

// Position of the name along its line, as draw.io counts it: -1 at the parent, 1 at the child.
function labelPosition(e) {
  let done = 0, found = 0;
  e.points.slice(1).forEach((q, i) => {
    const p = e.points[i], l = Math.abs(q.x - p.x) + Math.abs(q.y - p.y), t = Math.abs(e.label.x - p.x) + Math.abs(e.label.y - p.y);
    if (Math.abs(t + Math.abs(q.x - e.label.x) + Math.abs(q.y - e.label.y) - l) < 0.01) found = done + t;
    done += l;
  });
  return Math.round((2 * found / done - 1) * 1e4) / 1e4;
}

// One draw.io file with one page per diagram. Tables are containers, so a table moves with its rows and lines.
export function toDrawio(diagrams, { source }) {
  const arrow = { 1: 'ERmandOne', '0..1': 'ERzeroToOne', '0..N': 'ERzeroToMany' };
  const pages = diagrams.map(d => {
    const cells = [], geo = (x, y, w, h) => `x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}"`, ox = 30 - d.bounds.x, oy = 70 - d.bounds.y;
    const cell = (id, value, style, geometry, parent = '1') => cells.push(`<mxCell id="${id}" value="${esc(value)}" style="${style}" vertex="1" parent="${parent}"><mxGeometry ${geometry} as="geometry"/></mxCell>`);
    const base = 'text;html=1;strokeColor=none;fillColor=none;verticalAlign=middle;fontFamily=Arial;', bottom = Math.max(d.bounds.y + d.bounds.h) + oy + 14;
    cell(`${d.id}-title`, `<b style="font-size:18px">${esc(d.title)}</b><br>${esc(d.subtitle)}<br>${esc(source)}`, `${base}align=left;`, geo(30, 5, 1100, 55));
    for (const a of d.areas) cell(`${d.id}-zone-${a.key}`, `<b>${esc(a.title)}</b>`, `rounded=1;arcSize=8;absoluteArcSize=1;html=1;align=left;verticalAlign=top;spacingLeft=10;fontSize=13;fontFamily=Arial;fontColor=${a.color};fillColor=${a.tint};strokeColor=${a.color};strokeOpacity=35;`, geo(a.x + ox, a.y + oy, a.w, a.h));
    for (const b of d.boxes) {
      const id = `${d.id}-${b.id}`;
      if (b.solid) { cell(id, `<b>${b.id}</b>`, `rounded=1;arcSize=10;html=1;fontSize=12.5;fontFamily=Arial;fontColor=#FFFFFF;fillColor=${b.color};strokeColor=none;container=0;`, geo(b.x + ox, b.y + oy, b.w, b.h)); continue; }
      cell(id, `${b.id}${b.tag ? ` <font style="font-size:${b.size.tag}px">${esc(b.tag)}</font>` : ''}`, `swimlane;html=1;align=left;spacingLeft=6;startSize=22;horizontal=1;collapsible=0;rounded=1;arcSize=4;fontSize=12;fontFamily=Arial;fontColor=#FFFFFF;fillColor=${b.color};strokeColor=${b.color};swimlaneFillColor=#FFFFFF;${b.stub ? 'dashed=1;' : ''}`, geo(b.x + ox, b.y + oy, b.w, b.h));
      b.rows.forEach((r, i) => {
        const style = `${base}align=left;spacingLeft=4;spacingTop=0;spacingBottom=0;whiteSpace=nowrap;`;
        if (r.kind === 'col') {
          if (r.tenant) cell(`${id}-${i}s`, '', 'rect;strokeColor=none;fillColor=#DCE8FB;', geo(1, r.y, b.w - 2, r.h), id);
          if (r.flags) cell(`${id}-${i}k`, `<b style="font-size:${b.size.flag}px;color:${r.pk ? KEY : MUTED}">${r.flags}</b>`, style, geo(0, r.y, b.flagW + 2, r.h), id);
          cell(`${id}-${i}n`, r.pk ? `<b>${r.name}</b>` : r.name, `${style}fontSize=10.5;spacingLeft=2;`, geo(b.flagW + 2, r.y, width(r.name, 10.5, true) + 8, r.h), id);
          cell(`${id}-${i}t`, `${esc(r.type)}${r.nullable ? ` <font color="${MUTED}">NULL</font>` : ''}`, `${base}align=right;spacingRight=6;fontSize=${b.size.type};fontColor=#475569;whiteSpace=nowrap;`, geo(b.w - width(r.type, b.size.type) - 46, r.y, width(r.type, b.size.type) + 46, r.h), id);
        } else {
          if (r.kind === 'note' && r.tag) cell(`${id}-${i}g`, `<b>${r.tag}</b>`, `${style}fontSize=${b.size.flag};fontColor=${MUTED};`, geo(0, r.y, 29, r.h), id);
          const left = r.kind === 'section' ? 0 : (r.left ?? b.flagW + 6) - 4, value = r.kind === 'section' ? `<b>${r.text}</b>` : /sub|more/.test(r.kind) ? `<i>${esc(r.text)}</i>` : esc(r.text);
          cell(`${id}-${i}`, value, `${style}fontSize=${r.kind === 'section' ? b.size.tag : b.size.note};fontColor=${r.kind === 'note' ? INK : MUTED};`, geo(left, r.y, b.w - left, r.h), id);
        }
      });
    }
    for (const e of d.edges) {
      const find = id => d.boxes.find(b => b.id === id), p = e.points;
      const rel = (b, q) => [(q.x - b.x) / b.w, (q.y - b.y) / b.h].map(v => Math.round(v * 1e4) / 1e4), [ex, ey] = rel(find(e.from), p[0]), [nx, ny] = rel(find(e.to), p.at(-1));
      const ends = e.kind === 'derived' ? 'startArrow=none;endArrow=block;endFill=1;endSize=6;' : `startArrow=${arrow[e.parent]};endArrow=${arrow[e.child]};startFill=0;endFill=0;startSize=9;endSize=9;`;
      cells.push(`<mxCell id="${d.id}-${e.id}" value="${esc(e.label ? `<i>${esc(e.verb)}</i>` : '')}" style="edgeStyle=orthogonalEdgeStyle;html=1;rounded=0;fontSize=${d.size.verb};fontFamily=Arial;fontColor=${edgeColor(e)};strokeColor=${edgeColor(e)};strokeWidth=1.3;${dash(e) ? `dashed=1;dashPattern=${dash(e)};` : ''}${ends}exitX=${ex};exitY=${ey};exitDx=0;exitDy=0;entryX=${nx};entryY=${ny};entryDx=0;entryDy=0;" edge="1" parent="1" source="${d.id}-${e.from}" target="${d.id}-${e.to}"><mxGeometry${e.label ? ` x="${labelPosition(e)}"` : ''} relative="1" as="geometry"><Array as="points">${p.slice(1, -1).map(q => `<mxPoint x="${r1(q.x + ox)}" y="${r1(q.y + oy)}"/>`).join('')}</Array></mxGeometry></mxCell>`);
    }
    const kinds = [...new Set(d.edges.map(e => (e.kind === 'fk' ? (e.tenant ? 'blue: foreign key with tenant_id' : 'grey: other foreign key') : e.kind === 'logical' ? 'dashed: logical reference, kept by the application only' : 'dotted arrow: calculated from')))];
    cell(`${d.id}-legend`, [...(d.panel ?? []), keyLine(d), `Lines: ${kinds.join(' · ')}`].map(esc).join('<br>'), `${base}align=left;verticalAlign=top;fontSize=10;`, geo(30, bottom, 1300, 16 * ((d.panel?.length ?? 0) + 2)));
    return `<diagram id="${d.id}" name="${esc(`${d.id.slice(0, 2)} ${d.title}`)}"><mxGraphModel grid="0" page="0" background="#FFFFFF" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/>\n${cells.join('\n')}\n</root></mxGraphModel></diagram>`;
  });
  return `<mxfile host="matjari-schema-tools">\n${pages.join('\n')}\n</mxfile>\n`;
}
