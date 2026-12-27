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
  assert.equal(auditSummary({ entityType:'product', action:'product_created', details:{ storeId:'45' } }), '');
});

test('audit actions that remove access or records are marked as such', () => {
  assert.equal(actionTone({ action:'product_deleted' }), 'bad');
  assert.equal(actionTone({ action:'status_changed', details:{ to:'suspended' } }), 'bad');
  assert.equal(actionTone({ action:'status_changed', details:{ to:'active' } }), 'good');
  assert.equal(actionTone({ action:'product_updated', details:{} }), 'info');
});
