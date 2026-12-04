import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storeChangedFieldSummary } from '../src/admin/auditDetails.js';

test('audit store edits show only allowlisted field names', () => {
  const log = {entityType:'store', action:'store_updated', details:{fields:['name','description','password','storeCategoryId','name',null], name:'private name', description:'private text'}};
  assert.equal(storeChangedFieldSummary(log),'Changed: name, description, storeCategoryId');
  assert.equal(storeChangedFieldSummary({...log,entityType:'user'}),'');
  assert.equal(storeChangedFieldSummary({...log,action:'status_changed'}),'');
  assert.equal(storeChangedFieldSummary({...log,details:{fields:'not an array'}}),'');
});
