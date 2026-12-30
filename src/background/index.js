// Message router and failover orchestration. All policy lives here; the content
// script only senses and acts.
import '../shared/constants.js';
import { vault } from './vault.js';
import { matchSite, matchSites, defaultPatternFor } from './matcher.js';
import { createAttemptStore, startAttempt, decideNext } from './attempts.js';
import { diffCredentials } from './learning.js';

const { AP_API, AP_MSG } = globalThis;
const session = AP_API.storage.session;
const attempts = createAttemptStore(session);

// Mirrored into storage.session as well: the worker can be killed between the
// toast appearing and the user clicking Undo.
const undoCache = new Map();

async function mintUndo(entry) {
  const token = crypto.randomUUID();
  undoCache.set(token, entry);
  await session.set({ [`undo:${token}`]: entry });
  return token;
}

async function takeUndo(token) {
  const key = `undo:${token}`;
  const entry = undoCache.get(token) ?? (await session.get(key))[key] ?? null;
  undoCache.delete(token);
  await session.remove(key);
  return entry;
}

async function setBadge(tabId, text) {
  if (tabId == null) return;
  try {
    await AP_API.action.setBadgeText({ tabId, text });
    if (text) await AP_API.action.setBadgeBackgroundColor({ tabId, color: '#d64545' });
  } catch {
    // The tab went away mid-login; a badge is never worth failing a reply over.
  }
}

function notify(message) {
  try {
    AP_API.notifications.create({
      type: 'basic',
      iconUrl: AP_API.runtime.getURL('icons/icon128.png'),
      title: 'AutoPassword',
      message,
    });
  } catch {
    // Notifications are optional on Firefox/Linux builds.
  }
}

function fillPayload(site, credential, settings) {
  return {
    username: credential.username,
    password: credential.password,
    credentialId: credential.id,
    autoSubmit: site.autoSubmit !== false,
    fieldHints: site.fieldHints ?? {},
    retryDelayMs: settings.retryDelayMs,
    verifyTimeoutMs: settings.verifyTimeoutMs,
    errorPatterns: settings.errorPatterns,
  };
}

// The user's explicit pick in the popup wins over the usual ordering, without
// writing a fake success stamp into storage.
function biasToActive(site) {
  if (!site.activeCredentialId) return site;
  return {
    ...site,
    credentials: (site.credentials ?? []).map((c) => (c.id === site.activeCredentialId ? { ...c, lastSuccessAt: Infinity } : c)),
  };
}

async function matchFor(url, { includeDisabled = false } = {}) {
  const sites = await vault.listSites();
  const hit = matchSite(includeDisabled ? sites.map((s) => ({ ...s, enabled: true })) : sites, url);
  return hit ? sites.find((s) => s.id === hit.id) : null;
}

async function beginFill(tabId, site, settings, credential, attempt, hasPass) {
  await attempts.set(tabId, {
    ...attempt,
    // Once we have told the page to submit, the next sighting of the login form
    // is evidence the credential failed.
    phase: site.autoSubmit === false ? 'filling' : 'submitted',
    passFilled: Boolean(attempt.passFilled || hasPass),
  });
  await setBadge(tabId, '');
  return { ok: true, action: 'fill', ...fillPayload(site, credential, settings) };
}

// Shared tail of both failure routes (explicit outcome, and the login form
// reappearing): stamp, log, then let the state machine decide.
async function advance(tabId, site, settings, attempt, outcome) {
  const credentialId = outcome.credentialId ?? attempt.currentCredentialId;
  if (credentialId) await vault.stampCredential(site.id, credentialId, outcome.result === 'success');
  await vault.appendLog({ siteId: site.id, credentialId, event: outcome.result, detail: outcome.reason ?? '' });

  const decision = decideNext(biasToActive(site), settings, attempt, outcome);

  if (decision.action === 'retry') {
    // The page fills and submits this reply immediately, so the attempt is already
    // 'submitted' by the time the next form sighting arrives. Leaving it at 'filling'
    // would make that sighting re-fill the same credential before failing it over -
    // two live attempts burnt per credential, which is how accounts get locked.
    await attempts.set(tabId, {
      ...decision.attempt,
      phase: site.autoSubmit === false ? 'filling' : 'submitted',
      passFilled: true,
    });
    return { ok: true, action: 'retry', ...fillPayload(site, decision.credential, settings) };
  }

  if (decision.status === 'success') {
    await setBadge(tabId, '');
    await attempts.clear(tabId);
  } else {
    // Keep the spent attempt (phase 'done') so the next FORM_DETECTED on this
    // tab does not restart the chain and loop against the identity provider.
    await attempts.set(tabId, { ...attempt, phase: 'done' });
    if (decision.status === 'exhausted') {
      await setBadge(tabId, '!');
      notify(`No stored credential worked for ${site.label || site.urlPattern}.`);
      await vault.appendLog({ siteId: site.id, event: 'exhausted', detail: decision.reason ?? '' });
    }
  }
  return { ok: true, action: 'stop', status: decision.status, reason: decision.reason };
}

const LEARN_TTL_MS = 60_000;
const learnKey = (tabId) => `learn:${tabId}`;

const verdictConfig = (settings) => ({
  retryDelayMs: settings.retryDelayMs,
  verifyTimeoutMs: settings.verifyTimeoutMs,
  errorPatterns: settings.errorPatterns,
});

// Pending learn for this tab, only to the frame that submitted it (iframe logins
// keep their frameId across navigations) and only while fresh.
async function peekLearn(sender) {
  const tabId = sender?.tab?.id;
  if (tabId == null) return null;
  const pending = (await session.get(learnKey(tabId)))[learnKey(tabId)];
  if (!pending || pending.frameId !== (sender.frameId ?? 0)) return null;
  if (Date.now() - pending.at > LEARN_TTL_MS) {
    await session.remove(learnKey(tabId));
    return null;
  }
  return pending;
}

// The login worked: write what was typed back to the vault.
async function commitLearn(payload, settings) {
  let site = await matchFor(payload.url, { includeDisabled: true });
  if (!site) {
    site = await vault.upsertSite({
      label: payload.title || new URL(payload.url).host,
      urlPattern: defaultPatternFor(payload.url),
    });
  }
  if (payload.fieldHints) {
    site = await vault.upsertSite({ id: site.id, fieldHints: { ...site.fieldHints, ...payload.fieldHints } });
  }

  const diff = diffCredentials(site, payload);
  if (diff.kind === 'none') return { ok: true, learned: 'none' };

  let undoToken;
  let message;
  if (diff.kind === 'add') {
    const cred = await vault.upsertCredential(site.id, diff.credential);
    undoToken = await mintUndo({ kind: 'add', siteId: site.id, credentialId: cred.id });
    message = `Saved login for ${cred.username}`;
  } else {
    await vault.upsertCredential(site.id, { id: diff.credentialId, password: payload.password });
    undoToken = await mintUndo({
      kind: 'update',
      siteId: site.id,
      credentialId: diff.credentialId,
      previousPassword: diff.previousPassword,
    });
    message = `Updated password for ${diff.username}`;
  }
  await vault.appendLog({ siteId: site.id, event: `learn:${diff.kind}`, detail: message });
  // No message means no toast - the content script only shows one when there is text.
  return { ok: true, learned: diff.kind, message: settings.toastEnabled === false ? '' : message, undoToken, siteId: site.id };
}

const handlers = {
  async [AP_MSG.FORM_DETECTED](payload, sender) {
    const tabId = sender?.tab?.id;
    const settings = await vault.getSettings();
    if (!settings.globalEnabled) return { ok: true, action: 'none', reason: 'disabled' };

    const site = await matchFor(payload.url);
    if (!site) return { ok: true, action: 'none', reason: 'no-site' };

    const prior = tabId == null ? null : await attempts.get(tabId);
    if (prior && prior.siteId === site.id) {
      if (prior.phase === 'done') return { ok: true, action: 'none', reason: 'chain-finished' };
      if (prior.phase === 'submitted' && prior.passFilled) {
        return advance(tabId, site, settings, prior, { result: 'fail', reason: 'login form still present' });
      }
      // Same attempt still running - a two-step login's second screen, or a
      // re-detect. Continue with the credential we already chose.
      const current = (site.credentials ?? []).find((c) => c.id === prior.currentCredentialId);
      if (current) return beginFill(tabId, site, settings, current, prior, payload.hasPass);
    }

    const started = startAttempt(biasToActive(site), settings);
    if (!started) return { ok: true, action: 'none', reason: 'no-credentials' };
    return beginFill(tabId, site, settings, started.credential, started.attempt, payload.hasPass);
  },

  async [AP_MSG.ATTEMPT_OUTCOME](payload, sender) {
    const tabId = sender?.tab?.id;
    const attempt = tabId == null ? null : await attempts.get(tabId);
    if (!attempt) return { ok: true, action: 'stop', status: 'unknown' };

    const site = await vault.getSite(attempt.siteId);
    if (!site) {
      await attempts.clear(tabId);
      return { ok: true, action: 'stop', status: 'unknown' };
    }
    return advance(tabId, site, await vault.getSettings(), attempt, payload);
  },

  // A hand-typed login is only HELD here. It is written once the site accepts it
  // (LEARN_RESOLVE), so a mistyped password can never overwrite a good one.
  async [AP_MSG.CREDENTIAL_SUBMITTED](payload, sender) {
    const settings = await vault.getSettings();
    if (!settings.learnCredentials) return { ok: true, learned: 'none', reason: 'learning off' };
    const tabId = sender?.tab?.id;
    if (tabId == null) return { ok: true, learned: 'none', reason: 'no tab' };

    const site = await matchFor(payload.url, { includeDisabled: true });
    if (site && diffCredentials(site, payload).kind === 'none') return { ok: true, learned: 'none' };

    await session.set({ [learnKey(tabId)]: { payload, frameId: sender.frameId ?? 0, at: Date.now() } });
    return { ok: true, learned: 'pending', ...verdictConfig(settings) };
  },

  // The page after a full-reload login asks whether it should judge one.
  async [AP_MSG.LEARN_CHECK](payload, sender) {
    const pending = await peekLearn(sender);
    if (!pending) return { ok: true, pending: false };
    return { ok: true, pending: true, ...verdictConfig(await vault.getSettings()) };
  },

  async [AP_MSG.LEARN_RESOLVE](payload, sender) {
    const pending = await peekLearn(sender);
    if (!pending) return { ok: true, learned: 'none' };
    await session.remove(learnKey(sender.tab.id));
    if (payload.result !== 'success') {
      const site = await matchFor(pending.payload.url, { includeDisabled: true });
      await vault.appendLog({
        siteId: site?.id,
        event: 'learn:skipped',
        detail: `Login as ${pending.payload.username} was rejected, so nothing was saved`,
      });
      return { ok: true, learned: 'none', reason: 'login rejected' };
    }
    return commitLearn(pending.payload, await vault.getSettings());
  },

  async [AP_MSG.UNDO_LEARN](payload) {
    const entry = await takeUndo(payload.undoToken);
    if (!entry) return { ok: true, undone: false };
    if (entry.kind === 'add') await vault.deleteCredential(entry.siteId, entry.credentialId);
    else await vault.upsertCredential(entry.siteId, { id: entry.credentialId, password: entry.previousPassword });
    await vault.appendLog({ siteId: entry.siteId, credentialId: entry.credentialId, event: 'learn:undo', detail: entry.kind });
    return { ok: true, undone: true };
  },

  async [AP_MSG.GET_POPUP_STATE](payload, sender) {
    const url = payload?.url ?? sender?.tab?.url ?? '';
    const tabId = payload?.tabId ?? sender?.tab?.id;
    const settings = await vault.getSettings();
    // The enabled match is the one auto-login will use; fall back to a disabled one
    // only so a switched-off site can still be shown and switched back on.
    const site = url ? (await matchFor(url)) ?? (await matchFor(url, { includeDisabled: true })) : null;
    // Every stored instance of this address, so the popup can offer a switch.
    const all = url ? await vault.listSites() : [];
    const instances = url ? matchSites(all.map((s) => ({ ...s, enabled: true })), url) : [];
    return {
      ok: true,
      url,
      settings,
      site,
      instances: instances.map((s) => ({ id: s.id, label: s.label, instance: s.instance ?? '' })),
      suggestedPattern: url.startsWith('http') ? defaultPatternFor(url) : '',
      activeCredentialId: site?.activeCredentialId ?? null,
      attempt: tabId == null ? null : await attempts.get(tabId),
    };
  },

  async [AP_MSG.GET_ALL]() {
    return { ok: true, ...(await vault.loadAll()) };
  },

  async [AP_MSG.SAVE_SITE](payload) {
    return { ok: true, site: await vault.upsertSite(payload.site ?? payload) };
  },

  async [AP_MSG.DELETE_SITE](payload) {
    await vault.deleteSite(payload.siteId);
    return { ok: true };
  },

  async [AP_MSG.SAVE_CREDENTIAL](payload) {
    return { ok: true, credential: await vault.upsertCredential(payload.siteId, payload.credential ?? payload.cred) };
  },

  async [AP_MSG.DELETE_CREDENTIAL](payload) {
    await vault.deleteCredential(payload.siteId, payload.credentialId);
    return { ok: true };
  },

  async [AP_MSG.REORDER_CREDENTIALS](payload) {
    await vault.reorderCredentials(payload.siteId, payload.orderedIds);
    return { ok: true, site: await vault.getSite(payload.siteId) };
  },

  async [AP_MSG.SET_ACTIVE_CREDENTIAL](payload) {
    const site = await vault.upsertSite({ id: payload.siteId, activeCredentialId: payload.credentialId });
    // A fresh pick is an explicit user decision: it starts a fresh chain, even after
    // an exhausted one, and the exhausted badge goes with it.
    if (payload.tabId != null) {
      await attempts.clear(payload.tabId);
      await setBadge(payload.tabId, '');
    }
    return { ok: true, site };
  },

  async [AP_MSG.SET_ACTIVE_INSTANCE](payload) {
    const site = await vault.upsertSite({ id: payload.siteId, pickedAt: Date.now() });
    // Different instance, different credentials: whatever chain ran on this tab is moot.
    if (payload.tabId != null) {
      await attempts.clear(payload.tabId);
      await setBadge(payload.tabId, '');
    }
    return { ok: true, site };
  },

  async [AP_MSG.SAVE_SETTINGS](payload) {
    return { ok: true, settings: await vault.setSettings(payload.settings ?? payload) };
  },

  async [AP_MSG.EXPORT_DATA](payload) {
    if (payload.format === 'csv') return { ok: true, csv: await vault.exportCsv() };
    return { ok: true, json: await vault.exportJson() };
  },

  async [AP_MSG.IMPORT_DATA](payload) {
    const mode = payload.mode ?? 'merge';
    if (payload.format === 'csv') return { ok: true, ...(await vault.importCsv(payload.text, mode)) };
    return { ok: true, ...(await vault.importJson(payload.json ?? payload.text, mode)) };
  },

  async [AP_MSG.CLEAR_LOG]() {
    await vault.clearLog();
    return { ok: true };
  },

  async [AP_MSG.LOGIN_NOW](payload) {
    const tabId = payload.tabId;
    const url = payload.url ?? (await AP_API.tabs.get(tabId)).url;
    const settings = await vault.getSettings();
    const site = await matchFor(url);
    if (!site) return { ok: true, action: 'none', reason: 'no-site' };

    await attempts.clear(tabId);
    const started = startAttempt(biasToActive(site), settings);
    if (!started) return { ok: true, action: 'none', reason: 'no-credentials' };

    const reply = await beginFill(tabId, site, settings, started.credential, started.attempt, true);
    await AP_API.tabs.sendMessage(tabId, { type: AP_MSG.DO_FILL, payload: fillPayload(site, started.credential, settings) });
    return reply;
  },
};

async function dispatch(message, sender) {
  const handler = handlers[message?.type];
  if (!handler) return { ok: false, error: `unknown message ${message?.type}` };
  return (await handler(message.payload ?? {}, sender)) ?? { ok: true };
}

AP_API.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // A thrown handler must never leave the content script waiting on a reply.
  dispatch(message, sender).then(sendResponse, (err) => sendResponse({ ok: false, error: String(err) }));
  return true; // keeps the async reply channel open
});

AP_API.tabs.onRemoved.addListener((tabId) => {
  attempts.clear(tabId).catch(() => {});
  session.remove(learnKey(tabId)).catch(() => {});
});

AP_API.runtime.onInstalled.addListener(({ reason }) => {
  vault.loadAll().catch(() => {});
  // A brand-new user lands on the dashboard, where the introduction tour starts.
  if (reason === 'install') AP_API.runtime.openOptionsPage().catch(() => {});
});
