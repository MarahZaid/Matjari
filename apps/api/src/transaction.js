// Retry only InnoDB deadlock victims. The callback must contain database work
// only: it can run more than once, and must not send a response or external I/O.
export async function withTransaction(db, operation, { attempts = 3, onDeadlock = () => {} } = {}) {
  for (let attempt = 1; ; attempt++) {
    const conn = await db.getConnection();
    let retry = false;
    try {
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
