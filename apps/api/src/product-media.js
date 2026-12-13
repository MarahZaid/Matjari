import express from 'express';
import { imageMimeTypes, productWebp } from './image-processing.js';

const maxImages = 5;
const scopeWhere = 'tenant_id = ? AND store_id = ? AND product_id = ?';
const metadataFields = 'CAST(m.id AS CHAR) AS id, m.position, m.content_type AS contentType, OCTET_LENGTH(m.image_data) AS byteLength';
const fail = (res, status, error) => res.status(status).json({ error });
const reject = (status, error) => ({ rollback: true, status, error });

function imageMetadata({ id, position, contentType, byteLength }) {
  return { id, position, contentType, byteLength: Number(byteLength) };
}

function gallery(images) {
  return { images: images.map(imageMetadata), primaryImageId: images[0]?.id ?? null };
}

async function mediaRows(conn, key) {
  const [rows] = await conn.execute(
    `SELECT ${metadataFields} FROM product_media m WHERE ${scopeWhere} ORDER BY m.position FOR UPDATE`, key,
  );
  return rows;
}

async function compact(conn, key, images) {
  // Walking in ascending order moves each row down into a vacant position.
  for (const [index, image] of images.entries()) {
    const position = index + 1;
    if (image.position !== position) {
      await conn.execute(`UPDATE product_media SET position = ? WHERE ${scopeWhere} AND id = ?`,
        [position, ...key, image.id]);
    }
  }
}

async function rewriteOrder(conn, key, images) {
  // A permutation of five occupied slots has no legal spare slot. Stage
  // the bounded set on this connection and restore its IDs and original bytes.
  const [rows] = await conn.execute(
    `SELECT CAST(id AS CHAR) AS id, image_data AS imageData,
       CAST(created_at AS CHAR) AS createdAt, CAST(updated_at AS CHAR) AS updatedAt
     FROM product_media WHERE ${scopeWhere} FOR UPDATE`, key,
  );
  const staged = new Map(rows.map(row => [row.id, row]));
  if (staged.size !== images.length || images.some(image => !staged.has(image.id))) {
    throw new Error('Media changed while staging the reorder');
  }
  await conn.execute(`DELETE FROM product_media WHERE ${scopeWhere}`, key);
  for (const image of images) {
    const original = staged.get(image.id);
    await conn.execute(
      `INSERT INTO product_media (id, tenant_id, store_id, product_id, position, content_type,
         image_data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [image.id, ...key, image.position, image.contentType, original.imageData, original.createdAt, original.updatedAt],
    );
  }
}

export function registerProductMedia(app, db, { productPath, authorize, validId, mutate, audit }) {
  const path = `${productPath}/media`;
  const imagePath = `${path}/:mediaId`;
  const imageId = (req, res, next) => {
    if (!validId(req.params.mediaId)) return fail(res, 400, 'Invalid image ID');
    next();
  };
  const rawImage = express.raw({ type: imageMimeTypes, limit: '5mb' });

  async function read(req, res, binary = false) {
    const { tenantId, storeId, productId, mediaId } = req.params;
    const [rows] = await db.execute(
      `SELECT CAST(p.id AS CHAR) AS scopedProductId,
         ${binary ? 'm.content_type AS contentType, m.image_data AS imageData' : metadataFields}
       FROM tenant_memberships tm
       JOIN tenants t ON t.id = tm.tenant_id AND t.status = 'active'
       JOIN users u ON u.id = tm.user_id AND u.status = 'active'
       LEFT JOIN products p ON p.tenant_id = tm.tenant_id AND p.store_id = ? AND p.id = ?
       LEFT JOIN product_media m ON m.tenant_id = p.tenant_id AND m.store_id = p.store_id AND m.product_id = p.id
         ${binary ? 'AND m.id = ?' : ''}
       WHERE tm.tenant_id = ? AND tm.user_id = ?
       ORDER BY m.position`,
      [storeId, productId, ...(binary ? [mediaId] : []), tenantId, req.user.id],
    );
    if (!rows.length) return fail(res, 403, 'Active tenant membership required');
    if (rows[0].scopedProductId === null) return fail(res, 404, 'Product not found');
    if (binary) {
      const { contentType, imageData } = rows[0];
      if (imageData === null) return fail(res, 404, 'Image not found');
      return res.set({
        'Content-Type': contentType, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      }).send(imageData);
    }
    res.json(gallery(rows.filter(row => row.id !== null)));
  }

  function write(req, res, operation) {
    const { tenantId, storeId, productId } = req.params;
    return mutate(req, res, async (conn, scope) => {
      try {
        return await operation(conn, [tenantId, storeId, productId], scope);
      } catch (error) {
        const message = error.sqlMessage ?? error.message;
        if (error.code === 'ER_DUP_ENTRY' && /\buq_product_media_scope_position['`]/i.test(message)) {
          return reject(409, 'Image position conflict');
        }
        if (error.code === 'ER_NO_REFERENCED_ROW_2' && /\bCONSTRAINT `fk_product_media_product` FOREIGN KEY\b/i.test(message)) {
          return reject(404, 'Product not found');
        }
        throw error;
      }
    });
  }

  async function upload(req, res, replacing) {
    if (!imageMimeTypes.includes(req.get('content-type')?.split(';')[0].toLowerCase())) {
      return fail(res, 415, 'Choose a JPEG, PNG or WebP image');
    }
    if (!Buffer.isBuffer(req.body) || !req.body.length) return fail(res, 400, 'Image body is required');
    let bytes;
    try {
      bytes = await productWebp(req.body, req.get('content-type'));
    } catch {
      return fail(res, 400, 'Invalid or unsupported image');
    }
    if (!bytes) return fail(res, 400, 'Image format, animation or size is unsupported');

    const { productId, mediaId } = req.params;
    return write(req, res, async (conn, key, scope) => {
      const images = await mediaRows(conn, key);
      const contentType = 'image/webp';
      let id, position;
      if (replacing) {
        const existing = images.find(image => image.id === mediaId);
        if (!existing) return reject(404, 'Image not found');
        ({ id, position } = existing);
        await conn.execute(
          `UPDATE product_media SET content_type = ?, image_data = ? WHERE ${scopeWhere} AND id = ?`,
          [contentType, bytes, ...key, id],
        );
      } else {
        if (images.length >= maxImages) return reject(409, 'Product already has five images');
        position = (images.at(-1)?.position ?? 0) + 1;
        if (position > maxImages) {
          await compact(conn, key, images);
          position = images.length + 1;
        }
        await conn.execute(
          'INSERT INTO product_media (tenant_id, store_id, product_id, position, content_type, image_data) VALUES (?, ?, ?, ?, ?, ?)',
          [...key, position, contentType, bytes],
        );
        const [[inserted]] = await conn.execute('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id');
        id = inserted.id;
      }
      await audit(conn, scope, productId, replacing ? 'product_media_replaced' : 'product_media_uploaded', { mediaId: id });
      const image = imageMetadata({ id, position, contentType, byteLength: bytes.length });
      return { status: replacing ? 200 : 201, body: { image, primaryImageId: images[0]?.id ?? id } };
    });
  }

  app.get(path, ...authorize, (req, res) => read(req, res));
  app.get(imagePath, ...authorize, imageId, (req, res) => read(req, res, true));
  app.post(path, ...authorize, rawImage, (req, res) => upload(req, res, false));
  app.put(imagePath, ...authorize, imageId, rawImage, (req, res) => upload(req, res, true));

  app.patch(`${path}/order`, ...authorize, (req, res) => {
    const { imageIds } = req.body ?? {};
    if (!Array.isArray(imageIds) || Object.keys(req.body).length !== 1 || imageIds.length > maxImages
      || !imageIds.every(validId) || new Set(imageIds).size !== imageIds.length) {
      return fail(res, 400, 'Provide the complete ordered list of image IDs');
    }
    return write(req, res, async (conn, key, scope) => {
      const images = await mediaRows(conn, key);
      const byId = new Map(images.map(image => [image.id, image]));
      if (images.length !== imageIds.length || imageIds.some(id => !byId.has(id))) {
        return reject(400, 'Image IDs must match the product gallery');
      }
      const ordered = imageIds.map((id, index) => ({ ...byId.get(id), position: index + 1 }));
      if (ordered.some((image, index) => image.id !== images[index].id || image.position !== images[index].position)) {
        await rewriteOrder(conn, key, ordered);
        await audit(conn, scope, req.params.productId, 'product_media_reordered', { imageIds });
      }
      return { status: 200, body: gallery(ordered) };
    });
  });

  app.delete(imagePath, ...authorize, imageId, (req, res) => write(req, res, async (conn, key, scope) => {
    const { productId, mediaId } = req.params;
    const images = await mediaRows(conn, key);
    if (!images.some(image => image.id === mediaId)) return reject(404, 'Image not found');
    await conn.execute(`DELETE FROM product_media WHERE ${scopeWhere} AND id = ?`, [...key, mediaId]);
    await compact(conn, key, images.filter(image => image.id !== mediaId));
    await audit(conn, scope, productId, 'product_media_deleted', { mediaId });
    return { status: 204 };
  }));
}
