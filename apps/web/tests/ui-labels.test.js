import test from 'node:test';
import assert from 'node:assert/strict';
import { fillDays, lastDays, periodError } from '../src/services/dates.js';
import { badgeTone, day, readable } from '../src/ui/labels.js';

test('reporting periods include both ends and respect the limit', () => {
  // The first and last minute of the user's own day, whatever the time zone.
  for (const [hour, minute] of [[0, 1], [10, 0], [23, 59]]) assert.deepEqual(lastDays(3, new Date(2026, 2, 2, hour, minute).getTime()), { from: '2026-02-28', to: '2026-03-02' });
  assert.equal(periodError({ from: '2026-02-28', to: '2026-03-02' }, 3), '');
  assert.match(periodError({ from: '2026-02-27', to: '2026-03-02' }, 3), /up to 3 days/);
  assert.match(periodError({ from: '2026-03-03', to: '2026-03-02' }, 90), /on or before/);
  assert.match(periodError({ from: '2026-02-30', to: '2026-03-02' }, 90), /valid/);
});
test('days the server omits are zero, in order', () => {
  assert.deepEqual(fillDays({ from: '2026-02-28', to: '2026-03-02' }, [{ date: '2026-03-01', n: 4 }], row => row.n),
    [{ label: '2026-02-28', value: 0 }, { label: '2026-03-01', value: 4 }, { label: '2026-03-02', value: 0 }]);
});
test('statuses get a tone and readable text; unknown values stay neutral', () => {
  assert.equal(badgeTone('Delivered'), 'good');
  assert.equal(badgeTone('cancelled'), 'bad');
  assert.equal(badgeTone('something new'), '');
  assert.equal(readable('order_status_changed'), 'Order status changed');
  assert.equal(readable(null), '');
  assert.equal(day('not a date'), '—');
});
