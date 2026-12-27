import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionTone, auditSummary, storeChangedFieldSummary } from '../src/admin/auditDetails.js';

test('audit store edits show only allowlisted field names', () => {
  const log = {entityType:'store', action:'store_updated', details:{fields:['name','description','password','storeCategoryId','name',null], name:'private name', description:'private text'}};
  assert.equal(storeChangedFieldSummary(log),'Changed: name, description, storeCategoryId');
  assert.equal(storeChangedFieldSummary({...log,entityType:'user'}),'');
  assert.equal(storeChangedFieldSummary({...log,action:'status_changed'}),'');
  assert.equal(storeChangedFieldSummary({...log,details:{fields:'not an array'}}),'');
});

test('audit summaries describe category edits without exposing other details', () => {
  const log = { entityType:'product_category', action:'product_category_updated', details:{ storeId:'45', changedFields:['name','password'], note:'private' } };
  assert.equal(auditSummary(log), 'Changed: name. Store #45');
  assert.equal(auditSummary({ ...log, details:{ storeId:'<b>' } }), '');
  assert.equal(auditSummary({ entityType:'user', action:'status_changed', details:{ storeId:'45' } }), '');
  assert.equal(auditSummary({ entityType:'toString', details:{ storeId:'45' } }), '');
});

test('audit summaries describe product edits and stock changes in numbers only', () => {
  const product = (action, details) => auditSummary({ entityType:'product', action, details });
  assert.equal(product('product_updated', { storeId:'45', changedFields:['price','active','secret'], price:'9.99' }), 'Changed: price, active. Store #45');
  assert.equal(product('inventory_adjusted', { storeId:'45', quantityDelta:4, beforeOnHand:8, afterOnHand:12, note:'private' }), 'Stock +4 (8 to 12). Store #45');
  assert.equal(product('inventory_adjusted', { quantityDelta:-3 }), 'Stock -3');
  assert.equal(product('inventory_adjusted', { quantityDelta:'4 private' }), '');
  assert.equal(product('product_created', { storeId:'45', initialQuantity:0 }), 'Starting stock 0. Store #45');
  assert.equal(product('product_media_uploaded', { storeId:'45' }), 'Store #45');
  assert.equal(product('product_deleted', undefined), '');
});

test('audit actions that remove access or records are marked as such', () => {
  assert.equal(actionTone({ action:'product_deleted' }), 'bad');
  assert.equal(actionTone({ action:'status_changed', details:{ to:'suspended' } }), 'bad');
  assert.equal(actionTone({ action:'status_changed', details:{ to:'active' } }), 'good');
  assert.equal(actionTone({ action:'product_updated', details:{} }), 'info');
});
