// Routes orthogonal lines between placed tables on an 8-unit grid.
// Lines never pass a table, never share a segment and never touch at a corner; crossings are allowed but expensive.
export const G = 8, STUB = 3; // STUB: straight cells at both ends, room for the crow's foot
const COST = { bend: 9, cross: 36, near: 0.9 };
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]]; // right, left, down, up

class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, value) {
    const { k, v } = this; let i = k.length; k.push(key); v.push(value);
    while (i) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = value;
  }
  pop() {
    const { k, v } = this, top = v[0], key = k.pop(), value = v.pop(), n = k.length;
    if (n) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= key) break; k[i] = k[c]; v[i] = v[c]; i = c; } k[i] = key; v[i] = value; }
    return top;
  }
}

// boxes: {id,x,y,w,h}; edges: {id,from,to,row?}, row = y offset of the child's key column (free when absent)
export function route(boxes, edges, { width, height, blocked = [], borders = [], near = COST.near, reach = 1, cross = COST.cross, margin = 6, passes = 14 }) {
  const W = Math.ceil(width / G) + 2 * margin + 1, H = Math.ceil(height / G) + 2 * margin + 1, N = W * H;
  const at = (x, y) => (y / G + margin) * W + x / G + margin;
  const wall = new Uint8Array(N), hUse = new Int16Array(N).fill(-1), vUse = new Int16Array(N).fill(-1), hSeg = new Int16Array(N).fill(-1), vSeg = new Int16Array(N).fill(-1), ends = new Uint8Array(N);
  const fill = (x0, y0, x1, y1) => { for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) wall[y * W + x] = 1; };
  for (const b of boxes) fill(b.x / G + margin - 1, b.y / G + margin - 1, (b.x + b.w) / G + margin + 1, (b.y + b.h) / G + margin + 1); // keep 16 units away
  for (const b of blocked) fill(Math.ceil(b.x / G) + margin, Math.ceil(b.y / G) + margin, Math.floor((b.x + b.w) / G) + margin, Math.floor((b.y + b.h) / G) + margin);
  const edgeH = new Uint8Array(N), edgeV = new Uint8Array(N); // running along a frame, or outside all of them, is allowed but expensive
  for (const b of borders) for (const o of [-1, 0, 1]) {
    for (let x = b.x; x <= b.x + b.w; x += G) for (const y of [b.y, b.y + b.h]) edgeH[at(x, y) + o * W] = o ? 1 : 6;
    for (let y = b.y; y <= b.y + b.h; y += G) for (const x of [b.x, b.x + b.w]) edgeV[at(x, y) + o] = o ? 1 : 6;
  }
  const byId = new Map(boxes.map(b => [b.id, b]));
  const keyRows = new Map(boxes.map(b => [b.id, new Set(edges.filter(e => e.to === b.id && e.row !== undefined).map(e => e.row))]));

  // Ports: point on the border, direction outwards, cost.
  const side = (b, o, extra) => [{ x: b.x + b.w, y: b.y + o, d: 0, c: extra }, { x: b.x, y: b.y + o, d: 1, c: extra }];
  function ports(e, end) {
    const b = byId.get(end === 'child' ? e.to : e.from);
    if (end === 'child' && e.row !== undefined) return side(b, e.row, 0);
    const list = [], key = b.keyRow ?? b.h / 2;
    for (let o = G * 2; o <= b.h - G; o += G) list.push(...side(b, o, Math.abs(o - key) / G * 0.25 + (keyRows.get(b.id).has(o) ? 14 : 0)));
    for (let o = G * 2; o <= b.w - G * 2; o += G) list.push({ x: b.x + o, y: b.y + b.h, d: 2, c: 3 }, { x: b.x + o, y: b.y, d: 3, c: 3 });
    return list;
  }
  const portUse = new Map(), pk = (x, y) => `${x},${y}`;
  const portFree = p => { for (const s of [-1, 0, 1]) if (portUse.has(p.d < 2 ? pk(p.x, p.y + s * G) : pk(p.x + s * G, p.y))) return false; return true; };
  const stub = p => Array.from({ length: STUB + 1 }, (_, i) => at(p.x, p.y) + i * (DIRS[p.d][0] + DIRS[p.d][1] * W));
  const stubFree = p => stub(p).every((n, i) => i === 0 || (hUse[n] < 0 && vUse[n] < 0 && !(i === STUB && wall[n])));

  function mark(e, value) {
    const cells = e.cells;
    for (let i = 0; i < cells.length; i++) {
      for (const j of [i - 1, i + 1]) if (j >= 0 && j < cells.length) (Math.abs(cells[j] - cells[i]) === 1 ? hUse : vUse)[cells[i]] = value;
      if (i) { const a = Math.min(cells[i], cells[i - 1]); (Math.abs(cells[i] - cells[i - 1]) === 1 ? hSeg : vSeg)[a] = value; }
    }
    for (const p of [e.a, e.b]) for (const n of stub(p)) ends[n] = value < 0 ? 0 : 1; // nothing may cross a crow's foot
    for (const p of [e.a, e.b]) if (value < 0) portUse.delete(pk(p.x, p.y)); else portUse.set(pk(p.x, p.y), 1);
  }
  const best = new Float64Array(N * 4), from = new Int32Array(N * 4);
  function find(e) {
    const goals = new Map(), box = byId.get(e.from), heap = new Heap(); best.fill(Infinity); from.fill(-1);
    for (const p of ports(e, 'parent')) if (portFree(p) && stubFree(p)) goals.set(stub(p)[STUB] * 4 + (p.d ^ 1), p);
    const gx0 = box.x / G + margin - STUB, gx1 = (box.x + box.w) / G + margin + STUB, gy0 = box.y / G + margin - STUB, gy1 = (box.y + box.h) / G + margin + STUB;
    const guess = n => { const x = n % W, y = (n / W) | 0; return Math.max(0, gx0 - x, x - gx1) + Math.max(0, gy0 - y, y - gy1); };
    const starts = new Map();
    for (const p of ports(e, 'child')) if (portFree(p) && stubFree(p)) { const n = stub(p)[STUB], s = n * 4 + p.d; best[s] = p.c; starts.set(s, p); heap.push(p.c + guess(n), s); }
    let bestGoal = null, bestCost = Infinity;
    while (heap.size) {
      const s = heap.pop(), n = s >> 2, d = s & 3, c = best[s];
      if (c >= bestCost) break;
      const goal = goals.get(s); // arriving at the end of the parent's stub, moving towards the table
      if (goal && c + goal.c < bestCost) { bestCost = c + goal.c; bestGoal = s; }
      const x = n % W, y = (n / W) | 0;
      for (let k = 0; k < 4; k++) {
        if (k === (d ^ 1)) continue;
        const nx = x + DIRS[k][0], ny = y + DIRS[k][1]; if (nx < 1 || ny < 1 || nx >= W - 1 || ny >= H - 1) continue;
        const m = ny * W + nx, horizontal = k < 2, low = Math.min(n, m);
        if (wall[m] || (horizontal ? hSeg : vSeg)[low] >= 0) continue;
        if (k !== d && (hUse[n] >= 0 || vUse[n] >= 0)) continue; // no corner on another line
        const along = horizontal ? hUse : vUse, across = horizontal ? vUse : hUse;
        if (along[m] >= 0 || ends[m]) continue; // would touch a parallel line, a corner or a crow's foot
        let cost = c + 1 + (horizontal ? edgeH : edgeV)[m] * 0.4 + (k !== d ? COST.bend : 0) + (across[m] >= 0 ? cross : 0);
        const o = horizontal ? W : 1; for (let i = 1; i <= reach; i++) if (along[m - o * i] >= 0 || along[m + o * i] >= 0) { cost += near; break; }
        const t = m * 4 + k;
        if (cost < best[t] - 1e-9) { best[t] = cost; from[t] = s; heap.push(cost + guess(m), t); }
      }
    }
    if (bestGoal === null) return null;
    const cells = []; let s = bestGoal; const goal = goals.get(bestGoal);
    for (; ; s = from[s]) { cells.push(s >> 2); if (from[s] < 0) break; }
    const start = starts.get(s);
    return { a: start, b: goal, cells: [...stub(start).slice(0, STUB), ...cells.reverse(), ...stub(goal).slice(0, STUB).reverse()], cost: bestCost };
  }
  const span = e => { const a = byId.get(e.from), b = byId.get(e.to); return Math.abs(a.x + a.w / 2 - b.x - b.w / 2) + Math.abs(a.y + a.h / 2 - b.y - b.h / 2); };
  let order = [...edges].sort((a, b) => span(a) - span(b) || (a.id < b.id ? -1 : 1)), result = null;
  const routed = new Map();
  for (let pass = 0; pass < passes; pass++) {
    for (const e of order) {
      const old = routed.get(e.id); if (old) mark(old, -1);
      const next = find(e) ?? old; if (!next) { routed.delete(e.id); continue; }
      routed.set(e.id, next); mark(next, edges.indexOf(e));
    }
    const missing = edges.filter(e => !routed.has(e.id)), total = [...routed.values()].reduce((n, r) => n + r.cost, 0) + missing.length * 1e5;
    if (!result || total < result.total - 1e-6) result = { total, missing: missing.map(e => e.id), paths: new Map(routed) };
    order = [...missing, ...order.filter(e => !missing.includes(e)).sort((a, b) => routed.get(b.id).cost - routed.get(a.id).cost)];
    if (pass % 3 === 2) order.reverse();
  }
  if (result.missing.length) throw new Error(`No route for ${result.missing.join(', ')}; give the tables more space`);
  for (const e of edges) {
    const r = result.paths.get(e.id), pts = r.cells.map(n => ({ x: (n % W - margin) * G, y: (((n / W) | 0) - margin) * G }));
    e.points = pts.filter((p, i) => i === 0 || i === pts.length - 1 || !((pts[i - 1].x === p.x && p.x === pts[i + 1].x) || (pts[i - 1].y === p.y && p.y === pts[i + 1].y))).reverse(); // parent first
  }
}

export const segments = e => e.points.slice(1).map((q, i) => ({ x0: Math.min(e.points[i].x, q.x), x1: Math.max(e.points[i].x, q.x), y0: Math.min(e.points[i].y, q.y), y1: Math.max(e.points[i].y, q.y) }));
export function crossings(edges) {
  const list = [];
  edges.forEach((a, i) => edges.slice(i + 1).forEach(b => { for (const s of segments(a)) for (const t of segments(b)) {
    const h = s.y0 === s.y1 ? s : t, v = s.y0 === s.y1 ? t : s;
    if (h.y0 === h.y1 && v.x0 === v.x1 && v.x0 > h.x0 && v.x0 < h.x1 && h.y0 > v.y0 && h.y0 < v.y1) list.push(`${a.id} × ${b.id}`);
  } }));
  return list;
}
