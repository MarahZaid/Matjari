import { execFileSync } from 'node:child_process';
import { constants, openSync, fstatSync, readFileSync, closeSync } from 'node:fs';
import { connect, isIP, isIPv4 } from 'node:net';
import { Client } from '@elastic/elasticsearch';
import mysql from 'mysql2/promise';
import { readAlias, versionedIndex, writeAlias } from './projection.js';

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

const roles = ['api', 'worker', 'rebuild', 'maintenance', 'monitor'];
const hostName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function sharedDbConfig(env, role) {
  requireValue(env.MATJARI_SHARED_APPROVED === '1' && roles.includes(role) &&
    env.SHARED_DB_NAME === 'matjari_shared' && env.SHARED_DB_ROUTE_VERIFIED === '1', 'Explicit shared approval, schema and role are required');
  const ip = env.SHARED_DB_IP;
  requireValue(isIPv4(ip) && ip.split('.')[0] === '100' &&
    Number(ip.split('.')[1]) >= 64 && Number(ip.split('.')[1]) <= 127,
  'Expected a pinned Tailscale IPv4 address');
  const port = Number(env.SHARED_DB_PORT ?? '3306');
  const account = env.SHARED_DB_ACCOUNT;
  const interim = env.SHARED_DB_INTERIM_HEBA_APPROVED === '1';
  // Marah's existing account may serve only the website and its read-only monitoring probe.
  const interimMarah = env.SHARED_DB_INTERIM_MARAH_APPROVED === '1';
  requireValue(!(interim && interimMarah), 'Approve one interim account at a time');
  requireValue(!interimMarah || ['api', 'monitor'].includes(role), 'Interim account is limited to the website');
  const user = interim ? 'heba' : interimMarah && env.SHARED_DB_ACCOUNT?.startsWith('marah@') ? 'marah' : 'matjari_' + role;
  requireValue(!interim || !['maintenance', 'monitor'].includes(role), 'Interim account cannot run outbox maintenance or monitoring');
  const hasPassword = Boolean(env.SHARED_DB_PASSWORD) !== Boolean(env.SHARED_DB_PASSWORD_FILE);
  requireValue(Number.isInteger(port) && port > 0 && port <= 65535 &&
    account?.startsWith(user + '@') && account.length > user.length + 1 &&
    hasPassword && /^(?:8\.0\.46|8\.4\.\d+)$/.test(env.SHARED_DB_VERSION ?? ''),
  'Expected the approved MySQL port, named service account, password and exact release');
  const transport = env.SHARED_DB_TRANSPORT;
  const tls = transport === 'tls';
  requireValue(tls ? !isIP(env.SHARED_DB_TLS_NAME ?? '') && hostName.test(env.SHARED_DB_TLS_NAME ?? '') && env.SHARED_DB_CA_FILE :
    transport === 'tailscale' && env.SHARED_DB_TAILSCALE_ONLY_APPROVED === '1' &&
    (env.SHARED_DB_RSA_FILE || (interim && env.SHARED_DB_ROUTE_MODE === 'wsl-nat')) &&
    hostName.test(env.SHARED_DB_PEER_DNS ?? '') && env.SHARED_DB_PEER_ID,
  'Expected verified MySQL TLS or a separately approved Tailscale-only route');
  requireValue(tls ? !env.SHARED_DB_RSA_FILE : !env.SHARED_DB_CA_FILE && !env.SHARED_DB_TLS_NAME,
    'Database trust settings must match the selected transport');
  const routeMode = env.SHARED_DB_ROUTE_MODE ?? 'native';
  requireValue(['native', 'wsl-nat'].includes(routeMode), 'Unexpected Tailscale runtime route mode');
  // DATETIME values follow the server's clock. Alaa's server is on EET, so the website sets +02:00 (+03:00 in summer).
  const timezone = env.SHARED_DB_TIMEZONE || 'Z';
  requireValue(/^(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(timezone), 'Expected a UTC offset such as +02:00');
  return { ip, port, user, account, version: env.SHARED_DB_VERSION, tls, routeMode, role, timezone };
}

function output(command, args, run) {
  return String(run(command, args, { encoding: 'utf8', timeout: 7000, stdio: ['ignore', 'pipe', 'ignore'] }));
}

function read(command, args, run) {
  return JSON.parse(output(command, args, run));
}

function assertPeer(status, ip, dns, peerId) {
  const peers = Object.values(status.Peer ?? {});
  const peer = peers.find(entry => entry.TailscaleIPs?.includes(ip));
  requireValue(status.BackendState === 'Running' && peer?.Online && peer.ID === peerId &&
    peer.DNSName?.replace(/\.$/, '').toLowerCase() === dns.toLowerCase(),
  'Approved Tailscale peer could not be verified');
}

export function assertNativeTailscaleRoute(ip, dns, peerId, run = execFileSync) {
  assertPeer(read('tailscale', ['status', '--json'], run), ip, dns, peerId);
  const routes = read('ip', ['-j', 'route', 'get', ip], run);
  requireValue(routes.length === 1 && routes[0].dev === 'tailscale0',
    'MySQL traffic must use the native Tailscale interface');
}

export function assertWslTailscaleRoute(ip, dns, peerId, run = execFileSync) {
  requireValue(isIPv4(ip) && output('wslinfo', ['--networking-mode'], run).trim() === 'nat',
    'Expected the WSL NAT runtime');
  const [route, extra] = read('ip', ['-j', 'route', 'get', ip], run);
  const [gateway, alternate] = read('ip', ['-j', 'route', 'show', 'default'], run);
  requireValue(!extra && !alternate && route?.dst === ip && route.dev === 'eth0' &&
    isIPv4(route.gateway) && route.gateway === gateway?.gateway && route.dev === gateway.dev,
  'WSL must route the pinned peer through its Windows NAT gateway');
  const tailscale = read('/mnt/c/Program Files/Tailscale/tailscale.exe', ['status', '--json'], run);
  assertPeer(tailscale, ip, dns, peerId);
  const windows = read('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference='Stop'; Find-NetRoute -RemoteIPAddress '${ip}' | Select-Object InterfaceAlias,InterfaceIndex,IPAddress,DestinationPrefix,NextHop | ConvertTo-Json -Compress`], run);
  const source = Array.isArray(windows) && windows.find(r => r.IPAddress && tailscale.TailscaleIPs?.includes(r.IPAddress));
  const target = source && windows.find(r => r.DestinationPrefix === ip + '/32');
  requireValue(source && target && source.InterfaceAlias === 'Tailscale' && target.InterfaceAlias === 'Tailscale' &&
    source.InterfaceIndex === target.InterfaceIndex && target.NextHop === '0.0.0.0',
  'Windows must select the Tailscale adapter and its own tailnet source address');
}

function passwordFromFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const file = fstatSync(fd);
    requireValue(file.isFile() && file.uid === process.getuid() && (file.mode & 0o077) === 0 &&
      file.size > 0 && file.size <= 4096, 'Expected a small, private MySQL password file owned by this user');
    return readFileSync(fd, 'utf8').replace(/\r?\n$/, '');
  } finally { closeSync(fd); }
}

export async function assertSharedDb(db, config) {
  const [[row]] = await db.execute(`SELECT DATABASE() AS db, @@hostname AS host, VERSION() AS version,
    CURRENT_USER() AS account, @@session.foreign_key_checks AS fk, @@port AS port`);
  // The monitoring account has no rights on the schema, so it connects without selecting one.
  const monitor = config.role === 'monitor';
  requireValue(row.db === (monitor ? null : 'matjari_shared') && row.host?.toLowerCase() === 'alaadere' &&
    row.version?.split(/[-+]/)[0] === config.version && row.account === config.account &&
    Number(row.fk) === 1 && Number(row.port) === config.port, 'Unexpected shared MySQL identity');
  const [[status]] = await db.execute("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
  requireValue(status && Boolean(status.Value) === config.tls, 'Unexpected shared MySQL transport');
  if (monitor) return;
  await db.execute('SELECT search_revision FROM products LIMIT 0');
  await db.execute('SELECT id, state, lease_token, revision, payload_version FROM product_search_outbox LIMIT 0');
}

export async function openSharedDb(env, role, { connectionLimit = 3 } = {}) {
  const config = sharedDbConfig(env, role);
  const { ip, port, user, tls } = config;
  const password = env.SHARED_DB_PASSWORD_FILE ? passwordFromFile(env.SHARED_DB_PASSWORD_FILE) : env.SHARED_DB_PASSWORD;
  requireValue(password, 'Expected a nonempty MySQL password');
  const pool = mysql.createPool({
    ...(role !== 'monitor' && { database: 'matjari_shared' }), host: tls ? env.SHARED_DB_TLS_NAME : ip,
    port, user, password, connectTimeout: 5000, connectionLimit,
    supportBigNumbers: true, bigNumberStrings: true, timezone: config.timezone, multipleStatements: false,
    stream: () => {
      if (!tls) {
        const verifyRoute = config.routeMode === 'wsl-nat' ? assertWslTailscaleRoute : assertNativeTailscaleRoute;
        verifyRoute(ip, env.SHARED_DB_PEER_DNS, env.SHARED_DB_PEER_ID);
      }
      return connect({ host: ip, port });
    },
    ...(tls && { ssl: { ca: readFileSync(env.SHARED_DB_CA_FILE), rejectUnauthorized: true, verifyIdentity: true } }),
    ...(!tls && { allowPublicKeyRetrieval: false,
      ...(env.SHARED_DB_RSA_FILE && { serverPublicKey: readFileSync(env.SHARED_DB_RSA_FILE, 'utf8') }) }),
  });
  async function getConnection() {
    const connection = await pool.getConnection();
    try {
      await assertSharedDb(connection, config);
      return connection;
    } catch (error) {
      connection.destroy();
      throw error;
    }
  }
  try {
    (await getConnection()).release();
  } catch (error) {
    await pool.end();
    throw error;
  }
  const run = method => async (...args) => {
    const connection = await getConnection();
    try { return await connection[method](...args); }
    finally { connection.release(); }
  };
  return { getConnection, execute: run('execute'), query: run('query'), end: () => pool.end() };
}

// Same server, route and identity checks as the API, with the separate monitoring credentials.
export function openSharedMonitorDb(env) {
  return openSharedDb({ ...env, SHARED_DB_ACCOUNT: env.SHARED_DB_MONITOR_ACCOUNT,
    SHARED_DB_PASSWORD: env.SHARED_DB_MONITOR_PASSWORD, SHARED_DB_PASSWORD_FILE: env.SHARED_DB_MONITOR_PASSWORD_FILE }, 'monitor');
}

// The three keys have separate rights: reading the index, keeping it equal to MySQL, and writing metrics.
export function openSharedElastic(env, key = env.SHARED_SEARCH_API_KEY) {
  requireValue(env.MATJARI_SHARED_APPROVED === '1' &&
    env.SHARED_SEARCH_URL === 'https://localhost:19200' && env.SHARED_SEARCH_CA_FILE &&
    key, 'Expected approved shared Elasticsearch loopback URL, key and CA');
  return new Client({ node: env.SHARED_SEARCH_URL, auth: { apiKey: key },
    tls: { ca: readFileSync(env.SHARED_SEARCH_CA_FILE), rejectUnauthorized: true },
    requestTimeout: 3500, maxRetries: 0 });
}

export async function assertSharedElastic(client) {
  const info = await client.info();
  requireValue(info.cluster_name === 'matjari-search-shared' && info.version?.number === '9.6.0',
    'Unexpected shared Elasticsearch cluster identity');
}

export async function assertSharedAliases(client) {
  const read = await client.indices.getAlias({ name: readAlias });
  const write = await client.indices.getAlias({ name: writeAlias });
  const [index] = Object.keys(read);
  requireValue(Object.keys(read).length === 1 && versionedIndex.test(index ?? '') &&
    Object.keys(write).length === 1 && write[index]?.aliases?.[writeAlias]?.is_write_index === true,
  'Unexpected shared read/write aliases');
}
