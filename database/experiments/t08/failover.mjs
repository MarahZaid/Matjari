import assert from 'node:assert/strict';
import {createInterface} from 'node:readline/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import mysql from '../../../apps/api/node_modules/mysql2/promise.js';
import {query,scalar,gtid,status,sync,healthy,follow,wait} from './lab.mjs';
import {application,identity} from './application.mjs';

async function counters(p){
  const rows=await query(p.db,"SHOW GLOBAL STATUS LIKE 'Rpl_semi_sync_source_%'");
  const values=Object.fromEntries(rows.map(x=>[x.Variable_name.slice(21),x.Value]));
  return Object.fromEntries(['status','clients','yes_tx','no_tx','no_times'].map(k=>[k,values[k]]));
}
async function confirm(id){
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{assert.equal(await rl.question('Fenced and drained. Type PROMOTE '+id+': '),'PROMOTE '+id);}
  finally{rl.close();}
}
export async function drill(p,r,semi){
  assert(process.stdin.isTTY,'Manual drill requires an interactive terminal');
  if(semi){
    await query(r.db,'STOP REPLICA IO_THREAD');
    await query(r.db,'SET GLOBAL rpl_semi_sync_replica_enabled=ON');
    await query(p.db,'SET GLOBAL rpl_semi_sync_source_timeout=3000');
    await query(p.db,'SET GLOBAL rpl_semi_sync_source_enabled=ON');
    await query(r.db,'START REPLICA IO_THREAD');
    await healthy(r);
  }
  const before=await counters(p);
  assert.equal(before.status,semi?'ON':'OFF');
  const account=identity();
  let api=await application(p,r);
  const refs=[];
  try{
    await api.login(account,true);
    await sync(p,r);
    // Single client, no outstanding request at the injected crash boundary.
    const times=[];
    let last,kill,detected,exited;
    for(let i=0;i<100;i++){
      const t=performance.now();
      refs.push(await api.checkout());
      times.push(performance.now()-t);
      if(i===18)last=await counters(p);
      if(i===19){
        kill=performance.now();
        exited=p.stop('SIGKILL');
        break;
      }
    }
    const since=()=>performance.now()-kill;
    assert.deepEqual(await exited,[null,'SIGKILL']);
    const fenced=since();
    for(let i=0;i<3;i++){
      if(i)await sleep(100);
      await assert.rejects(mysql.createConnection(p.options()),e=>['ECONNREFUSED','ENOENT'].includes(e.code));
    }
    detected=since();
    await api.close();
    api=null;
    await query(r.db,'STOP REPLICA IO_THREAD');
    const s=await status(r);
    assert.equal(s.Last_SQL_Errno,0);
    assert.equal(s.Replica_SQL_Running,'Yes');
    assert.equal(s.Replica_IO_Running,'No');
    await wait(r,s.Retrieved_Gtid_Set);
    await query(r.db,'STOP REPLICA SQL_THREAD');
    const executed=await gtid(r);
    const received=s.Retrieved_Gtid_Set;
    assert.equal(await scalar(r.db,'SELECT GTID_SUBSET(?,?)',[received,executed]),1);
    const survivors=await query(r.db,'SELECT checkout_reference ref FROM orders WHERE checkout_reference IN (?)',[refs]);
    const missing=refs.filter(x=>!survivors.some(row=>row.ref===x));
    if(semi){
      assert.equal(last.status,'ON');
      assert(Number(last.yes_tx)>Number(before.yes_tx));
      assert.equal(last.no_tx,before.no_tx);
    }
    const drained=since();
    console.log({semi,source:p.id,replica:r.id,received,executed,missing:missing.length,confirmed:refs.length,last});
    await confirm(r.id);
    const approved=since();
    assert(!p.child);
    await query(r.db,'RESET REPLICA ALL');
    if(semi)await query(r.db,'SET GLOBAL rpl_semi_sync_replica_enabled=OFF');
    await query(r.db,'SET GLOBAL super_read_only=OFF');
    await query(r.db,'SET GLOBAL read_only=OFF');
    const promoted=since();
    api=await application(r,null);
    await api.login(account);
    const newOrder=await api.checkout();
    const firstOrder=since();
    assert(JSON.stringify(await api.request('/customer/orders')).includes(newOrder));
    await api.close();api=null;
    // Restart fenced, without automatic replication. Never discard divergent data.
    await p.start();
    const oldSet=await gtid(p);
    const divergence=await scalar(r.db,'SELECT GTID_SUBTRACT(?,@@GLOBAL.gtid_executed)',[oldSet]);
    const result={semi,before,last,refs,checkoutMs:times,missing,newOrder,received,executed,oldSet,divergence,
      timelineMs:{kill:0,fenced,detected,drained,approved,promoted,firstOrder},manualMs:approved-drained};
    if(divergence)return {...result,rejoined:false};
    await follow(r,p);
    assert.equal(await scalar(p.db,'SELECT COUNT(*) FROM orders WHERE checkout_reference=?',[newOrder]),1);
    const checks=await Promise.all([p,r].map(n=>query(n.db,'CHECKSUM TABLE orders,products,inventory')));
    assert.deepEqual(checks[0],checks[1]);
    return {...result,checks,rejoined:true,health:await healthy(p)};
  }finally{await api?.close();}
}
