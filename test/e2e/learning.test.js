// E2E: credentials typed by hand are written back to the vault, and Undo
// puts them back. Run on spa-error.html because it never navigates, so the
// learning round-trip is observable after the submit.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness,
  stopFixtures,
  site,
  cred,
  GOOD,
  AP_MSG,
  waitForState,
  waitForVault,
  findUndoToken,
  wait,
} from './helpers.mjs';

after(stopFixtures);

// autoSubmit off: the extension still fills, but nothing is submitted until the
// test types over the fields itself - which is what "typed by hand" means here.
const MANUAL = { retryDelayMs: 1200 };

/** Replace an input's contents with real key events, so a controlled input sees them. */
async function retype(page, selector, text) {
  await page.click(selector);
  await page.$eval(selector, (el) => el.select());
  await page.keyboard.press('Backspace');
  await page.type(selector, text, { delay: 10 });
}

async function signInByHand(page, username, password) {
  await retype(page, '#u', username);
  await retype(page, '#p', password);
  await page.click('#submit');
}

test('a new password for a known username updates that credential', async (t) => {
  const s = site({
    label: 'learn-update',
    autoSubmit: false,
    credentials: [cred(GOOD.username, 'stale-password')],
  });
  const h = await startHarness({ settings: MANUAL, sites: [s] });
  t.after(() => h.close());

  const page = await h.open('spa-error.html');
  await wait(2000); // let the extension do its (fill-only) pass first
  await signInByHand(page, GOOD.username, GOOD.password);
  await waitForState(page, 'success');

  // The learned write is a round trip through the background.
  const vault = await waitForVault(h, (v) => v.sites[0].credentials[0].password === GOOD.password);
  const stored = vault.sites[0].credentials;
  assert.equal(stored.length, 1, 'a known username must not create a second credential');
  assert.equal(stored[0].password, GOOD.password, 'the corrected password must be learned');
});

test('an unknown username appends a new credential', async (t) => {
  const s = site({
    label: 'learn-add',
    autoSubmit: false,
    credentials: [cred('someone-else@test.local', 'their-password')],
  });
  const h = await startHarness({ settings: MANUAL, sites: [s] });
  t.after(() => h.close());

  const page = await h.open('spa-error.html');
  await wait(2000);
  await signInByHand(page, GOOD.username, GOOD.password);
  await waitForState(page, 'success');

  const vault = await waitForVault(h, (v) => v.sites[0].credentials.length === 2);
  const stored = vault.sites[0].credentials;
  assert.equal(stored.length, 2, 'the unknown username must be appended, not merged');
  const learned = stored.find((c) => c.username === GOOD.username);
  assert.ok(learned, 'the new username is in the vault');
  assert.equal(learned.password, GOOD.password);
  assert.equal(
    stored.find((c) => c.username === 'someone-else@test.local').password,
    'their-password',
    'the credential that was already there is untouched',
  );
});

test('undo restores the previous password', async (t) => {
  const s = site({
    label: 'learn-undo',
    autoSubmit: false,
    credentials: [cred(GOOD.username, 'stale-password')],
  });
  const h = await startHarness({ settings: MANUAL, sites: [s] });
  t.after(() => h.close());

  const page = await h.open('spa-error.html');
  await wait(2000);
  await signInByHand(page, GOOD.username, GOOD.password);
  await waitForState(page, 'success');

  const learnt = await waitForVault(h, (v) => v.sites[0].credentials[0].password === GOOD.password);
  assert.equal(learnt.sites[0].credentials[0].password, GOOD.password, 'the new password is learned first');

  // The toast's Undo button lives in a closed shadow root, so drive the same
  // message the toast sends. The background mirrors the one-shot token into
  // storage.session precisely so it survives the worker being killed.
  const token = findUndoToken(await h.getSession());
  assert.ok(token, `no undo token in storage.session: ${JSON.stringify(await h.getSession())}`);

  const reply = await h.sendMessage({ type: AP_MSG.UNDO_LEARN, payload: { undoToken: token } });
  assert.equal(reply?.ok, true, `UNDO_LEARN failed: ${JSON.stringify(reply)}`);

  const restored = await waitForVault(h, (v) => v.sites[0].credentials[0].password === 'stale-password');
  const stored = restored.sites[0].credentials;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].password, 'stale-password', 'undo must restore the previous password');
});

// A mistyped password must never overwrite the stored one: learning waits for
// the site to accept the login.
test('a typo that the site rejects is not learned (same-page login)', async (t) => {
  const s = site({ label: 'typo-spa', autoSubmit: false, credentials: [cred(GOOD.username, GOOD.password)] });
  const h = await startHarness({ settings: MANUAL, sites: [s] });
  t.after(() => h.close());

  const page = await h.open('spa-error.html');
  await wait(2000);
  await signInByHand(page, GOOD.username, 'correct-hors'); // typo
  await waitForState(page, 'error');
  await wait(4000); // well past the verdict window

  const stored = (await h.getVault()).sites[0].credentials;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].password, GOOD.password, 'the good stored password must survive a typo');
});

test('a typo that the site rejects is not learned (login that reloads the page)', async (t) => {
  const s = site({ label: 'typo-reload', autoSubmit: false, credentials: [cred(GOOD.username, GOOD.password)] });
  const h = await startHarness({ settings: MANUAL, sites: [s] });
  t.after(() => h.close());

  const page = await h.open('simple.html');
  await wait(2000);
  await Promise.all([page.waitForNavigation(), signInByHand(page, GOOD.username, 'correct-hors')]);
  await waitForState(page, 'error');
  await wait(4000);

  const stored = (await h.getVault()).sites[0].credentials;
  assert.equal(stored[0].password, GOOD.password, 'the good stored password must survive a typo');
});

test('a corrected password is learned after a login that reloads the page', async (t) => {
  const s = site({ label: 'learn-reload', autoSubmit: false, credentials: [cred(GOOD.username, 'stale-password')] });
  const h = await startHarness({ settings: MANUAL, sites: [s] });
  t.after(() => h.close());

  const page = await h.open('simple.html');
  await wait(2000);
  await Promise.all([page.waitForNavigation(), signInByHand(page, GOOD.username, GOOD.password)]);
  await waitForState(page, 'success');

  const vault = await waitForVault(h, (v) => v.sites[0].credentials[0].password === GOOD.password);
  assert.equal(vault.sites[0].credentials[0].password, GOOD.password);
});
