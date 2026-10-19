// The only module that touches storage.local. Everything else goes through it,
// so swapping plaintext for AES-GCM later is a change to this file alone.
import '../shared/constants.js';

const { AP_API, AP_DEFAULTS } = globalThis;

/**
 * @typedef {{id: string, username: string, password: string, priority: number,
 *   lastSuccessAt: number|null, lastFailAt: number|null, note: string}} Credential
 * @typedef {{id: string, label: string, urlPattern: string, enabled: boolean,
 *   autoSubmit: boolean, failover: boolean, maxAttempts: number,
 *   fieldHints: {user: string|null, pass: string|null, submit: string|null},
 *   credentials: Credential[]}} Site
 */

const KEYS = ['version', 'settings', 'sites', 'log'];

/** @param {{get: Function, set: Function}} area chrome.storage.local shape */
export function createVault(area) {
  async function loadAll() {
    const raw = await area.get(KEYS);
    const data = {
      version: raw.version ?? AP_DEFAULTS.version,
      // Spread the defaults under the stored settings so a new default key
      // appears for users who already have a settings object saved.
      settings: { ...structuredClone(AP_DEFAULTS.settings), ...(raw.settings ?? {}) },
      sites: raw.sites ?? [],
      log: raw.log ?? [],
    };
    if (raw.version === undefined) await area.set(data);
    return data;
  }

  // Single read-modify-write path: every mutation reloads, edits the whole
  // document and writes it back, so the stored shape can never drift.
  async function mutate(fn) {
    const data = await loadAll();
    const result = fn(data);
    await area.set(data);
    return result;
  }

  const findSite = (data, siteId) => data.sites.find((s) => s.id === siteId) ?? null;

  function requireSite(data, siteId) {
    const site = findSite(data, siteId);
    if (!site) throw new Error(`unknown site ${siteId}`);
    return site;
  }

  return {
    loadAll,

    async getSettings() {
      return (await loadAll()).settings;
    },

    setSettings(partial) {
      return mutate((data) => {
        Object.assign(data.settings, partial);
        return data.settings;
      });
    },

    async listSites() {
      return (await loadAll()).sites;
    },

    async getSite(siteId) {
      return findSite(await loadAll(), siteId);
    },

    upsertSite(site) {
      return mutate((data) => {
        const existing = site.id && findSite(data, site.id);
        if (existing) return Object.assign(existing, site);
        const created = {
          id: crypto.randomUUID(),
          label: '',
          urlPattern: '',
          fieldHints: { user: null, pass: null, submit: null },
          credentials: [],
          ...structuredClone(AP_DEFAULTS.site),
          ...site,
        };
        data.sites.push(created);
        return created;
      });
    },

    deleteSite(siteId) {
      return mutate((data) => {
        data.sites = data.sites.filter((s) => s.id !== siteId);
      });
    },

    upsertCredential(siteId, cred) {
      return mutate((data) => {
        const site = requireSite(data, siteId);
        const existing = cred.id && site.credentials.find((c) => c.id === cred.id);
        if (existing) return Object.assign(existing, cred);
        const created = {
          id: crypto.randomUUID(),
          username: '',
          password: '',
          priority: site.credentials.length,
          lastSuccessAt: null,
          lastFailAt: null,
          note: '',
          ...cred,
        };
        site.credentials.push(created);
        return created;
      });
    },

    deleteCredential(siteId, credId) {
      return mutate((data) => {
        const site = requireSite(data, siteId);
        site.credentials = site.credentials.filter((c) => c.id !== credId);
      });
    },

    reorderCredentials(siteId, orderedIds) {
      return mutate((data) => {
        const site = requireSite(data, siteId);
        for (const cred of site.credentials) {
          const at = orderedIds.indexOf(cred.id);
          if (at >= 0) cred.priority = at;
        }
        site.credentials.sort((a, b) => a.priority - b.priority);
      });
    },

    stampCredential(siteId, credId, ok) {
      return mutate((data) => {
        const cred = requireSite(data, siteId).credentials.find((c) => c.id === credId);
        if (cred) cred[ok ? 'lastSuccessAt' : 'lastFailAt'] = Date.now();
      });
    },

    appendLog(entry) {
      return mutate((data) => {
        data.log.push({ at: Date.now(), ...entry });
        if (data.log.length > AP_DEFAULTS.LOG_LIMIT) data.log = data.log.slice(-AP_DEFAULTS.LOG_LIMIT);
      });
    },

    clearLog() {
      return mutate((data) => {
        data.log = [];
      });
    },

    async exportJson() {
      const { version, settings, sites } = await loadAll();
      // The activity log is local noise, not something worth carrying between profiles.
      return JSON.stringify({ version, settings, sites }, null, 2);
    },

    async importJson(json, mode) {
      // Parsed before mutate() so a bad file cannot leave storage half-written.
      const incoming = JSON.parse(json);
      if (!incoming || !Array.isArray(incoming.sites)) throw new Error('not an AutoPassword export: no sites array');
      return mutate((data) => {
        if (incoming.settings) Object.assign(data.settings, incoming.settings);
        if (mode === 'replace') {
          data.sites = incoming.sites;
          return { sites: incoming.sites.length };
        }
        const known = new Set(data.sites.map((s) => s.id));
        const added = incoming.sites.filter((s) => !known.has(s.id));
        data.sites.push(...added);
        return { sites: added.length };
      });
    },
  };
}

// Undefined under Node (no browser globals), so the unit tests can import this module.
export const vault = AP_API?.storage?.local ? createVault(AP_API.storage.local) : null;
