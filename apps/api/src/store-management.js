import express from 'express';
import { withTransaction } from './transaction.js';
import { lockTenantMembership } from './tenant-lock.js';
import sharp from 'sharp';
import { validCategoryId, categorySchemaAbsent } from './store-directory.js';

const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n;
const fields = 's.id, s.tenant_id AS tenantId, s.name, s.slug, s.description, s.currency, s.status, s.created_at AS createdAt';
const fail = (res,status,error) => res.status(status).json({error});
const missingMedia = e => e.code === 'ER_NO_SUCH_TABLE';
const unavailable = res => fail(res,503,'Store covers are not available until the media migration is applied.');
const audit = (conn, actor, tenant, store, action, details) => conn.execute('INSERT INTO audit_logs (actor_user_id, tenant_id, entity_type, entity_id, action, details) VALUES (?, ?, ?, ?, ?, ?)',[actor,tenant,'store',store,action,JSON.stringify(details)]);
export function registerStoreManagement(app, db, auth, membership) {
  const path = '/api/tenants/:tenantId/stores/:storeId';
  const validate = (req,res,next) => validId(req.params.storeId) ? next() : fail(res,400,'Invalid store ID');
  async function transaction(req,res,operation) {
    try {
      const result = await withTransaction(db, async c => {
        if (!await lockTenantMembership(c, req.params.tenantId, req.user.id)) return { rollback: true, notFound: true };
        const [rows] = await c.execute(`SELECT ${fields} FROM stores s WHERE s.tenant_id=? AND s.id=? FOR UPDATE`,[req.params.tenantId,req.params.storeId]);
        if (!rows[0]) return { rollback: true, notFound: true };
        return { value: await operation(c,rows[0]) };
      });
      if (result.notFound) return fail(res,404,'Store not found');
      res.json(result.value);
    } catch(e) { if (e.categoryUnavailable) return fail(res,503,'Store categories are not available until the migration is applied'); if (e.code === 'ER_NO_REFERENCED_ROW_2') return fail(res,400,'Invalid store category'); if (missingMedia(e)) return unavailable(res); if (e.code === 'ER_DUP_ENTRY') return fail(res,409,'Store slug already exists'); throw e; }
  }
  app.patch(path,auth,membership,validate,async (req,res) => {
    const {name,slug,description,currency,storeCategoryId} = req.body || {}; const hasCategory = Object.hasOwn(req.body || {},'storeCategoryId');
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 180 || typeof slug !== 'string' || slug.length > 190 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || typeof description !== 'string' || Buffer.byteLength(description,'utf8') > 65535 || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) || Object.keys(req.body || {}).some(k => !['name','slug','description','currency','storeCategoryId'].includes(k)) || (hasCategory && storeCategoryId !== null && !validCategoryId(storeCategoryId))) return fail(res,400,'Invalid store fields');
    return transaction(req,res,async (c,store) => {
      const changed = ['name','slug','description','currency'].filter(k => (store[k] || '') !== (k === 'name' ? name.trim() : req.body[k]));
      if (hasCategory) {
        let current; try { const [rows] = await c.execute('SELECT store_category_id AS categoryId FROM stores WHERE tenant_id=? AND id=? FOR UPDATE',[req.params.tenantId,req.params.storeId]); current = rows[0]?.categoryId; } catch(e) { if (categorySchemaAbsent(e)) e.categoryUnavailable = true; throw e; }
        if (String(current ?? '') !== String(storeCategoryId ?? '')) { try { await c.execute('UPDATE stores SET store_category_id=? WHERE tenant_id=? AND id=?',[storeCategoryId,req.params.tenantId,req.params.storeId]); } catch(e) { if (categorySchemaAbsent(e)) e.categoryUnavailable=true; throw e; } changed.push('storeCategoryId'); }
      }
      if (changed.length) { await c.execute('UPDATE stores SET name=?, slug=?, description=?, currency=? WHERE tenant_id=? AND id=?',[name.trim(),slug,description,currency,req.params.tenantId,req.params.storeId]); await audit(c,req.user.id,req.params.tenantId,req.params.storeId,'store_updated',{fields:changed}); }
      return {store:{...store,name:name.trim(),slug,description,currency}};
    });
  });
  app.get('/api/stores/:slug/cover',async(req,res) => {
    try { const [rows] = await db.execute("SELECT sm.content_type AS contentType, sm.image_data AS imageData FROM store_media sm JOIN stores s ON s.tenant_id=sm.tenant_id AND s.id=sm.store_id JOIN tenants t ON t.id=s.tenant_id WHERE s.slug=? AND s.status='active' AND t.status='active'",[req.params.slug]); if (!rows[0]) return fail(res,404,'Cover not found'); res.set({'Content-Type':rows[0].contentType,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).send(rows[0].imageData); } catch(e) { if (missingMedia(e)) return fail(res,404,'Cover not found'); throw e; }
  });
  app.get(`${path}/cover`,auth,membership,validate,async(req,res) => {
    try { const [rows] = await db.execute('SELECT sm.content_type AS contentType, sm.image_data AS imageData FROM store_media sm JOIN tenant_memberships m ON m.tenant_id=sm.tenant_id JOIN tenants t ON t.id=sm.tenant_id WHERE sm.tenant_id=? AND sm.store_id=? AND m.user_id=? AND t.status=\'active\'',[req.params.tenantId,req.params.storeId,req.user.id]); if (!rows[0]) return fail(res,404,'Cover not found'); res.set({'Content-Type':rows[0].contentType,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}).send(rows[0].imageData); } catch(e) { if (missingMedia(e)) return fail(res,404,'Cover not found'); throw e; }
  });
  app.put(`${path}/cover`,auth,membership,validate,express.raw({type:['image/jpeg','image/png','image/webp'],limit:'5mb'}),async(req,res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return fail(res,400,'Choose a JPEG, PNG or WebP image up to 5 MB');
    let output;
    try {
      const image = sharp(req.body,{limitInputPixels:20000000,animated:false,failOn:'error'}); const metadata = await image.metadata();
      if (!['jpeg','png','webp'].includes(metadata.format) || metadata.pages > 1 || `image/${metadata.format === 'jpeg' ? 'jpeg' : metadata.format}` !== req.get('content-type')?.split(';')[0].toLowerCase()) return fail(res,400,'Invalid image format');
      // Crop to 16:9 without enlarging small images. EXIF rotation changes which
      // dimensions are available for the crop, so account for it before sizing.
      const rotated = metadata.orientation >= 5 && metadata.orientation <= 8;
      const width = rotated ? metadata.height : metadata.width;
      const height = rotated ? metadata.width : metadata.height;
      const scale = Math.min(width / 16, height / 9, 75);
      const coverWidth = Math.max(1, Math.round(scale * 16));
      const coverHeight = Math.max(1, Math.round(scale * 9));
      for (const quality of [80,65,50,35]) { output = await image.clone().rotate().resize(coverWidth,coverHeight,{fit:'cover',position:'centre',withoutEnlargement:true}).webp({quality}).toBuffer(); if (output.length <= 262144) break; }
      if (output.length > 262144) return fail(res,400,'Image cannot be compressed to the cover size limit');
    } catch { return fail(res,400,'Invalid or unsupported image'); }
    return transaction(req,res,async c => { await c.execute("INSERT INTO store_media (tenant_id,store_id,content_type,image_data) VALUES (?,?,'image/webp',?) ON DUPLICATE KEY UPDATE content_type=VALUES(content_type), image_data=VALUES(image_data)",[req.params.tenantId,req.params.storeId,output]); await audit(c,req.user.id,req.params.tenantId,req.params.storeId,'cover_updated',{}); return {success:true}; });
  });
  app.delete(`${path}/cover`,auth,membership,validate,async(req,res) => transaction(req,res,async c => { const [result] = await c.execute('DELETE FROM store_media WHERE tenant_id=? AND store_id=?',[req.params.tenantId,req.params.storeId]); if (result.affectedRows) await audit(c,req.user.id,req.params.tenantId,req.params.storeId,'cover_removed',{}); return {success:true}; }));
}
