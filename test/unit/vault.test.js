import test from 'node:test';
import assert from 'node:assert/strict';
import '../../src/shared/constants.js';
import { createVault } from '../../src/background/vault.js';

const { AP_DEFAULTS } = globalThis;

// Mimics the chrome.storage.local surface the vault is given: get(keys) resolves
// only the keys that exist, set(obj) merges, remove(keys) deletes.
function fakeArea(seed = {}) {
  const data = { ...seed };
  return {
    data,
    async get(keys) {
      if (keys == null) return { ...data };
      const out = {};
      for (const k of [].concat(keys)) if (k in data) out[k] = data[k];
      return out;
    },
    async set(obj) {
      Object.assign(data, obj);
    },
    async remove(keys) {
      for (const k of [].concat(keys)) delete data[k];
    },
  };
}

test('first load seeds defaults and persists them', async () => {
  const area = fakeArea();
  const vault = createVault(area);
  const all = await vault.loadAll();

  assert.equal(all.version, AP_DEFAULTS.version);
  assert.deepEqual(all.sites, []);
  assert.deepEqual(all.log, []);
  assert.equal(all.settings.globalEnabled, true);
  assert.equal(all.settings.maxAttempts, AP_DEFAULTS.settings.maxAttempts);
  assert.equal(area.data.version, AP_DEFAULTS.version, 'defaults written back to storage');
});

test('setSettings patches and keeps unspecified keys', async () => {
  const vault = createVault(fakeArea());
  const s = await vault.setSettings({ maxAttempts: 7 });
  assert.equal(s.maxAttempts, 7);
  assert.equal(s.learnCredentials, true);
  assert.equal((await vault.getSettings()).maxAttempts, 7);
});

test('upsertSite assigns an id and the site defaults', async () => {
  const vault = createVault(fakeArea());
  const site = await vault.upsertSite({ label: 'A', urlPattern: 'https://a.com/*' });

  assert.ok(site.id);
  assert.equal(site.enabled, AP_DEFAULTS.site.enabled);
  assert.equal(site.autoSubmit, AP_DEFAULTS.site.autoSubmit);
  assert.equal(site.failover, AP_DEFAULTS.site.failover);
  assert.equal(site.maxAttempts, AP_DEFAULTS.site.maxAttempts);
  assert.deepEqual(site.credentials, []);
  assert.deepEqual(await vault.listSites(), [site]);
  assert.deepEqual(await vault.getSite(site.id), site);
});

test('upsertSite on an existing id patches without dropping credentials', async () => {
  const vault = createVault(fakeArea());
  const site = await vault.upsertSite({ label: 'A', urlPattern: 'https://a.com/*' });
  await vault.upsertCredential(site.id, { username: 'u', password: 'p' });

  const patched = await vault.upsertSite({ id: site.id, label: 'Renamed', autoSubmit: false });
  assert.equal(patched.id, site.id);
  assert.equal(patched.label, 'Renamed');
  assert.equal(patched.autoSubmit, false);
  assert.equal(patched.urlPattern, 'https://a.com/*');
  assert.equal(patched.credentials.length, 1);
  assert.equal((await vault.listSites()).length, 1);
});

test('upsertCredential assigns incrementing priority, then patches in place', async () => {
  const vault = createVault(fakeArea());
  const site = await vault.upsertSite({ urlPattern: 'https://a.com/*' });

  const a = await vault.upsertCredential(site.id, { username: 'a', password: '1' });
  const b = await vault.upsertCredential(site.id, { username: 'b', password: '2' });
  assert.equal(a.priority, 0);
  assert.equal(b.priority, 1);
  assert.notEqual(a.id, b.id);

  const edited = await vault.upsertCredential(site.id, { id: a.id, password: 'x' });
  assert.equal(edited.id, a.id);
  assert.equal(edited.username, 'a');
  assert.equal(edited.password, 'x');
  assert.equal((await vault.getSite(site.id)).credentials.length, 2);
});

test('deleteCredential leaves the other credentials intact', async () => {
  const vault = createVault(fakeArea());
  const site = await vault.upsertSite({ urlPattern: 'https://a.com/*' });
  const a = await vault.upsertCredential(site.id, { username: 'a', password: '1' });
  await vault.upsertCredential(site.id, { username: 'b', password: '2' });

  await vault.deleteCredential(site.id, a.id);
  const creds = (await vault.getSite(site.id)).credentials;
  assert.deepEqual(creds.map((c) => c.username), ['b']);
});

test('deleteSite removes only that site', async () => {
  const vault = createVault(fakeArea());
  const a = await vault.upsertSite({ urlPattern: 'https://a.com/*' });
  await vault.upsertSite({ urlPattern: 'https://b.com/*' });
  await vault.deleteSite(a.id);

  assert.equal(await vault.getSite(a.id), null);
  assert.equal((await vault.listSites()).length, 1);
});

test('reorderCredentials rewrites priority to match the given order', async () => {
  const vault = createVault(fakeArea());
  const site = await vault.upsertSite({ urlPattern: 'https://a.com/*' });
  const a = await vault.upsertCredential(site.id, { username: 'a', password: '1' });
  const b = await vault.upsertCredential(site.id, { username: 'b', password: '2' });
  const c = await vault.upsertCredential(site.id, { username: 'c', password: '3' });

  await vault.reorderCredentials(site.id, [c.id, a.id, b.id]);
  const creds = (await vault.getSite(site.id)).credentials;
  assert.deepEqual(creds.map((x) => [x.username, x.priority]), [['c', 0], ['a', 1], ['b', 2]]);
});

test('stampCredential records success and failure times', async () => {
  const vault = createVault(fakeArea());
  const site = await vault.upsertSite({ urlPattern: 'https://a.com/*' });
  const a = await vault.upsertCredential(site.id, { username: 'a', password: '1' });

  await vault.stampCredential(site.id, a.id, true);
  let cred = (await vault.getSite(site.id)).credentials[0];
  assert.ok(cred.lastSuccessAt > 0);
  assert.equal(cred.lastFailAt, null);

  await vault.stampCredential(site.id, a.id, false);
  cred = (await vault.getSite(site.id)).credentials[0];
  assert.ok(cred.lastFailAt > 0);
  assert.ok(cred.lastSuccessAt > 0, 'a later failure does not erase the last success');
});

test('appendLog caps at AP_DEFAULTS.LOG_LIMIT and keeps the newest', async () => {
  const vault = createVault(fakeArea());
  for (let i = 0; i < AP_DEFAULTS.LOG_LIMIT + 25; i++) await vault.appendLog({ event: 'e', detail: String(i) });

  const { log } = await vault.loadAll();
  assert.equal(log.length, AP_DEFAULTS.LOG_LIMIT);
  assert.equal(log.at(-1).detail, String(AP_DEFAULTS.LOG_LIMIT + 24));
  assert.ok(log[0].at > 0);

  await vault.clearLog();
  assert.deepEqual((await vault.loadAll()).log, []);
});

test('exportJson round-trips through importJson replace', async () => {
  const vault = createVault(fakeArea());
  const site = await vault.upsertSite({ label: 'A', urlPattern: 'https://a.com/*' });
  await vault.upsertCredential(site.id, { username: 'a', password: '1' });
  const json = await vault.exportJson();

  const fresh = createVault(fakeArea());
  const res = await fresh.importJson(json, 'replace');
  assert.equal(res.sites, 1);
  assert.deepEqual(await fresh.listSites(), await vault.listSites());
});

test('importJson replace drops the sites that were there', async () => {
  const vault = createVault(fakeArea());
  await vault.upsertSite({ label: 'old', urlPattern: 'https://old.com/*' });
  await vault.importJson(JSON.stringify({ version: 1, sites: [{ id: 'n1', label: 'new', urlPattern: 'https://new.com/*' }] }), 'replace');

  const sites = await vault.listSites();
  assert.deepEqual(sites.map((s) => s.label), ['new']);
});

test('importJson merge keeps existing sites and adds new ones', async () => {
  const vault = createVault(fakeArea());
  const kept = await vault.upsertSite({ label: 'old', urlPattern: 'https://old.com/*' });
  const payload = JSON.stringify({
    version: 1,
    sites: [
      { id: kept.id, label: 'should not overwrite', urlPattern: 'https://old.com/*' },
      { id: 'n1', label: 'new', urlPattern: 'https://new.com/*' },
    ],
  });

  const res = await vault.importJson(payload, 'merge');
  assert.equal(res.sites, 1);
  const sites = await vault.listSites();
  assert.deepEqual(sites.map((s) => s.label), ['old', 'new']);
});

test('importJson rejects malformed input', async () => {
  const vault = createVault(fakeArea());
  await assert.rejects(() => vault.importJson('{nope', 'replace'), Error);
  await assert.rejects(() => vault.importJson('{"version":1}', 'replace'), Error);
  assert.deepEqual(await vault.listSites(), []);
});
