// Post-submit outcome watcher: error text appears -> fail now; login form still
// standing at the deadline -> fail; otherwise success.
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

  function start(options) {
    const { retryDelayMs = 4000, errorPatterns, onOutcome } = options || {};
    const regexes = compile(errorPatterns);
    let done = false;
    let observer = null;
    let timer = 0;

    const teardown = () => {
      done = true;
      clearTimeout(timer);
      if (observer) observer.disconnect();
      observer = null;
      window.removeEventListener('pagehide', teardown);
    };

    const finish = (result, reason) => {
      if (done) return;
      teardown();
      try {
        if (onOutcome) onOutcome({ result, reason });
      } catch { /* caller's problem, not ours */ }
    };

    // A full-page navigation tears this context down anyway; the outcome is then
    // decided by the background when the next page reports its form (or does not).
    window.addEventListener('pagehide', teardown);

    if (regexes.length) {
      observer = new MutationObserver((records) => {
        let added = '';
        for (const r of records) {
          if (r.type === 'characterData') added += ' ' + (r.target.data || '');
          else for (const n of r.addedNodes) added += ' ' + (n.textContent || '');
        }
        if (!added.trim()) return;
        for (const re of regexes) {
          if (re.test(added)) return finish('fail', 'error-text');
        }
      });
      observer.observe(document.body || document.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    }

    timer = setTimeout(() => {
      const fields = AP.detect.findLoginFields();
      finish(fields.pass ? 'fail' : 'success', fields.pass ? 'form-still-present' : 'form-gone');
    }, retryDelayMs);

    return () => { if (!done) teardown(); };
  }

  AP.watch = { start };
})();
