import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {selectStores,mappedOrder} from './shared-seed.mjs';
const python=fileURLToPath(new URL('../../../database/completion/shared_batches.py',import.meta.url));
test('actual IDs, one store per tenant before filling and actual currency',()=>{
  const rows=Array.from({length:846},(_,i)=>({id:String(3000+i),tenant_id:String(1000+i%181),currency:['EUR','ILS','USD'][i%3]}));
  const stores=selectStores(rows);
  assert.equal(stores.length,200);
  assert.equal(new Set(stores.map(s=>s.tenant)).size,181);
  assert.equal(new Set(stores.map(s=>s.id)).size,200);
  const sample=JSON.parse(execFileSync('python3',[python,'facts','--start','9','--stop','9'],{encoding:'utf8'})).rows.orders[0];
  const cust=Array.from({length:50000},(_,i)=>String(1000000+i));
  const x=mappedOrder(sample,'final2026',stores,cust);
  assert.equal(x[1],stores[sample[2]-1].tenant);
  assert.equal(x[2],stores[sample[2]-1].id);
  assert.equal(x[3],cust[sample[4]-1]);
  assert.equal(x[6],stores[sample[2]-1].currency);
  assert.deepEqual(x.slice(7),sample.slice(8));
  assert.notEqual(x[0],mappedOrder(sample,'other2026',stores,cust)[0]);
});
test('deterministic resume windows, target counts and valid fact relationships',()=>{
  const run=(a,b)=>execFileSync('python3',[python,'facts','--start',String(a),'--stop',String(b),'--batch','10'],{encoding:'utf8'}).trim().split('\n').map(JSON.parse);
  const all=run(1,20);assert.deepEqual(all,[...run(1,10),...run(11,20)]);
  for(const x of all){assert.equal(x.rows.events.length,x.rows.orders.length*4);assert.equal(x.rows.payments.length,x.rows.orders.length);}
});
