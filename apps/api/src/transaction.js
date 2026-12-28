// Retry only InnoDB deadlock victims. The callback must contain database work
// only: it can run more than once, and must not send a response or external I/O.
//
// isolation: 'READ COMMITTED' is for operations that first lock their owner's row (user, then cart).
// That lock already serializes them, and READ COMMITTED avoids the gap locks that made unrelated
// customers deadlock when they looked for a row that did not exist yet and then inserted it.
export async function withTransaction(db, operation, { attempts = 3, onDeadlock = () => {}, isolation = null } = {}) {
  if (isolation !== null && isolation !== 'READ COMMITTED') throw new Error('Unsupported isolation level');
  for (let attempt = 1; ; attempt++) {
    const conn = await db.getConnection();
    let retry = false;
    try {
      // Applies to the next transaction on this connection only.
      if (isolation) await conn.query(`SET TRANSACTION ISOLATION LEVEL ${isolation}`);
      await conn.beginTransaction();
      const result = await operation(conn);
      if (result?.rollback) await conn.rollback();
      else await conn.commit();
      return result;
    } catch (error) {
      try { await conn.rollback(); } catch { /* Preserve the original error. */ }
      if ((error.errno !== 1213 && error.code !== 'ER_LOCK_DEADLOCK') || attempt >= attempts) throw error;
      onDeadlock(error, attempt);
      retry = true;
    } finally {
      conn.release();
    }
    if (retry) await new Promise(resolve => setTimeout(resolve, 5 * 2 ** (attempt - 1) + Math.floor(Math.random() * 10)));
  }
}
