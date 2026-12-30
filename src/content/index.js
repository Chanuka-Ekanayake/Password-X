// Page orchestrator: detect -> report -> fill -> watch -> report the outcome, plus
// capturing credentials the user types by hand. All policy lives in the background;
// this file only senses and acts.
globalThis.AP = globalThis.AP || {};

(() => {
  const REPORT_DEBOUNCE_MS = 500;
  const SCAN_DELAY_MS = 150;
  // Fill iterations per chain - a hard stop against looping. Must exceed the largest
  // allowed chain (10 sets, two hops each when two-step), or the last 'retry' reply is
  // dropped unfilled and the background later fails that set without ever trying it.
  const MAX_HOPS = 21;

  let lastReportUrl = '';
  let lastReportAt = 0;
  let lastFillKey = ''; // url|credentialId|hasUser|hasPass - never fill the same twice
  let lastCapture = '';
  let lastToastToken = '';
  let autoFilled = null; // what we typed, so we never "learn" our own fill back
  let busy = false;
  let scanTimer = 0;
  // The user's verdict settings, as last seen in a background reply. Manual learning
  // has to start watching synchronously at submit time, before any reply can arrive.
  let verdictCfg = {
    retryDelayMs: AP_DEFAULTS.settings.retryDelayMs,
    verifyTimeoutMs: AP_DEFAULTS.settings.verifyTimeoutMs,
    errorPatterns: AP_DEFAULTS.settings.errorPatterns,
  };
  const rememberCfg = (r) => {
    if (r && r.errorPatterns) {
      verdictCfg = { retryDelayMs: r.retryDelayMs, verifyTimeoutMs: r.verifyTimeoutMs, errorPatterns: r.errorPatterns };
    }
  };

  function send(type, payload) {
    try {
      return Promise.resolve(AP_API.runtime.sendMessage({ type, payload })).catch(() => null);
    } catch {
      return Promise.resolve(null); // extension reloaded out from under the page
    }
  }

  // Started BEFORE the submit: many forms render their error synchronously inside
  // the submit handler, and a watcher started afterwards never sees it appear.
  function watchOnce(p) {
    let stop = null;
    const outcome = new Promise((resolve) => {
      stop = AP.watch.start({
        retryDelayMs: p.retryDelayMs,
        verifyTimeoutMs: p.verifyTimeoutMs,
        typedPassword: p.password,
        errorPatterns: p.errorPatterns,
        onOutcome: resolve,
      });
    });
    return { outcome, cancel: stop, arm: stop.arm };
  }

  function waitForPassword(hints, timeoutMs) {
    return new Promise((resolve) => {
      const deadline = Date.now() + (timeoutMs || 4000);
      const tick = () => {
        if (AP.detect.findLoginFields(hints).pass) return resolve(true);
        if (Date.now() >= deadline) return resolve(false);
        setTimeout(tick, 200);
      };
      setTimeout(tick, 200);
    });
  }

  async function runAttempt(payload, forced) {
    if (!payload || busy) return;
    busy = true;
    let guard = !forced;
    try {
      let current = payload;
      for (let hop = 0; current && hop < MAX_HOPS; hop++) {
        const f = AP.detect.findLoginFields(current.fieldHints);
        if (!f.user && !f.pass) break;
        const key = [location.href, current.credentialId, !!f.user, !!f.pass].join('|');
        if (guard && key === lastFillKey) break;
        guard = false; // everything past here came from the background: a fresh instruction
        lastFillKey = key;
        autoFilled = { username: current.username, password: current.password };
        // A username-only screen of a two-step login has no verdict to watch for.
        const watcher = f.pass || !current.password ? watchOnce(current) : null;
        const res = AP.fill.fillAndSubmit({
          user: f.user,
          pass: f.pass,
          form: f.form,
          submit: f.submit,
          username: current.username,
          password: current.password,
          autoSubmit: current.autoSubmit !== false,
          beforeSubmit: watcher ? watcher.arm : null,
        });
        if (!res.filled || !res.submitted) {
          if (watcher) watcher.cancel();
          break;
        }
        if (!f.pass && current.password) {
          // Two-step login: that was the username screen. The password screen belongs
          // to the same attempt, so wait for it rather than reporting an outcome -
          // a password field appearing here is progress, not a failure.
          if (await waitForPassword(current.fieldHints, current.retryDelayMs)) continue;
          break; // it never came; leave the verdict to the next FORM_DETECTED
        }
        const outcome = await watcher.outcome;
        if (outcome.result === 'navigated') break; // the next page reports instead
        const reply = await send(AP_MSG.ATTEMPT_OUTCOME, {
          credentialId: current.credentialId,
          result: outcome.result,
          reason: outcome.reason,
        });
        current = reply && reply.ok && reply.action === 'retry' ? reply : null;
      }
    } finally {
      busy = false;
    }
  }

  async function scan() {
    if (busy) return;
    const url = location.href;
    const now = Date.now();
    if (url === lastReportUrl && now - lastReportAt < REPORT_DEBOUNCE_MS) return;
    const f = AP.detect.findLoginFields();
    if (!f.user && !f.pass) return;
    lastReportUrl = url;
    lastReportAt = now;
    const reply = await send(AP_MSG.FORM_DETECTED, { url, hasUser: !!f.user, hasPass: !!f.pass });
    if (!reply || !reply.ok) return;
    rememberCfg(reply);
    // 'retry' is what comes back when the login form reappearing after a full page
    // reload told the background the last credential failed. Same payload as 'fill',
    // and ignoring it would break failover on every classic (non-SPA) login form.
    if (reply.action === 'fill' || reply.action === 'retry') await runAttempt(reply, reply.action === 'retry');
  }

  function queueScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, SCAN_DELAY_MS);
  }

  function showToast(p) {
    if (!p || !p.message) return;
    // The background may both reply with the toast and push SHOW_TOAST; show one.
    if (p.undoToken && p.undoToken === lastToastToken) return;
    lastToastToken = p.undoToken || '';
    AP.toast.show(p.message, { undoToken: p.undoToken });
  }

  function captureManualEntry() {
    const f = AP.detect.findLoginFields();
    if (!f.user || !f.pass) return;
    const username = f.user.value;
    const password = f.pass.value;
    if (!username || !password) return;
    if (autoFilled && autoFilled.username === username && autoFilled.password === password) return;
    const sig = username + ' ' + password;
    if (sig === lastCapture) return; // a submit-button click fires both handlers
    lastCapture = sig;
    if (busy) return; // our own fill is mid-flight; never judge two logins at once
    // Watch from right now - this runs in the capture phase, before the page's own
    // submit handler can render an error - and only save if the site accepts it.
    busy = true;
    const watcher = watchOnce({ ...verdictCfg, password });
    const submitted = send(AP_MSG.CREDENTIAL_SUBMITTED, {
      url: location.href,
      username,
      password,
      fieldHints: {
        user: AP.detect.selectorFor(f.user),
        pass: AP.detect.selectorFor(f.pass),
        submit: AP.detect.selectorFor(f.submit),
      },
    });
    submitted.then((reply) => {
      if (reply && reply.learned === 'pending') return;
      watcher.cancel(); // nothing to learn (unchanged, or learning is off)
      busy = false;
    });
    watcher.outcome.then(async (outcome) => {
      const reply = await submitted;
      if (!reply || reply.learned !== 'pending') return;
      busy = false;
      if (outcome.result === 'navigated') return; // the next page reports the verdict
      resolveLearn(outcome.result);
    });
  }

  async function resolveLearn(result) {
    const reply = await send(AP_MSG.LEARN_RESOLVE, { result });
    if (reply && reply.ok && reply.message) showToast(reply);
  }

  // After a login that reloaded the page, this page decides whether it worked.
  async function finishPendingLearn() {
    const reply = await send(AP_MSG.LEARN_CHECK, {});
    if (!reply || !reply.pending) return;
    rememberCfg(reply);
    busy = true;
    try {
      const outcome = await watchOnce(reply).outcome;
      if (outcome.result !== 'navigated') await resolveLearn(outcome.result);
    } finally {
      busy = false;
    }
  }

  AP_API.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === AP_MSG.DO_FILL) {
      lastFillKey = ''; // an explicit instruction always overrides the loop guard
      runAttempt(msg.payload, true);
      sendResponse({ ok: true });
    } else if (msg.type === AP_MSG.SHOW_TOAST) {
      showToast(msg.payload);
      sendResponse({ ok: true });
    }
  });

  document.addEventListener(
    'submit',
    (e) => {
      const form = e.target;
      if (form && form.querySelector && form.querySelector('input[type=password]')) captureManualEntry();
    },
    true
  );

  document.addEventListener(
    'click',
    (e) => {
      const hit =
        e.target && e.target.closest
          ? e.target.closest('button, [role=button], input[type=submit], input[type=button]')
          : null;
      if (!hit) return;
      const f = AP.detect.findLoginFields();
      if (f.submit && (hit === f.submit || hit.contains(f.submit) || f.submit.contains(hit))) captureManualEntry();
    },
    true
  );

  // SPA route changes. history.pushState cannot be patched from a content script -
  // the page's call runs against the main world's wrapper, not ours - so DOM mutation
  // plus popstate/hashchange is what actually catches a soft navigation.
  window.addEventListener('popstate', queueScan);
  window.addEventListener('hashchange', queueScan);

  new MutationObserver((records) => {
    for (const r of records) {
      if (r.addedNodes.length) return queueScan();
    }
  }).observe(document.documentElement, { subtree: true, childList: true });

  finishPendingLearn().then(scan);
})();
