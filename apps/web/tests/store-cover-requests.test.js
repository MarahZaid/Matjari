// Which covers StoreCover asks the API for. The component runs with the few React hooks it uses, so no browser is needed.
// home.browser.mjs checks the same in Chrome.
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const hooks = globalThis.coverHooks = { slots: [], at: 0, effects: [], dirty: false };
const react = `const h = globalThis.coverHooks;
const slot = first => { const i = h.at++; return h.slots[i] ??= first(); };
export const createContext = () => ({}), useContext = () => ({ token: 'secret' });
export const useRef = () => slot(() => ({ current: {} }));
export const useState = value => { const s = slot(() => ({ value })); return [s.value, next => { if (!Object.is(s.value, next)) { s.value = next; h.dirty = true; } }]; };
export const useEffect = (run, deps) => { const s = slot(() => ({})); if (!s.deps || deps.some((d, i) => !Object.is(d, s.deps[i]))) h.effects.push(() => { s.stop?.(); s.deps = deps; s.stop = run(); }); };`;
const server = await createServer({ root: new URL('../', import.meta.url).pathname, envDir: false, server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true }, appType: 'custom', logLevel: 'error',
  plugins: [{ name: 'hooks', enforce: 'pre', transform: (code, id) => id.includes('/src/') ? code.replace("from 'react'", "from 'virtual:hooks'") : undefined, resolveId: id => id === 'virtual:hooks' ? '\0hooks' : undefined, load: id => id === '\0hooks' ? react : undefined }] });
const { default: StoreCover } = await server.ssrLoadModule('/src/components/StoreCover.jsx');
const { withoutCover } = await server.ssrLoadModule('/src/services/coverFile.js');
const original = { fetch: globalThis.fetch, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
after(async () => { Object.assign(globalThis, { fetch: original.fetch }); Object.assign(URL, { createObjectURL: original.create, revokeObjectURL: original.revoke }); delete globalThis.window; delete globalThis.coverHooks; await server.close(); });
afterEach(() => { for (const slot of hooks.slots) slot.stop?.(); hooks.slots = []; withoutCover.clear(); });

const store = { id: '1', tenantId: '3', slug: 'olive', name: 'Olive', categorySlug: 'books' };
const pause = () => new Promise(resolve => setTimeout(resolve, 5));
let seen, calls;
globalThis.fetch = async (url, options) => { calls.push([url, options.headers]); return seen.found ? new Response(new Blob(['image'])) : new Response('{"error":"Cover not found"}', { status: 404 }); };
URL.createObjectURL = () => 'blob:cover'; URL.revokeObjectURL = () => {};

// Mounts the component, or gives the mounted one new props, until nothing changes any more.
async function show(props, { near = true } = {}) {
  globalThis.window = near ? {} : { IntersectionObserver: true };
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
  let output; const statuses = [], onStatus = status => { statuses.push(status); };
  for (let turn = 0; turn < 6; turn++) {
    do { hooks.at = 0; hooks.dirty = false; hooks.effects = []; output = StoreCover({ onStatus, ...props }); for (const effect of hooks.effects) effect(); } while (hooks.dirty);
    await pause();
  }
  return { src: output.props.children.props.src, statuses };
}
const start = (found = false) => { seen = { found }; calls = []; };
const fallback = /^\/store-covers\/books-\d+\.webp$/;

test('a store without a cover shows the default picture at once and asks for nothing', async () => {
  start(true);
  for (const props of [{}, { privateAccess: true }]) {
    const { src, statuses } = await show({ store: { ...store, hasCover: false }, ...props });
    assert.match(src, fallback); assert.deepEqual([...new Set(statuses)], ['default'], 'never loading'); assert.equal(calls.length, 0);
    for (const slot of hooks.slots) slot.stop?.(); hooks.slots = [];
  }
});

test('a store with a cover asks once and shows it, with the token only on the private route', async () => {
  start(true);
  const open = await show({ store: { ...store, hasCover: true } });
  assert.equal(open.src, 'blob:cover'); assert.equal(open.statuses.at(-1), 'custom');
  assert.deepEqual(calls, [['/api/stores/olive/cover', undefined]]);
  hooks.slots = []; calls = [];
  await show({ store: { ...store, hasCover: true }, privateAccess: true });
  assert.deepEqual(calls, [['/api/tenants/3/stores/1/cover', { Authorization: 'Bearer secret' }]]);
});

test('without hasCover the component asks as before and remembers a 404', async () => {
  start();
  const first = await show({ store });
  assert.match(first.src, fallback); assert.equal(first.statuses.at(-1), 'default'); assert.equal(calls.length, 1);
  hooks.slots = []; await show({ store }); assert.equal(calls.length, 1, 'the 404 is remembered');
  hooks.slots = []; withoutCover.clear(); seen.found = true;
  assert.equal((await show({ store })).src, 'blob:cover', 'asked again after a change');
});

test('nothing is asked for while the card is far from the screen', async () => {
  start(true); await show({ store: { ...store, hasCover: true } }, { near: false }); assert.equal(calls.length, 0);
});

test('an upload and a removal show as soon as the store list says so', async () => {
  start(true);
  assert.match((await show({ store: { ...store, hasCover: false }, revision: 1 })).src, fallback);
  assert.equal((await show({ store: { ...store, hasCover: true }, revision: 1 })).src, 'blob:cover'); assert.equal(calls.length, 1);
  const removed = await show({ store: { ...store, hasCover: false }, revision: 2 });
  assert.match(removed.src, fallback); assert.equal(calls.length, 1);
});
