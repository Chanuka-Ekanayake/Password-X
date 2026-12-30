// Introduction tours for the dashboard and the toolbar popup: a spotlight on the real
// control plus a card that explains it. Steps whose control is not on screen (no site
// saved yet, say) are skipped, so a tour always matches what the person actually sees.

export const DASHBOARD_STEPS = [
  {
    tab: 'tab-sites',
    title: 'Welcome to AutoPassword',
    body:
      'AutoPassword signs you in to the sites you save - local, QA and app-server builds - and ' +
      'tries your next login if one is rejected. This tour shows where everything is.',
  },
  {
    tab: 'tab-sites',
    target: '#add-site',
    title: 'Save a site',
    body:
      'Add the address of a login page here. Quicker still: open the login page, click the ' +
      'AutoPassword icon in the toolbar and choose Save this site.',
  },
  {
    tab: 'tab-sites',
    target: '#site-pattern',
    title: 'Which pages it covers',
    body:
      '* stands for anything. http://localhost:5000/* covers that whole app, and ' +
      '*://*/HRM/* covers the HRM path on every host.',
  },
  {
    tab: 'tab-sites',
    target: '#add-instance',
    title: 'One address, several environments',
    body:
      'When the same URL can point at different databases or servers, add an instance for each ' +
      'with its own logins. The toolbar popup lets you switch between them.',
  },
  {
    tab: 'tab-sites',
    target: '.chain-block',
    title: 'Your logins, in order',
    body:
      'Logins are tried top to bottom until one gets you in. Drag to reorder. A login that ' +
      'worked recently moves to the front by itself.',
  },
  {
    tab: 'tab-settings',
    target: '#set-verify',
    title: 'Slow servers',
    body:
      'If the page is still busy after Sign in - a spinner, a locked form - AutoPassword waits up ' +
      'to this long before deciding the login failed.',
  },
  {
    tab: 'tab-settings',
    target: '#set-learn',
    title: 'It learns as you type',
    body:
      'Sign in by hand with a new password and it is saved once the site accepts it. A short note ' +
      'in the page lets you undo it.',
  },
  {
    tab: 'tab-settings',
    target: '[aria-labelledby="data-rubric"]',
    title: 'Your data',
    body:
      'Download your sites as a spreadsheet or a full backup, or upload one. New here? Download ' +
      'the template, fill in your logins and upload it.',
  },
  {
    target: 'label[for="global-enabled"]',
    title: 'Pause any time',
    body:
      'This switch pauses AutoPassword everywhere. Replay this tour from Tour, up here - the ' +
      'toolbar popup has a short tour of its own.',
  },
];

export const POPUP_STEPS = [
  {
    title: 'AutoPassword on this page',
    body:
      'Open this from the toolbar on any login page. It shows what AutoPassword will do here ' +
      'and lets you change it.',
  },
  {
    target: '#save-site',
    title: 'Save this site',
    body: 'Not saved yet? One click saves this address. Then add your logins in the dashboard.',
  },
  {
    target: '#instance-row',
    title: 'Pick the instance',
    body:
      'This address is saved for several environments. Choose the one to sign in to, then ' +
      'reload the page.',
  },
  {
    target: '#chain-panel',
    title: 'Your logins, in order',
    body:
      'Tried top to bottom until one works. Click a login to try it first. The list scrolls ' +
      'when there are many.',
  },
  {
    target: '#toggles-panel',
    title: 'Switches for this site',
    body: 'Turn filling off here, fill without pressing Sign in, or stop after the first try.',
  },
  {
    target: '#login-now',
    title: 'Log in now',
    body: 'Fills and signs in straight away - handy after picking a different login or instance.',
  },
  {
    target: 'label[for="global-enabled"]',
    title: 'Pause everywhere',
    body: 'This switch pauses AutoPassword on every site until you turn it back on.',
  },
  {
    target: '#open-options',
    title: 'The dashboard',
    body: 'Every site, login and setting, plus import and export. It has a full tour too.',
  },
];

function visible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/**
 * @param {{steps: object[], selectTab?: (id: string) => void, onDone: () => void}} hooks
 * onDone runs once when the tour is finished, skipped or closed.
 */
export function createTour({ steps: allSteps, selectTab = () => {}, onDone }) {
  const blocker = document.createElement('div');
  blocker.className = 'tour-blocker';
  const spot = document.createElement('div');
  spot.className = 'tour-spot';
  spot.setAttribute('aria-hidden', 'true');

  const card = document.createElement('div');
  card.className = 'tour-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', 'tour-title');
  card.setAttribute('aria-describedby', 'tour-body');
  card.innerHTML = `
    <p class="tour-step" aria-live="polite"></p>
    <h2 class="tour-title" id="tour-title"></h2>
    <p class="tour-body" id="tour-body"></p>
    <div class="tour-actions">
      <button type="button" class="btn-quiet" id="tour-skip">Skip tour</button>
      <span class="tour-nav">
        <button type="button" class="btn" id="tour-back">Back</button>
        <button type="button" class="btn btn-primary" id="tour-next">Next</button>
      </span>
    </div>`;
  for (const node of [blocker, spot, card]) node.hidden = true;
  document.body.append(blocker, spot, card);

  const $ = (sel) => card.querySelector(sel);
  let steps = [];
  let at = 0;
  let current = null; // the highlighted element, for repositioning
  let returnFocus = null;

  // Only the steps whose control exists right now, so "3 of 7" is never a lie.
  function plan() {
    return allSteps.filter((step) => {
      if (!step.target) return true;
      if (step.tab) selectTab(step.tab);
      return visible(document.querySelector(step.target));
    });
  }

  function place() {
    const margin = 12;
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    // A step with nothing to point at dims the whole page instead.
    blocker.classList.toggle('dim', !current);
    if (!current) {
      spot.hidden = true;
      card.style.left = `${Math.max(margin, (innerWidth - cw) / 2)}px`;
      card.style.top = `${Math.max(margin, (innerHeight - ch) / 2)}px`;
      return;
    }
    const r = current.getBoundingClientRect();
    const pad = 6;
    spot.hidden = false;
    Object.assign(spot.style, {
      left: `${r.left - pad}px`,
      top: `${r.top - pad}px`,
      width: `${r.width + pad * 2}px`,
      height: `${r.height + pad * 2}px`,
    });
    // Below the control if it fits, else above; always inside the window.
    const below = r.bottom + pad + margin;
    const top = below + ch <= innerHeight - margin ? below : Math.max(margin, r.top - pad - margin - ch);
    const left = Math.min(Math.max(margin, r.left), innerWidth - cw - margin);
    card.style.top = `${top}px`;
    card.style.left = `${left}px`;
  }

  function show(i) {
    at = i;
    const step = steps[at];
    if (step.tab) selectTab(step.tab);
    current = step.target ? document.querySelector(step.target) : null;
    if (current) current.scrollIntoView({ block: 'center', behavior: 'instant' });

    $('.tour-step').textContent = `${at + 1} of ${steps.length}`;
    $('.tour-title').textContent = step.title;
    $('.tour-body').textContent = step.body;
    $('#tour-back').hidden = at === 0;
    const last = at === steps.length - 1;
    $('#tour-next').textContent = last ? 'Finish' : at === 0 ? 'Show me' : 'Next';
    place();
    $('#tour-next').focus();
  }

  function close() {
    if (card.hidden) return;
    for (const node of [blocker, spot, card]) node.hidden = true;
    removeEventListener('resize', place);
    removeEventListener('scroll', place, true);
    document.removeEventListener('keydown', onKey, true);
    if (allSteps[0].tab) selectTab(allSteps[0].tab);
    returnFocus?.focus?.();
    onDone();
  }

  const next = () => (at < steps.length - 1 ? show(at + 1) : close());
  const back = () => at > 0 && show(at - 1);

  function onKey(event) {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); next(); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); back(); }
    else if (event.key === 'Tab') {
      // Keep keyboard focus inside the card while it is open.
      const items = [...card.querySelectorAll('button:not([hidden])')];
      const i = items.indexOf(document.activeElement);
      const to = event.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i + 1) % items.length;
      event.preventDefault();
      items[to].focus();
    }
  }

  $('#tour-next').addEventListener('click', next);
  $('#tour-back').addEventListener('click', back);
  $('#tour-skip').addEventListener('click', close);

  return {
    start() {
      if (!card.hidden) return;
      returnFocus = document.activeElement;
      steps = plan();
      for (const node of [blocker, spot, card]) node.hidden = false;
      addEventListener('resize', place);
      addEventListener('scroll', place, true);
      document.addEventListener('keydown', onKey, true);
      show(0);
    },
  };
}
