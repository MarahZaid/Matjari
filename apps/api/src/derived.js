// Shared by the two kinds of derived data: daily event totals (018) and the product word index (019).
export async function oneAtATime(conn, name, work) {
  const [[lock]] = await conn.query('SELECT GET_LOCK(?, 0) AS taken', [name]);
  if (Number(lock.taken) !== 1) throw new Error(`Another run holds ${name}`);
  try { return await work(); } finally { await conn.query('SELECT RELEASE_LOCK(?)', [name]); }
}

export async function inTransaction(conn, work) {
  await conn.beginTransaction();
  try { const result = await work(); await conn.commit(); return result; } catch (error) { await conn.rollback(); throw error; }
}

// The migration has not been applied, or this account may not read its tables. The API then uses the original tables.
const missing = new Set(['ER_NO_SUCH_TABLE', 'ER_TABLEACCESS_DENIED_ERROR', 'ER_KEY_DOES_NOT_EXITS']);
export const notDeployed = error => missing.has(error.code);
