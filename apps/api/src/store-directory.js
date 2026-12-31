const absent = e => e.code === 'ER_BAD_FIELD_ERROR' || e.code === 'ER_NO_SUCH_TABLE';
export const categorySchemaAbsent = absent;
export const validCategoryId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n;
// store_media is optional, like the categories. EXISTS looks up its primary key (tenant_id, store_id) and never reads the image.
const categoryColumns = ', s.store_category_id AS categoryId, sc.name AS category, sc.slug AS categorySlug';
const categoryJoin = 'LEFT JOIN store_categories sc ON sc.id=s.store_category_id';
const coverColumn = ', EXISTS (SELECT 1 FROM store_media sm WHERE sm.tenant_id = s.tenant_id AND sm.store_id = s.id) AS hasCover';
const mediaDenied = e => e.code === 'ER_TABLEACCESS_DENIED_ERROR' && /store_media/.test(e.message);
// Without the table no store can have a cover (false). Without the right to read it nobody knows, so hasCover is left out.
const withHasCover = (row, covers) => covers === 'denied' ? row : { ...row, hasCover: covers === 'ready' && Number(row.hasCover) === 1 };
export async function storesWithCategories(db, sql, params = []) {
  let categories = true, covers = 'ready';
  for (;;) {
    const statement = sql.replace('/* category columns */', (categories ? categoryColumns : '') + (covers === 'ready' ? coverColumn : ''))
      .replace('/* category join */', categories ? categoryJoin : '');
    try {
      const [rows, ...rest] = await db.execute(statement, params);
      return [rows.map(row => withHasCover(row, covers)), ...rest];
    } catch(e) {
      // Leave out only what is missing. An error that does not name the table is first taken for the categories.
      if (covers === 'ready' && mediaDenied(e)) covers = 'denied';
      else if (!absent(e)) throw e;
      else if (covers === 'ready' && e.code === 'ER_NO_SUCH_TABLE' && (!categories || /store_media/.test(e.message))) covers = 'absent';
      else if (categories) categories = false;
      else throw e;
    }
  }
}
export function registerStoreDirectory(app, db, event = null) {
  app.get('/api/store-categories',async(req,res) => {
    try { const [categories] = await db.execute('SELECT id, name, slug FROM store_categories ORDER BY name, id'); res.json({categories,available:true}); }
    catch(e) { if (!absent(e)) throw e; res.json({categories:[],available:false}); }
  });
  app.get('/api/store-directory',async(req,res) => {
    const {search='',category='',sort='name',page='1',pageSize='12'} = req.query;
    if (typeof search !== 'string' || search.length>180 || typeof category !== 'string' || (category && !validCategoryId(category)) || !['name','newest'].includes(sort) || typeof page !== 'string' || !/^[1-9]\d{0,5}$/.test(page) || typeof pageSize !== 'string' || !/^[1-9]\d{0,1}$/.test(pageSize) || Number(pageSize)>50) return res.status(400).json({error:'Invalid filters or pagination'});
    const conditions = ["s.status = 'active'", "t.status = 'active'", '(s.name LIKE ? OR s.description LIKE ?)'];
    const q=`%${search.replace(/[\\%_]/g,'\\$&')}%`, params=[q,q];
    if (category) { conditions.push('s.store_category_id = ?'); params.push(category); }
    const clause=conditions.join(' AND '), order=sort==='newest' ? 's.created_at DESC, s.id DESC' : 's.name ASC, s.id ASC';
    const from='FROM stores s JOIN tenants t ON t.id=s.tenant_id';
    try {
      const [[total],[stores]] = await Promise.all([db.execute(`SELECT COUNT(*) AS total ${from} WHERE ${clause}`,params), storesWithCategories(db,`SELECT s.id, s.tenant_id AS tenantId, s.name, s.slug, s.description, s.currency, s.status, s.created_at AS createdAt /* category columns */ ${from} /* category join */ WHERE ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`,[...params,Number(pageSize),(Number(page)-1)*Number(pageSize)])]);
      if (req.method === 'GET' && page === '1') await event?.(search.trim() ? 'search' : 'page_view');
      res.json({stores,total:total[0].total,page:Number(page),pageSize:Number(pageSize)});
    } catch(e) { if (category && absent(e)) return res.status(503).json({error:'Store categories are not available until the migration is applied.'}); throw e; }
  });
}
