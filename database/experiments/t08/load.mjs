import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {query,scalar,gtid,status,sync,healthy} from './lab.mjs';

const now=()=>performance.now();
const order=`INSERT INTO orders(checkout_reference,tenant_id,store_id,customer_id,currency,subtotal,total_amount)
 VALUES(?,1,1,1,'USD',10,10)`;
export async function stale(p,r){
  const trials=[];
  for(const [policy,target] of [['immediateReplica',r],['primaryAfterWrite',p]]){
    const misses=[];
    const start=now();
    for(let i=0;i<1000;i++){
      const {insertId}=await query(p.db,order,[randomUUID()]);
      if(!await scalar(target.db,'SELECT EXISTS(SELECT 1 FROM orders WHERE id=? AND customer_id=1)',[insertId]))misses.push(insertId);
    }
    trials.push({policy,attempts:1000,missing:misses.length,misses,ms:now()-start});
    await sync(p,r);
  }
  assert.equal(trials[1].missing,0);
  return {trials};
}
export async function lag(p,r){
  const samples=[];
  let writes=0;
  const start=now();
  const writer=(async()=>{
    while(now()-start<60000){
      await query(p.db,order,[randomUUID()]);
      writes++;
      await sleep(20);
    }
  })();
  for(let i=0;i<60;i++){
    await sleep(Math.max(0,start+i*1000-now()));
    const elapsedMs=now()-start;
    const s=await status(r);
    assert.equal(s.Replica_IO_Running,'Yes');
    assert.equal(s.Replica_SQL_Running,'Yes');
    const {insertId}=await query(p.db,order,[randomUUID()]);
    const ack=now();
    let polls=0;
    while(!await scalar(r.db,'SELECT EXISTS(SELECT 1 FROM orders WHERE id=?)',[insertId])){
      assert(now()-ack<10000);
      polls++;
      await sleep(1);
    }
    samples.push({elapsedMs,insertId,secondsBehind:s.Seconds_Behind_Source,visibleMs:now()-ack,polls});
  }
  await writer;
  const elapsedMs=now()-start;
  await sync(p,r);
  const updates=[];
  for(const size of [10000,500]){
    const begin=now(),sets=[];
    for(let first=1;first<=10000;first+=size){
      const {affectedRows}=await query(p.db,'UPDATE products SET price=price+1 WHERE id BETWEEN ? AND ?',[first,first+size-1]);
      assert.equal(affectedRows,size);
      sets.push({ack:now(),set:await gtid(p)});
    }
    const last=sets.at(-1).ack;
    await sync(p,r);
    const end=now();
    updates.push({rows:10000,batchSize:size,commits:sets.length,commitMs:last-begin,catchUpMs:end-last,totalMs:end-begin});
  }
  return {samples,writes,elapsedMs,updates,health:await healthy(r)};
}
