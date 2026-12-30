import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const chrome = JSON.parse(readFileSync('src/manifest.chrome.json', 'utf8'));
const firefox = JSON.parse(readFileSync('src/manifest.firefox.json', 'utf8'));

/** Every path a manifest can point at, so a renamed file fails the build instead of the browser. */
function referencedPaths(m) {
  const paths = [];
  for (const cs of m.content_scripts ?? []) paths.push(...(cs.js ?? []), ...(cs.css ?? []));
  if (m.background?.service_worker) paths.push(m.background.service_worker);
  paths.push(...(m.background?.scripts ?? []));
  if (m.action?.default_popup) paths.push(m.action.default_popup);
  if (m.options_ui?.page) paths.push(m.options_ui.page);
  paths.push(...Object.values(m.icons ?? {}), ...Object.values(m.action?.default_icon ?? {}));
  return paths;
}

test('both manifests declare the same name and version', () => {
  assert.equal(chrome.version, firefox.version);
  assert.equal(chrome.name, firefox.name);
  assert.equal(chrome.manifest_version, 3);
  assert.equal(firefox.manifest_version, 3);
});

test('chrome uses a service worker, firefox uses background scripts', () => {
  assert.equal(chrome.background.service_worker, 'background/index.js');
  assert.deepEqual(firefox.background.scripts, ['background/index.js']);
  assert.equal(chrome.background.type, 'module');
  assert.equal(firefox.background.type, 'module');
  assert.ok(firefox.browser_specific_settings?.gecko?.id, 'firefox needs a gecko id');
});

test('every file both manifests reference exists under src/', () => {
  for (const [label, m] of [['chrome', chrome], ['firefox', firefox]]) {
    for (const p of referencedPaths(m)) {
      assert.ok(existsSync(join('src', p)), `${label} manifest references missing file: ${p}`);
    }
  }
});

test('content scripts load in dependency order with the contract first', () => {
  assert.deepEqual(chrome.content_scripts[0].js, [
    'shared/constants.js',
    'content/detect.js',
    'content/fill.js',
    'content/toast.js',
    'content/watch.js',
    'content/index.js',
  ]);
  assert.deepEqual(firefox.content_scripts[0].js, chrome.content_scripts[0].js);
});

test('the build emits a loadable manifest for both targets', () => {
  for (const target of ['chrome', 'firefox']) {
    const dir = join('dist', target);
    if (!existsSync(dir)) continue; // dist is only present after `node build.mjs`
    const built = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(built.version, chrome.version);
    assert.ok(!readdirSync(dir).includes('manifest.chrome.json'), 'source manifests must not ship');
    for (const p of referencedPaths(built)) {
      assert.ok(existsSync(join(dir, p)), `dist/${target} is missing ${p}`);
    }
  }
});

test('chrome has a fixed key, so the extension id - and with it the stored data - survives updates', () => {
  // Without "key", an unpacked extension's id comes from its folder path: unpacking an
  // update into a new folder makes a new, empty extension. Never remove or change it.
  assert.match(chrome.key ?? '', /^MIIB[A-Za-z0-9+/=]{300,}$/);
});
