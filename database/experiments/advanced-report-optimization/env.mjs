// Settings of this experiment. Import it before anything else: lab.mjs reads these variables when it is loaded.
// Everything runs in private MySQL 8.0.46 containers without network. No .env file is read and there is no TCP code path.
import { existsSync, mkdirSync, statfsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const here = dirname(fileURLToPath(import.meta.url)), repository = resolve(here, '../../..');
process.env.MATJARI_DB102_LAB ??= '/tmp/matjari-aro-lab';
process.env.MATJARI_DB102_EVIDENCE ??= join(repository, 'docs/db102/final/evidence/advanced-report-optimization');
process.env.MYSQLD ??= join(here, 'mysqld-8.0.46.sh');
const lab = process.env.MATJARI_DB102_LAB;
if (!existsSync(lab)) { mkdirSync(lab, { mode: 0o700 }); writeFileSync(join(lab, 'LAB'), 'matjari-db102-disposable-lab\n'); }
mkdirSync(join(lab, 'tmp'), { recursive: true });

// The recorded settings of the shared server that matter here (evidence/final-50m/before/server-state.json), except the redo log:
// 128 MiB instead of 512 MiB, because several instances share a nearly full disk. It is the same for every compared arm.
export const sharedSettings = ['--innodb-buffer-pool-size=1G', '--innodb-buffer-pool-instances=8', '--innodb-flush-log-at-trx-commit=2',
  '--innodb-flush-method=fsync', '--sync-binlog=1', '--innodb-redo-log-capacity=128M', '--innodb-io-capacity=200', '--tmp-table-size=16M', '--max-heap-table-size=16M'];

// The same 90 days as the recorded shared measurements.
export const range = { from: '2026-09-29', to: '2026-12-27' };

// Every script stops before the disk of the lab becomes full.
export function needSpace(bytes) { const s = statfsSync(lab), free = s.bavail * s.bsize; if (free < bytes) throw new Error(`Only ${(free / 1e9).toFixed(1)} GB free, ${(bytes / 1e9).toFixed(1)} GB needed`); }
