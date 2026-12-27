const segment = encodeURIComponent;
export const storeScope = (tenantId, storeId) => `/tenants/${segment(tenantId)}/stores/${segment(storeId)}`;
export const sellerProduct = (scope, id) => `${scope}/products/${segment(id)}`;
export const publicProduct = id => `/products/${segment(id)}`;
export const publicStore = slug => `/stores/${segment(slug)}`;
export const withQuery = (path, values) => {
  const query = new URLSearchParams(Object.entries(values).filter(([, value]) => value !== '' && value != null));
  return query.size ? `${path}?${query}` : path;
};

export const validPrice = value => /^\d{1,11}(?:\.\d{1,2})?$/.test(value);
const cents = value => {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(2, '0'));
};
export const priceLabel = (price, currency) => `${price} ${currency}`;

export function catalogueQuery(params, scoped, relevanceEnabled = false) {
  const get = name => params.get(name) || '';
  const q = (params.has('q') ? get('q') : get('search')).trim();
  const categoryId = scoped ? get('categoryId') : '', storeCategoryId = scoped ? '' : get('storeCategoryId');
  const currency = get('currency');
  const availability = get('availability');
  const minPrice = get('minPrice');
  const maxPrice = get('maxPrice');
  const sort = get('sort') || (relevanceEnabled && q ? 'relevance' : 'newest');
  let error = '';
  if ([...q].length > 100) error = 'Search must be at most 100 characters.';
  else if (currency && !/^[A-Z]{3}$/.test(currency)) error = 'Use a three-letter currency code.';
  else if ((minPrice || maxPrice || sort.startsWith('price-')) && !currency) error = 'Select a currency to compare prices.';
  else if ([minPrice, maxPrice].some(value => value && !validPrice(value))) error = 'Enter a price with up to eleven whole digits and two decimal places.';
  else if (minPrice && maxPrice && cents(minPrice) > cents(maxPrice)) error = 'Minimum price must not exceed maximum price.';
  return { error, filters: { q, categoryId, storeCategoryId, currency, availability, minPrice, maxPrice, sort } };
}

export function cursorHistory(history, scope, direction, next) {
  const current = history.scope === scope ? history.cursors : [''];
  if (direction === 'previous') return { scope, cursors: current.length > 1 ? current.slice(0, -1) : current };
  return { scope, cursors: direction === 'next' && next ? [...current, next] : current };
}

export async function loadCurrent(request, signal, publish) {
  try {
    const data = await request(signal);
    if (!signal.aborted) publish({ data });
  } catch (error) {
    if (!signal.aborted) publish({ error });
  }
}
