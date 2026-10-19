import test from 'node:test';
import assert from 'node:assert/strict';
import { diffCredentials } from '../../src/background/learning.js';

const site = {
  id: 's1',
  credentials: [
    { id: 'c0', username: 'alice@test.local', password: 'old-pass' },
    { id: 'c1', username: 'bob', password: 'bob-pass' },
  ],
};

test('blank username or password is a no-op', () => {
  assert.deepEqual(diffCredentials(site, { username: '', password: 'x' }), { kind: 'none' });
  assert.deepEqual(diffCredentials(site, { username: '   ', password: 'x' }), { kind: 'none' });
  assert.deepEqual(diffCredentials(site, { username: 'alice@test.local', password: '' }), { kind: 'none' });
  assert.deepEqual(diffCredentials(site, {}), { kind: 'none' });
});

test('an exact match is a no-op', () => {
  assert.deepEqual(diffCredentials(site, { username: 'alice@test.local', password: 'old-pass' }), { kind: 'none' });
});

test('a known username with a new password is an update carrying the previous password', () => {
  assert.deepEqual(diffCredentials(site, { username: 'alice@test.local', password: 'new-pass' }), {
    kind: 'update',
    credentialId: 'c0',
    previousPassword: 'old-pass',
    username: 'alice@test.local',
  });
});

test('an unknown username is an add', () => {
  assert.deepEqual(diffCredentials(site, { username: 'carol', password: 'pw' }), {
    kind: 'add',
    credential: { username: 'carol', password: 'pw' },
  });
});

test('username comparison ignores case and surrounding whitespace', () => {
  assert.deepEqual(diffCredentials(site, { username: '  ALICE@Test.Local ', password: 'old-pass' }), { kind: 'none' });
  assert.equal(diffCredentials(site, { username: ' BOB ', password: 'other' }).kind, 'update');
  // The stored form is trimmed on the way in too.
  assert.deepEqual(diffCredentials(site, { username: ' carol ', password: 'pw' }).credential, { username: 'carol', password: 'pw' });
});

test('password comparison is exact', () => {
  assert.equal(diffCredentials(site, { username: 'bob', password: 'BOB-PASS' }).kind, 'update');
  assert.equal(diffCredentials(site, { username: 'bob', password: 'bob-pass ' }).kind, 'update');
});

test('a site with no credentials yields add', () => {
  assert.equal(diffCredentials({ id: 's2', credentials: [] }, { username: 'a', password: 'b' }).kind, 'add');
  assert.equal(diffCredentials({ id: 's2' }, { username: 'a', password: 'b' }).kind, 'add');
});
