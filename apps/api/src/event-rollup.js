// Daily event totals for the admin reports: refreshing them, and reading them together with today's events.
import { inTransaction, notDeployed, oneAtATime } from './derived.js';

const lockName = 'matjari_event_rollup';
const nextDay = date => new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
const day = column => `DATE_FORMAT(${column}, '%Y-%m-%d')`;

// Replaces one day. Readers see the old or the new totals, never a mixture.
async function countDay(conn, date) {
  await conn.execute('DELETE FROM event_daily_counts WHERE event_date = ?', [date]);
  // A plain read followed by an insert takes no locks on events.
  const [rows] = await conn.execute(`SELECT event_type AS type, COUNT(*) AS n FROM events
    WHERE event_time >= ? AND event_time < DATE_ADD(?, INTERVAL 1 DAY) GROUP BY event_type`, [date, date]);
  for (const { type, n } of rows) await conn.execute('INSERT INTO event_daily_counts (event_date, event_type, event_count) VALUES (?, ?, ?)', [date, type, n]);
}

// Adds every finished day and recounts finished days that received events later. Safe to repeat or interrupt.
// A day counts as finished one hour after it ends, so that open transactions can commit first.
export async function refreshEventRollup(conn) {
  return oneAtATime(conn, lockName, async () => {
    const [[{ maxId }]] = await conn.query('SELECT CAST(COALESCE(MAX(id), 0) AS CHAR) AS maxId FROM events');
    await conn.execute('INSERT IGNORE INTO event_rollup_state (id, checked_event_id, seen_event_id) VALUES (1, CAST(? AS UNSIGNED), CAST(? AS UNSIGNED))', [maxId, maxId]);
    const [[state]] = await conn.query(`SELECT ${day('sealed_through')} AS sealed, CAST(checked_event_id AS CHAR) AS checked,
      ${day('NOW(3) - INTERVAL 25 HOUR')} AS lastFinished FROM event_rollup_state WHERE id = 1`);
    const recounted = [];
    if (state.sealed) {
      const [late] = await conn.execute(`SELECT DISTINCT ${day('event_time')} AS date FROM events
        WHERE id > CAST(? AS UNSIGNED) AND event_time < DATE_ADD(?, INTERVAL 1 DAY)`, [state.checked, state.sealed]);
      for (const { date } of late) { await inTransaction(conn, () => countDay(conn, date)); recounted.push(date); }
    }
    let date = state.sealed && nextDay(state.sealed), added = 0;
    if (!date) [[{ date }]] = await conn.query(`SELECT ${day('MIN(event_time)')} AS date FROM events`);
    for (; date && date <= state.lastFinished; date = nextDay(date), added++) {
      await inTransaction(conn, async () => {
        await countDay(conn, date);
        await conn.execute('UPDATE event_rollup_state SET sealed_through = ? WHERE id = 1', [date]);
      });
    }
    // Events seen now are checked once more next time: a lower id may still belong to an open transaction.
    await conn.execute(`UPDATE event_rollup_state SET checked_event_id = seen_event_id, seen_event_id = GREATEST(seen_event_id, CAST(? AS UNSIGNED)),
      refreshed_at = NOW(3) WHERE id = 1`, [maxId]);
    const [[after]] = await conn.query(`SELECT ${day('sealed_through')} AS sealed FROM event_rollup_state WHERE id = 1`);
    return { sealedThrough: after.sealed, addedDays: added, recountedDays: recounted.sort() };
  });
}

// Starts again from events: after a bulk load, or after rows were deleted or changed.
export async function rebuildEventRollup(conn) {
  await oneAtATime(conn, lockName, () => inTransaction(conn, async () => {
    await conn.query('DELETE FROM event_rollup_state'); await conn.query('DELETE FROM event_daily_counts');
  }));
  return refreshEventRollup(conn);
}

// Compares every stored total with events, in one snapshot. Reads the whole table.
export async function verifyEventRollup(conn) {
  return inTransaction(conn, async () => {
    const [[state]] = await conn.query(`SELECT ${day('sealed_through')} AS sealed FROM event_rollup_state WHERE id = 1`);
    if (!state?.sealed) return { sealedThrough: null, comparedRows: 0, differences: [] };
    const read = async (sql, params = []) => new Map((await conn.execute(sql, params))[0].map(r => [`${r.date} ${r.type}`.toLowerCase(), Number(r.n)]));
    const stored = await read(`SELECT ${day('event_date')} AS date, event_type AS type, event_count AS n FROM event_daily_counts`);
    const real = await read(`SELECT ${day('d')} AS date, type, n FROM (SELECT DATE(event_time) AS d, event_type AS type, COUNT(*) AS n FROM events
      WHERE event_time < DATE_ADD(?, INTERVAL 1 DAY) GROUP BY d, type) x`, [state.sealed]);
    const keys = [...new Set([...stored.keys(), ...real.keys()])], differences = keys.filter(k => stored.get(k) !== real.get(k));
    return { sealedThrough: state.sealed, comparedRows: keys.length, differences: differences.slice(0, 20).map(k => ({ key: k, stored: stored.get(k) ?? 0, events: real.get(k) ?? 0 })) };
  });
}

// The last finished day, or null while the tables are missing, not readable, or empty.
export async function sealedThrough(conn) {
  try {
    const [[state]] = await conn.execute(`SELECT ${day('sealed_through')} AS sealed FROM event_rollup_state WHERE id = 1`);
    return state?.sealed ?? null;
  } catch (error) {
    if (notDeployed(error)) return null;
    throw error;
  }
}

// Totals of finished days plus a live count of the days after them, as a derived table (day, event_type, n).
// Run it in the transaction that read sealed.
export function dailyEventTotals(sealed, from, to) {
  const conditions = ['event_date <= ?'], params = [to !== undefined && to < sealed ? to : sealed];
  if (from !== undefined) { conditions.unshift('event_date >= ?'); params.unshift(from); }
  let sql = `SELECT event_date AS day, event_type, event_count AS n FROM event_daily_counts WHERE ${conditions.join(' AND ')}`;
  if (to === undefined || to > sealed) {
    const start = from !== undefined && from > sealed ? from : nextDay(sealed), open = to === undefined || to === '9999-12-31';
    sql += ` UNION ALL SELECT DATE(event_time) AS day, event_type, COUNT(*) AS n FROM events
      WHERE event_time >= ?${open ? '' : ' AND event_time < DATE_ADD(?, INTERVAL 1 DAY)'} GROUP BY day, event_type`;
    params.push(start, ...(open ? [] : [to]));
  }
  return { sql, params };
}
