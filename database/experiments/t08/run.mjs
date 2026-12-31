import {build,cleanup,nodes,query,scalar,healthy,sync} from './lab.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';


import {stale,lag} from "./load.mjs";
import {routing,benchmark} from "./application.mjs";
import {drill} from "./failover.mjs";
const [p,r]=nodes;
const mode=process.argv[2]??'all';
// Keep the submitted measurements immutable across live demonstrations.
const parent=new URL('../../../docs/db102/t08/evidence/runs/',import.meta.url);
let directory;
function save(name,results){
  const record={localOnly:true,recorded:new Date().toISOString(),...results};
  fs.writeFileSync(new URL(name+'.json',directory),JSON.stringify(record,null,2)+'\n');
  console.log(name,'passed',results.health??results.routes??'');
}
async function proof(){
  const q=s=>query(p.db,s);
  const probe=()=>scalar(r.db,"SELECT MAX(name) FROM tenants WHERE slug='probe'");
  const changes=[];
  for(const [sql,value] of [
    ["INSERT INTO tenants(name,slug) VALUES('one','probe')",'one'],
    ["UPDATE tenants SET name='two' WHERE slug='probe'",'two'],
    ["DELETE FROM tenants WHERE slug='probe'",null]
  ]){
    await q(sql);await sync(p,r);
    const actual=(await probe())??null;
    assert.equal(actual,value);
    changes.push({operation:sql.split(' ')[0],actual});
  }
  await assert.rejects(query(r.db,"UPDATE tenants SET name='blocked' WHERE id=1"),{code:'ER_OPTION_PREVENTS_STATEMENT'});
  await query(r.db,'STOP REPLICA');
  await q("UPDATE tenants SET name='resumed' WHERE id=1");
  assert.equal(await scalar(r.db,'SELECT name FROM tenants WHERE id=1'),'Lab');
  await query(r.db,'START REPLICA');
  await sync(p,r);
  assert.equal(await scalar(r.db,'SELECT name FROM tenants WHERE id=1'),'resumed');
  const checks=await Promise.all(nodes.map(n=>query(n.db,'CHECKSUM TABLE orders,products')));
  assert.deepEqual(checks[0],checks[1]);
  assert(checks[0].every(x=>x.Checksum!=null));
  return {changes,checks,writeRejected:true,interruptionRecovered:true,health:await healthy(r)};
}
try{
  assert(['all','proof','load','stale','lag','app','remaining','routing','pool','drills','async','semi'].includes(mode),'Unknown experiment');
  fs.mkdirSync(parent,{recursive:true});
  directory=new URL(fs.mkdtempSync(new URL('run-',parent))+'/',parent);
  console.log('New local evidence',directory.pathname);
  const setup=await build();
  console.log('initialized',setup.versions);
  if(['all','proof','load'].includes(mode)) save('proof',{setup,...await proof()});
  if(['all','load','stale'].includes(mode)) save('stale',await stale(p,r));
  if(['all','load','lag'].includes(mode)) save('lag',await lag(p,r));
  if(['all','app','remaining','routing'].includes(mode))save('routing',await routing(p,r));
  if(['all','app','remaining','pool'].includes(mode))save('pool',await benchmark(p));
  if(['all','remaining','drills','async'].includes(mode)){
    const result=await drill(p,r,false);save('async',result);assert(result.rejoined);
    if(mode!=='async')save('semi',await drill(r,p,true));
  }else if(mode==='semi')save('semi',await drill(p,r,true));
} catch(e){
  console.error(e.code??e.name,e.stack?.split('\n').filter(x=>x.includes('t08/')).slice(0,4));
  process.exitCode=1;
} finally {await cleanup();}
