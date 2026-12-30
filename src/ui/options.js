// Options dashboard: full CRUD over sites, credential chains, settings and the
// activity log.
//
// Same contract as the popup: this page holds no durable state. GET_ALL reads,
// one AP_MSG writes, then it reads again and re-renders. Nothing here touches
// storage.

import { CSV_TEMPLATE } from '../background/transfer.js';
import { createTour, DASHBOARD_STEPS } from './tour.js';

const el = (id) => document.getElementById(id);

const ui = {
  globalEnabled: el('global-enabled'),
  globalEnabledText: el('global-enabled-text'),

  tabs: [el('tab-sites'), el('tab-settings'), el('tab-activity')],
  panels: {
    'tab-sites': el('panel-sites'),
    'tab-settings': el('panel-settings'),
    'tab-activity': el('panel-activity'),
  },

  siteSearch: el('site-search'),
  addSite: el('add-site'),
  siteList: el('site-list'),
  siteListEmpty: el('site-list-empty'),

  detailEmpty: el('detail-empty'),
  detail: el('detail'),
  detailTitle: el('detail-title'),
  deleteSite: el('delete-site'),
  addInstance: el('add-instance'),
  siteInstance: el('site-instance'),
  deleteSiteConfirm: el('delete-site-confirm'),
  deleteSiteName: el('delete-site-name'),
  deleteSiteYes: el('delete-site-yes'),
  deleteSiteNo: el('delete-site-no'),

  siteLabel: el('site-label'),
  sitePattern: el('site-pattern'),
  siteEnabled: el('site-enabled'),
  siteAutoSubmit: el('site-autosubmit'),
  siteFailover: el('site-failover'),
  siteMaxAttempts: el('site-maxattempts'),

  addCred: el('add-cred'),
  credEmpty: el('cred-empty'),
  credList: el('cred-list'),

  setRetry: el('set-retry'),
  setVerify: el('set-verify'),
  setMaxAttempts: el('set-maxattempts'),
  setLearn: el('set-learn'),
  setToasts: el('set-toasts'),
  setPatterns: el('set-patterns'),

  exportData: el('export-data'),
  exportCsv: el('export-csv'),
  downloadTemplate: el('download-template'),
  importConfirm: el('import-confirm'),
  importConfirmName: el('import-confirm-name'),
  importConfirmYes: el('import-confirm-yes'),
  importConfirmNo: el('import-confirm-no'),
  importFile: el('import-file'),
  importMode: el('import-mode'),
  importData: el('import-data'),

  clearLog: el('clear-log'),
  clearLogConfirm: el('clear-log-confirm'),
  clearLogYes: el('clear-log-yes'),
  clearLogNo: el('clear-log-no'),
  logEmpty: el('log-empty'),
  logTable: el('log-table'),
  logBody: el('log-body'),

  status: el('status'),
};

let data = { settings: {}, sites: [], log: [] };
let selectedId = null;
let search = '';
let dragId = null;
const revealed = new Set();
let pendingFocus = null;

// --- Talking to the background -----------------------------------------------

async function send(type, payload = {}) {
  try {
    const reply = await AP_API.runtime.sendMessage({ type, payload });
    if (!reply) return { ok: false, error: 'No reply from the background worker.' };
    return reply;
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

function setStatus(text, tone = '') {
  ui.status.textContent = text;
  if (tone) ui.status.dataset.tone = tone;
  else delete ui.status.dataset.tone;
}

async function mutate(type, payload, okText) {
  const reply = await send(type, payload);
  if (!reply.ok) {
    setStatus(reply.error || 'That did not save.', 'error');
    await load();
    return null;
  }
  await load();
  if (okText) setStatus(okText, 'ok');
  return reply;
}

async function load() {
  const reply = await send(AP_MSG.GET_ALL);
  if (!reply.ok) {
    setStatus(reply.error || 'Could not read your data.', 'error');
    return;
  }
  data = {
    settings: reply.settings ?? {},
    sites: reply.sites ?? [],
    log: reply.log ?? [],
  };
  if (!data.sites.some((site) => site.id === selectedId)) {
    selectedId = data.sites[0]?.id ?? null;
  }
  render();
}

// --- Small helpers --------------------------------------------------------------

const selectedSite = () => data.sites.find((site) => site.id === selectedId) ?? null;

// Credentials are edited in priority order; that is the order you drag.
const orderedCredentials = (site) =>
  [...(site?.credentials ?? [])].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));

function setFieldValue(input, value) {
  if (document.activeElement === input) return; // never yank text out from under a cursor
  input.value = value;
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

function ago(timestamp) {
  const delta = Number(timestamp) - Date.now();
  for (const [unit, ms] of [['day', 86400000], ['hour', 3600000], ['minute', 60000]]) {
    if (Math.abs(delta) >= ms) return rtf.format(Math.round(delta / ms), unit);
  }
  return 'just now';
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function field(labelText, className, value, type = 'text') {
  const label = document.createElement('label');
  label.className = 'field';
  const span = document.createElement('span');
  span.textContent = labelText;
  const input = document.createElement('input');
  input.type = type;
  input.className = className;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.value = value ?? '';
  label.append(span, input);
  return { label, input };
}

// --- Tabs ------------------------------------------------------------------------

function selectTab(id) {
  for (const tab of ui.tabs) {
    const on = tab.id === id;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    ui.panels[tab.id].hidden = !on;
  }
}

for (const tab of ui.tabs) {
  tab.addEventListener('click', () => selectTab(tab.id));
  tab.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, Home: -Infinity, End: Infinity }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const i = ui.tabs.indexOf(tab);
    const next =
      step === -Infinity
        ? 0
        : step === Infinity
          ? ui.tabs.length - 1
          : (i + step + ui.tabs.length) % ui.tabs.length;
    selectTab(ui.tabs[next].id);
    ui.tabs[next].focus();
  });
}

// --- Rendering: sites rail ----------------------------------------------------------

function renderSiteList() {
  const term = search.trim().toLowerCase();
  const matches = data.sites.filter(
    (site) =>
      !term ||
      (site.label ?? '').toLowerCase().includes(term) ||
      (site.urlPattern ?? '').toLowerCase().includes(term) ||
      (site.instance ?? '').toLowerCase().includes(term)
  );

  ui.siteList.replaceChildren();
  ui.siteListEmpty.hidden = matches.length > 0 || data.sites.length === 0;

  // Instances (the same address saved more than once) sit together under one heading.
  const groups = new Map();
  for (const site of matches) {
    const key = (site.urlPattern ?? '').trim().toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(site);
  }

  const setCount = (site) => {
    const n = (site.credentials ?? []).length;
    return n === 1 ? '1 set' : `${n} sets`;
  };

  function siteButton(site, { asInstance }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = asInstance ? 'site-hit instance-hit' : 'site-hit';
    button.dataset.siteId = site.id;
    if (site.id === selectedId) button.setAttribute('aria-current', 'true');
    if (site.enabled === false) button.dataset.off = 'true';

    const name = document.createElement('span');
    name.className = 'site-name';
    if (asInstance) {
      name.textContent = site.instance || site.label || 'Unnamed instance';
    } else {
      name.textContent = site.label || site.urlPattern || 'Untitled site';
      if (site.instance) {
        const tag = document.createElement('span');
        tag.className = 'instance-tag';
        tag.textContent = site.instance;
        name.append(tag);
      }
    }

    const sets = document.createElement('span');
    sets.className = 'site-sets';
    sets.textContent = setCount(site);
    button.append(name, sets);

    if (!asInstance) {
      const pattern = document.createElement('span');
      pattern.className = 'site-pattern';
      pattern.textContent = site.urlPattern ?? '';
      button.append(pattern);
    }
    return button;
  }

  for (const members of groups.values()) {
    const li = document.createElement('li');
    if (members.length === 1) {
      li.append(siteButton(members[0], { asInstance: false }));
    } else {
      li.className = 'site-group';
      const head = document.createElement('div');
      head.className = 'group-head';
      const title = document.createElement('span');
      title.className = 'site-name';
      title.textContent = members[0].label || members[0].urlPattern || 'Untitled site';
      const count = document.createElement('span');
      count.className = 'site-sets';
      count.textContent = `${members.length} instances`;
      const pattern = document.createElement('span');
      pattern.className = 'site-pattern';
      pattern.textContent = members[0].urlPattern ?? '';
      head.append(title, count, pattern);

      const list = document.createElement('ul');
      list.className = 'instance-list';
      list.setAttribute('aria-label', `Instances of ${title.textContent}`);
      for (const site of members) {
        const item = document.createElement('li');
        item.append(siteButton(site, { asInstance: true }));
        list.append(item);
      }
      li.append(head, list);
    }
    ui.siteList.append(li);
  }
}

// --- Rendering: credential chain -------------------------------------------------------

function credentialRow(credential, index) {
  const li = document.createElement('li');
  li.className = 'cred';
  li.dataset.id = credential.id;
  li.draggable = true;

  const gutter = document.createElement('div');
  gutter.className = 'gutter';

  const ord = document.createElement('span');
  ord.className = 'ord';
  ord.textContent = String(index + 1);

  const pin = document.createElement('span');
  pin.className = 'pin';

  const grip = document.createElement('button');
  grip.type = 'button';
  grip.className = 'grip';
  grip.dataset.grip = credential.id;
  grip.setAttribute(
    'aria-label',
    `Reorder ${credential.username || 'this set'}, position ${index + 1}. Use the up and down arrow keys.`
  );
  const gripGlyph = document.createElement('span');
  gripGlyph.setAttribute('aria-hidden', 'true');
  gripGlyph.textContent = '⠿';
  grip.append(gripGlyph);

  gutter.append(ord, pin, grip);

  const main = document.createElement('div');
  main.className = 'cred-main';

  const fields = document.createElement('div');
  fields.className = 'cred-fields';

  const user = field('Username', 'cred-user', credential.username);
  const note = field('Note', 'cred-note', credential.note);

  const passLabel = document.createElement('label');
  passLabel.className = 'field';
  const passSpan = document.createElement('span');
  passSpan.textContent = 'Password';
  const secret = document.createElement('span');
  secret.className = 'secret';
  const passInput = document.createElement('input');
  passInput.className = 'cred-pass';
  passInput.type = revealed.has(credential.id) ? 'text' : 'password';
  passInput.autocomplete = 'off';
  passInput.spellcheck = false;
  passInput.value = credential.password ?? '';
  const reveal = document.createElement('button');
  reveal.type = 'button';
  reveal.className = 'reveal';
  reveal.dataset.reveal = credential.id;
  reveal.setAttribute('aria-pressed', String(revealed.has(credential.id)));
  reveal.textContent = revealed.has(credential.id) ? 'Hide' : 'Show';
  secret.append(passInput, reveal);
  passLabel.append(passSpan, secret);

  fields.append(user.label, passLabel, note.label);

  const meta = document.createElement('div');
  meta.className = 'cred-meta';
  const stamp = document.createElement('span');
  stamp.className = 'stamp';
  if (credential.lastSuccessAt) {
    stamp.textContent = `Last worked ${ago(credential.lastSuccessAt)}`;
    stamp.dataset.tone = 'ok';
  } else if (credential.lastFailAt) {
    stamp.textContent = `Last failed ${ago(credential.lastFailAt)}`;
    stamp.dataset.tone = 'bad';
  } else {
    stamp.textContent = 'Never used';
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'btn-quiet';
  remove.dataset.removeCred = credential.id;
  remove.textContent = 'Delete set';
  meta.append(stamp, remove);

  main.append(fields, meta);

  const confirm = document.createElement('div');
  confirm.className = 'confirm';
  confirm.dataset.confirmCred = credential.id;
  confirm.hidden = true;
  const confirmText = document.createElement('p');
  confirmText.className = 'confirm-text';
  confirmText.textContent = `Delete the set for ${credential.username || 'this entry'}?`;
  const confirmActions = document.createElement('div');
  confirmActions.className = 'confirm-actions';
  const yes = document.createElement('button');
  yes.type = 'button';
  yes.className = 'btn btn-danger';
  yes.dataset.confirmCredYes = credential.id;
  yes.textContent = 'Delete set';
  const no = document.createElement('button');
  no.type = 'button';
  no.className = 'btn';
  no.dataset.confirmCredNo = credential.id;
  no.textContent = 'Keep it';
  confirmActions.append(yes, no);
  confirm.append(confirmText, confirmActions);

  li.append(gutter, main, confirm);
  return li;
}

function renderDetail() {
  const site = selectedSite();
  ui.detail.hidden = !site;
  ui.detailEmpty.hidden = Boolean(site);
  if (!site) return;

  ui.detailTitle.textContent = site.label || site.urlPattern || 'Untitled site';
  if (site.instance) {
    const tag = document.createElement('span');
    tag.className = 'instance-tag';
    tag.textContent = site.instance;
    ui.detailTitle.append(tag);
  }
  ui.deleteSiteName.textContent = site.label || site.urlPattern || 'this site';
  ui.deleteSiteConfirm.hidden = true;

  setFieldValue(ui.siteLabel, site.label ?? '');
  setFieldValue(ui.siteInstance, site.instance ?? '');
  setFieldValue(ui.sitePattern, site.urlPattern ?? '');
  ui.siteEnabled.checked = site.enabled !== false;
  ui.siteAutoSubmit.checked = site.autoSubmit !== false;
  ui.siteFailover.checked = site.failover !== false;
  setFieldValue(ui.siteMaxAttempts, String(site.maxAttempts ?? AP_DEFAULTS.site.maxAttempts));

  const credentials = orderedCredentials(site);
  ui.credEmpty.hidden = credentials.length > 0;
  ui.credList.replaceChildren(...credentials.map(credentialRow));
}

// --- Rendering: settings and log ------------------------------------------------------

function renderSettings() {
  const s = { ...AP_DEFAULTS.settings, ...data.settings };
  setFieldValue(ui.setRetry, String(s.retryDelayMs));
  setFieldValue(ui.setVerify, String(s.verifyTimeoutMs));
  setFieldValue(ui.setMaxAttempts, String(s.maxAttempts));
  ui.setLearn.checked = s.learnCredentials !== false;
  ui.setToasts.checked = s.toastEnabled !== false;
  setFieldValue(ui.setPatterns, (s.errorPatterns ?? []).join('\n'));
}

function renderLog() {
  const entries = [...(data.log ?? [])].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  ui.logEmpty.hidden = entries.length > 0;
  ui.logTable.hidden = entries.length === 0;
  ui.logBody.replaceChildren();

  for (const entry of entries) {
    const tr = document.createElement('tr');

    const when = document.createElement('td');
    when.textContent = entry.at
      ? new Date(entry.at).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';

    const where = document.createElement('td');
    const site = data.sites.find((s) => s.id === entry.siteId);
    where.textContent = site?.label || site?.urlPattern || '—';

    const what = document.createElement('td');
    what.className = 'event';
    what.textContent = entry.event ?? '';
    if (/success|learn|updat|add/i.test(entry.event ?? '')) what.dataset.tone = 'ok';
    if (/fail|exhaust|error/i.test(entry.event ?? '')) what.dataset.tone = 'bad';

    const detail = document.createElement('td');
    detail.className = 'detail-cell';
    detail.textContent = entry.detail ?? '';

    tr.append(when, where, what, detail);
    ui.logBody.append(tr);
  }
}

function render() {
  const globalOn = data.settings.globalEnabled !== false;
  ui.globalEnabled.checked = globalOn;
  ui.globalEnabledText.textContent = globalOn ? 'Active' : 'Paused';

  renderSiteList();
  renderDetail();
  renderSettings();
  renderLog();

  if (pendingFocus) {
    document.querySelector(pendingFocus)?.focus();
    pendingFocus = null;
  }
}

// --- Site events -------------------------------------------------------------------------

ui.globalEnabled.addEventListener('change', (event) => {
  const on = event.target.checked;
  mutate(
    AP_MSG.SAVE_SETTINGS,
    { settings: { globalEnabled: on } },
    on ? 'AutoPassword is active.' : 'AutoPassword is paused everywhere.'
  );
});

ui.siteSearch.addEventListener('input', (event) => {
  search = event.target.value;
  renderSiteList();
});

ui.siteList.addEventListener('click', (event) => {
  const button = event.target.closest('.site-hit');
  if (!button) return;
  selectedId = button.dataset.siteId;
  setStatus('');
  render();
});

ui.addSite.addEventListener('click', async () => {
  const reply = await mutate(
    AP_MSG.SAVE_SITE,
    { site: { label: 'New site', urlPattern: 'https://example.com/*' } },
    'Site added. Give it a name and the address it covers.'
  );
  const created = reply?.site?.id;
  if (created) {
    selectedId = created;
    render();
  }
  ui.sitePattern.focus();
  ui.sitePattern.select();
});

function saveSitePatch(patch, okText) {
  const site = selectedSite();
  if (!site) return;
  mutate(AP_MSG.SAVE_SITE, { site: { id: site.id, ...patch } }, okText);
}

ui.siteLabel.addEventListener('change', (event) =>
  saveSitePatch({ label: event.target.value.trim() }, 'Name saved.')
);

ui.siteInstance.addEventListener('change', (event) =>
  saveSitePatch({ instance: event.target.value.trim() }, 'Instance name saved.')
);

// A new instance of the same address: same pattern and switches, its own chain.
ui.addInstance.addEventListener('click', async () => {
  const site = selectedSite();
  if (!site) return;
  const siblings = data.sites.filter((s) => s.urlPattern === site.urlPattern).length;
  const reply = await mutate(
    AP_MSG.SAVE_SITE,
    {
      site: {
        label: site.label,
        instance: `Instance ${siblings + 1}`,
        urlPattern: site.urlPattern,
        fieldHints: site.fieldHints ?? {},
        // Only what is set - an undefined here would overwrite the vault's defaults.
        ...Object.fromEntries(
          ['enabled', 'autoSubmit', 'failover', 'maxAttempts']
            .filter((k) => site[k] !== undefined)
            .map((k) => [k, site[k]])
        ),
      },
    },
    'Instance added. Name it, then add its credential sets.'
  );
  if (reply?.site?.id) {
    selectedId = reply.site.id;
    render();
    ui.siteInstance.focus();
    ui.siteInstance.select();
  }
});

ui.sitePattern.addEventListener('change', (event) => {
  const value = event.target.value.trim();
  if (!value) {
    setStatus('A site needs an address pattern, for example https://example.com/*', 'error');
    render();
    return;
  }
  saveSitePatch({ urlPattern: value }, 'Address pattern saved.');
});

ui.siteEnabled.addEventListener('change', (event) =>
  saveSitePatch(
    { enabled: event.target.checked },
    event.target.checked ? 'Filling on this site.' : 'Not filling on this site.'
  )
);

ui.siteAutoSubmit.addEventListener('change', (event) =>
  saveSitePatch(
    { autoSubmit: event.target.checked },
    event.target.checked ? 'Will press Sign in.' : 'Will fill without submitting.'
  )
);

ui.siteFailover.addEventListener('change', (event) =>
  saveSitePatch(
    { failover: event.target.checked },
    event.target.checked ? 'Will walk the chain.' : 'Will stop after one try.'
  )
);

ui.siteMaxAttempts.addEventListener('change', (event) => {
  const site = selectedSite();
  const value = clamp(event.target.value, 1, 10, site?.maxAttempts ?? 3);
  saveSitePatch({ maxAttempts: value }, `Stops after ${value} ${value === 1 ? 'try' : 'tries'}.`);
});

ui.deleteSite.addEventListener('click', () => {
  ui.deleteSiteConfirm.hidden = false;
  ui.deleteSiteYes.focus();
});

ui.deleteSiteNo.addEventListener('click', () => {
  ui.deleteSiteConfirm.hidden = true;
  ui.deleteSite.focus();
});

ui.deleteSiteYes.addEventListener('click', () => {
  const site = selectedSite();
  if (!site) return;
  const name = site.label || site.urlPattern;
  selectedId = null;
  mutate(AP_MSG.DELETE_SITE, { siteId: site.id }, `Deleted ${name}.`);
});

// --- Credential events ----------------------------------------------------------------------

ui.addCred.addEventListener('click', async () => {
  const site = selectedSite();
  if (!site) return;
  await mutate(
    AP_MSG.SAVE_CREDENTIAL,
    { siteId: site.id, credential: { username: '', password: '', note: '' } },
    'Set added.'
  );
  ui.credList.querySelector('.cred:last-child .cred-user')?.focus();
});

function credentialFor(id) {
  return (selectedSite()?.credentials ?? []).find((c) => c.id === id) ?? null;
}

// One delegated change handler for every text field in the chain.
ui.credList.addEventListener('change', (event) => {
  const row = event.target.closest('.cred');
  const site = selectedSite();
  if (!row || !site) return;
  const credential = credentialFor(row.dataset.id);
  if (!credential) return;

  const key = event.target.classList.contains('cred-user')
    ? 'username'
    : event.target.classList.contains('cred-pass')
      ? 'password'
      : event.target.classList.contains('cred-note')
        ? 'note'
        : null;
  if (!key) return;

  mutate(
    AP_MSG.SAVE_CREDENTIAL,
    { siteId: site.id, credential: { id: credential.id, [key]: event.target.value } },
    'Set saved.'
  );
});

ui.credList.addEventListener('click', (event) => {
  const site = selectedSite();
  if (!site) return;
  const target = event.target.closest('button');
  if (!target) return;

  if (target.dataset.reveal) {
    const id = target.dataset.reveal;
    const showing = revealed.has(id);
    if (showing) revealed.delete(id);
    else revealed.add(id);
    const input = target.closest('.secret').querySelector('.cred-pass');
    input.type = showing ? 'password' : 'text';
    target.setAttribute('aria-pressed', String(!showing));
    target.textContent = showing ? 'Show' : 'Hide';
    return;
  }

  if (target.dataset.removeCred) {
    const row = target.closest('.cred');
    const confirm = row.querySelector('[data-confirm-cred]');
    confirm.hidden = false;
    confirm.querySelector('[data-confirm-cred-yes]').focus();
    return;
  }

  if (target.dataset.confirmCredNo) {
    const row = target.closest('.cred');
    row.querySelector('[data-confirm-cred]').hidden = true;
    row.querySelector('[data-remove-cred]').focus();
    return;
  }

  if (target.dataset.confirmCredYes) {
    const credential = credentialFor(target.dataset.confirmCredYes);
    mutate(
      AP_MSG.DELETE_CREDENTIAL,
      { siteId: site.id, credentialId: target.dataset.confirmCredYes },
      `Deleted the set for ${credential?.username || 'that entry'}.`
    );
  }
});

function reorder(id, toIndex) {
  const site = selectedSite();
  if (!site) return;
  const ids = orderedCredentials(site).map((c) => c.id);
  const from = ids.indexOf(id);
  if (from < 0 || toIndex < 0 || toIndex >= ids.length || toIndex === from) return;
  ids.splice(toIndex, 0, ids.splice(from, 1)[0]);
  pendingFocus = `[data-grip="${CSS.escape(id)}"]`;
  mutate(
    AP_MSG.REORDER_CREDENTIALS,
    { siteId: site.id, orderedIds: ids },
    `Moved to position ${toIndex + 1}.`
  );
}

// Keyboard reorder: the drag handle is a real button, so arrows work on it.
ui.credList.addEventListener('keydown', (event) => {
  const grip = event.target.closest('.grip');
  if (!grip) return;
  const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const ids = orderedCredentials(selectedSite()).map((c) => c.id);
  reorder(grip.dataset.grip, ids.indexOf(grip.dataset.grip) + step);
});

ui.credList.addEventListener('dragstart', (event) => {
  const row = event.target.closest('.cred');
  if (!row) return;
  dragId = row.dataset.id;
  row.dataset.dragging = 'true';
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', dragId);
});

ui.credList.addEventListener('dragover', (event) => {
  if (!dragId) return;
  const row = event.target.closest('.cred');
  if (!row || row.dataset.id === dragId) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  for (const other of ui.credList.children) delete other.dataset.dropbefore;
  row.dataset.dropbefore = 'true';
});

ui.credList.addEventListener('drop', (event) => {
  if (!dragId) return;
  const row = event.target.closest('.cred');
  if (!row) return;
  event.preventDefault();
  const ids = orderedCredentials(selectedSite()).map((c) => c.id);
  reorder(dragId, ids.indexOf(row.dataset.id));
  dragId = null;
});

ui.credList.addEventListener('dragend', () => {
  dragId = null;
  for (const row of ui.credList.children) {
    delete row.dataset.dragging;
    delete row.dataset.dropbefore;
  }
});

// --- Settings events ----------------------------------------------------------------------

ui.setRetry.addEventListener('change', (event) => {
  const value = clamp(event.target.value, 500, 30000, AP_DEFAULTS.settings.retryDelayMs);
  mutate(
    AP_MSG.SAVE_SETTINGS,
    { settings: { retryDelayMs: value } },
    `Waiting ${value} ms for the page to answer.`
  );
});

ui.setVerify.addEventListener('change', (event) => {
  const value = clamp(event.target.value, 1000, 120000, AP_DEFAULTS.settings.verifyTimeoutMs);
  mutate(
    AP_MSG.SAVE_SETTINGS,
    { settings: { verifyTimeoutMs: value } },
    `Giving slow servers up to ${value} ms.`
  );
});

ui.setMaxAttempts.addEventListener('change', (event) => {
  const value = clamp(event.target.value, 1, 10, AP_DEFAULTS.settings.maxAttempts);
  mutate(
    AP_MSG.SAVE_SETTINGS,
    { settings: { maxAttempts: value } },
    `Stopping after ${value} ${value === 1 ? 'try' : 'tries'}.`
  );
});

ui.setLearn.addEventListener('change', (event) =>
  mutate(
    AP_MSG.SAVE_SETTINGS,
    { settings: { learnCredentials: event.target.checked } },
    event.target.checked ? 'Learning what you type.' : 'Not learning what you type.'
  )
);

ui.setToasts.addEventListener('change', (event) =>
  mutate(
    AP_MSG.SAVE_SETTINGS,
    { settings: { toastEnabled: event.target.checked } },
    event.target.checked ? 'Showing in-page notes.' : 'In-page notes off.'
  )
);

ui.setPatterns.addEventListener('change', (event) => {
  const patterns = event.target.value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const bad = patterns.find((pattern) => {
    try {
      new RegExp(pattern, 'i');
      return false;
    } catch {
      return true;
    }
  });
  if (bad) {
    setStatus(`"${bad}" is not a valid regular expression. Nothing was saved.`, 'error');
    return;
  }
  mutate(
    AP_MSG.SAVE_SETTINGS,
    { settings: { errorPatterns: patterns } },
    `Watching for ${patterns.length} ${patterns.length === 1 ? 'phrase' : 'phrases'}.`
  );
});

// --- Data events ----------------------------------------------------------------------------

// A BOM up front so Excel opens the CSV as UTF-8 instead of mangling accents.
function download(text, name, type) {
  const parts = type === 'text/csv' ? ['\uFEFF', text] : [text];
  const url = URL.createObjectURL(new Blob(parts, { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const today = () => new Date().toISOString().slice(0, 10);

async function exportAs(format) {
  const reply = await send(AP_MSG.EXPORT_DATA, { format });
  const text = format === 'csv' ? reply.csv : reply.json;
  if (!reply.ok || !text) {
    setStatus(reply.error || 'Nothing came back to download.', 'error');
    return;
  }
  download(text, `autopassword-${today()}.${format}`, format === 'csv' ? 'text/csv' : 'application/json');
  setStatus('Downloaded. The file holds your passwords in plain text.', 'ok');
}

ui.exportCsv.addEventListener('click', () => exportAs('csv'));
ui.exportData.addEventListener('click', () => exportAs('json'));

ui.downloadTemplate.addEventListener('click', () => {
  download(CSV_TEMPLATE, 'autopassword-template.csv', 'text/csv');
  setStatus('Template downloaded. Replace the example rows with your own.', 'ok');
});

async function runImport() {
  const file = ui.importFile.files?.[0];
  const mode = ui.importMode.value;
  let text;
  try {
    text = await file.text();
  } catch (err) {
    setStatus(`Could not read that file: ${String(err?.message ?? err)}`, 'error');
    return;
  }
  const format = /\.json$/i.test(file.name) || /^\s*\{/.test(text) ? 'json' : 'csv';
  const reply = await mutate(AP_MSG.IMPORT_DATA, { text, format, mode }, null);
  if (!reply) return;

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  let summary =
    format === 'csv'
      ? `Uploaded: ${plural(reply.sites, 'new site', 'new sites')}, ${plural(reply.added, 'login added', 'logins added')}, ${plural(reply.updated, 'password updated', 'passwords updated')}.`
      : `Uploaded ${plural(reply.sites ?? 0, 'site', 'sites')} from the backup.`;
  if (reply.errors?.length) summary += ` Skipped ${plural(reply.errors.length, 'row', 'rows')}: ${reply.errors.join('; ')}`;
  setStatus(summary, reply.errors?.length ? 'error' : 'ok');
  ui.importFile.value = '';
}

ui.importData.addEventListener('click', () => {
  const file = ui.importFile.files?.[0];
  if (!file) {
    setStatus('Choose a CSV or JSON file to upload first.', 'error');
    return;
  }
  if (ui.importMode.value === 'replace') {
    ui.importConfirmName.textContent = file.name;
    ui.importConfirm.hidden = false;
    ui.importConfirmYes.focus();
    return;
  }
  runImport();
});

ui.importConfirmNo.addEventListener('click', () => {
  ui.importConfirm.hidden = true;
  ui.importData.focus();
});

ui.importConfirmYes.addEventListener('click', () => {
  ui.importConfirm.hidden = true;
  runImport();
});

// --- Activity events ---------------------------------------------------------------------------

ui.clearLog.addEventListener('click', () => {
  ui.clearLogConfirm.hidden = false;
  ui.clearLogYes.focus();
});

ui.clearLogNo.addEventListener('click', () => {
  ui.clearLogConfirm.hidden = true;
  ui.clearLog.focus();
});

ui.clearLogYes.addEventListener('click', async () => {
  ui.clearLogConfirm.hidden = true;
  await mutate(AP_MSG.CLEAR_LOG, {}, 'Activity log cleared.');
});

// --- Boot ------------------------------------------------------------------------------------

// The popup links straight to a site with #site=<id>, or to the tour with #tour.
const deepLink = /^#site=(.+)$/.exec(location.hash);
if (deepLink) selectedId = decodeURIComponent(deepLink[1]);

const tour = createTour({
  steps: DASHBOARD_STEPS,
  selectTab,
  onDone() {
    if (data.settings.tourSeen !== true) mutate(AP_MSG.SAVE_SETTINGS, { settings: { tourSeen: true } }, null);
  },
});
el('start-tour').addEventListener('click', () => tour.start());

// New users meet the tour once, by itself; after that it is on request only.
load().then(() => {
  if (location.hash === '#tour' || data.settings.tourSeen !== true) tour.start();
});
