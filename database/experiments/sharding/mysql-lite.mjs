// Minimal MySQL protocol client for the private lab. Unix socket only, empty lab password,
// no TCP, no reconnect, one command at a time. The same code serves both benchmark arms.
import {createConnection} from 'node:net';
import {ensure} from './queries.mjs';

const CAPS = 0x1 | 0x8 | 0x200 | 0x2000 | 0x8000 | 0x80000; // long password, db, 4.1, transactions, secure, plugin
const pad = (n, w = 2) => String(n).padStart(w, '0');

function lenenc(buf, pos) {
  const first = buf[pos];
  if (first < 0xfb) return [first, pos + 1];
  if (first === 0xfc) return [buf.readUInt16LE(pos + 1), pos + 3];
  if (first === 0xfd) return [buf.readUIntLE(pos + 1, 3), pos + 4];
  ensure(first === 0xfe, 'Unsupported length');
  const n = buf.readBigUInt64LE(pos + 1);
  ensure(n < 1n << 32n, 'Oversized field');
  return [Number(n), pos + 9];
}

function text(buf, pos) {
  const [n, start] = lenenc(buf, pos);
  return [buf.toString('utf8', start, start + n), start + n];
}

function column(buf) {
  let pos = 0, name;
  for (let i = 0; i < 6; i++) {
    const [value, next] = text(buf, pos);
    if (i === 4) name = value;
    pos = next;
  }
  return {name, type: buf[pos + 7], unsigned: Boolean(buf.readUInt16LE(pos + 8) & 0x20), decimals: buf[pos + 10]};
}

// Every value becomes text or null, so BIGINT and DECIMAL keep full precision.
export function binaryRow(buf, columns) {
  const row = new Array(columns.length);
  let pos = 1 + ((columns.length + 9) >> 3);
  for (let i = 0; i < columns.length; i++) {
    if (buf[1 + ((i + 2) >> 3)] & (1 << ((i + 2) & 7))) { row[i] = null; continue; }
    const {type, unsigned, decimals} = columns[i];
    if (type === 8) {
      row[i] = String(unsigned ? buf.readBigUInt64LE(pos) : buf.readBigInt64LE(pos));
      pos += 8;
    } else if (type === 3 || type === 9) {
      row[i] = String(unsigned ? buf.readUInt32LE(pos) : buf.readInt32LE(pos));
      pos += 4;
    } else if (type === 2) {
      row[i] = String(unsigned ? buf.readUInt16LE(pos) : buf.readInt16LE(pos));
      pos += 2;
    } else if (type === 1) {
      row[i] = String(unsigned ? buf.readUInt8(pos) : buf.readInt8(pos));
      pos += 1;
    } else if (type === 5) { // only EXPLAIN metadata, never business values
      row[i] = String(buf.readDoubleLE(pos));
      pos += 8;
    } else if (type === 10 || type === 12 || type === 7) {
      const n = buf[pos];
      ensure(n === 4 || n === 7 || n === 11, 'Unexpected temporal value');
      let value = pad(buf.readUInt16LE(pos + 1), 4) + '-' + pad(buf[pos + 3]) + '-' + pad(buf[pos + 4]);
      if (type !== 10) {
        value += n === 4 ? ' 00:00:00' : ' ' + pad(buf[pos + 5]) + ':' + pad(buf[pos + 6]) + ':' + pad(buf[pos + 7]);
        const micros = n === 11 ? buf.readUInt32LE(pos + 8) : 0;
        if (decimals) value += '.' + pad(micros, 6).slice(0, decimals);
      }
      row[i] = value;
      pos += n + 1;
    } else {
      ensure([15, 245, 246, 247, 252, 253, 254].includes(type), 'Unsupported column type ' + type);
      [row[i], pos] = text(buf, pos);
    }
  }
  ensure(pos === buf.length, 'Malformed row');
  return row;
}

function textRow(buf, columns) {
  let pos = 0;
  const row = columns.map(() => {
    if (buf[pos] === 0xfb) { pos++; return null; }
    let value;
    [value, pos] = text(buf, pos);
    return value;
  });
  ensure(pos === buf.length, 'Malformed row');
  return row;
}

function executePacket(id, params) {
  const nulls = Buffer.alloc((params.length + 7) >> 3), types = [], values = [];
  params.forEach((value, i) => {
    if (value === null) {
      nulls[i >> 3] |= 1 << (i & 7);
      types.push(6, 0);
    } else if (Number.isSafeInteger(value)) {
      types.push(8, 0);
      const b = Buffer.alloc(8);
      b.writeBigInt64LE(BigInt(value));
      values.push(b);
    } else {
      ensure(typeof value === 'string', 'Unsupported parameter');
      types.push(253, 0);
      const b = Buffer.from(value);
      ensure(b.length < 65536, 'Oversized parameter');
      values.push(b.length < 251 ? Buffer.from([b.length]) : Buffer.from([0xfc, b.length & 255, b.length >> 8]), b);
    }
  });
  const head = Buffer.alloc(10);
  head[0] = 0x17;
  head.writeUInt32LE(id, 1);
  head.writeUInt32LE(1, 6);
  return Buffer.concat(params.length ? [head, nulls, Buffer.from([1]), Buffer.from(types), ...values] : [head]);
}

const short = p => p.length < 9;
const failure = p => new Error('MySQL error ' + p.readUInt16LE(1));

export class Connection {
  #socket; #chunks = Buffer.alloc(0); #handler = null; #settle = null; #cache = new Map(); #timeout; #dead = null;

  static open(path, database, timeoutMs = 30000) {
    ensure(typeof path === 'string' && path.startsWith('/'), 'Private Unix socket required');
    const c = new Connection();
    c.#timeout = timeoutMs;
    c.#socket = createConnection({path});
    c.#socket.on('data', data => c.#data(data));
    c.#socket.on('error', () => c.#fail(new Error('Connection failed')));
    c.#socket.on('close', () => c.#fail(new Error('Connection closed')));
    let greeted = false;
    return c.#command(null, p => {
      if (p[0] === 0xff) throw failure(p);
      if (!greeted) {
        ensure(p[0] === 10, 'Unexpected protocol');
        greeted = true;
        const head = Buffer.alloc(32);
        head.writeUInt32LE(CAPS, 0);
        head.writeUInt32LE(1 << 24, 4);
        head[8] = 255; // utf8mb4_0900_ai_ci
        c.#send(Buffer.concat([head, Buffer.from('root\0'), Buffer.from([0]), Buffer.from(database + '\0'),
          Buffer.from('caching_sha2_password\0')]), 1);
        return false;
      }
      if (p[0] === 1 && p[1] === 3) return false; // fast authentication accepted, OK follows
      ensure(p[0] === 0, 'Unexpected authentication request');
      return true;
    }).then(() => c);
  }

  #fail(error) {
    this.#dead ??= error;
    this.#socket.destroy();
    const settle = this.#settle;
    this.#settle = this.#handler = null;
    settle?.reject(error);
  }

  #data(data) {
    this.#chunks = this.#chunks.length ? Buffer.concat([this.#chunks, data]) : data;
    let pos = 0;
    try {
      while (this.#chunks.length - pos >= 4) {
        const n = this.#chunks.readUIntLE(pos, 3);
        ensure(n < 0xffffff, 'Oversized packet');
        if (this.#chunks.length - pos < n + 4) break;
        ensure(this.#handler, 'Unsolicited packet');
        const done = this.#handler(this.#chunks.subarray(pos + 4, pos + 4 + n));
        pos += n + 4;
        if (done) {
          const settle = this.#settle;
          this.#settle = this.#handler = null;
          settle.resolve();
        }
      }
      this.#chunks = this.#chunks.subarray(pos);
    } catch (error) {
      this.#fail(error); // any protocol or SQL error ends the session
    }
  }

  #send(payload, sequence = 0) {
    ensure(payload.length < 0xffffff, 'Oversized command');
    const head = Buffer.alloc(4);
    head.writeUIntLE(payload.length, 0, 3);
    head[3] = sequence;
    this.#socket.write(Buffer.concat([head, payload]));
  }

  #command(payload, handler) {
    if (this.#dead) return Promise.reject(this.#dead);
    if (this.#handler) return Promise.reject(new Error('Overlapping command'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#fail(new Error('Command timeout')), this.#timeout);
      const wrap = f => value => { clearTimeout(timer); f(value); };
      this.#settle = {resolve: wrap(resolve), reject: wrap(reject)};
      this.#handler = handler;
      if (payload) this.#send(payload);
    });
  }

  async #rows(payload, decode) {
    let wanted = -1, affected = 0, ended = false;
    const columns = [], rows = [];
    await this.#command(payload, p => {
      if (wanted < 0) {
        if (p[0] === 0xff) throw failure(p);
        if (p[0] === 0) { [affected] = lenenc(p, 1); return true; }
        [wanted] = lenenc(p, 0);
      } else if (columns.length < wanted) {
        columns.push(column(p));
      } else if (p[0] === 0xfe && short(p)) {
        if (ended) return true;
        ended = true;
      } else {
        if (p[0] === 0xff) throw failure(p);
        rows.push(decode(p, columns));
      }
      return false;
    });
    return {rows, columns, affected};
  }

  query(sql) {
    return this.#rows(Buffer.concat([Buffer.from([3]), Buffer.from(sql)]), textRow);
  }

  // Server-side prepared statements, cached for the life of this connection.
  async prepare(sql) {
    let id, pending = 0, params = 0;
    if (this.#cache.has(sql)) return this.#cache.get(sql);
    await this.#command(Buffer.concat([Buffer.from([0x16]), Buffer.from(sql)]), p => {
      if (id === undefined) {
        if (p[0] === 0xff) throw failure(p);
        id = p.readUInt32LE(1);
        const columns = p.readUInt16LE(5);
        params = p.readUInt16LE(7);
        pending = (params ? params + 1 : 0) + (columns ? columns + 1 : 0);
        return pending === 0;
      }
      return --pending === 0;
    });
    const statement = {id, params};
    this.#cache.set(sql, statement);
    return statement;
  }

  async execute(sql, params) {
    const statement = this.#cache.get(sql) ?? await this.prepare(sql);
    ensure(statement.params === params.length, 'Parameter count');
    return this.#rows(executePacket(statement.id, params), binaryRow);
  }

  close() {
    this.#dead ??= new Error('Closed session');
    this.#socket.end(Buffer.from([1, 0, 0, 0, 1]));
  }
}
