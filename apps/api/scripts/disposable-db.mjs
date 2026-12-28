// Test scripts that write call this before their first write. Fixtures once left a product on sale on the shared
// site (ORD-TEST-…), so a test may only write to a database made for tests, never to the shared server.
const testName = /^matjari_[a-z0-9_]*(?:test|lab)$/;
const sharedServer = 'alaadere';

export async function assertDisposableDb(db) {
  const [[row]] = await db.query('SELECT DATABASE() AS dbName, @@hostname AS hostname');
  if (!testName.test(row.dbName ?? '') || String(row.hostname ?? '').toLowerCase() === sharedServer) {
    throw new Error('Refusing to write test data: this is not a disposable test database');
  }
}

// Where a test script connects: a private socket, or this machine.
export function disposableTarget(env, name) {
  if (!testName.test(name)) throw new Error('Expected the name of a test database');
  if (env.TEST_DB_SOCKET) return { socketPath: env.TEST_DB_SOCKET, database: name };
  return { host: '127.0.0.1', port: Number(env.TEST_DB_PORT || 3306), database: name };
}
