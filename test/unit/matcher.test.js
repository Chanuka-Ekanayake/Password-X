import test from 'node:test';
import assert from 'node:assert/strict';
import { globToRegExp, defaultPatternFor, matchSite, matchSites, orderCredentials } from '../../src/background/matcher.js';

const site = (over) => ({ id: over.urlPattern, enabled: true, credentials: [], ...over });

test('globToRegExp escapes regex metacharacters', () => {
  const re = globToRegExp('https://a.com/');
  assert.ok(re.test('https://a.com/'));
  assert.ok(!re.test('https://axcom/'), 'the dot must not be a wildcard');
  assert.ok(globToRegExp('https://a.com/?x=1').test('https://a.com/?x=1'), 'literal ? + = survive');
  assert.ok(globToRegExp('https://a.com/a+b(c)[d]').test('https://a.com/a+b(c)[d]'));
});

test('globToRegExp is anchored at both ends', () => {
  const re = globToRegExp('https://a.com/*');
  assert.ok(re.test('https://a.com/login'));
  assert.ok(!re.test('https://evil.com/?x=https://a.com/'), 'must not match mid-string');
  assert.ok(!re.test('https://evil.com/https://a.com/x'));
  assert.ok(!re.test('http://a.com/login'), 'scheme is part of the pattern');
});

test('globToRegExp turns * into a wildcard', () => {
  assert.ok(globToRegExp('https://*.a.com/*').test('https://login.a.com/x'));
  assert.ok(!globToRegExp('https://*.a.com/*').test('https://a.com.evil.net/x'));
});

test('defaultPatternFor strips path, query and hash and keeps the port', () => {
  assert.equal(defaultPatternFor('https://a.com/x/y?z=1#f'), 'https://a.com/*');
  assert.equal(defaultPatternFor('http://localhost:8711/login.html'), 'http://localhost:8711/*');
});

test('matchSite prefers the most specific pattern', () => {
  const sites = [site({ urlPattern: 'https://a.com/*' }), site({ urlPattern: 'https://a.com/admin/*' })];
  assert.equal(matchSite(sites, 'https://a.com/admin/login').urlPattern, 'https://a.com/admin/*');
  assert.equal(matchSite(sites, 'https://a.com/login').urlPattern, 'https://a.com/*');
});

test('matchSite skips disabled sites and returns null on no match', () => {
  const sites = [site({ urlPattern: 'https://a.com/*', enabled: false })];
  assert.equal(matchSite(sites, 'https://a.com/login'), null);
  assert.equal(matchSite([], 'https://a.com/login'), null);
  assert.equal(matchSite([site({ urlPattern: 'https://a.com/*' })], 'https://b.com/'), null);
});

test('matchSite survives a malformed pattern', () => {
  const sites = [site({ urlPattern: 'https://a.com/[' }), site({ urlPattern: 'https://a.com/*' })];
  assert.equal(matchSite(sites, 'https://a.com/x').urlPattern, 'https://a.com/*');
});

test('orderCredentials puts the most recent success first, then priority', () => {
  const creds = [
    { id: 'c', priority: 2, lastSuccessAt: null },
    { id: 'a', priority: 0, lastSuccessAt: null },
    { id: 'b', priority: 1, lastSuccessAt: 100 },
    { id: 'd', priority: 3, lastSuccessAt: 500 },
  ];
  const snapshot = JSON.stringify(creds);

  assert.deepEqual(orderCredentials(creds).map((c) => c.id), ['d', 'b', 'a', 'c']);
  assert.equal(JSON.stringify(creds), snapshot, 'input array is not mutated');
});

test('orderCredentials copes with an empty list', () => {
  assert.deepEqual(orderCredentials([]), []);
});

test('instances: equally specific matches are all returned, most recently picked first', () => {
  const a = site({ id: 'a', urlPattern: 'http://localhost:5000/*', instance: 'Dev DB' });
  const b = site({ id: 'b', urlPattern: 'http://localhost:5000/*', instance: 'QA DB', pickedAt: 20 });
  const other = site({ id: 'o', urlPattern: 'http://localhost:*' });
  const sameLength = site({ id: 's', urlPattern: 'http://LOCALHOST:5000/*', pickedAt: 99 });
  const url = 'http://localhost:5000/login';
  assert.deepEqual(matchSites([a, b, other], url).map((s) => s.id), ['b', 'a'], 'the less specific site is not an instance');
  assert.equal(matchSite([a, b, other], url).id, 'b', 'the picked instance is the one used');
  assert.equal(matchSite([a, { ...b, pickedAt: undefined }], url).id, 'a', 'nothing picked: first stored wins, as before');
  const tie = [a, site({ id: 't', urlPattern: 'http://localhost:5000/*/*', pickedAt: 99 })];
  assert.deepEqual(matchSites(tie, 'http://localhost:5000/x/login').map((s) => s.id), ['a'], 'a different pattern of equal length is not an instance');
  assert.deepEqual(matchSites([a, sameLength], url).map((s) => s.id), ['s', 'a'], 'instance grouping ignores case');
});

test('patterns match case-insensitively, so a hand-typed host in capitals still matches', () => {
  assert.ok(globToRegExp('http://MyAppServer/HRM/*').test('http://myappserver/HRM/login'));
});
