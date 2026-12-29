// The trusted lab bridge owns the handles. This module cannot open connections.
import { shardForTenant } from './router.mjs';
import { queryPlan, statuses, ensure } from './queries.mjs';
import { merge, page } from './analytics.mjs';

const databases = ['t06_lab_even', 't06_lab_odd'];
const nonnegative = /^(0|[1-9]\d*)$/;
const validMoney = /^(0|[1-9]\d*)\.\d{2}$/;

export function validateRow(row, statement, plan, shard) {
  const {args, name} = plan;
  ensure(row && typeof row === 'object' && Object.keys(row).length === statement.columns.length,
    'Incomplete row');
  for (const field of statement.columns) {
    ensure(Object.hasOwn(row, field), 'Missing ' + field);
    const value = row[field];
    if (['reserved', 'onHand', 'available'].includes(field) && value === null) continue;
    ensure(typeof value === 'string', 'Expected text field ' + field);
    if (field.endsWith('Id')) {
      shardForTenant(value);
      if (Object.hasOwn(args, field)) ensure(value === args[field], 'Foreign ' + field);
    }
    if (['gross','paid','total','amount','price'].includes(field)) ensure(validMoney.test(value), 'Bad decimal');
    if (['n','units','quantity'].includes(field)) ensure(/^[1-9]\d*$/.test(value), 'Bad count');
    if (['reserved','onHand','available','active'].includes(field)) ensure(nonnegative.test(value), 'Bad stock');
    if (field === 'currency') ensure(/^[A-Z]{3}$/.test(value), 'Bad currency');
    if (field === 'status') ensure(statuses.includes(value) && (!args.status || args.status === value), 'Bad status');
    if (field === 'ownership') ensure(value === 'tenant' || (value === 'global' && shard === 0), 'Bad event ownership');
    if (field === 'orderDay') ensure(/^\d{4}-\d\d-\d\d$/.test(value), 'Bad day');
  }
  if (row.tenantId) ensure(shardForTenant(row.tenantId) === shard, 'Wrong tenant placement');
  if (args.cursor && statement.key === name) {
    ensure(name === 'products' ? BigInt(row.productId) > BigInt(args.cursor)
      : BigInt(row.orderId) < BigInt(args.cursor), 'Cursor violation');
  }
  return Object.freeze({...row});
}

function verifyBinding(binding, shard) {
  ensure(binding && binding.shard === shard && binding.database === databases[shard] &&
    binding.transport === 'private-unix' && binding.verified === true &&
    typeof binding.identity === 'string' && binding.identity.length > 0, 'Unverified private session');
  return binding.identity;
}

// verify(handle) must independently attest a live lab-owned capability before every dispatch.
// execute receives only handles from the closed registry and immutable catalog statements.
export function createReader({sessions, verify, execute, timeoutMs = 10000}) {
  ensure(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 60000, 'Invalid deadline');
  ensure(sessions instanceof Map && [...sessions.keys()].every(k => k === 0 || k === 1)
    && typeof verify === 'function' && typeof execute === 'function', 'Invalid lab bridge');
  const handles = new Map(sessions);
  const pinned = new Map();
  const expired = new Set();
  async function invoke(shard, operation) {
    ensure(!expired.has(shard), 'Expired shard session ' + shard);
    const controller = new AbortController();
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired.add(shard);
          reject(new Error('Timeout on shard ' + shard));
          controller.abort();
        }, timeoutMs);
      });
      return await Promise.race([deadline, operation(controller.signal)]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function attest(shard) {
    const handle = handles.get(shard);
    ensure(handle, 'Missing shard ' + shard);
    const identity = verifyBinding(await invoke(shard, signal => verify(handle, signal)), shard);
    ensure(!pinned.has(shard) || pinned.get(shard) === identity, 'Session changed');
    ensure(pinned.get(1 - shard) !== identity, 'Shared server identity');
    pinned.set(shard, identity);
    return {handle, identity};
  }

  return async function read(name, args) {
    const plan = queryPlan(name, args);
    const trace = [];
    for (const shard of plan.shards) await attest(shard);
    async function run(shard) {
      const data = {};
      for (const statement of plan.statements) {
        const {handle, identity} = await attest(shard);
        const reply = await invoke(shard, signal => execute(handle, statement, signal));
        ensure(reply?.complete === true && reply.identity === identity && reply.shard === shard &&
          reply.key === statement.key && Array.isArray(reply.rows) && reply.rowCount === reply.rows.length,
          'Incomplete or mismatched response from shard ' + shard);
        await attest(shard);
        const rows = Array.from(reply.rows, row => validateRow(row, statement, plan, shard));
        if (['customerHistory', 'merchantHistory', 'products', 'topProducts'].includes(statement.key)) {
          ensure(rows.length <= statement.params.at(-1), 'Oversized reply');
        }
        trace.push({shard, key: statement.key, rows: rows.length});
        if (['scope','orderDetail'].includes(statement.key) ||
            (statement.key === 'products' && plan.args.productId)) {
          ensure(rows.length === 1, 'Missing or foreign resource');
        }
        data[statement.key] = rows;
      }
      return data;
    }
    let result;
    if (plan.shards.length === 1) {
      const data = await run(plan.shards[0]);
      if (name === 'orderDetail') result = {order: data.orderDetail[0], items: data.items, payments: data.payments};
      else if (name === 'merchantHistory') result = page(data[name], 'orderId', plan.limit, true);
      else if (name === 'products') result = page(data[name], 'productId', plan.limit, false);
      else result = data[name];
    } else {
      const replies = await Promise.allSettled(plan.shards.map(run));
      for (const reply of replies) if (reply.status === 'rejected') throw reply.reason;
      result = merge(plan, replies.flatMap(reply => reply.value[name]));
    }
    return {result, trace: trace.sort((a, b) => a.shard - b.shard)};
  };
}
