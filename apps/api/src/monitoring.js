import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';

const intervalSeconds = 5;
const maxHistory = 180;
const bounded = (array, value, max) => { array.push(value); if (array.length > max) array.shift(); };
const numeric = value => value == null || !Number.isFinite(Number(value)) ? null : Number(value);
const round = value => Math.round(value * 1000) / 1000;
const percentile = values => values.length ? round([...values].sort((a,b) => a-b)[Math.ceil(values.length * .95)-1]) : null;
const fresh = () => ({ count:0, errors:0, durations:[] });
const observation = (bucket, duration, error) => {
  bucket.count++; if (error) bucket.errors++;
  // Keep at most the last 10k observations per interval; never retain SQL or request data.
  if (bucket.durations.length < 10000) bucket.durations.push(duration);
  else bucket.durations[(bucket.count-1) % 10000] = duration;
};
const failure = (res,status,error) => res.status(status).json({ error });
const timeout = async (operation, ms = 1800) => {
  let timer;
  try { return await Promise.race([Promise.resolve().then(operation), new Promise((_,reject) => { timer=setTimeout(() => reject(new Error('Probe timed out')),ms); })]); }
  finally { clearTimeout(timer); }
};
const probe = async (operation) => {
  try { return await timeout(operation) ? 'up' : 'down'; }
  catch { return 'down'; }
};

export async function healthChecks(db, redis, search) {
  const [mysql, redisState, searchState] = await Promise.all([
    probe(async () => { await db.query({ sql:'SELECT 1', timeout:1500 }); return true; }),
    redis ? probe(() => redis.ping()) : 'disabled',
    search ? (typeof search.ping === 'function' ? probe(() => search.ping()) : 'unknown') : 'disabled'
  ]);
  const ok = mysql === 'up' && redisState !== 'down';
  return { success:ok, message:ok ? 'Matjari API is running!' : 'Matjari dependencies unavailable',
    status:ok ? 'ok' : 'degraded', ...(!ok && {error:'Matjari dependencies unavailable'}), checks:{mysql,redis:redisState,search:searchState}, time:new Date().toISOString() };
}

// Only server-internal operations are wrapped; no SQL, params, credentials, or exception
// text are stored. Direct pool calls include pool wait; connection calls do not.
export function instrumentDatabase(db, monitor) {
  function wrap(target) {
    return new Proxy(target, { get(obj, key) {
      const original = Reflect.get(obj,key,obj);
      if (typeof original !== 'function') return original;
      if (key === 'getConnection') return async (...args) => wrap(await original.apply(obj,args));
      if (!['query','execute','beginTransaction','commit','rollback'].includes(key)) return original.bind(obj);
      return async (...args) => {
        const start=performance.now();
        try {
          const result=await original.apply(obj,args);
          monitor.recordQuery(performance.now()-start,false); return result;
        } catch (error) { monitor.recordQuery(performance.now()-start,true); throw error; }
      };
    } });
  }
  return wrap(db);
}

const statusNames = ['Questions','Com_commit','Com_rollback','Threads_connected','Innodb_deadlocks','Innodb_row_lock_current_waits',
  'Innodb_buffer_pool_read_requests','Innodb_buffer_pool_reads'];
async function readStatus(db) {
  const [rows] = await db.query({sql:`SHOW GLOBAL STATUS WHERE Variable_name IN (${statusNames.map(name => "'" + name + "'").join(',')})`,timeout:1500});
  const result = Object.fromEntries(rows.map(row => [row.Variable_name.toLowerCase(),numeric(row.Value)]));
  const optional = async sql => {
    try { const [[row]] = await timeout(() => db.query({sql,timeout:1500})); return numeric(row?.value); }
    catch { return null; }
  };
  // MySQL Community has no Innodb_deadlocks status variable; the same counter is an InnoDB metric there.
  const [maxConnections,lockWaits,longestTransactionSeconds,innodb_deadlocks] = await Promise.all([
    optional('SELECT @@GLOBAL.max_connections AS value'),
    optional('SELECT COUNT(*) AS value FROM performance_schema.data_lock_waits'),
    optional('SELECT COALESCE(MAX(TIMESTAMPDIFF(SECOND,trx_started,NOW())),0) AS value FROM information_schema.innodb_trx'),
    result.innodb_deadlocks ?? optional("SELECT `COUNT` AS value FROM information_schema.INNODB_METRICS WHERE NAME='lock_deadlocks' AND STATUS='enabled'")
  ]);
  // Any account may read the row-lock counter; data_lock_waits needs its own grant.
  return { ...result,maxConnections,lockWaits:lockWaits ?? result.innodb_row_lock_current_waits ?? null,longestTransactionSeconds,innodb_deadlocks };
}
const delta = (current, previous, key) => {
  const a=current?.[key], b=previous?.[key];
  return a == null || b == null || a < b ? null : a-b;
};
const ratio = (a,b) => a == null || b == null || b <= 0 ? null : round(a/b);
const rate = (n,seconds) => n == null || !(seconds > 0) ? null : round(n/seconds);
const sum = (a,b) => a == null || b == null ? null : a+b;

export function createMonitoring({ monitoringDb = null, redis = null, clock = Date.now } = {}) {
  let apiBucket=fresh(), dbBucket=fresh(), previous=null, lastTime=clock(), running=null, timer;
  let current={ sampledAt:new Date(lastTime).toISOString(), intervalSeconds, database:{available:false},
    api:{requestsPerSecond:null,errorRate:null,latencyP95Ms:null,checkoutsPerMinute:null}, history:[] };
  const history=[], checkoutTimes=[], alerts=[], active=new Map(), pending=new Map();
  function rule(ruleName, value, threshold, condition, severity, runbook, duration, now) {
    if (value === null || !Number.isFinite(value)) { pending.delete(ruleName); return; } // Unknown is not recovery.
    if (value < threshold) {
      pending.delete(ruleName);
      const item=active.get(ruleName);
      if (item) { item.state='resolved'; item.resolvedAt=new Date(now).toISOString(); active.delete(ruleName); }
      return;
    }
    if (active.has(ruleName)) { active.get(ruleName).value=value; return; }
    const since=pending.get(ruleName) ?? now;
    pending.set(ruleName,since);
    if (now-since < duration) return;
    const item={id:randomUUID(),rule:ruleName,severity,state:'firing',value,threshold,condition,
      openedAt:new Date(now).toISOString(),resolvedAt:null,runbook};
    alerts.push(item); active.set(ruleName,item);
    // Bound resolved history only; never silently remove firing alerts.
    while (alerts.length > 500) { const index=alerts.findIndex(a=>a.state==='resolved'); if (index<0) break; alerts.splice(index,1); }
  }
  async function sample() {
    const now=clock();
    if (now < lastTime) {
      // The wall clock was set back. Assume that one normal interval passed, and move the remembered times
      // with the clock; otherwise sampling would stand still until the old time is reached again.
      const shift=now-lastTime-intervalSeconds*1000;
      for (const [name,since] of pending) pending.set(name,since+shift);
      checkoutTimes.forEach((time,i) => { if (time > now) checkoutTimes[i]=time+shift; });
      lastTime+=shift;
    }
    const seconds=(now-lastTime)/1000;
    if (!(seconds > 0)) return current;
    const a=apiBucket, d=dbBucket; apiBucket=fresh(); dbBucket=fresh(); lastTime=now;
    while (checkoutTimes.length && checkoutTimes[0] <= now-60000) checkoutTimes.shift();
    let status=null;
    if (monitoringDb) {
      try { status=await timeout(() => readStatus(monitoringDb),6500); } catch { /* observable unavailability */ }
    }
    const api={requestsPerSecond:rate(a.count,seconds),errorRate:a.count ? round(a.errors/a.count) : null,
      latencyP95Ms:percentile(a.durations),checkoutsPerMinute:checkoutTimes.length};
    let database={available:false};
    if (status) {
      const commits=delta(status,previous,'com_commit'), rollbacks=delta(status,previous,'com_rollback');
      const reads=delta(status,previous,'innodb_buffer_pool_read_requests'), misses=delta(status,previous,'innodb_buffer_pool_reads');
      const hit=ratio(misses,reads);
      database={available:true, queriesPerSecond:rate(delta(status,previous,'questions'),seconds),
        transactionsPerSecond:rate(sum(commits,rollbacks),seconds),latencyP95Ms:percentile(d.durations),errorsPerSecond:rate(d.errors,seconds),
        threadsConnected:status.threads_connected ?? null,maxConnections:status.maxConnections,lockWaits:status.lockWaits,
        longestTransactionSeconds:status.longestTransactionSeconds,bufferPoolHitRate:hit===null ? null : Math.max(0,1-hit),
        deadlocks:status.innodb_deadlocks ?? null, deadlocksPerSecond:rate(delta(status,previous,'innodb_deadlocks'),seconds)};
    }
    const sampledAt=new Date(now).toISOString();
    bounded(history,{t:sampledAt,...Object.fromEntries(['queriesPerSecond','latencyP95Ms','errorsPerSecond','threadsConnected','lockWaits'].map(key=>[key,database[key] ?? null]))},maxHistory);
    rule('lock_waits',database.lockWaits ?? null,1,'At least 1 lock wait for 10 s','warning','Check active InnoDB transactions; inspect data_lock_waits; review transaction duration and lock ordering.',10000,now);
    rule('deadlocks',database.deadlocksPerSecond ?? null,0.000001,'New InnoDB deadlock in the sample','warning','Inspect SHOW ENGINE INNODB STATUS; check conflicting lock order; review bounded retry metrics.',0,now);
    rule('connections',ratio(database.threadsConnected,database.maxConnections),.85,'Connection utilization at least 85% for 10 s','warning','Check connection pool limits; inspect long-running sessions; review connection leaks.',10000,now);
    rule('database_monitoring',monitoringDb ? (status ? 0 : 1) : null,1,'Configured database monitoring probe failed','critical','Check MySQL availability; verify monitoring account grants; check connection settings.',0,now);
    if (redis) {
      const state=await probe(()=>redis.ping());
      rule('redis_unavailable',state==='up' ? 0 : 1,1,'Configured Redis probe failed','critical','Check Redis service; verify network and URL; check Redis memory and connection health.',0,now);
    }
    rule('api_errors',a.count>=10 ? api.errorRate : null,.05,'At least 5% HTTP 5xx in a sample of 10 or more requests','warning','Review server error logs; check dependency status; identify failing endpoints.',0,now);
    previous=status;
    current={sampledAt,intervalSeconds,database,api,history:[...history]};
    return current;
  }
  function sampleOnce() {
    if (!running) running=sample().finally(()=>{running=null;});
    return running;
  }
  return {
    middleware(req,res,next) {
      const start=performance.now();
      res.once('finish',()=>{
        observation(apiBucket,performance.now()-start,res.statusCode>=500);
        if (req.method==='POST' && req.path==='/api/checkout' && res.statusCode===201) bounded(checkoutTimes,clock(),60000);
      });
      next();
    },
    recordQuery(duration,error) { observation(dbBucket,duration,error); },
    sample:sampleOnce,
    start() { if (!timer) { void sampleOnce().catch(()=>{}); timer=setInterval(()=>void sampleOnce().catch(()=>{}),intervalSeconds*1000); timer.unref(); } },
    stop() { clearInterval(timer); timer=null; },
    summary:()=>current,
    alerts({state,page,pageSize}) {
      const filtered=alerts.filter(a=>!state || a.state===state).slice().reverse();
      return {alerts:filtered.slice((page-1)*pageSize,page*pageSize),firing:active.size,total:filtered.length,page,pageSize};
    }
  };
}

export function registerMonitoring(app, db, redis, search, auth, admin, monitoring) {
  app.get('/api/health', async (_req,res) => {
    const health=await healthChecks(db,redis,search);
    res.status(health.success ? 200 : 503).json(health);
  });
  app.get('/api/admin/monitoring/summary',auth,admin,(_req,res)=>res.json(monitoring.summary()));
  // Which engine answers searches and why. Administrators only: shoppers just learn how their text was compared.
  app.get('/api/admin/monitoring/search',auth,admin,(_req,res)=>res.json(search?.status?.() ?? {active:'mysql',reason:'disabled',reachable:false,sync:null,counts:null,recent:[]}));
  app.get('/api/admin/monitoring/alerts',auth,admin,(req,res)=>{
    const {state,page='1',pageSize='20'}=req.query;
    if (Object.keys(req.query).some(k=>!['state','page','pageSize'].includes(k)) ||
      (state!==undefined && !['firing','resolved'].includes(state)) ||
      typeof page!=='string' || !/^[1-9]\d{0,5}$/.test(page) ||
      typeof pageSize!=='string' || !/^[1-9]\d?$/.test(pageSize) || Number(pageSize)>50) return failure(res,400,'Invalid filters or pagination');
    res.json(monitoring.alerts({state,page:Number(page),pageSize:Number(pageSize)}));
  });
}
