// Decides for each search whether Elasticsearch may answer. MySQL answers when it is unreachable, when it is not the
// expected cluster, or when the index has not been compared with MySQL recently.
import { candidateSearch, within } from './index.js';

export function createProductSearch({ client, secret, names, sync = null, clusterName = null, probeMs = 5000, clock = Date.now }) {
  const engine = candidateSearch(client, secret, names);
  const counts = { elasticsearch: 0, mysql: 0, error: 0 }, recent = [];
  let reachable = null, since = clock(), timer, stopped = false;
  const set = value => { if (reachable !== value) { if (!value) sync?.recheck?.(); reachable = value; since = clock(); } };

  // A search never waits for a server that is known to be down: only this check can bring it back.
  async function probe() {
    try {
      const info = await within(limit => client.info({}, limit));
      set(clusterName === null || info.cluster_name === clusterName);
    } catch { set(false); }
  }
  return { ...engine,
    probe,
    start() {
      const loop = async () => { await probe(); if (!stopped) { timer = setTimeout(loop, probeMs); timer.unref(); } };
      void loop(); sync?.start();
    },
    async stop() { stopped = true; clearTimeout(timer); await sync?.stop(); },
    // null means ready. Before the first check the answer is unknown, so MySQL is used.
    blocked() { return reachable !== true ? 'unavailable' : sync && !sync.status().synchronized ? 'not_synchronized' : null; },
    failed() { set(false); },
    record({ engine: used, reason, outcome, durationMs }) {
      if (outcome === 'error') counts.error++; else counts[used]++;
      recent.push({ at: new Date(clock()).toISOString(), engine: used, reason, outcome, durationMs });
      if (recent.length > 20) recent.shift();
    },
    status() {
      return { active: this.blocked() === null ? 'elasticsearch' : 'mysql', reason: this.blocked(), reachable: reachable === true,
        since: new Date(since).toISOString(), sync: sync?.status() ?? null, counts: { ...counts }, recent: [...recent].reverse() };
    },
  };
}
