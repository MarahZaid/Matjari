// Where a command-line tool connects, from its own variables (PREFIX_HOST, PREFIX_PORT, PREFIX_SOCKET).
// PREFIX_SERVER_PUBLIC_KEY_PATH is the trusted RSA public key of the server, the same file that the API takes from
// DB_SERVER_PUBLIC_KEY_PATH. Asking an unverified server for its key is never allowed: without TLS, anyone on the
// way could answer with another key and learn the password.
import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';

function trustedKey(path, variable) {
  let text, key;
  try { text = readFileSync(path, 'utf8'); } catch (error) { throw new Error(`${variable}: the file cannot be read (${error.code})`); }
  if (/PRIVATE KEY/.test(text)) throw new Error(`${variable} must name the public key of the server, not a private key`);
  try { key = createPublicKey(text); } catch { /* reported below */ }
  if (key?.asymmetricKeyType !== 'rsa') throw new Error(`${variable} must name an RSA public key in PEM format`);
  return text;
}

export function dbTarget(env, prefix) {
  const value = name => env[`${prefix}_${name}`];
  if (value('SOCKET')) return { socketPath: value('SOCKET') };
  if (!value('HOST')) throw new Error(`Set ${prefix}_HOST`);
  const variable = `${prefix}_SERVER_PUBLIC_KEY_PATH`, path = env[variable];
  return { host: value('HOST'), port: Number(value('PORT') || 3306), allowPublicKeyRetrieval: false,
    ...(path && { serverPublicKey: trustedKey(path, variable) }) };
}
