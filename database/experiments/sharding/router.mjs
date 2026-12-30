// Accept only canonical unsigned decimal strings from BIGINT-aware clients.
export function shardForTenant(id) {
  if (typeof id !== 'string' || id.length > 20 || !/^[1-9][0-9]*$/.test(id)) {
    throw new TypeError('Expected a positive canonical decimal tenant ID string');
  }
  const value = BigInt(id);
  if (value > 18446744073709551615n) throw new RangeError('Tenant ID exceeds BIGINT UNSIGNED');
  return value % 2n === 0n ? 0 : 1;
}
