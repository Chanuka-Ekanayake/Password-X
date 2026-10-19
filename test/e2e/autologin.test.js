// E2E: the extension logs in by itself, on the page shapes that matter.
// Every test gets a fresh browser profile and an explicitly seeded vault.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness,
  stopFixtures,
  site,
  cred,
  GOOD,
  waitForState,
  waitForVault,
  attempts,
  values,
  wait,
} from './helpers.mjs';

after(stopFixtures);

const FAST = { retryDelayMs: 1200 };

test('simple.html: one good credential logs in through a full page reload', async (t) => {
  const h = await startHarness({
    settings: FAST,
    sites: [site({ label: 'simple', credentials: [cred(GOOD.username, GOOD.password)] })],
  });
  t.after(() => h.close());

  const page = await h.open('simple.html');
  await waitForState(page, 'success');

  assert.equal(
    await page.$eval('#welcome', (el) => el.textContent),
    `Welcome, ${GOOD.username}`,
    'the fixture should have navigated to its signed-in view with no interaction',
  );
});

test('spa-error.html: the fill reaches a React-style controlled input', async (t) => {
  const h = await startHarness({
    settings: FAST,
    sites: [site({ label: 'spa', credentials: [cred(GOOD.username, GOOD.password)] })],
  });
  t.after(() => h.close());

  const page = await h.open('spa-error.html');
  await waitForState(page, 'success');

  // window.__ap.attempts is populated from the component's own state, never
  // from the DOM: a naive `el.value = x` would show up here as empty strings.
  assert.deepEqual(await attempts(page), [
    { username: GOOD.username, password: GOOD.password },
  ], 'the app must have received the filled values, which only the native setter achieves');
});

test('two-step.html: both screens are filled as a single attempt', async (t) => {
  const h = await startHarness({
    settings: FAST,
    sites: [site({ label: 'two-step', credentials: [cred(GOOD.username, GOOD.password)] })],
  });
  t.after(() => h.close());

  const page = await h.open('two-step.html');
  await waitForState(page, 'success');

  assert.deepEqual(await attempts(page), [
    { username: GOOD.username, password: GOOD.password },
  ], 'the password screen should be filled as a continuation of the same attempt');

  const vault = await waitForVault(h, (v) => v.sites[0].credentials[0].lastSuccessAt > 0);
  assert.equal(vault.sites[0].credentials[0].lastSuccessAt > 0, true, 'success should be stamped');
});

test('delayed.html: a verdict 2500ms after submit still counts as success', async (t) => {
  const h = await startHarness({
    // retryDelayMs must outlast the fixture's 2500ms verdict, or a good
    // credential gets reported as a failure.
    settings: { retryDelayMs: 4000 },
    sites: [site({ label: 'delayed', credentials: [cred(GOOD.username, GOOD.password)] })],
  });
  t.after(() => h.close());

  const page = await h.open('delayed.html');
  await waitForState(page, 'success', 25_000);

  assert.equal((await attempts(page)).length, 1, 'a slow page must not trigger a retry');
  const vault = await h.getVault();
  assert.equal(vault.sites[0].credentials[0].lastFailAt, null, 'a slow success is not a failure');
});

test('signup.html: a two-password form is left completely untouched', async (t) => {
  const h = await startHarness({
    settings: FAST,
    sites: [site({ label: 'signup', credentials: [cred(GOOD.username, GOOD.password)] })],
  });
  t.after(() => h.close());

  const page = await h.open('signup.html');
  // Give detection, fill and any auto-submit the full window they would need.
  await wait(5000);

  assert.deepEqual(
    await values(page, ['#email', '#p1', '#p2']),
    ['', '', ''],
    'a signup form must never be auto-filled',
  );
  assert.deepEqual(await attempts(page), [], 'and must never be auto-submitted');
  assert.equal(await page.evaluate(() => document.body.dataset.state), 'signup');
});
