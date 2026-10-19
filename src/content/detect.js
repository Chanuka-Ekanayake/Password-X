// Login-field detection by scoring. Read-only: no listeners, no page mutation,
// so the E2E suite can load this file alone and call it against a fixture.
globalThis.AP = globalThis.AP || {};

(() => {
  const TEXTY = new Set(['text', 'email', 'tel']);
  const USER_RE = /user|email|login|account|phone|mobile|identifier/i;
  const SUBMIT_RE = /sign ?in|log ?in|continue|next|submit|anmelden|connexion/i;

  function isVisible(el) {
    if (!el || el.nodeType !== 1 || el.disabled) return false;
    // offsetParent is null for display:none but also for position:fixed, hence rects.
    if (!el.offsetParent && !el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
  }

  function visiblePasswords(scope) {
    return Array.from(scope.querySelectorAll('input[type=password]')).filter(isVisible);
  }

  // Refuse signup and change-password forms. Typing the user's live password into a
  // "choose a new password" box would write it somewhere it does not belong.
  function isForbidden(pass) {
    const ac = (pass.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.includes('new-password')) return true;
    return visiblePasswords(pass.form || document).length >= 2;
  }

  function labelText(el) {
    const labels = el.labels;
    return labels && labels.length ? Array.from(labels, (l) => l.textContent || '').join(' ') : '';
  }

  function score(el, pass) {
    let s = 0;
    if ((el.getAttribute('autocomplete') || '').toLowerCase().includes('username')) s += 10;
    if (el.type === 'email') s += 4;
    const text = [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), labelText(el)].join(' ');
    if (USER_RE.test(text)) s += 3;
    if (pass && el.form && el.form === pass.form) s += 5;
    return s;
  }

  function findUser(pass) {
    let pool = Array.from(document.querySelectorAll('input')).filter((el) => TEXTY.has(el.type) && isVisible(el));
    // "Nearest preceding": a field after the password box is a second factor, not a name.
    if (pass) pool = pool.filter((el) => pass.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING);
    let best = null;
    let bestScore = -Infinity;
    for (const el of pool) {
      const s = score(el, pass);
      if (s >= bestScore) { best = el; bestScore = s; } // ties go to the nearest-preceding field
    }
    // On a two-step screen there is no password field to anchor on, so demand positive
    // evidence - otherwise every search box on the web looks like a username field.
    if (!best || (!pass && bestScore < 3)) return null;
    return best;
  }

  function findSubmit(form, passEl) {
    const scope = form || (passEl && passEl.closest && passEl.closest('form')) || document;
    const explicit = Array.from(scope.querySelectorAll('button[type=submit], input[type=submit]')).find(isVisible);
    if (explicit) return explicit;
    for (const el of scope.querySelectorAll('button, [role=button], input[type=button]')) {
      if (!isVisible(el)) continue;
      const text = [el.value, el.getAttribute('aria-label'), el.textContent].join(' ');
      if (SUBMIT_RE.test(text)) return el;
    }
    // A <button> with no type inside a form submits it.
    if (form) return Array.from(form.querySelectorAll('button:not([type])')).find(isVisible) || null;
    return null;
  }

  // Learned hints can go stale or be malformed; a bad one must fall back, not throw.
  function resolveHint(sel) {
    if (!sel) return null;
    try {
      const el = document.querySelector(sel);
      return el && isVisible(el) ? el : null;
    } catch {
      return null;
    }
  }

  function findLoginFields(hints) {
    const h = hints || {};
    const none = { user: null, pass: null, form: null, submit: null };
    let pass = resolveHint(h.pass);
    let refused = false;
    if (pass && isForbidden(pass)) { pass = null; refused = true; }
    if (!pass) {
      for (const p of visiblePasswords(document)) {
        if (isForbidden(p)) { refused = true; continue; }
        pass = p;
        break;
      }
    }
    // A refused password field means this page is a signup or password-change form:
    // do not offer the username either, or the orchestrator would still type into it.
    if (!pass && refused) return none;

    const user = resolveHint(h.user) || findUser(pass);
    if (!pass && !user) return none;
    const form = (pass && pass.form) || (user && user.form) || null;
    return { user, pass, form, submit: resolveHint(h.submit) || findSubmit(form, pass || user) };
  }

  function selectorFor(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.id) return '#' + CSS.escape(el.id);
    const name = el.getAttribute('name');
    if (name) return el.tagName.toLowerCase() + '[name="' + CSS.escape(name) + '"]';
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      const tag = n.tagName.toLowerCase();
      const sibs = n.parentElement ? Array.from(n.parentElement.children).filter((c) => c.tagName === n.tagName) : [n];
      parts.unshift(sibs.length > 1 ? tag + ':nth-of-type(' + (sibs.indexOf(n) + 1) + ')' : tag);
    }
    return parts.length ? 'html > ' + parts.join(' > ') : null;
  }

  AP.detect = { isVisible, findLoginFields, findSubmit, selectorFor };
})();
