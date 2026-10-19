// Shared E2E harness: one fixture server per test process, one disposable
// Chrome profile per test, with the extension loaded unpacked from dist/chrome.
//
// Everything that touches extension state is evaluated in the SERVICE WORKER
// target, never in the page: the page has no access to chrome.storage, and the
// background worker is the only context that owns the vault.
import { mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import puppeteer from 'puppeteer';
import * as fixtures from '../fixtures/server.mjs';
import '../../src/shared/constants.js';

export { GOOD, BAD, ERROR_TEXT } from '../fixtures/credentials.js';
export const { AP_DEFAULTS, AP_MSG } = globalThis;
export const ORIGIN = fixtures.ORIGIN;

const EXTENSION_DIR = resolve(fileURLToPath(new URL('../../dist/chrome', import.meta.url)));
const WORKER_TIMEOUT_MS = 30_000;

/** Start the fixture server once per test process. Idempotent. */
export const serveFixtures = () => fixtures.start();
/** Register as `after(stopFixtures)` in every test file so the process exits. */
export const stopFixtures = () => fixtures.stop();
export const fixtureRequests = () => fixtures.requests.slice();
export const resetFixtureRequests = () => fixtures.resetRequests();

/** Build a vault site, filling in AP_DEFAULTS.site and sane credential priority. */
export function site(partial = {}) {
  const built = {
    id: randomUUID(),
    label: 'Fixture site',
    urlPattern: `${ORIGIN}/*`,
    ...AP_DEFAULTS.site,
    fieldHints: {},
    credentials: [],
    ...partial,
  };
  built.credentials = built.credentials.map((c, i) => ({ ...c, priority: c.priority ?? i }));
  return built;
}

/** Build a credential. Priority is assigned by `site()` from array order. */
export function cred(username, password, extra = {}) {
  return {
    id: randomUUID(),
    username,
    password,
    lastSuccessAt: null,
    lastFailAt: null,
    note: '',
    ...extra,
  };
}

/**
 * Launch Chrome with the extension loaded and seed the vault.
 *
 * @param {{settings?: object, sites?: object[], log?: object[]}} seed
 * @returns harness - call `close()` (or register it with `t.after`) when done.
 */
export async function startHarness(seed = {}) {
  await access(join(EXTENSION_DIR, 'manifest.json')).catch(() => {
    throw new Error(`dist/chrome is missing - run \`node build.mjs\` first (looked in ${EXTENSION_DIR})`);
  });
  await serveFixtures();
  resetFixtureRequests();

  const userDataDir = await mkdtemp(join(tmpdir(), 'autopassword-e2e-'));
  const browser = await puppeteer.launch({
    headless: true,
    userDataDir,
    // Chrome's own --disable-extensions is in puppeteer's defaults and would
    // quietly win over --load-extension.
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });

  /** Re-resolved on every call: MV3 kills idle service workers. */
  async function worker() {
    const target = await browser
      .waitForTarget(
        (t) => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'),
        { timeout: WORKER_TIMEOUT_MS },
      )
      .catch(() => {
        throw new Error(
          'no extension service-worker target appeared - the extension failed to load or ' +
            'background/index.js threw on startup',
        );
      });
    const w = await target.worker();
    // The worker target exists a moment before Chrome installs the extension
    // API bindings into it; evaluating too early sees a bare `chrome` object.
    for (let i = 0; i < 100; i += 1) {
      const ready = await w
        .evaluate(() => typeof chrome !== 'undefined' && !!chrome.storage?.local)
        .catch(() => false);
      if (ready) return w;
      await wait(100);
    }
    throw new Error('extension service worker never exposed chrome.storage');
  }

  const target = await browser.waitForTarget(
    (t) => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'),
    { timeout: WORKER_TIMEOUT_MS },
  ).catch(() => null);
  const extensionId = target ? new URL(target.url()).host : null;

  /** Overwrite storage.local (and clear storage.session) with a known vault. */
  async function seedVault({ settings = {}, sites = [], log = [] } = {}) {
    const data = {
      version: AP_DEFAULTS.version,
      settings: { ...AP_DEFAULTS.settings, ...settings },
      sites,
      log,
    };
    const w = await worker();
    await w.evaluate(async (payload) => {
      await chrome.storage.session.clear();
      await chrome.storage.local.clear();
      await chrome.storage.local.set(payload);
      return true;
    }, data);
    return data;
  }

  const getVault = async () => (await worker()).evaluate(() => chrome.storage.local.get(null));
  const getSession = async () => (await worker()).evaluate(() => chrome.storage.session.get(null));

  /** Badge text for the tab currently showing `url` (null when no such tab). */
  const badgeText = async (url = `${ORIGIN}/*`) =>
    (await worker()).evaluate(async (pattern) => {
      const [tab] = await chrome.tabs.query({ url: pattern });
      if (!tab) return null;
      return chrome.action.getBadgeText({ tabId: tab.id });
    }, url);

  /**
   * Send a message to the background exactly the way the UI does. A service
   * worker never receives its own runtime.sendMessage, so this goes through a
   * real extension page.
   */
  let uiPage = null;
  async function sendMessage(message) {
    if (!extensionId) throw new Error('no extension id - the extension did not load');
    if (!uiPage) {
      uiPage = await browser.newPage();
      await uiPage.goto(`chrome-extension://${extensionId}/ui/popup.html`, {
        waitUntil: 'domcontentloaded',
      });
    }
    return uiPage.evaluate((m) => chrome.runtime.sendMessage(m), message);
  }

  async function open(fixture) {
    const page = await browser.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(`${ORIGIN}/${fixture}`, { waitUntil: 'domcontentloaded' });
    return page;
  }

  await seedVault(seed);

  return {
    browser,
    extensionId,
    worker,
    seedVault,
    getVault,
    getSession,
    badgeText,
    sendMessage,
    open,
    async close() {
      await browser.close().catch(() => {});
      await rm(userDataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    },
  };
}

/** Wait for a fixture to reach one of the given `body[data-state]` values. */
export function waitForState(page, states, timeout = 20_000) {
  const wanted = Array.isArray(states) ? states : [states];
  return page.waitForFunction(
    (list) => list.includes(document.body.dataset.state),
    { timeout, polling: 100 },
    wanted,
  );
}

/** What the fixture APPLICATION received, not what the DOM holds. */
export const attempts = (page) => page.evaluate(() => window.__ap?.attempts ?? []);
export const state = (page) => page.evaluate(() => document.body.dataset.state ?? null);

/** Values currently in the page's inputs, by selector. */
export const values = (page, selectors) =>
  page.evaluate(
    (list) => list.map((s) => document.querySelector(s)?.value ?? null),
    selectors,
  );

/** Resolve after `ms` without relying on a Puppeteer version-specific helper. */
export const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/**
 * Poll storage.local until `predicate(vault)` holds. The page reaching its
 * signed-in view is not the end of the story: the outcome still has to travel
 * content script -> background -> storage. Returns the last vault read either
 * way, so the caller's own assertion reports the real shape on timeout.
 */
export async function waitForVault(h, predicate, { timeout = 15_000, interval = 250 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const vault = await h.getVault();
    if (predicate(vault) || Date.now() > deadline) return vault;
    await wait(interval);
  }
}

/** Find every credential in a seeded vault, flattened, for easy assertions. */
export const credentialsOf = (vault, siteId) =>
  (vault.sites ?? []).find((s) => s.id === siteId)?.credentials ?? [];

/**
 * Dig the one-shot undo token out of storage.session. The background mirrors it
 * there so Undo survives the worker being killed; the plan does not pin the key
 * name, so accept the shapes it could reasonably take.
 */
export function findUndoToken(session) {
  for (const [key, value] of Object.entries(session ?? {})) {
    if (key.startsWith('attempt:')) continue;
    if (value && typeof value === 'object') {
      if (typeof value.undoToken === 'string') return value.undoToken;
      if (typeof value.token === 'string') return value.token;
    }
    if (key.startsWith('undo')) return key.includes(':') ? key.slice(key.indexOf(':') + 1) : key;
    if (typeof value === 'string') return value;
  }
  return null;
}
