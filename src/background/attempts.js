// Failover state machine. decideNext is pure; the store is the only I/O.
import { orderCredentials } from './matcher.js';

/**
 * @typedef {{siteId: string, currentCredentialId: string, triedCredentialIds: string[],
 *   startedAt: number, phase: 'filling'|'submitted'|'done'}} Attempt
 */

const key = (tabId) => `attempt:${tabId}`;

/**
 * Attempt state lives in storage.session, not memory: the MV3 worker is killed
 * after ~30s idle and the page navigates mid-login, so neither side can hold it.
 */
export function createAttemptStore(sessionArea) {
  return {
    async get(tabId) {
      return (await sessionArea.get(key(tabId)))[key(tabId)] ?? null;
    },
    async set(tabId, attempt) {
      await sessionArea.set({ [key(tabId)]: attempt });
    },
    async clear(tabId) {
      await sessionArea.remove(key(tabId));
    },
  };
}

/** @returns {{attempt: Attempt, credential: object}|null} null when nothing is usable. */
export function startAttempt(site, settings) {
  const [credential] = orderCredentials(site.credentials ?? []);
  if (!credential) return null;
  return {
    credential,
    attempt: {
      siteId: site.id,
      currentCredentialId: credential.id,
      triedCredentialIds: [credential.id],
      startedAt: Date.now(),
      phase: 'filling',
    },
  };
}

/**
 * @param {{result: 'success'|'fail', reason?: string}} outcome
 * @returns {{action:'stop', status:'success'|'exhausted'|'disabled', reason?: string}
 *   | {action:'retry', credential: object, attempt: Attempt}}
 */
export function decideNext(site, settings, attempt, outcome) {
  if (outcome.result === 'success') return { action: 'stop', status: 'success', reason: outcome.reason };
  if (site.enabled === false) return { action: 'stop', status: 'disabled', reason: 'site disabled' };
  if (site.failover === false) return { action: 'stop', status: 'exhausted', reason: outcome.reason ?? 'failover off' };

  const tried = attempt.triedCredentialIds ?? [];
  // The cap is a safety requirement, not a nicety: unbounded retry against a
  // real identity provider locks the user's account.
  const cap = Math.min(site.maxAttempts ?? Infinity, settings.maxAttempts ?? Infinity);
  if (tried.length >= cap) return { action: 'stop', status: 'exhausted', reason: `max attempts (${cap}) reached` };

  const credential = orderCredentials(site.credentials ?? []).find((c) => !tried.includes(c.id));
  if (!credential) return { action: 'stop', status: 'exhausted', reason: 'all credentials tried' };

  return {
    action: 'retry',
    credential,
    attempt: {
      ...attempt,
      currentCredentialId: credential.id,
      triedCredentialIds: [...tried, credential.id],
      phase: 'filling',
    },
  };
}
