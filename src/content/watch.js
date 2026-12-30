// Post-submit outcome watcher: error text appears -> fail now. At the deadline,
// a page that still looks like it is verifying (form locked, spinner, our password
// still sitting in the box) gets more time, up to verifyTimeoutMs. Only then: login
// form still standing -> fail; otherwise success.
globalThis.AP = globalThis.AP || {};

(() => {
  function compile(patterns) {
    const out = [];
    for (const p of patterns || []) {
      // One malformed user-supplied pattern must not take the whole watcher down.
      try { out.push(new RegExp(p, 'i')); } catch { /* skip */ }
    }
    return out;
  }

  const BUSY_SEL = '[aria-busy="true"], [role="progressbar"], [class*="spinner" i], [class*="loading" i], [class*="loader" i]';
  const RECHECK_MS = 500;

  // Non-zero size: an always-present zero-height loader (nprogress, pace) must not count.
  const rendered = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };

  // "Still verifying" signals. Any one of them means the server has not answered yet.
  // Slow app servers are the norm on dev/QA boxes; judging those as failures fails
  // over mid-request and types the next set into a form that is about to succeed.
  function stillVerifying(fields, typedPassword) {
    // Forms that lock themselves while the request is in flight. A disabled password
    // box is invisible to detect.findLoginFields, which used to read as "form gone".
    for (const p of document.querySelectorAll('input[type=password]')) {
      if (!rendered(p)) continue;
      // Not readOnly: readonly-until-focus is a common anti-autofill trick, not a lock.
      if (p.disabled) return true;
      const btn = p.form && p.form.querySelector('button[type=submit], input[type=submit], button:not([type])');
      if (btn && (btn.disabled || btn.getAttribute('aria-disabled') === 'true')) return true;
    }
    for (const el of document.querySelectorAll(BUSY_SEL)) {
      if (el !== document.body && el !== document.documentElement && rendered(el)) return true;
    }
    // A rejected login almost always clears or replaces the password box; one that
    // still holds exactly what we typed has most likely not been answered yet.
    return Boolean(fields.pass && typedPassword && fields.pass.value === typedPassword);
  }

  function start(options) {
    const { retryDelayMs = 4000, verifyTimeoutMs = 20000, typedPassword, errorPatterns, onOutcome } = options || {};
    const hardStop = Date.now() + Math.max(retryDelayMs, verifyTimeoutMs);
    const regexes = compile(errorPatterns);
    // Error text the page shows by un-hiding an element adds no new text, so the
    // observer misses it; check what is visible instead. Only trusted when no error
    // was already on screen when we started - a stale one says nothing about this try.
    const errorVisible = () => {
      const text = (document.body && document.body.innerText) || '';
      return regexes.some((re) => re.test(text));
    };
    // An error already on screen (from the previous set) only counts again once it
    // has been seen to go away - pages that re-show the same element do exactly that.
    const staleError = errorVisible();
    let seenClear = !staleError;
    const freshError = () => {
      if (!errorVisible()) { seenClear = true; return false; }
      return seenClear;
    };
    let done = false;
    let observer = null;
    let timer = 0;

    const teardown = () => {
      done = true;
      clearTimeout(timer);
      if (observer) observer.disconnect();
      observer = null;
      window.removeEventListener('pagehide', onPageHide);
    };

    const finish = (result, reason) => {
      if (done) return;
      teardown();
      try {
        if (onOutcome) onOutcome({ result, reason });
      } catch { /* caller's problem, not ours */ }
    };

    // A full-page navigation: the outcome is decided by the background when the next
    // page reports its form (or does not). Still resolve, or a page restored from the
    // back/forward cache would stay "busy" forever and never scan again.
    const onPageHide = () => finish('navigated', 'page-hidden');
    window.addEventListener('pagehide', onPageHide);

    if (regexes.length) {
      observer = new MutationObserver((records) => {
        let added = '';
        for (const r of records) {
          if (r.type === 'characterData') added += ' ' + (r.target.data || '');
          else for (const n of r.addedNodes) added += ' ' + (n.textContent || '');
        }
        for (const re of regexes) {
          if (added.trim() && re.test(added)) return finish('fail', 'error-text');
        }
        if (freshError()) finish('fail', 'error-text');
      });
      observer.observe(document.body || document.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
        // An error shown by un-hiding an element changes only attributes.
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden'],
      });
    }

    const verdict = () => {
      const fields = AP.detect.findLoginFields();
      if (freshError()) return finish('fail', 'error-text');
      if (stillVerifying(fields, typedPassword)) {
        if (Date.now() < hardStop) {
          timer = setTimeout(verdict, RECHECK_MS);
          return;
        }
        // Out of patience with the page still locked or busy: that is no success.
        // (A disabled password box is invisible to findLoginFields, which would
        // otherwise read as "form gone" and stamp a wrong set as working.)
        return finish('fail', 'verify-timeout');
      }
      finish(fields.pass ? 'fail' : 'success', fields.pass ? 'form-still-present' : 'form-gone');
    };
    timer = setTimeout(verdict, retryDelayMs);

    const cancel = () => { if (!done) teardown(); };
    // Called right before the submit: drops mutations the fill itself caused (a
    // framework re-rendering its stale error on input) so they are not read as this
    // attempt's verdict.
    cancel.arm = () => { if (observer) observer.takeRecords(); };
    return cancel;
  }

  AP.watch = { start };
})();
