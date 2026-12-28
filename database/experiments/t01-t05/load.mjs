// Loads a deterministic, skewed dataset into the "golden" lab instance.
// node database/experiments/t01-t05/load.mjs [--orders=400000] [--events=2500000] [--products=100000] [--customers=50000]
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { applyMigrations, round, saveJson, startServer } from './lab.mjs';

const size = { orders: 400000, events: 2500000, products: 100000, customers: 50000, tenants: 200, stores: 1000, anchor: '2026-12-28 12:00:00' };
for (const arg of process.argv.slice(2)) {
  const [, key, value] = /^--([a-z]+)=(.+)$/.exec(arg) ?? []; assert(key in size, `Unknown option ${arg}`);
  size[key] = key === 'anchor' ? value : Number(value); if (key !== 'anchor') assert(Number.isSafeInteger(size[key]) && size[key] > 0);
}
const { orders: O, events: E, products: P, customers: C, tenants: T, stores: S, anchor } = size;
const OWNER = C, ADMIN = C + T; // owners are C+1..C+T, admins C+T+1 and C+T+2
const u = (h, i) => `(CONV(SUBSTR(${h},${i * 8 + 1},8),16,10)/4294967296)`;
const t0 = performance.now();
const server = await startServer('golden', { fresh: true, options: ['--innodb-flush-log-at-trx-commit=2', '--innodb-doublewrite=OFF', '--skip-log-bin'] });
const pool = server.pool(8);
try {
  const migrations = await applyMigrations(server);
  async function run(sql, params = []) {
    const c = await pool.getConnection();
    try { await c.query('SET SESSION foreign_key_checks=0, unique_checks=0, transaction_isolation="READ-COMMITTED"'); return (await c.query(sql, params))[0]; }
    finally { c.release(); }
  }
  const chunked = (total, parts, sql) => Promise.all(Array.from({ length: parts }, (_, i) =>
    run(sql(`n > ${Math.floor(total * i / parts)} AND n <= ${Math.floor(total * (i + 1) / parts)}`))));

  await run('CREATE TABLE lab_digit (d INT PRIMARY KEY)'); await run('INSERT INTO lab_digit VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9)');
  await run('CREATE TABLE lab_seq (n INT UNSIGNED PRIMARY KEY)');
  const top = Math.max(O, E, P, C), digits = String(top).length;
  await run(`INSERT INTO lab_seq SELECT n FROM (SELECT ${Array.from({ length: digits }, (_, i) => `d${i}.d*${10 ** i}`).join('+')} AS n
    FROM ${Array.from({ length: digits }, (_, i) => `lab_digit d${i}`).join(',')}) x WHERE n BETWEEN 1 AND ${top}`);

  await run(`INSERT INTO tenants (id,name,slug,plan,created_at) SELECT n,CONCAT('Tenant ',n),CONCAT('lab-tenant-',n),ELT(1+n%3,'starter','business','enterprise'),'2025-01-01' FROM lab_seq WHERE n<=${T}`);
  await run(`INSERT INTO stores (id,tenant_id,name,slug,description,currency,status,store_category_id,created_at)
    SELECT n,(n-1)%${T}+1,CONCAT('Store ',n),CONCAT('lab-store-',n),CONCAT('Synthetic store number ',n),IF(n%2,'USD','ILS'),IF(n%50=49,'suspended','active'),n%9+1,'2025-01-02' FROM lab_seq WHERE n<=${S}`);
  // Product count per store follows the same skew as sales; every store keeps at least 10.
  await run(`CREATE TABLE lab_store (store_id INT UNSIGNED PRIMARY KEY, tenant_id INT UNSIGNED, currency CHAR(3), first_id INT UNSIGNED, products INT UNSIGNED)`);
  await run(`INSERT INTO lab_store SELECT id,tenant_id,currency,1+COALESCE(SUM(cnt) OVER (ORDER BY id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),cnt FROM (
    SELECT id,tenant_id,currency,10+FLOOR((${P}-10*${S})*(SQRT(id/${S})-SQRT((id-1)/${S}))) AS cnt FROM stores) s`);
  await run(`INSERT INTO categories (tenant_id,store_id,name,slug) SELECT tenant_id,store_id,CONCAT('Category ',d),CONCAT('category-',d) FROM lab_store JOIN lab_digit WHERE d BETWEEN 1 AND 6`);
  await Promise.all([
    run(`INSERT INTO users (id,full_name,email,password_hash,platform_role,created_at) SELECT n,CONCAT('Lab user ',n),CONCAT('user-',n,'@lab.invalid'),'login-disabled',
      IF(n>${ADMIN},'platform_admin','customer'),'2025-01-03' FROM lab_seq WHERE n<=${ADMIN + 2}`),
    run(`INSERT INTO customers (id,user_id,created_at) SELECT n,n,'2025-12-20'+INTERVAL n%365 DAY FROM lab_seq WHERE n<=${C}`),
    run(`INSERT INTO customer_addresses (id,customer_id,recipient_name,line1,city,country,is_default) SELECT n,n,CONCAT('Lab user ',n),'1 Example Street','Nablus','Palestine',1 FROM lab_seq WHERE n<=${C}`),
    run(`INSERT INTO tenant_memberships (tenant_id,user_id,role) SELECT n,${OWNER}+n,'owner' FROM lab_seq WHERE n<=${T}`),
    run(`INSERT INTO products (id,tenant_id,store_id,category_id,sku,name,description,price,currency,active,created_at,updated_at)
      SELECT x.id,x.tenant_id,x.store_id,c.id,CONCAT('SKU-',x.id),
        CONCAT(ELT(1+FLOOR(${u('h', 0)}*10),'Classic','Modern','Handmade','Compact','Premium','Organic','Portable','Vintage','Smart','Everyday'),' ',
          ELT(1+FLOOR(${u('h', 1)}*20),'Lamp','Chair','Mug','Notebook','Backpack','Keyboard','Scarf','Watch','Blender','Candle','Bottle','Speaker','Pillow','Jacket','Camera','Table','Clock','Wallet','Mirror','Rug'),' ',x.id),
        REPEAT('Synthetic description for load testing. ',5),5+FLOOR(${u('h', 2)}*49500)/100,x.currency,${u('h', 3)}<0.95,'${anchor}'-INTERVAL FLOOR(${u("MD5(CONCAT('pt',x.id))", 0)}*63072000) SECOND AS made,'${anchor}'-INTERVAL FLOOR(${u("MD5(CONCAT('pt',x.id))", 0)}*63072000) SECOND
      FROM (SELECT n AS id,s.*,MD5(CONCAT('p',n)) h FROM lab_store s JOIN lab_seq ON n>=first_id AND n<first_id+products) x
      JOIN categories c ON c.store_id=x.store_id AND c.slug=CONCAT('category-',1+x.id%6)`),
  ]);
  await run(`INSERT INTO product_media (tenant_id,store_id,product_id,position,content_type,image_data) SELECT tenant_id,store_id,id,1,'image/webp',REPEAT('x',200) FROM products WHERE id%3=0`);
  // One row per order; every business table below is derived from it so that totals reconcile.
  await run(`CREATE TABLE lab_order (n INT UNSIGNED PRIMARY KEY, tenant_id INT UNSIGNED, store_id INT UNSIGNED, currency CHAR(3), customer_id INT UNSIGNED, placed DATETIME(3),
    status VARCHAR(12), p1 INT UNSIGNED, q1 INT, p2 INT UNSIGNED, q2 INT)`);
  await chunked(O, 6, range => `INSERT INTO lab_order SELECT n,tenant_id,store_id,currency,1+FLOOR(${u('h', 1)}*${C}),'${anchor}'-INTERVAL ROUND((1-n/${O})*31536000000) * 1000 MICROSECOND,
      CASE WHEN n>${O}*0.992 THEN ELT(1+FLOOR(${u('h', 2)}*5),'pending','pending','confirmed','processing','cancelled') WHEN n>${O}*0.98 THEN 'shipped' WHEN ${u('h', 2)}<0.08 THEN 'cancelled' ELSE 'delivered' END,
      first_id+o1,1+FLOOR(${u('h2', 1)}*3),first_id+(o1+1+FLOOR(${u('h2', 2)}*(products-1)))%products,1+FLOOR(${u('h2', 3)}*3)
    FROM (SELECT n,h,h2,s.*,FLOOR(products*POW(${u('h2', 0)},2)) AS o1 FROM (SELECT n,MD5(CONCAT('o',n)) h,MD5(CONCAT('i',n)) h2 FROM lab_seq WHERE ${range}) q
      JOIN lab_store s ON s.store_id=1+FLOOR(${S}*POW(${u('h', 0)},4))) z`);
  const eventRow = range => `INSERT INTO events (id,tenant_id,store_id,customer_id,event_type,event_time,metadata)
    SELECT n,(store-1)%${T}+1,store,IF(${u('h', 1)}<0.4,1+FLOOR(${u('h', 2)}*${C}),NULL),
      ELT(1+FLOOR(${u('h', 3)}*20),'page_view','page_view','page_view','page_view','page_view','page_view','product_view','product_view','product_view','product_view','product_view','product_view','search','search','search','add_to_cart','add_to_cart','checkout_started','purchase','order_cancelled'),
      '${anchor}'-INTERVAL ROUND((1-n/${E})*31536000000)*1000 MICROSECOND,IF(n%3=0,JSON_OBJECT('productId',CAST(1+n%${P} AS CHAR)),NULL)
    FROM (SELECT n,h,1+FLOOR(${S}*POW(${u('h', 0)},4)) AS store FROM (SELECT n,MD5(CONCAT('e',n)) h FROM lab_seq WHERE ${range}) q) x`;
  await Promise.all([
    run(`INSERT INTO orders (id,checkout_reference,tenant_id,store_id,customer_id,status,payment_status,currency,subtotal,total_amount,shipping_name,shipping_address,placed_at,updated_at)
      SELECT n,CONCAT('00000000-0000-4000-8000-',LPAD(n,12,'0')),o.tenant_id,o.store_id,customer_id,status,CASE status WHEN 'delivered' THEN 'paid' WHEN 'cancelled' THEN 'failed' ELSE 'unpaid' END,
        o.currency,a.price*q1+b.price*q2,a.price*q1+b.price*q2,CONCAT('Lab user ',customer_id),'1 Example Street, Nablus, Palestine',placed,placed
      FROM lab_order o JOIN products a ON a.id=p1 JOIN products b ON b.id=p2`),
    ...[1, 2].map(i => run(`INSERT INTO order_items (id,order_id,tenant_id,store_id,product_id,product_name_snapshot,sku_snapshot,unit_price,currency,quantity,line_total)
      SELECT n*2-${2 - i},n,o.tenant_id,o.store_id,p.id,p.name,p.sku,p.price,p.currency,q${i},p.price*q${i} FROM lab_order o JOIN products p ON p.id=p${i}`)),
    run(`INSERT INTO payments (id,order_id,method,status,amount,currency,reference_code,created_at)
      SELECT n,n,'cash_on_delivery',CASE status WHEN 'delivered' THEN 'succeeded' WHEN 'cancelled' THEN 'failed' ELSE 'pending' END,a.price*q1+b.price*q2,o.currency,CONCAT('00000000-0000-4000-8000-',LPAD(n,12,'0')),placed
      FROM lab_order o JOIN products a ON a.id=p1 JOIN products b ON b.id=p2`),
    ...[0, 1, 2].map(i => chunked(E, 3, range => eventRow(`${range} AND n%3=${i}`))),
  ]);
  await run(`INSERT INTO inventory_movements (tenant_id,store_id,product_id,actor_user_id,movement_type,quantity_delta,note,created_at)
    SELECT o.tenant_id,o.store_id,i.product_id,o.customer_id,'sale',-CAST(i.quantity AS SIGNED),CONCAT('Order ',o.id),o.placed_at FROM orders o JOIN order_items i ON i.tenant_id=o.tenant_id AND i.store_id=o.store_id AND i.order_id=o.id`);
  await run(`INSERT INTO inventory_movements (tenant_id,store_id,product_id,actor_user_id,movement_type,quantity_delta,note,created_at)
    SELECT o.tenant_id,o.store_id,i.product_id,o.customer_id,'return',i.quantity,CONCAT('Cancellation of order ',o.id),o.placed_at+INTERVAL 1 HOUR FROM orders o JOIN order_items i ON i.tenant_id=o.tenant_id AND i.store_id=o.store_id AND i.order_id=o.id WHERE o.status='cancelled'`);
  await run(`INSERT INTO inventory (product_id,tenant_id,store_id,quantity_on_hand) SELECT id,tenant_id,store_id,IF(id%20=0,0,FLOOR(${u("MD5(CONCAT('s',id))", 0)}*500)+1) FROM products`);
  await run(`INSERT INTO inventory_movements (tenant_id,store_id,product_id,actor_user_id,movement_type,quantity_delta,note,created_at)
    SELECT * FROM (SELECT i.tenant_id,i.store_id,i.product_id,${OWNER}+i.tenant_id,'restock',i.quantity_on_hand-COALESCE(m.d,0) AS delta,'Initial stock','2025-12-01' AS at FROM inventory i LEFT JOIN
      (SELECT product_id,SUM(quantity_delta) d FROM inventory_movements GROUP BY product_id) m ON m.product_id=i.product_id) x WHERE delta<>0`);
  await run(`INSERT INTO audit_logs (actor_user_id,tenant_id,entity_type,entity_id,action,details,created_at)
    SELECT ${OWNER}+tenant_id,tenant_id,'order',n,'order_status_changed',JSON_OBJECT('from','pending','to',status),placed FROM lab_order WHERE n%4=0`);
  await run('DROP TABLE lab_order, lab_store, lab_seq, lab_digit');
  const loadSeconds = round((performance.now() - t0) / 1000, 1);

  // Constraints were off during the load, so prove them now.
  const checks = { orphanItems: 'SELECT COUNT(*) n FROM order_items i LEFT JOIN orders o ON o.tenant_id=i.tenant_id AND o.store_id=i.store_id AND o.id=i.order_id WHERE o.id IS NULL',
    itemsOutsideStore: 'SELECT COUNT(*) n FROM order_items i LEFT JOIN products p ON p.tenant_id=i.tenant_id AND p.store_id=i.store_id AND p.id=i.product_id WHERE p.id IS NULL',
    ordersOutsideStore: 'SELECT COUNT(*) n FROM orders o LEFT JOIN stores s ON s.tenant_id=o.tenant_id AND s.id=o.store_id LEFT JOIN customers c ON c.id=o.customer_id WHERE s.id IS NULL OR c.id IS NULL',
    eventsOutsideStore: 'SELECT COUNT(*) n FROM events e LEFT JOIN stores s ON s.tenant_id=e.tenant_id AND s.id=e.store_id WHERE s.id IS NULL',
    totalsMismatch: 'SELECT COUNT(*) n FROM orders o JOIN (SELECT order_id,SUM(line_total) t FROM order_items GROUP BY order_id) i ON i.order_id=o.id WHERE i.t<>o.total_amount',
    paymentMismatch: 'SELECT COUNT(*) n FROM orders o LEFT JOIN payments p ON p.order_id=o.id WHERE p.id IS NULL OR p.amount<>o.total_amount',
    stockMismatch: 'SELECT COUNT(*) n FROM inventory i LEFT JOIN (SELECT product_id,SUM(quantity_delta) d FROM inventory_movements GROUP BY product_id) m ON m.product_id=i.product_id WHERE i.quantity_on_hand<>COALESCE(m.d,0)' };
  const names = (await run('SHOW TABLES')).map(r => Object.values(r)[0]);
  await Promise.all(names.map(t => run(`ANALYZE TABLE ${t}`)));
  const integrity = Object.fromEntries(await Promise.all(Object.entries(checks).map(async ([k, sql]) => [k, Number((await run(sql))[0].n)])));
  const rows = Object.fromEntries(await Promise.all(names.map(async t => [t, Number((await run(`SELECT COUNT(*) n FROM ${t}`))[0].n)])));
  assert(Object.values(integrity).every(n => n === 0), JSON.stringify(integrity));
  const skew = await run('SELECT store_id AS storeId, COUNT(*) AS orders FROM orders GROUP BY store_id ORDER BY orders DESC LIMIT 5');
  const [bytes] = await run('SELECT CAST(SUM(data_length) AS CHAR) data, CAST(SUM(index_length) AS CHAR) indexes FROM information_schema.tables WHERE table_schema=DATABASE()');
  const total = Object.values(rows).reduce((a, b) => a + b, 0);
  saveJson('dataset.json', { mysql: server.version, options: size, migrations, loadSeconds, totalRows: total, rows, bytes, largestStores: skew, integrity });
  console.log(`${total} rows loaded in ${loadSeconds} s; all ${Object.keys(checks).length} integrity checks are zero`);
  await pool.end(); await server.stop(); server.ready();
} finally { await server.stop(); }
