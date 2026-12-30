// One reader for both arms: same SQL, same checks, same merge code. Only the number of
// destinations differs. Phases never overlap, so the recorded spans add up to the call.
import {shardForTenant} from './router.mjs';
import {queryPlan, ensure} from './queries.mjs';
import {merge, page} from './analytics.mjs';
import {validateRow} from './routed.mjs';

export const SPANS = ['route', 'kernel', 'session', 'database', 'validate', 'merge'];

export function createFairReader({arm, destinations, clock = () => process.hrtime.bigint()}) {
  ensure((arm === 'baseline' && destinations.length === 1) || (arm === 'shards' && destinations.length === 2),
    'Invalid topology');
  const identities = destinations.map(() => null);
  return async function read(name, args) {
    const span = Object.fromEntries(SPANS.map(k => [k, 0])), trace = [];
    const began = clock();
    let mark = began, attestations = 0;
    const lap = key => {
      const now = clock();
      span[key] += Number(now - mark);
      mark = now;
    };
    const plan = queryPlan(name, args);
    const targets = arm === 'baseline' ? [0] : plan.shards;
    ensure(plan.shards.length === 1 || plan.statements.length === 1, 'Unexpected global plan');
    lap('route');

    // Every contacted server is fully verified immediately before and after every statement.
    async function attest() {
      for (const t of targets) destinations[t].kernel();
      lap('kernel');
      const replies = await Promise.all(targets.map(t => destinations[t].session()));
      replies.forEach(({identity}, i) => {
        const t = targets[i];
        ensure(typeof identity === 'string' && identity && (identities[t] ??= identity) === identity, 'Session changed');
        ensure(identities.filter(v => v === identity).length === 1, 'Shared server identity');
      });
      attestations += targets.length;
      lap('session');
      return replies;
    }

    const data = {}, server = targets.map(() => 0), examined = targets.map(() => 0);
    for (const statement of plan.statements) {
      await attest();
      // Wait for every destination, then fail if any failed. No partial answer survives.
      const settled = await Promise.allSettled(targets.map(t => destinations[t].execute(statement)));
      lap('database');
      for (const reply of settled) if (reply.status === 'rejected') throw reply.reason;
      const after = await attest();
      const rows = [];
      settled.forEach(({value}, i) => {
        const timing = after[i].timing(value.length);
        server[i] += timing.ns;
        examined[i] += timing.examined;
        const limited = ['customerHistory', 'merchantHistory', 'products', 'topProducts'].includes(statement.key);
        ensure(!limited || value.length <= statement.params.at(-1), 'Oversized reply');
        for (const cells of value) {
          ensure(cells.length === statement.columns.length, 'Incomplete row');
          const row = Object.fromEntries(statement.columns.map((k, j) => [k, cells[j]]));
          // The single server owns every tenant. All other row checks are identical.
          const owner = arm === 'shards' ? targets[i] : row.tenantId ? shardForTenant(row.tenantId) : 0;
          rows.push(validateRow(row, statement, plan, owner));
        }
        trace.push({destination: targets[i], key: statement.key, rows: value.length});
      });
      if (['scope', 'orderDetail'].includes(statement.key) || (statement.key === 'products' && plan.args.productId)) {
        ensure(rows.length === 1, 'Missing or foreign resource');
      }
      data[statement.key] = rows;
      lap('validate');
    }
    let result = data[name];
    if (name === 'orderDetail') result = {order: data.orderDetail[0], items: data.items, payments: data.payments};
    else if (name === 'merchantHistory') result = page(result, 'orderId', plan.limit, true);
    else if (name === 'products') result = page(result, 'productId', plan.limit, false);
    else if (plan.shards.length === 2) result = merge(plan, result);
    lap('merge');
    return {result, trace, span, server, examined, attestations, began, total: Number(mark - began)};
  };
}
