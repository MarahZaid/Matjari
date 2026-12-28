// A word index for product searches with few or no matches (migration 019). It proposes products; the caller must
// still apply the original text, status and tenant conditions.
import { inTransaction, notDeployed, oneAtATime } from './derived.js';

const lockName = 'matjari_search_words', batchSize = 1000;
// More recently changed products than this, as after a bulk load, make one plain scan the better plan.
const liveLimit = 20000;
// The first scan of the word list also returns up to this many matching words, which saves a second scan.
const idLimit = 2000;
// White space, except U+FEFF, which MySQL compares as "nothing". No other character equals a space in
// utf8mb4_0900_ai_ci, so text without spaces that LIKE finds in a product always lies inside one of its words.
const space = /[^\S\uFEFF]+/u;
const like = word => `%${word.replace(/[!%_]/g, '!$&')}%`;
const isLike = "word COLLATE utf8mb4_0900_ai_ci LIKE ? ESCAPE '!'";
const stamp = column => `DATE_FORMAT(${column}, '%Y-%m-%d %H:%i:%s.%f')`;

// Searches have at most 100 characters, so overlapping pieces of 200 keep every possible match of a longer word.
export function wordsOf(...texts) {
  const words = new Set();
  for (const text of texts) for (const word of (text ?? '').split(space)) {
    const chars = word.length > 200 ? [...word] : null;
    if (!chars || chars.length <= 200) { if (word) words.add(word); continue; }
    for (let i = 0; ; i += 100) { words.add(chars.slice(i, i + 200).join('')); if (i + 200 >= chars.length) break; }
  }
  return [...words];
}

// Indexes every product changed since the last run, or all of them the first time. Can be repeated, interrupted and resumed.
// The last two hours are always left to the live check: that covers open transactions and the change from summer time.
export async function refreshSearchWords(conn) {
  return oneAtATime(conn, lockName, async () => {
    await conn.query('INSERT IGNORE INTO search_word_state (id) VALUES (1)');
    await conn.query('UPDATE search_word_state SET running_through = NOW(3) - INTERVAL 2 HOUR, running_after_id = 0 WHERE id = 1 AND running_through IS NULL');
    const [[state]] = await conn.query(`SELECT ${stamp('indexed_through')} AS since, CAST(running_after_id AS CHAR) AS after FROM search_word_state WHERE id = 1`);
    // The id is read as text, so order by the column itself: ordering the text would skip products.
    let after = state.after, indexed = 0;
    while (true) {
      const [products] = await conn.query(`SELECT CAST(id AS CHAR) AS id, name, description FROM products
        WHERE products.id > CAST(? AS UNSIGNED)${state.since ? ' AND updated_at >= ?' : ''} ORDER BY products.id LIMIT ${batchSize}`, [after, ...(state.since ? [state.since] : [])]);
      if (!products.length) break;
      const found = new Map();
      for (const { id, name, description } of products) for (const word of wordsOf(name, description)) (found.get(word) ?? found.set(word, []).get(word)).push(id);
      after = products.at(-1).id; indexed += products.length;
      await inTransaction(conn, async () => {
        const words = [...found.keys()];
        for (let i = 0; i < words.length; i += 5000) {
          const part = words.slice(i, i + 5000);
          await conn.query('INSERT INTO search_words (word, products) VALUES ? AS new ON DUPLICATE KEY UPDATE products = search_words.products + new.products', [part.map(w => [w, found.get(w).length])]);
          const [ids] = await conn.query('SELECT id, word FROM search_words WHERE word IN (?)', [part]);
          const rows = ids.flatMap(({ id, word }) => found.get(word).map(product => [id, product]));
          for (let j = 0; j < rows.length; j += 10000) await conn.query('INSERT IGNORE INTO search_word_products (word_id, product_id) VALUES ?', [rows.slice(j, j + 10000)]);
        }
        await conn.execute('UPDATE search_word_state SET running_after_id = CAST(? AS UNSIGNED) WHERE id = 1', [after]);
      });
    }
    await conn.query(`UPDATE search_word_state SET indexed_through = running_through, running_through = NULL, running_after_id = 0,
      products = (SELECT COUNT(*) FROM products) WHERE id = 1`);
    const [[done]] = await conn.query(`SELECT ${stamp('indexed_through')} AS indexedThrough, (SELECT COUNT(*) FROM search_words) AS words FROM search_word_state WHERE id = 1`);
    return { indexedThrough: done.indexedThrough, indexedProducts: indexed, words: Number(done.words) };
  });
}

// Reads every product again, for example after a bulk load that set updated_at itself. The API scans until it is done.
// Old entries stay: they cost a little time and can never add a wrong result.
export async function rebuildSearchWords(conn) {
  await oneAtATime(conn, lockName, () => inTransaction(conn, async () => {
    await conn.query('DELETE FROM search_word_state'); await conn.query('UPDATE search_words SET products = 0');
  }));
  return refreshSearchWords(conn);
}

// Every word of every product that is not left to the live check must be in the index. Reads the whole catalogue.
export async function verifySearchWords(conn) {
  const [[state]] = await conn.query(`SELECT ${stamp('indexed_through')} AS since FROM search_word_state WHERE id = 1`);
  if (!state?.since) return { indexedThrough: null, checkedProducts: 0, differences: [] };
  const differences = []; let after = '0', checked = 0;
  while (true) {
    const [products] = await conn.query('SELECT CAST(id AS CHAR) AS id, name, description, updated_at < ? AS settled FROM products WHERE products.id > CAST(? AS UNSIGNED) ORDER BY products.id LIMIT 1000', [state.since, after]);
    if (!products.length) break;
    after = products.at(-1).id;
    const expected = products.filter(p => Number(p.settled)).map(p => [p.id, wordsOf(p.name, p.description)]), words = [...new Set(expected.flatMap(([, w]) => w))];
    checked += expected.length; if (!words.length) continue;
    const [ids] = await conn.query('SELECT id, word FROM search_words WHERE word IN (?)', [words]), idOf = new Map(ids.map(r => [r.word, r.id]));
    const pairs = expected.flatMap(([id, w]) => w.filter(x => idOf.has(x)).map(x => [idOf.get(x), id])), have = new Set();
    for (let i = 0; i < pairs.length; i += 5000) {
      const [stored] = await conn.query('SELECT word_id AS w, CAST(product_id AS CHAR) AS p FROM search_word_products WHERE (word_id, product_id) IN (?)', [pairs.slice(i, i + 5000)]);
      for (const r of stored) have.add(`${r.w} ${r.p}`);
    }
    for (const [id, w] of expected) if (w.some(x => !have.has(`${idOf.get(x)} ${id}`))) differences.push(id);
  }
  return { indexedThrough: state.since, checkedProducts: checked, differences: differences.slice(0, 20) };
}

// A derived table "found (id)" that contains every product whose name or description can contain the text, or null
// when reading all products is the better plan: no index, even the rarest word is common, or very many products changed recently.
export async function searchCandidates(db, text) {
  try {
    const [[state]] = await db.execute(`SELECT ${stamp('indexed_through')} AS since, products FROM search_word_state WHERE id = 1`);
    if (!state?.since) return null;
    const words = [...new Set(text.split(space).filter(Boolean))].sort((a, b) => b.length - a.length).slice(0, 5);
    const each = f => words.map((_, i) => f(i)).join(', '), patterns = words.map(like);
    const [[counts]] = await db.execute(`SELECT /*+ SET_VAR(group_concat_max_len = 65536) */ ${each(i => `CAST(COALESCE(SUM(IF(${isLike}, products, 0)), 0) AS CHAR) AS n${i}`)},
      ${each(i => `COALESCE(SUM(${isLike}), 0) AS w${i}`)}, ${each(i => `GROUP_CONCAT(IF(${isLike}, id, NULL)) AS ids${i}`)},
      (SELECT COUNT(*) FROM (SELECT 1 FROM products FORCE INDEX (ix_products_updated) WHERE updated_at >= ? LIMIT ${liveLimit + 1}) recent) AS recent
      FROM search_words WHERE ${words.map(() => isLike).join(' OR ')}`, [...patterns, ...patterns, ...patterns, state.since, ...patterns]);
    const [rarest] = words.map((word, i) => ({ word, products: Number(counts[`n${i}`]), words: Number(counts[`w${i}`]), ids: counts[`ids${i}`] })).sort((a, b) => a.products - b.products);
    if (rarest.products > state.products * 0.3 || Number(counts.recent) > liveLimit) return null;
    const recent = 'SELECT id FROM products FORCE INDEX (ix_products_updated) WHERE updated_at >= ?';
    // Words are never deleted, but a rebuild starts all counts at 0: only a missing word proves that no indexed product matches.
    if (words.some((_, i) => Number(counts[`w${i}`]) === 0)) return { sql: `(${recent}) found`, params: [state.since] };
    // The list has a fixed statement text and one parameter, so it does not fill the prepared statement cache.
    const known = rarest.words <= idLimit;
    return { sql: `(SELECT wp.product_id AS id FROM ${known ? "JSON_TABLE(?, '$[*]' COLUMNS (id INT UNSIGNED PATH '$'))" : 'search_words'} w JOIN search_word_products wp ON wp.word_id = w.id${known ? '' : ` WHERE w.${isLike}`}
      UNION ${recent}) found`, params: [known ? `[${rarest.ids}]` : like(rarest.word), state.since] };
  } catch (error) {
    if (notDeployed(error)) return null;
    throw error;
  }
}
