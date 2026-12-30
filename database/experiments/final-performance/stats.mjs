// Summaries of times. A percentile that the sample is too small for is null, not a guess.
const round = n => Number(n.toFixed(2));
export function summary(values) {
  if (!values.length) return { n: 0, min: null, median: null, p95: null, p99: null, max: null };
  if (!values.every(Number.isFinite)) throw new Error('Not a time');
  const s = [...values].sort((a, b) => a - b), at = q => round(s[Math.max(0, Math.ceil(q * s.length) - 1)]), mid = s.length / 2;
  return { n: s.length, min: round(s[0]), median: round(s.length % 2 ? s[Math.floor(mid)] : (s[mid - 1] + s[mid]) / 2), p95: s.length >= 20 ? at(.95) : null, p99: s.length >= 100 ? at(.99) : null, max: round(s.at(-1)) };
}
// Time during which at least one of the statements was running. Parallel statements are not counted twice.
export function busy(spans) {
  let total = 0, end = -Infinity;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) { if (to > end) { total += to - Math.max(from, end); end = to; } }
  return total;
}
// Only a run without a failed request and with a 95th percentile below the target can pass.
export function verdict(targetMs, times, failures) {
  if (failures || (times.n >= 3 && times.median >= targetMs)) return 'failed'; if (times.p95 === null) return 'too few samples';
  return times.p95 < targetMs ? 'passed' : 'failed';
}
