// Copies the catalogue tables of the shared database into the lab. The shared connection refuses every write.
// No users, customers, orders, payments or events are read.
import { openSharedDb } from '../../../apps/api/src/search/shared-config.js';
import { readOnly } from '../../../apps/api/src/search/sync.js';
import { openLab } from './lab.mjs';

const tables = ['store_categories', 'tenants', 'stores', 'categories', 'products', 'inventory', 'product_media'];
const shared = await openSharedDb(process.env, 'api', { connectionLimit: 1 }), lab = await openLab({ connectionLimit: 1, dateStrings: true });
try {
  const conn = await lab.getConnection();
  await conn.query('SET SESSION foreign_key_checks = 0');
  const indexes = async (from, schema) => (await from.query(`SELECT index_name AS name, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columns_
    FROM information_schema.statistics WHERE table_schema = '${schema}' AND table_name IN ('products','stores','inventory','categories') GROUP BY table_name, index_name ORDER BY table_name, index_name`))[0].map(row => `${row.name}(${row.columns_})`);
  await readOnly(shared, async source => {
    for (const table of tables) {
      await conn.query(`DELETE FROM ${table}`);
      const [[{ columns_ }]] = await source.query('SELECT GROUP_CONCAT(column_name) AS columns_ FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND generation_expression = \'\'', [table]);
      const names = columns_.split(',');
      // Text in transit keeps dates exactly as stored.
      const [rows] = await source.query({ sql: `SELECT ${columns_} FROM ${table}`, dateStrings: true, rowsAsArray: true, typeCast: (field, next) => ['DATETIME', 'TIMESTAMP', 'DATE'].includes(field.type) ? field.string() : next() });
      for (let i = 0; i < rows.length; i += 1000) await conn.query(`INSERT INTO ${table} (${names}) VALUES ?`, [rows.slice(i, i + 1000)]);
      console.log(`${table}: ${rows.length}`);
    }
    const [there, here] = [await indexes(source, 'matjari_shared'), await indexes(conn, 'matjari_search_lab')];
    console.log(JSON.stringify({ sameIndexes: JSON.stringify(there) === JSON.stringify(here), onlyShared: there.filter(x => !here.includes(x)), onlyLab: here.filter(x => !there.includes(x)) }));
  });
  await conn.query('ANALYZE TABLE products, stores, inventory, categories, tenants');
  conn.release();
} finally { await Promise.allSettled([shared.end(), lab.end()]); }
