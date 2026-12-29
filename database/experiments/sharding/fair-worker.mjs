// One closed-loop benchmark client. JSON lines from the owning Python process on stdin.
// It never receives expected answers. Any failure ends the process without a result.
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {Connection} from './mysql-lite.mjs';
import {SQL, checkSession, lastStatement, verifyKernel} from './attest.mjs';
import {createFairReader, SPANS} from './fair-reader.mjs';
import {queryPlan, ensure} from './queries.mjs';

const now = () => process.hrtime.bigint();
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const lines = createInterface({input: process.stdin, terminal: false})[Symbol.asyncIterator]();
async function receive() {
  const line = await lines.next();
  ensure(!line.done, 'Controller disconnected');
  return JSON.parse(line.value);
}

const {arm, pins, inputs} = await receive();
const plans = inputs.map(({contract, input}) => queryPlan(contract, input));
const allowed = new Set(plans.flatMap(p => p.statements.map(s => s.sql)));

async function connect(pin) {
  verifyKernel(pin);
  const connection = await Connection.open(pin.socket, pin.database);
  let id = checkSession((await connection.query(SQL)).rows[0], pin, null, false);
  verifyKernel(pin);
  await connection.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
  async function session() {
    const row = (await connection.query(SQL)).rows[0];
    id = checkSession(row, pin, id);
    return {identity: pin.uuid + '/' + id, timing: rows => lastStatement(row, rows)};
  }
  await session();
  return {
    connection, session, kernel: () => verifyKernel(pin),
    async execute({sql, params}) {
      ensure(allowed.has(sql), 'Statement outside catalog');
      return (await connection.execute(sql, params)).rows;
    },
  };
}

const destinations = [];
for (const pin of pins) destinations.push(await connect(pin));
// Prepare everything once, so no measured call pays for preparation in either arm.
for (const plan of plans) {
  for (const t of arm === 'baseline' ? [0] : plan.shards) {
    for (const {sql} of plan.statements) await destinations[t].connection.prepare(sql);
  }
}
const read = createFairReader({arm, destinations, clock: now});
send({ready: true});

async function call(index) {
  const {contract, input} = inputs[index];
  const began = now();
  try {
    return await read(contract, input);
  } catch (error) {
    if (error.message !== 'Missing or foreign resource') throw error;
    return {result: {error: 'missing-or-foreign-resource'}, denied: true, trace: [], began, total: Number(now() - began),
      span: Object.fromEntries(SPANS.map(k => [k, 0])), server: [], examined: [], attestations: 0};
  }
}

for (;;) {
  const message = await receive();
  if (message.finish) break;
  if (message.query) {
    // Single-server SQL comparison. The controller supplies only its reviewed catalog.
    const {sql, params} = message.query;
    ensure(arm === 'baseline' && /^SELECT /.test(sql) && !sql.includes(';'), 'Not an approved read');
    destinations[0].kernel();
    await destinations[0].session();
    const {rows} = await destinations[0].connection.execute(sql, params);
    const {timing} = await destinations[0].session();
    destinations[0].kernel();
    send({rows, server: timing(rows.length).ns});
    continue;
  }
  if (message.explain) {
    const output = [];
    for (const [i, plan] of plans.entries()) {
      for (const t of arm === 'baseline' ? [0] : plan.shards) {
        for (const s of plan.statements) {
          const {rows} = await destinations[t].connection.execute('EXPLAIN FORMAT=TRADITIONAL ' + s.sql, s.params);
          for (const r of rows) output.push([inputs[i].scenario, t, s.key, r[2], r[4], r[6], r[9], r[11]]);
        }
      }
    }
    send(output);
    continue;
  }
  const {run, at} = message;
  const done = new Array(run.length);
  const wait = Number(BigInt(at) - now()) / 1e6;
  ensure(wait > 0, 'Missed common start');
  await sleep(Math.max(0, wait - 2));
  while (now() < BigInt(at)); // short spin for a common start
  const cpu = process.cpuUsage();
  for (let i = 0; i < run.length; i++) done[i] = await call(run[i]);
  const used = process.cpuUsage(cpu);
  send({done: run.length});
  // Serialize only when every client has stopped, so reporting never competes with timing.
  ensure((await receive()).report === true, 'Expected report request');
  const answers = {}, samples = done.map((d, i) => {
    const body = JSON.stringify({result: d.result, denied: d.denied ?? false, trace: d.trace});
    const id = createHash('sha256').update(run[i] + body).digest('hex').slice(0, 24);
    answers[id] ??= {index: run[i], body};
    return [run[i], String(d.began), d.total, ...SPANS.map(k => d.span[k]), d.server, d.examined, d.attestations, id];
  });
  send({cpu_us: used.user + used.system, answers, samples});
}
for (const d of destinations) {
  d.kernel();
  await d.session();
  await d.connection.query('COMMIT');
  d.connection.close();
}
send({finished: true});
process.stdin.destroy();
