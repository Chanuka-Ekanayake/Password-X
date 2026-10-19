// Guards the conventions that hold the three processes together. These are the rules
// that break silently at runtime rather than loudly at build time, which is exactly
// why they are worth a test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const srcFiles = walk('src');
const code = (f) => readFileSync(f, 'utf8');
const scripts = srcFiles.filter((f) => f.endsWith('.js'));
const contentScripts = scripts.filter((f) => relative('src', f).replace(/\\/g, '/').startsWith('content/'));
const constantsSrc = code('src/shared/constants.js');

test('the contract defines the three globals every process depends on', () => {
  for (const g of ['AP_API', 'AP_MSG', 'AP_DEFAULTS']) {
    assert.match(constantsSrc, new RegExp(`globalThis\\.${g}\\s*=`), `constants.js must define ${g}`);
  }
});

test('constants.js stays loadable as both a classic script and an ES module', () => {
  // It is loaded by the manifest as a classic content script AND side-effect imported by
  // the background and UI modules. Any import/export syntax breaks the content-script load.
  const stripped = constantsSrc.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(stripped, /^\s*(import|export)\s/m, 'constants.js must not use module syntax');
});

test('content scripts are classic scripts sharing the AP namespace', () => {
  assert.ok(contentScripts.length > 0, 'expected content scripts to exist');
  for (const f of contentScripts) {
    const stripped = code(f).replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(stripped, /^\s*(import|export)\s/m, `${f}: MV3 forbids ES modules in content scripts`);
    assert.match(stripped, /globalThis\.AP\b/, `${f}: must attach to the shared AP namespace`);
  }
});

test('browser APIs are reached only through the AP_API shim', () => {
  // A stray chrome.* call is the usual reason a feature works in Chrome and dies in Firefox.
  for (const f of scripts) {
    if (f.endsWith(join('shared', 'constants.js'))) continue;
    const stripped = code(f).replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(stripped, /(?<![\w.])chrome\./, `${f}: use AP_API, not chrome.*`);
    assert.doesNotMatch(stripped, /(?<![\w.])browser\./, `${f}: use AP_API, not browser.*`);
  }
});

test('every declared message type is actually used somewhere in src/', () => {
  const types = [...constantsSrc.matchAll(/^\s{2}([A-Z_]+):\s*'([A-Z_]+)'/gm)].map((m) => m[1]);
  assert.ok(types.length >= 15, `expected the full message list, parsed ${types.length}`);
  const body = scripts
    .filter((f) => !f.endsWith(join('shared', 'constants.js')))
    .map(code)
    .join('\n');
  const unused = types.filter((t) => !body.includes(`AP_MSG.${t}`));
  assert.deepEqual(unused, [], `dead message types in the contract: ${unused.join(', ')}`);
});

test('message keys and their string values match, so logs read like the code', () => {
  for (const [, key, value] of constantsSrc.matchAll(/^\s{2}([A-Z_]+):\s*'([A-Z_]+)'/gm)) {
    assert.equal(key, value, `AP_MSG.${key} should have the value '${key}'`);
  }
});

test('the failover cap has a sane default', () => {
  // Unbounded retry against a real identity provider locks accounts. The cap is a
  // safety requirement, not a preference.
  const max = Number(constantsSrc.match(/maxAttempts:\s*(\d+)/)[1]);
  assert.ok(max >= 1 && max <= 10, `maxAttempts default ${max} is outside a safe range`);
});
