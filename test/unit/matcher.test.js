import test from 'node:test';
import assert from 'node:assert/strict';
import { globToRegExp, defaultPatternFor, matchSite, orderCredentials } from '../../src/background/matcher.js';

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
