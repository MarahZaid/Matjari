import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import mysql from '../../../apps/api/node_modules/mysql2/promise.js';

process.umask(0o077);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const config = root + 'infrastructure/replication/lab.cnf';
const env = { PATH: '/usr/sbin:/usr/bin:/bin', MYSQL_TEST_LOGIN_FILE: '/dev/null' };
const binary = '/usr/sbin/mysqld';
assert.match(execFileSync(binary, ['--no-defaults','--version'], {env}).toString(), /Ver 8\.0\.46[- ]/);
const space = fs.statfsSync('/dev/shm');
assert(space.bavail*space.bsize>1.5*1024**3,'Need 1.5 GiB free tmpfs');
const base = fs.mkdtempSync('/dev/shm/matjari-t08-');
const secret = () => randomBytes(24).toString('hex');
const keys = { root:secret(), writer:secret(), reader:secret(), stream:secret().slice(0,32) };
const schema = 'matjari_shared';
export const query = async (db, sql, args=[]) => (await db.query(sql,args))[0];
export const scalar = async (...args) => Object.values((await query(...args))[0])[0];
export const gtid = n => scalar(n.db,'SELECT @@GLOBAL.gtid_executed');
export const status = async n => (await query(n.db,'SHOW REPLICA STATUS'))[0];
export async function wait(n, set) {
  assert.equal(await scalar(n.db,'SELECT WAIT_FOR_EXECUTED_GTID_SET(?,15)',[set]),0);
}
export async function sync(p,r) { await wait(r,await gtid(p)); }
export async function healthy(r) {
  for(let i=0;i<100;i++){
    const s=await status(r);
    if(s?.Replica_IO_Running==='Yes' && s.Replica_SQL_Running==='Yes'){
      const {Replica_IO_Running,Replica_SQL_Running,Source_Server_Id,Seconds_Behind_Source,
        Auto_Position,Retrieved_Gtid_Set,Executed_Gtid_Set,Last_IO_Errno,Last_SQL_Errno,Source_SSL_Allowed}=s;
      return {Replica_IO_Running,Replica_SQL_Running,Source_Server_Id,Seconds_Behind_Source,
        Auto_Position,Retrieved_Gtid_Set,Executed_Gtid_Set,Last_IO_Errno,Last_SQL_Errno,Source_SSL_Allowed};
    }
    if(i===99) throw Error('receiver/applier errno '+s?.Last_IO_Errno+'/'+s?.Last_SQL_Errno);
    await sleep(100);
  }
}
export async function follow(p,r) {
  assert.equal(await scalar(r.db,'SELECT @@super_read_only'),1);
  await query(r.db,`CHANGE REPLICATION SOURCE TO SOURCE_HOST='127.0.0.1', SOURCE_PORT=?,
    SOURCE_USER='stream', SOURCE_PASSWORD=?, SOURCE_AUTO_POSITION=1, SOURCE_SSL=1,
    SOURCE_CONNECT_RETRY=1`,[p.port,keys.stream]);
  await query(r.db,'START REPLICA');
  await healthy(r);
  await sync(p,r);
}
class Server {
  constructor(i){
    this.dir=base+'/'+i;
    this.port=13380+i;
    this.id=8100+i;
    this.socket=this.dir+'/mysql.sock';
    fs.mkdirSync(this.dir);
    fs.mkdirSync(this.dir+'/tmp');
    this.args=['--defaults-file='+config,'--basedir=/usr','--datadir='+this.dir+'/data',
      '--tmpdir='+this.dir+'/tmp','--secure-file-priv=NULL','--socket='+this.socket,
      '--pid-file='+this.dir+'/pid','--log-error='+this.dir+'/error.log','--log-bin='+this.dir+'/bin',
      '--relay-log='+this.dir+'/relay','--server-id='+this.id,'--port='+this.port];
  }
  options(user='writer'){
    return {socketPath:this.socket,user,password:keys[user],supportBigNumbers:true,bigNumberStrings:user!=='root',
      ...(user==='root'?{}:{database:schema}),connectTimeout:2000};
  }
  async start(bootstrap=false){
    const args=[...this.args, ...(bootstrap?['--skip-networking']:['--super-read-only'])];
    this.child=spawn(binary,args,{cwd:this.dir,env,stdio:'ignore'});
    this.exited=once(this.child,'exit');
    for(let i=0;i<300;i++){
      if(this.child.exitCode!==null || this.child.signalCode) {
        const errors=fs.readFileSync(this.dir+'/error.log','utf8').split('\n').filter(x=>x.includes('[ERROR]'));
        throw Error(errors.slice(-4).join('\n').replace(/[a-f0-9]{40,}/gi,'[redacted]'));
      }
      if(fs.existsSync(this.socket)){
        try{
          this.db=await mysql.createConnection({...this.options('root'),...(bootstrap?{password:''}:{})});
          this.db.on('error',()=>{});
          break;
        }catch(e){ if(!['ENOENT','ECONNREFUSED'].includes(e.code))throw e; }
      }
      await sleep(50);
    }
    assert(this.db);
    const [row]=await query(this.db,'SELECT @@datadir d,@@server_id id,@@port port,version() v,@@gtid_mode mode,@@super_read_only ro');
    assert.equal(row.d,this.dir+'/data/');
    assert.equal(row.id,this.id);
    assert.match(row.v,/^8\.0\.46/);
    assert.equal(row.mode,'ON');
    if(!bootstrap){assert.equal(row.port,this.port);assert.equal(row.ro,1);await query(this.db,'USE '+schema);}
    return row.v;
  }
  async stop(signal='SIGTERM'){
    if(!this.child)return;
    this.db?.destroy();
    this.db=null;
    if(this.child.exitCode===null && !this.child.signalCode)this.child.kill(signal);
    const result=await this.exited;
    this.child=null;
    return result;
  }
  async init(){
    execFileSync(binary,[...this.args,'--initialize-insecure'],{env,cwd:this.dir,timeout:120000});
    await this.start(true);
    const q=s=>query(this.db,s);
    await q('SET SESSION sql_log_bin=0');
    await q("ALTER USER 'root'@'localhost' IDENTIFIED BY '"+keys.root+"'");
    for(const role of ['writer','reader','stream']){
      const account="'"+role+"'@'"+(role==='stream'?'127.0.0.1':'localhost')+"'";
      await q('CREATE USER '+account+" IDENTIFIED BY '"+keys[role]+"'"+(role==='stream'?' REQUIRE SSL':''));
      const grant={writer:'SELECT,INSERT,UPDATE,DELETE ON matjari_shared.*',reader:'SELECT ON matjari_shared.*',stream:'REPLICATION SLAVE ON *.*'}[role];
      await q('GRANT '+grant+' TO '+account);
    }
    await q('SET SESSION sql_log_bin=1');
    fs.writeFileSync(this.dir+'/client.cnf','[client]\nuser=root\npassword='+keys.root+'\n');
  }
  cli(tool,args,input){
    return execFileSync('/usr/bin/'+tool,['--defaults-file='+this.dir+'/client.cnf','--protocol=socket','--socket='+this.socket,...args],
      {env,cwd:this.dir,input,maxBuffer:64*1024*1024,timeout:120000,stdio:['pipe','pipe','pipe']});
  }
}
export const nodes=[new Server(1),new Server(2)];
export async function build(){
  const [p,r]=nodes;
  await p.init();
  await r.init();
  const path=root+'database/migrations/';
  const files=fs.readdirSync(path).filter(f=>/^0(0[1-9]|1[01])_.*\.sql$/.test(f)).sort();
  assert.equal(files.length,11);
  for(const [i,file] of files.entries())p.cli('mysql',i?[schema]:[],fs.readFileSync(path+file));
  await query(p.db,'USE '+schema);
  for(let id=1;id<=2;id++){
    await query(p.db,"INSERT INTO tenants(name,slug) VALUES ('Lab',?)",['tenant'+id]);
    await query(p.db,"INSERT INTO stores(tenant_id,name,slug) VALUES (?,'Lab',?)",[id,'shop'+id]);
    for(let j=0;j<5000;j+=500){
      const rows=Array.from({length:500},(_,i)=>[id,id,'SKU'+(j+i),'Item '+(j+i),10,'USD']);
      await query(p.db,'INSERT INTO products(tenant_id,store_id,sku,name,price,currency) VALUES ?',[rows]);
    }
  }
  await query(p.db,'INSERT INTO inventory(product_id,tenant_id,store_id,quantity_on_hand,reserved_quantity) SELECT id,tenant_id,store_id,50000,0 FROM products');
  await query(p.db,"INSERT INTO users(full_name,email,password_hash) VALUES ('Fixture','fixture@example.test','disabled')");
  await query(p.db,'INSERT INTO customers(user_id) VALUES(1)');
  await query(p.db,`INSERT INTO orders(checkout_reference,tenant_id,store_id,customer_id,currency,subtotal,total_amount)
    SELECT UUID(),tenant_id,store_id,1,'USD',10,10 FROM products WHERE id%10=0`);
  const dump=p.cli('mysqldump',['--single-transaction','--set-gtid-purged=ON','--no-tablespaces','--databases',schema]);
  r.cli('mysql',[],dump);
  const snapshot=await gtid(p); // mysqldump may log a flush before taking its snapshot.
  assert.equal(await gtid(r),snapshot);
  await Promise.all(nodes.map(n=>n.stop()));
  const versions=await Promise.all(nodes.map(n=>n.start()));
  await query(p.db,'SET GLOBAL super_read_only=OFF');
  await query(p.db,'SET GLOBAL read_only=OFF');
  await follow(p,r);
  return {files,versions,snapshot,dumpBytes:dump.length,health:await healthy(r)};
}
export async function cleanup(){
  await Promise.all(nodes.map(n=>n.stop()));
  assert.match(base,/^\/dev\/shm\/matjari-t08-[a-zA-Z0-9]{6}$/);
  fs.rmSync(base,{recursive:true});
}
