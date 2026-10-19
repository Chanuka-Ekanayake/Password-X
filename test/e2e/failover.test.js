// E2E: the credential chain walks forward, and - the assertion this file
// exists for - it always stops. An unbounded retry loop against a real identity
// provider locks the user out of the account it is trying to log into.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness,
  stopFixtures,
  fixtureRequests,
  site,
  cred,
  GOOD,
  BAD,
  waitForState,
  waitForVault,
  attempts,
  wait,
} from './helpers.mjs';

after(stopFixtures);

const FAST = { retryDelayMs: 1200, maxAttempts: 3 };

test('bad, bad, good: logs in on the third credential and stamps only that one', async (t) => {
  const s = site({
    label: 'chain',
    maxAttempts: 3,
    credentials: [
      cred(BAD[0].username, BAD[0].password),
      cred(BAD[1].username, BAD[1].password),
      cred(GOOD.username, GOOD.password),
    ],
  });
  const h = await startHarness({ settings: FAST, sites: [s] });
  t.after(() => h.close());

  const page = await h.open('spa-error.html');
  await waitForState(page, 'success', 30_000);

  assert.deepEqual(
    await attempts(page),
    [
      { username: BAD[0].username, password: BAD[0].password },
      { username: BAD[1].username, password: BAD[1].password },
      { username: GOOD.username, password: GOOD.password },
    ],
    'credentials must be tried in priority order, each exactly once',
  );

  const vault = await waitForVault(h, (v) => v.sites[0].credentials[2].lastSuccessAt > 0);
  const stored = vault.sites[0].credentials;
  assert.equal(stored[0].lastSuccessAt, null);
  assert.equal(stored[1].lastSuccessAt, null);
  assert.ok(stored[2].lastSuccessAt > 0, 'only the credential that worked is stamped a success');
  assert.ok(stored[0].lastFailAt > 0, 'and the ones that did not are stamped a failure');
});

test('bad then good survives a full page reload between attempts', async (t) => {
  const s = site({
    label: 'reload-chain',
    maxAttempts: 3,
    credentials: [
      cred(BAD[0].username, BAD[0].password),
      cred(GOOD.username, GOOD.password),
    ],
  });
  const h = await startHarness({ settings: FAST, sites: [s] });
  t.after(() => h.close());

  const page = await h.open('simple.html');
  await waitForState(page, 'success', 30_000);

  // simple.html submits as a GET navigation, so the server log is the only
  // record of the attempts that in-page counters lose on reload.
  const submits = fixtureRequests().filter((u) => u.startsWith('/simple.html?'));
  assert.equal(submits.length, 2, `expected exactly two submissions, saw ${submits.join(' ')}`);
  assert.ok(submits[1].includes(encodeURIComponent(GOOD.password)), 'the second try is the good pair');
});

test('failover:false stops dead after the first failure', async (t) => {
  const s = site({
    label: 'no-failover',
    failover: false,
    credentials: [
      cred(BAD[0].username, BAD[0].password),
      cred(GOOD.username, GOOD.password),
    ],
  });
  const h = await startHarness({ settings: FAST, sites: [s] });
  t.after(() => h.close());

  const page = await h.open('spa-error.html');
  await waitForState(page, 'error', 20_000);
  // Well past the point where a second attempt would have happened.
  await wait(6000);

  const tried = await attempts(page);
  assert.equal(tried.length, 1, `failover is off, so exactly one attempt is allowed (saw ${tried.length})`);
  assert.equal(tried[0].username, BAD[0].username);
  assert.equal(await page.evaluate(() => document.body.dataset.state), 'error');
});

test('all-bad credentials stop at maxAttempts and never loop', async (t) => {
  const MAX = 3;
  // Four credentials, a cap of three: the cap, not the list length, must win.
  const s = site({
    label: 'all-bad',
    maxAttempts: MAX,
    credentials: [
      cred(BAD[0].username, BAD[0].password),
      cred(BAD[1].username, BAD[1].password),
      cred(BAD[2].username, BAD[2].password),
      cred('fourth@test.local', 'nope-four'),
    ],
  });
  const h = await startHarness({ settings: { retryDelayMs: 1200, maxAttempts: MAX }, sites: [s] });
  t.after(() => h.close());

  const page = await h.open('spa-error.html');
  // Wait for the chain to run itself out, then keep watching: a runaway loop
  // shows up as the count still climbing after the chain should have stopped.
  await page.waitForFunction((n) => window.__ap.attempts.length >= n, { timeout: 30_000 }, MAX);
  const atCap = (await attempts(page)).length;
  await wait(8000);
  const later = (await attempts(page)).length;

  assert.equal(atCap, MAX, `the chain must stop at maxAttempts (${MAX}), saw ${atCap}`);
  assert.equal(later, MAX, `the chain must stay stopped; it grew to ${later} after waiting`);

  const usernames = (await attempts(page)).map((a) => a.username);
  assert.equal(new Set(usernames).size, MAX, 'no credential may be retried twice');
  assert.ok(!usernames.includes('fourth@test.local'), 'the credential beyond the cap is never tried');

  assert.notEqual(await h.badgeText(), '', 'an exhausted chain must raise the badge');
});
