// Popup: the per-site control surface.
//
// It owns no state. Every read is GET_POPUP_STATE, every write is one AP_MSG
// to the background followed by a re-read, so what is on screen is always what
// the background actually stored.

const el = (id) => document.getElementById(id);

const ui = {
  body: document.body,
  globalEnabled: el('global-enabled'),
  globalEnabledText: el('global-enabled-text'),
  host: el('host'),
  pattern: el('pattern'),
  chainPanel: el('chain-panel'),
  chain: el('chain'),
  chainCount: el('chain-count'),
  chainHint: el('chain-hint'),
  togglesPanel: el('toggles-panel'),
  siteEnabled: el('site-enabled'),
  siteAutoSubmit: el('site-autosubmit'),
  siteFailover: el('site-failover'),
  unconfigured: el('unconfigured'),
  unconfiguredBody: el('unconfigured-body'),
  saveSite: el('save-site'),
  actions: el('actions'),
  loginNow: el('login-now'),
  editSite: el('edit-site'),
  status: el('status'),
  openOptions: el('open-options'),
};

let tab = null;
let settings = {};
let site = null;
let activeCredentialId = null;

// --- Talking to the background ---------------------------------------------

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

// Runs a mutation and refreshes from the background. Returns true on success so
// callers can decide whether to say anything.
async function mutate(type, payload, okText) {
  const reply = await send(type, payload);
  if (!reply.ok) {
    setStatus(reply.error || 'That did not save.', 'error');
    await load(); // put the controls back to what is really stored
    return false;
  }
  await load();
  if (okText) setStatus(okText, 'ok');
  return true;
}

// --- Reading state ----------------------------------------------------------

async function load() {
  const [active] = await AP_API.tabs.query({ active: true, currentWindow: true });
  tab = active ?? null;

  const reply = await send(AP_MSG.GET_POPUP_STATE, { tabId: tab?.id, url: tab?.url });
  if (!reply.ok) {
    setStatus(reply.error || 'Could not read your settings.', 'error');
    return;
  }

  settings = reply.settings ?? {};
  site = reply.site ?? null;
  activeCredentialId = reply.activeCredentialId ?? null;
  render();
}

// --- Rendering ---------------------------------------------------------------

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

function ago(timestamp) {
  const delta = Number(timestamp) - Date.now();
  for (const [unit, ms] of [['day', 86400000], ['hour', 3600000], ['minute', 60000]]) {
    if (Math.abs(delta) >= ms) return rtf.format(Math.round(delta / ms), unit);
  }
  return 'just now';
}

// Mirrors the background's ordering rule so the popup can show the chain in the
// order it will actually be walked: proven credentials first, then priority.
function orderCredentials(credentials) {
  return [...credentials].sort((a, b) => {
    const as = Number(a.lastSuccessAt) || 0;
    const bs = Number(b.lastSuccessAt) || 0;
    if (as !== bs) return bs - as;
    return (a.priority ?? 0) - (b.priority ?? 0);
  });
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function isWebPage(url) {
  return /^https?:/i.test(url ?? '');
}

function credentialRow(credential, index, isActive) {
  const li = document.createElement('li');
  li.className = 'link';
  if (isActive) li.setAttribute('aria-current', 'true');

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'link-hit';
  button.dataset.credentialId = credential.id;
  button.setAttribute(
    'aria-label',
    isActive
      ? `${credential.username} is first in the chain`
      : `Move ${credential.username} to the front of the chain`
  );

  const pin = document.createElement('span');
  pin.className = 'pin';

  const ord = document.createElement('span');
  ord.className = 'ord';
  ord.textContent = String(index + 1);

  const who = document.createElement('span');
  who.className = 'who';
  who.textContent = credential.username || '(no username)';

  const stamp = document.createElement('span');
  stamp.className = 'stamp';
  if (credential.lastSuccessAt) {
    stamp.textContent = `worked ${ago(credential.lastSuccessAt)}`;
    stamp.dataset.tone = 'ok';
  } else if (credential.lastFailAt) {
    stamp.textContent = `failed ${ago(credential.lastFailAt)}`;
    stamp.dataset.tone = 'bad';
  } else {
    stamp.textContent = 'untried';
  }

  button.append(pin, ord, who, stamp);
  li.append(button);
  return li;
}

function renderChain() {
  const credentials = orderCredentials(site.credentials ?? []);
  const activeId = activeCredentialId ?? credentials[0]?.id ?? null;

  ui.chain.replaceChildren();
  ui.chainCount.textContent = credentials.length ? `${credentials.length} sets` : '';

  if (!credentials.length) {
    ui.chainHint.textContent = 'Nothing stored for this site yet. Add a set in the dashboard, or just log in once and it will be learned.';
    return;
  }

  ui.chainHint.textContent = 'Tried from the top down until one gets you in. Pick one to move it first.';
  credentials.forEach((credential, index) => {
    ui.chain.append(credentialRow(credential, index, credential.id === activeId));
  });
}

function render() {
  const globalOn = settings.globalEnabled !== false;
  ui.globalEnabled.checked = globalOn;
  ui.globalEnabledText.textContent = globalOn ? 'Active' : 'Paused';
  ui.body.dataset.global = globalOn ? 'on' : 'off';

  const host = hostOf(tab?.url);

  if (!isWebPage(tab?.url)) {
    ui.host.textContent = 'Not a web page';
    ui.pattern.textContent = 'AutoPassword works on http and https pages.';
    ui.chainPanel.hidden = true;
    ui.togglesPanel.hidden = true;
    ui.actions.hidden = true;
    ui.unconfigured.hidden = true;
    return;
  }

  ui.host.textContent = host;

  if (!site) {
    ui.pattern.textContent = 'Not configured yet';
    ui.chainPanel.hidden = true;
    ui.togglesPanel.hidden = true;
    ui.actions.hidden = true;
    ui.unconfigured.hidden = false;
    ui.unconfiguredBody.textContent = `Save ${host} and AutoPassword will fill it from then on.`;
    return;
  }

  ui.pattern.textContent = site.urlPattern ?? '';
  ui.unconfigured.hidden = true;
  ui.chainPanel.hidden = false;
  ui.togglesPanel.hidden = false;
  ui.actions.hidden = false;

  ui.siteEnabled.checked = site.enabled !== false;
  ui.siteAutoSubmit.checked = site.autoSubmit !== false;
  ui.siteFailover.checked = site.failover !== false;
  ui.loginNow.disabled = !(site.credentials ?? []).length;

  renderChain();
}

// --- Events -------------------------------------------------------------------

ui.globalEnabled.addEventListener('change', (event) => {
  const on = event.target.checked;
  mutate(
    AP_MSG.SAVE_SETTINGS,
    { settings: { globalEnabled: on } },
    on ? 'AutoPassword is active.' : 'AutoPassword is paused everywhere.'
  );
});

for (const [control, key, onText, offText] of [
  [ui.siteEnabled, 'enabled', 'Filling here.', 'Not filling here.'],
  [ui.siteAutoSubmit, 'autoSubmit', 'Will press Sign in.', 'Will fill only.'],
  [ui.siteFailover, 'failover', 'Will walk the chain.', 'Will stop after one try.'],
]) {
  control.addEventListener('change', (event) => {
    mutate(
      AP_MSG.SAVE_SITE,
      { site: { ...site, [key]: event.target.checked } },
      event.target.checked ? onText : offText
    );
  });
}

ui.chain.addEventListener('click', (event) => {
  const button = event.target.closest('.link-hit');
  if (!button) return;
  const credentialId = button.dataset.credentialId;
  const credential = (site.credentials ?? []).find((c) => c.id === credentialId);
  mutate(
    AP_MSG.SET_ACTIVE_CREDENTIAL,
    { siteId: site.id, credentialId },
    `${credential?.username ?? 'That set'} goes first now.`
  );
});

ui.loginNow.addEventListener('click', async () => {
  setStatus('Filling the form…');
  const reply = await send(AP_MSG.LOGIN_NOW, { tabId: tab?.id });
  if (!reply.ok) {
    setStatus(reply.error || 'Could not start the login.', 'error');
    return;
  }
  setStatus('Sent to the page.', 'ok');
});

ui.saveSite.addEventListener('click', () => {
  let origin = '';
  try {
    origin = new URL(tab.url).origin;
  } catch {
    setStatus('This tab has no address to save.', 'error');
    return;
  }
  mutate(
    AP_MSG.SAVE_SITE,
    { site: { label: tab.title || hostOf(tab.url), urlPattern: `${origin}/*` } },
    'Saved. Add a credential set in the dashboard.'
  );
});

ui.editSite.addEventListener('click', () => {
  AP_API.tabs.create({ url: AP_API.runtime.getURL(`ui/options.html#site=${site.id}`) });
  window.close();
});

ui.openOptions.addEventListener('click', () => {
  AP_API.runtime.openOptionsPage();
  window.close();
});

load();
