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

test('first load returns defaults without writing - nothing to save yet, and no write to race', async () => {
  const area = fakeArea();
  const vault = createVault(area);
  const all = await vault.loadAll();

  assert.equal(all.version, AP_DEFAULTS.version);
  assert.deepEqual(all.sites, []);
  assert.deepEqual(all.log, []);
  assert.equal(all.settings.globalEnabled, true);
  assert.equal(all.settings.maxAttempts, AP_DEFAULTS.settings.maxAttempts);
  assert.deepEqual(area.data, {}, 'a read never writes on a fresh install');
  await createVault(area).setSettings({ toastEnabled: false });
  assert.equal(area.data.version, AP_DEFAULTS.version, 'the first real change saves the whole document');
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

test('concurrent mutations are serialised - none of them is lost', async () => {
  // Real chrome.storage hands back copies, so an unqueued read-modify-write
  // interleaving drops all but the last writer's change.
  const area = fakeArea();
  const cloning = { ...area, get: async (k) => structuredClone(await area.get(k)) };
  const vault = createVault(cloning);
  await Promise.all(Array.from({ length: 5 }, (_, i) => vault.appendLog({ event: `e${i}` })));
  assert.equal((await vault.loadAll()).log.length, 5);
});

// --- Upgrades: data saved by an older version must load, unchanged in meaning ---

test('old data is migrated in place: missing fields filled, nothing dropped, written back', async () => {
  const area = fakeArea({
    version: 1,
    settings: { retryDelayMs: 2500 },
    sites: [{ id: 's1', label: 'Old', urlPattern: 'https://old.com/*', credentials: [{ id: 'c1', username: 'u', password: 'p' }], custom: 'kept' }],
    log: [],
  });
  const all = await createVault(area).loadAll();
  assert.equal(all.version, AP_DEFAULTS.version);
  const [s] = all.sites;
  assert.equal(s.custom, 'kept', 'unknown fields survive an upgrade');
  assert.equal(s.enabled, true);
  assert.deepEqual(s.fieldHints, { user: null, pass: null, submit: null });
  assert.equal(s.credentials[0].password, 'p');
  assert.equal(s.credentials[0].priority, 0);
  assert.equal(all.settings.retryDelayMs, 2500, 'the user\'s settings win over new defaults');
  assert.equal(area.data.version, AP_DEFAULTS.version, 'the upgrade is persisted');
});

test('data from a NEWER version is never rewritten by an older build', async () => {
  const future = { version: AP_DEFAULTS.version + 1, settings: {}, sites: [{ id: 'x', future: true }], log: [] };
  const area = fakeArea(structuredClone(future));
  await createVault(area).loadAll();
  assert.deepEqual(area.data.sites, future.sites);
  assert.equal(area.data.version, future.version);
});

test('importJson upgrades an old-version backup as it imports it', async () => {
  const vault = createVault(fakeArea());
  await vault.importJson(JSON.stringify({ version: 1, sites: [{ id: 'n1', label: 'x', urlPattern: 'https://x/*', credentials: [{ username: 'u', password: 'p' }] }] }), 'merge');
  const [s] = await vault.listSites();
  assert.ok(s.credentials[0].id, 'credentials get ids');
  assert.equal(s.autoSubmit, true);
});

// --- CSV ---

test('exportCsv -> importCsv replace reproduces sites and chains', async () => {
  const vault = createVault(fakeArea());
  const site = await vault.upsertSite({ label: 'HRM', instance: 'QA', urlPattern: 'http://localhost/HRM/*' });
  await vault.upsertCredential(site.id, { username: 'a', password: '=1,"x"' });
  await vault.upsertCredential(site.id, { username: 'b', password: ' 2 ' });
  const csv = await vault.exportCsv();

  const fresh = createVault(fakeArea());
  const res = await fresh.importCsv(csv, 'replace');
  assert.deepEqual(res, { sites: 1, added: 2, updated: 0, errors: [] });
  const [s] = await fresh.listSites();
  assert.deepEqual([s.label, s.instance, s.urlPattern], ['HRM', 'QA', 'http://localhost/HRM/*']);
  assert.deepEqual(s.credentials.map((c) => [c.username, c.password]), [['a', '=1,"x"'], ['b', ' 2 ']]);
});

test('importCsv merge updates known usernames, adds new ones, and keeps everything else', async () => {
  const vault = createVault(fakeArea());
  const site = await vault.upsertSite({ label: 'HRM', instance: 'QA', urlPattern: 'http://localhost/HRM/*' });
  await vault.upsertCredential(site.id, { username: 'Admin', password: 'old', lastSuccessAt: 5 });
  await vault.upsertSite({ label: 'Untouched', urlPattern: 'https://u/*' });

  const csv = 'url,instance,username,password\r\nhttp://localhost/HRM/*,qa,admin,new\r\nhttp://localhost/HRM/*,qa,second,p2\r\nhttp://localhost/HRM/*,Dev,dev,p3\r\n';
  const res = await vault.importCsv(csv, 'merge');
  assert.deepEqual(res, { sites: 1, added: 2, updated: 1, errors: [] });

  const sites = await vault.listSites();
  assert.equal(sites.length, 3, 'the Dev instance is a new site; Untouched stays');
  const hrm = sites.find((s) => s.id === site.id);
  assert.deepEqual(hrm.credentials.map((c) => [c.username, c.password]), [['Admin', 'new'], ['second', 'p2']]);
  assert.equal(hrm.credentials[0].lastSuccessAt, 5, 'history of an updated credential is kept');
});

test('importCsv with only bad rows writes nothing and says why', async () => {
  const vault = createVault(fakeArea());
  await vault.upsertSite({ label: 'keep', urlPattern: 'https://k/*' });
  await assert.rejects(() => vault.importCsv('url,username,password\r\nnope,u,p\r\n', 'replace'), /line 2/);
  assert.equal((await vault.listSites()).length, 1, 'a failed replace must not wipe the vault');
});
