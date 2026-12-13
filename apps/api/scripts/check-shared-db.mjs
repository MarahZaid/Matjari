// Read-only Gate 3 preflight. This entry point starts no service.
import { openSharedDb } from '../src/search/shared-config.js';

let pool;
let connection;
let phase = 'identity and schema';
try {
  pool = await openSharedDb(process.env, 'rebuild');
  connection = await pool.getConnection();
  await connection.query('START TRANSACTION READ ONLY');
  const definitions = {};
  for (const table of ['product_media', 'inventory_movements', 'products',
    'inventory_adjustment_requests', 'product_search_outbox']) {
    const [[row]] = await connection.query('SHOW CREATE TABLE ' + table);
    definitions[table] = row['Create Table'].toLowerCase().replaceAll('`', '').replace(/\s+/g, ' ').replace(/, /g, ',');
  }
  const signatures = [
    ['005', 'product_media', ['image_data mediumblob not null', 'unique key uq_product_media_scope_position',
      'foreign key (tenant_id,store_id,product_id) references products (tenant_id,store_id,id) on delete cascade',
      'chk_product_media_position', 'chk_product_media_type', 'chk_product_media_size']],
    ['006', 'inventory_movements', ['quantity_delta bigint not null', 'chk_movements_nonzero']],
    ['007', 'products', ['chk_products_sku_format', 'chk_products_active']],
    ['008', 'inventory_adjustment_requests', ['primary key (tenant_id,store_id,actor_user_id,idempotency_key)',
      'fk_adjustment_requests_product', 'fk_adjustment_requests_actor',
      'chk_adjustment_requests_key', 'chk_adjustment_requests_body']],
    ['009', 'products', ["search_revision bigint unsigned not null default '0'"]],
    ['009', 'product_search_outbox', ['unique key uq_product_search_revision', 'ix_product_search_ready',
      'ix_product_search_leases', 'ix_product_search_retention', 'chk_product_search_revision',
      'chk_product_search_payload', 'chk_product_search_lease', 'chk_product_search_delivery']],
    ['010', 'products', ['key ix_products_store_active_newest (tenant_id,store_id,active,created_at desc,id desc)']],
  ];
  for (const [migration, table, expected] of signatures) {
    phase = 'read-only migration ' + migration + ' metadata';
    const ddl = definitions[table];
    if (ddl.includes('not enforced') || !ddl.includes('engine=innodb') ||
        !expected.every(signature => ddl.includes(signature))) {
      throw new Error('Unexpected migration metadata');
    }
  }
  phase = 'read-only catalogue and queue snapshot';
  const [[products]] = await connection.execute('SELECT COUNT(*) total FROM products');
  const [queue] = await connection.execute('SELECT state, COUNT(*) total FROM product_search_outbox GROUP BY state');
  const [[source]] = await connection.execute('SELECT USER() AS sessionSource');
  await connection.rollback();
  connection.release();
  connection = undefined;
  console.log(JSON.stringify({
    schema: 'matjari_shared', server: 'alaadere', version: process.env.SHARED_DB_VERSION,
    transport: process.env.SHARED_DB_TRANSPORT, account: process.env.SHARED_DB_ACCOUNT,
    migrationSignatures: [...new Set(signatures.map(([migration]) => migration))],
    sessionSource: source.sessionSource, products: products.total, queue,
  }, null, 2));
} catch (error) {
  console.error('Shared read-only check failed at:', phase,
    typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'GUARD_OR_CONFIG');
  process.exitCode = 1;
} finally {
  if (connection) {
    try { await connection.rollback(); connection.release(); }
    catch { connection.destroy(); process.exitCode = 1; }
  }
  await pool?.end();
}
