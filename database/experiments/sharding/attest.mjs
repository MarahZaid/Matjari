// Full identity check for one private lab server, identical in both benchmark arms.
// Kernel part: port of lab.Lab.verified_socket. SQL part: smoke.IDENTITY, the shard
// session guard and the read-only snapshot check in one round trip.
import {lstatSync, readdirSync, readFileSync, readlinkSync} from 'node:fs';
import {ensure} from './queries.mjs';

const SERVER = '/usr/sbin/mysqld';
export const LABS = ['t06_lab_even', 't06_lab_odd', 't06_lab_baseline'];
export const SQL = `SELECT @@server_uuid,@@datadir,@@socket,@@pid_file,@@version,
@@global.skip_networking+0,@@global.log_bin+0,@@global.persisted_globals_load+0,
(SELECT COUNT(*) FROM information_schema.plugins WHERE plugin_name='mysqlx' AND plugin_status='ACTIVE'),
(SELECT COUNT(*) FROM performance_schema.replication_connection_configuration),
DATABASE(),@@foreign_key_checks,@@unique_checks,@@autocommit,
(FIND_IN_SET('STRICT_TRANS_TABLES',@@sql_mode)>0 OR FIND_IN_SET('STRICT_ALL_TABLES',@@sql_mode)>0),
(SELECT GROUP_CONCAT(schema_name) FROM information_schema.schemata
 WHERE schema_name IN ('t06_lab_even','t06_lab_odd','t06_lab_baseline')),
@@innodb_buffer_pool_size,CONNECTION_ID(),@@session.transaction_read_only,@@session.transaction_isolation,
(SELECT CONCAT_WS(' ',EVENT_NAME,TIMER_WAIT,ROWS_SENT,ROWS_EXAMINED)
 FROM performance_schema.events_statements_history WHERE THREAD_ID=PS_CURRENT_THREAD_ID() ORDER BY EVENT_ID DESC LIMIT 1)`;

function descriptors(dir) {
  for (let attempt = 0; ; attempt++) {
    try {
      // Never combine partial scans, even if the listener was already seen.
      return new Set(readdirSync(dir).map(fd => readlinkSync(dir + '/' + fd)));
    } catch (error) {
      if (error.code !== 'ENOENT' || attempt === 2) throw new Error('Incomplete descriptor snapshot');
    }
  }
}

export function verifyKernel(pin, root = '/proc') {
  const proc = root + '/' + pin.pid;
  const stat = readFileSync(proc + '/stat', 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  ensure(stat.startsWith(pin.pid + ' (') && fields[1] === String(pin.parent) && fields[19] === String(pin.start),
    'Changed process identity');
  ensure(readlinkSync(proc + '/exe') === SERVER, 'Wrong server process');
  ensure(readFileSync(proc + '/cmdline', 'utf8') === pin.argv.join('\0') + '\0', 'Unexpected arguments');
  ensure([pin.base, pin.base + '/data'].includes(readlinkSync(proc + '/cwd')), 'Unexpected working directory');
  ensure(readFileSync(pin.base + '/run/mysql.pid', 'utf8').trim() === pin.recordedPid, 'Wrong PID');
  const info = lstatSync(pin.socket);
  ensure(info.isSocket() && info.uid === process.getuid() && info.dev === pin.device && info.ino === pin.inode,
    'Changed socket');
  const rows = readFileSync(proc + '/net/unix', 'utf8').split('\n').map(line => line.trim().split(/\s+/))
    .filter(row => row.at(-1) === pin.socket && row[3] === '00010000');
  ensure(rows.length === 1 && rows[0][4] === '0001' && rows[0][5] === '01'
    && `socket:[${rows[0][6]}]` === pin.listener, 'Missing or ambiguous Unix listener');
  const handles = descriptors(proc + '/fd');
  ensure(handles.has(pin.listener), 'Listener does not belong to server');
  for (const family of ['tcp', 'tcp6']) {
    for (const line of readFileSync(proc + '/net/' + family, 'utf8').trim().split('\n').slice(1)) {
      ensure(!handles.has(`socket:[${line.trim().split(/\s+/)[9]}]`), 'Unexpected TCP socket');
    }
  }
  const ids = readFileSync(pin.base + '/data/auto.cnf', 'utf8').split('\n').filter(l => l.startsWith('server-uuid='));
  ensure(ids.length === 1 && ids[0].slice(12) === pin.uuid, 'UUID mismatch');
}

export function checkSession(row, pin, connection, readOnly = true) {
  const expected = [pin.uuid, pin.base + '/data/', pin.socket, pin.base + '/run/mysql.pid', null, '1', '0', '0', '0', '0',
    pin.database, '1', '1', '1', '1', pin.database, String(pin.pool)];
  ensure(row.length === 21 && expected.every((v, i) => v === null || row[i] === v) && /^8\.0\.46(-|$)/.test(row[4]),
    'Server identity or isolation mismatch');
  ensure(/^[1-9]\d*$/.test(row[17]) && (connection === null || row[17] === connection), 'Changed SQL connection');
  if (readOnly) ensure(row[18] === '1' && row[19] === 'REPEATABLE-READ', 'Unsafe SQL session');
  return row[17];
}

// Server-side time of the statement that finished immediately before this check.
export function lastStatement(row, rows) {
  const [name, timer, sent, examined] = (row[20] ?? '').split(' ');
  ensure(name === 'statement/com/Execute' && Number(sent) === rows, 'Statement timing not attributable');
  return {ns: Math.round(Number(timer) / 1000), examined: Number(examined)};
}
