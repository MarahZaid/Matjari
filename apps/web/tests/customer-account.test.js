import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformWithOxc } from 'vite';
import { AuthContext } from '../src/auth/context.js';
import { loadAccountSection, saveAddress, savePhone } from '../src/customer/account.js';
import { shoppingApi } from '../src/services/shopping.js';

const id = '9007199254740993';
const address = {
  id, label: 'Home', recipientName: 'Test Customer', line1: 'Main Street',
  line2: 'Floor 2', city: 'Gaza', country: 'Palestine', postalCode: '00123', isDefault: true
};
const profile = { fullName: 'Test Customer', email: 'customer@example.test', phone: null };

function mockRequests(t, replies) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer test');
    calls.push([options.method ?? 'GET', url, options.body && JSON.parse(options.body)]);
    const response = replies.shift();
    assert.ok(response, 'Unexpected request');
    return response;
  });
  return calls;
}

async function load(section) {
  let result;
  await loadAccountSection('test', section, new AbortController().signal, value => { result = value; });
  return result;
}

test('profile loads without a customer row and phone PATCH uses the returned profile', async t => {
  const updated = { ...profile, phone: '+970599123456' };
  const calls = mockRequests(t, [
    Response.json({ profile }), Response.json({ profile: updated }), Response.json({ profile })
  ]);
  assert.deepEqual(await load('profile'), { data: profile });
  assert.deepEqual(await savePhone('test', '  +970599123456  '), updated);
  assert.deepEqual(await savePhone('test', '  '), profile);
  assert.deepEqual(calls, [
    ['GET', '/api/customer/profile', undefined],
    ['PATCH', '/api/customer/profile', { phone: updated.phone }],
    ['PATCH', '/api/customer/profile', { phone: null }]
  ]);
});

test('PUT retains optional fields and string IDs, clearing only explicit blanks', async t => {
  const calls = mockRequests(t, [Response.json({ address }), Response.json({ address })]);
  const fields = new FormData();
  fields.set('city', '  Nablus ');
  await saveAddress('test', address, fields);
  assert.deepEqual(calls[0], ['PUT', '/api/customer/addresses/' + id, {
    label: 'Home', recipientName: 'Test Customer', line1: 'Main Street', line2: 'Floor 2',
    city: 'Nablus', country: 'Palestine', postalCode: '00123'
  }]);
  fields.set('line2', '');
  await saveAddress('test', address, fields);
  assert.equal(calls[1][2].line2, null);
  assert.equal(calls[1][2].postalCode, '00123');
});

test('invalid phone, required fields and oversized postal codes never reach fetch', async t => {
  const calls = mockRequests(t, []);
  await assert.rejects(savePhone('test', '---12'), /five digits/);
  await assert.rejects(saveAddress('test', null, new FormData()), /recipient name/);
  const fields = new FormData();
  fields.set('postalCode', 'a'.repeat(31));
  await assert.rejects(saveAddress('test', address, fields), /postal code/);
  assert.equal(calls.length, 0);
});

test('first address default comes from the server, never from the POST body', async t => {
  const calls = mockRequests(t, [Response.json({ address }, { status: 201 })]);
  const fields = new FormData();
  for (const [key, value] of Object.entries(address)) fields.set(key, value);
  assert.deepEqual(await saveAddress('test', null, fields), address);
  assert.deepEqual(calls[0].slice(0, 2), ['POST', '/api/customer/addresses']);
  assert.equal('id' in calls[0][2], false);
  assert.equal('isDefault' in calls[0][2], false);
});

test('default switch and 204 deletion use scoped routes and reload server selection', async t => {
  const second = { ...address, id: '9007199254740994' };
  const switched = [second, { ...address, isDefault: false }];
  const calls = mockRequests(t, [
    Response.json({ address: second }), Response.json({ addresses: switched }),
    new Response(null, { status: 204 }), Response.json({ addresses: [address] })
  ]);
  await shoppingApi.setDefaultAddress('test', second.id);
  assert.deepEqual(await load('addresses'), { data: switched });
  assert.equal(await shoppingApi.deleteAddress('test', second.id), undefined);
  assert.deepEqual(await load('addresses'), { data: [address] });
  assert.deepEqual(calls[0], ['PUT', '/api/customer/addresses/' + second.id + '/default', undefined]);
  assert.deepEqual(calls[2], ['DELETE', '/api/customer/addresses/' + second.id, undefined]);
});

test('profile and address authorization errors are safe and distinct', async t => {
  mockRequests(t, [401, 403].map(status => Response.json({ error: 'internal' }, { status })));
  assert.match((await load('profile')).error, /sign in again/);
  assert.match((await load('addresses')).error, /Customer access/);
});

test('a superseded session cannot publish late data or errors', async t => {
  const old = new AbortController();
  const pending = Promise.withResolvers();
  mockRequests(t, [pending.promise, Response.json({ addresses: [] }), Response.json({}, { status: 403 })]);
  const publish = t.mock.fn();
  const stale = loadAccountSection('test', 'addresses', old.signal, publish);
  old.abort();
  assert.deepEqual(await load('addresses'), { data: [] });
  pending.resolve(Response.json({ addresses: [address] }));
  await stale;
  await loadAccountSection('test', 'profile', old.signal, publish);
  assert.equal(publish.mock.callCount(), 0);
});

test('account renders loading, profile, empty, default and full form states without a server', async () => {
  const url = new URL('../src/customer/ApiAccount.jsx', import.meta.url);
  const source = await readFile(url, 'utf8');
  const { code } = await transformWithOxc(source, url.pathname, { jsx: { runtime: 'automatic' } });
  const hook = registerHooks({
    load(target, context, next) {
      if (target === url.href) return { shortCircuit: true, format: 'module', source: code };
      return next(target, context);
    }
  });
  try {
    const { default: Account, Profile, AddressBook } = await import(url.href);
    const render = (component, props) => renderToStaticMarkup(createElement(component, props));
    const initial = render(AuthContext.Provider, { value: { token: 'test' }, children: createElement(Account) });
    assert.match(initial, /Loading profile/);
    assert.match(initial, /Loading addresses/);
    assert.match(render(Profile, { profile }), /customer@example.test/);
    assert.match(render(AddressBook, { addresses: [] }), /No addresses added/);
    const saved = render(AddressBook, { addresses: [address] });
    assert.match(saved, /Home \(Default\)/);
    assert.match(saved, /name="line2"/);
    assert.match(saved, /name="postalCode"/);
    assert.doesNotMatch(saved, /Set as default/);
    assert.match(render(AddressBook, { addresses: [{ ...address, isDefault: false }] }), /Set as default/);
  } finally {
    hook.deregister();
  }
});
