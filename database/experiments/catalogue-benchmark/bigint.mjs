// Run inside the network-disabled benchmark container with the application source
// and dependencies copied to /opt/p9-api. Password stays on the private socket host.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createApp } from '/opt/p9-api/src/app.js';

const require = createRequire('/opt/p9-api/package.json');
const mysql = require('mysql2/promise');
const config = await readFile('/dev/shm/matjari-benchmark.cnf', 'utf8');
const password = /^password=(.+)$/m.exec(config)?.[1];
assert.match(password, /^[a-f0-9]{48}$/);
const db = mysql.createPool({ socketPath: '/var/run/mysqld/mysqld.sock', database: 'matjari_benchmark',
  user: 'bench_local', password, supportBigNumbers: true, bigNumberStrings: true });
const engine = {
  secret: 'private-benchmark-cursor-secret-only',
  async open() { return 'bench-pit'; },
  async close() {},
  async batch({ after }) {
    const hits = JSON.parse(await readFile('/opt/p9-es-high-hits.json', 'utf8'));
    return { pit: 'bench-pit', hits: after ? hits.slice(hits.findIndex(hit => hit.sort[1] === after[1]) + 1) : hits };
  },
};
let server;
try {
  const [[identity]] = await db.execute('SELECT DATABASE() db, @@skip_networking isolated, VERSION() version, CURRENT_USER() account');
  assert.equal(identity.db, 'matjari_benchmark');
  assert.equal(Number(identity.isolated), 1);
  assert.match(identity.version, /^8\.4\.13(?:[.-].*)?$/);
  assert.equal(identity.account, 'bench_local@localhost');
  server = createApp({ db, jwtSecret: 'private-benchmark-test-secret-123456789', productSearch: engine,
    searchOutbox: false }).listen(0, '127.0.0.1');
  await new Promise((resolve,reject) => {server.once('listening',resolve); server.once('error',reject);});
  const base = `http://127.0.0.1:${server.address().port}`;
  const expected = ['9223372036854775809','9007199254740993'];
  const result = {};
  for (const sort of ['newest','relevance']) {
    const path = `/api/stores/bench-s1/products?q=bigidprobe&sort=${sort}&limit=1`;
    async function get(url) {
      const res = await fetch(base + url);
      assert.equal(res.status, 200);
      return res.json();
    }
    const first = await get(path);
    assert.equal(first.products[0].id,expected[0]);
    assert.equal(first.products[0].price,'99999999999.99');
    assert.equal(first.products[0].availability,'UNKNOWN');
    assert.ok(first.nextCursor);
    const last = await get(path+'&cursor='+encodeURIComponent(first.nextCursor));
    assert.equal(last.products[0].id,expected[1]);
    assert.equal(last.nextCursor,null);
    result[sort]=first.products.concat(last.products).map(({id,price,availability})=>({id,price,availability}));
  }
  console.log(JSON.stringify(result));
} finally {
  if (server) await new Promise(resolve=>server.close(resolve));
  await db.end();
}
