import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttemptStore, startAttempt, decideNext } from '../../src/background/attempts.js';

const SETTINGS = { maxAttempts: 3 };

function makeSite(count, over = {}) {
  return {
    id: 's1',
    enabled: true,
    failover: true,
    maxAttempts: 3,
    credentials: Array.from({ length: count }, (_, i) => ({
      id: `c${i}`,
      username: `u${i}`,
      password: `p${i}`,
      priority: i,
      lastSuccessAt: null,
    })),
    ...over,
  };
}

function fakeSession() {
  const data = {};
  return {
    data,
    async get(keys) {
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

test('startAttempt picks the ordered-first credential and records it as tried', () => {
  const site = makeSite(3);
  site.credentials[2].lastSuccessAt = 999; // last known good goes first

  const started = startAttempt(site, SETTINGS);
  assert.equal(started.credential.id, 'c2');
  assert.equal(started.attempt.siteId, 's1');
  assert.equal(started.attempt.currentCredentialId, 'c2');
  assert.deepEqual(started.attempt.triedCredentialIds, ['c2']);
  assert.equal(started.attempt.phase, 'filling');
  assert.ok(started.attempt.startedAt > 0);
});

test('startAttempt returns null when the site has no credentials', () => {
  assert.equal(startAttempt(makeSite(0), SETTINGS), null);
});

test('success always stops', () => {
  const site = makeSite(3);
  const { attempt } = startAttempt(site, SETTINGS);
  const next = decideNext(site, SETTINGS, attempt, { result: 'success' });
  assert.deepEqual({ action: next.action, status: next.status }, { action: 'stop', status: 'success' });
});

test('a disabled site stops', () => {
  const site = makeSite(3, { enabled: false });
  const attempt = { siteId: 's1', currentCredentialId: 'c0', triedCredentialIds: ['c0'], phase: 'submitted' };
  assert.equal(decideNext(site, SETTINGS, attempt, { result: 'fail' }).status, 'disabled');
});

test('failover:false stops as exhausted after the first failure', () => {
  const site = makeSite(3, { failover: false });
  const { attempt } = startAttempt(site, SETTINGS);
  const next = decideNext(site, SETTINGS, attempt, { result: 'fail' });
  assert.deepEqual({ action: next.action, status: next.status }, { action: 'stop', status: 'exhausted' });
});

test('failure walks the credentials in order with no repeats', () => {
  const site = makeSite(3);
  let { attempt } = startAttempt(site, SETTINGS);
  const seen = [attempt.currentCredentialId];

  for (let i = 0; i < 2; i++) {
    const next = decideNext(site, SETTINGS, attempt, { result: 'fail' });
    assert.equal(next.action, 'retry');
    attempt = next.attempt;
    seen.push(next.credential.id);
  }

  assert.deepEqual(seen, ['c0', 'c1', 'c2']);
  assert.equal(new Set(seen).size, 3, 'no credential is tried twice');
});

test('the chain is bounded: 5 credentials with maxAttempts 3 stops after 3 tries', () => {
  const site = makeSite(5, { maxAttempts: 3 });
  let { attempt } = startAttempt(site, SETTINGS);
  let tries = 1;
  let last;

  // Hard bound on the loop too: if the machine were unbounded this test would
  // hang rather than fail, which is exactly the bug it exists to catch.
  for (let guard = 0; guard < 50; guard++) {
    last = decideNext(site, SETTINGS, attempt, { result: 'fail' });
    if (last.action === 'stop') break;
    attempt = last.attempt;
    tries++;
  }

  assert.equal(last.action, 'stop');
  assert.equal(last.status, 'exhausted');
  assert.equal(tries, 3);
  assert.equal(attempt.triedCredentialIds.length, 3);
});

test('the tighter of site.maxAttempts and settings.maxAttempts wins', () => {
  const site = makeSite(5, { maxAttempts: 9 });
  let { attempt } = startAttempt(site, { maxAttempts: 2 });
  const next = decideNext(site, { maxAttempts: 2 }, attempt, { result: 'fail' });
  assert.equal(next.action, 'retry');
  assert.equal(decideNext(site, { maxAttempts: 2 }, next.attempt, { result: 'fail' }).status, 'exhausted');
});

test('exhausting every credential stops even under a loose cap', () => {
  const site = makeSite(2, { maxAttempts: 99 });
  let { attempt } = startAttempt(site, { maxAttempts: 99 });
  attempt = decideNext(site, { maxAttempts: 99 }, attempt, { result: 'fail' }).attempt;
  const next = decideNext(site, { maxAttempts: 99 }, attempt, { result: 'fail' });
  assert.deepEqual({ action: next.action, status: next.status }, { action: 'stop', status: 'exhausted' });
});

test('decideNext does not mutate the attempt it was given', () => {
  const site = makeSite(3);
  const { attempt } = startAttempt(site, SETTINGS);
  const snapshot = JSON.stringify(attempt);
  decideNext(site, SETTINGS, attempt, { result: 'fail' });
  assert.equal(JSON.stringify(attempt), snapshot);
});

test('createAttemptStore round-trips and clears state keyed attempt:<tabId>', async () => {
  const area = fakeSession();
  const store = createAttemptStore(area);

  assert.equal(await store.get(7), null);
  await store.set(7, { siteId: 's1', phase: 'submitted' });
  assert.ok('attempt:7' in area.data);
  assert.deepEqual(await store.get(7), { siteId: 's1', phase: 'submitted' });
  assert.equal(await store.get(8), null, 'tabs do not share state');

  await store.clear(7);
  assert.equal(await store.get(7), null);
  assert.deepEqual(area.data, {});
});
