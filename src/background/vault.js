// The only module that touches storage.local. Everything else goes through it,
// so swapping plaintext for AES-GCM later is a change to this file alone.
import '../shared/constants.js';
import { parseCsv, toCsv, sitesToRows, rowsToSites } from './transfer.js';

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

/** A site (from storage, an old backup or a CSV) with every field present. Keeps unknown fields. */
function normaliseSite(site) {
  const out = { ...structuredClone(AP_DEFAULTS.site), label: '', urlPattern: '', ...site };
  out.id = site.id || crypto.randomUUID();
  out.fieldHints = { user: null, pass: null, submit: null, ...(site.fieldHints ?? {}) };
  out.credentials = (Array.isArray(site.credentials) ? site.credentials : []).map((c, i) => ({
    username: '',
    password: '',
    priority: i,
    lastSuccessAt: null,
    lastFailAt: null,
    note: '',
    ...c,
    id: c.id || crypto.randomUUID(),
  }));
  return out;
}

/**
 * Upgrades, keyed by the version they upgrade FROM. Each step may only add or fill
 * in - never delete - so a user's data always survives an extension update. A future
 * change to the stored shape adds a step here and bumps AP_DEFAULTS.version.
 */
const MIGRATIONS = {
  // 1 -> 2: instances arrived (site.instance, site.pickedAt - both optional), and
  // backups written by hand or by older builds may lack ids, hints or priorities.
  1: (data) => {
    data.sites = data.sites.map(normaliseSite);
  },
};

/** Brings data up to the current version in place. Returns whether anything changed. */
export function upgrade(data) {
  if (data.version >= AP_DEFAULTS.version) return false; // current, or from a newer build: leave alone
  for (let v = data.version; v < AP_DEFAULTS.version; v++) MIGRATIONS[v]?.(data);
  data.version = AP_DEFAULTS.version;
  return true;
}

/** @param {{get: Function, set: Function}} area chrome.storage.local shape */
export function createVault(area) {
  // Read-only: storage -> current-version document. Never writes, so a read can
  // never race a write and clobber it.
  async function read() {
    const raw = await area.get(KEYS);
    // No version at all: a fresh install - unless sites exist, which predate versioning.
    const fresh = raw.version === undefined && !raw.sites;
    const data = {
      version: raw.version ?? (fresh ? AP_DEFAULTS.version : 1),
      // Spread the defaults under the stored settings so a new default key
      // appears for users who already have a settings object saved.
      settings: { ...structuredClone(AP_DEFAULTS.settings), ...(raw.settings ?? {}) },
      sites: raw.sites ?? [],
      log: raw.log ?? [],
    };
    const upgraded = upgrade(data);
    return { data, upgraded };
  }

  // A fresh install writes nothing: defaults are recomputed on every read, and the
  // first real change saves them. Upgraded data is saved through the same queue as
  // every other write, so it can never land on top of a newer one.
  async function loadAll() {
    const { data, upgraded } = await read();
    if (upgraded) await mutate(() => {});
    return data;
  }

  // Single read-modify-write path: every mutation reloads, edits the whole
  // document and writes it back, so the stored shape can never drift. Mutations
  // are queued: two interleaved read-modify-writes (two tabs logging in, a stamp
  // racing a log append) would otherwise silently drop one of the writes.
  let queue = Promise.resolve();
  function mutate(fn) {
    const run = queue.then(async () => {
      const { data } = await read();
      const result = fn(data);
      await area.set(data);
      return result;
    });
    queue = run.catch(() => {}); // one failed write must not jam every later one
    return run;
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
      if ((incoming.version ?? 1) > AP_DEFAULTS.version) {
        throw new Error('This backup was made by a newer AutoPassword. Update the extension, then import it.');
      }
      // A backup from an older version goes through the same upgrade as stored data.
      const up = { version: incoming.version ?? 1, sites: incoming.sites };
      upgrade(up);
      incoming.sites = up.sites.map(normaliseSite);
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

    async exportCsv() {
      return toCsv(sitesToRows((await loadAll()).sites));
    },

    /**
     * CSV -> vault. 'replace' swaps every site for the file's. 'merge' matches sites on
     * address pattern + instance: a known username gets the file's password, a new one
     * is added to the end of the chain, and nothing already stored is removed.
     */
    async importCsv(text, mode) {
      // Parsed before mutate() so a bad file cannot leave storage half-written.
      const { sites, errors } = rowsToSites(parseCsv(text));
      if (!sites.length) throw new Error(errors.length ? errors.join('; ') : 'The file has no rows to import.');
      const fresh = sites.map(normaliseSite);
      const lower = (v) => String(v ?? '').trim().toLowerCase();
      const siteKey = (s) => `${lower(s.urlPattern)}|${lower(s.instance)}`;

      return mutate((data) => {
        const result = { sites: 0, added: 0, updated: 0, errors };
        if (mode === 'replace') {
          data.sites = fresh;
          result.sites = fresh.length;
          result.added = fresh.reduce((n, s) => n + s.credentials.length, 0);
          return result;
        }
        for (const site of fresh) {
          const existing = data.sites.find((s) => siteKey(s) === siteKey(site));
          if (!existing) {
            data.sites.push(site);
            result.sites += 1;
            result.added += site.credentials.length;
            continue;
          }
          for (const cred of site.credentials) {
            const known = existing.credentials.find((c) => lower(c.username) === lower(cred.username));
            if (!known) {
              existing.credentials.push({ ...cred, priority: existing.credentials.length });
              result.added += 1;
            } else if (known.password !== cred.password || (cred.note && known.note !== cred.note)) {
              known.password = cred.password;
              if (cred.note) known.note = cred.note;
              result.updated += 1;
            }
          }
        }
        return result;
      });
    },
  };
}

// Undefined under Node (no browser globals), so the unit tests can import this module.
export const vault = AP_API?.storage?.local ? createVault(AP_API.storage.local) : null;
