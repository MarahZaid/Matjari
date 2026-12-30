// Private JSON-lines transport. The parent owns the sessions and the answer oracle.
import {createInterface} from 'node:readline';
import {createReader} from './routed.mjs';
import {queryPlan, ensure} from './queries.mjs';
import {shardForTenant} from './router.mjs';

const lines = createInterface({input: process.stdin, terminal: false})[Symbol.asyncIterator]();
async function receive() {
  const line = await lines.next();
  ensure(!line.done, 'Bridge disconnected');
  return JSON.parse(line.value);
}
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const mode = process.argv[2];
const UNAVAILABLE = 'Shard unavailable';
ensure(['--plans', '--read', '--bench', '--outage'].includes(mode) && process.argv.length === 3, 'Invalid bridge mode');
const inputs = await receive();
const plans = inputs.map(({contract, input}) => queryPlan(contract, input));
if (mode === '--plans') {
  send(plans);
} else {
  const sessions = new Map([0, 1].map(shard => [shard, Object.freeze({shard})]));
  let scenario, serial = 0;
  const pending = new Map();
  function request(handle, statement, signal) {
    const id = ++serial;
    ensure(sessions.get(handle.shard) === handle && !signal.aborted, 'Expired handle');
    const reply = new Promise((resolve, reject) => {
      pending.set(id, {resolve, reject});
      signal.addEventListener('abort', () => {
        pending.delete(id);
        reject(new Error('Bridge expired'));
      }, {once: true});
    });
    send({id, scenario, shard: handle.shard, statement});
    return reply;
  }
  const read = createReader({
    sessions,
    verify: (handle, signal) => request(handle, null, signal),
    execute: request,
  });
  // Serialize the pipe transport, including concurrent requests from a global read.
  // A persistent benchmark worker waits for one timed request at a time.
  let release;
  function gate() {
    return new Promise(resolve => { release = resolve; });
  }
  let next = gate();
  async function serve() {
    for (;;) {
      const message = await receive();
      if (mode === '--bench' && ('start' in message || message.done)) {
        ensure(!pending.size, 'Outstanding benchmark request');
        release(message.done ? null : message.start);
        if (message.done) return;
        continue;
      }
      if (message.done) {
        ensure(!pending.size, 'Outstanding SQL requests');
        return;
      }
      const waiting = pending.get(message.id);
      ensure(waiting, 'Unexpected bridge response');
      pending.delete(message.id);
      if (mode === '--outage' && message.unavailable) {
        waiting.reject(new Error(UNAVAILABLE));
      } else {
        waiting.resolve(message.value);
      }
    }
  }
  const serving = serve();
  async function* requests() {
    if (mode !== '--bench') {
      yield* inputs;
      return;
    }
    send({ready: true});
    for (;;) {
      const index = await next;
      if (index === null) return;
      next = gate();
      ensure(Number.isInteger(index) && inputs[index], 'Unknown benchmark case');
      yield inputs[index];
    }
  }
  for await (const entry of requests()) {
    scenario = entry.scenario;
    const {contract, input} = entry;
    const destinations = input.tenantId ? [shardForTenant(input.tenantId)] : [0, 1];
    try {
      const {result, trace} = await read(contract, input);
      send({scenario, destinations, result, trace});
    } catch (error) {
      if (mode === '--outage' && error.message === UNAVAILABLE) {
        // Explicit failure without a result member. Rows already read are discarded.
        send({scenario, destinations, unavailable: true, error: error.message});
        continue;
      }
      if (error.message !== 'Missing or foreign resource') throw error;
      send({scenario, destinations, denied: true, result: {error: 'missing-or-foreign-resource'}});
    }
  }
  await serving;
}
