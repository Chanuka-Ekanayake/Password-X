// In-page toast. Rendered into a CLOSED shadow root so page CSS cannot restyle it
// and page script cannot reach into it.
globalThis.AP = globalThis.AP || {};

(() => {
  // Values mirror ui/theme.css (--surface, --border, --text, --brass, --text-on-brass).
  // Duplicated, not imported: a shadow root inherits nothing and a content script has
  // no stylesheet of its own on the page. Keep in step with theme.css by hand.
  const CSS_TEXT = `
    .t {
      position: fixed; right: 16px; bottom: 16px; max-width: 320px;
      display: flex; align-items: center; gap: 12px;
      padding: 12px 14px; border-radius: 10px;
      background: #141924; color: #e6eaf2; border: 1px solid #2a3344;
      box-shadow: 0 8px 24px rgba(0, 0, 0, .45);
      font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
      transform: translateY(12px); opacity: 0;
      transition: transform .18s ease, opacity .18s ease;
    }
    .t.in { transform: none; opacity: 1; }
    .m { flex: 1; }
    button {
      font: inherit; font-weight: 600; cursor: pointer;
      padding: 5px 10px; border-radius: 6px;
      background: transparent; border: 1px solid #e3a82f; color: #f2c45c;
    }
    button:hover { background: #e3a82f; color: #171b24; }
    button:focus-visible { outline: 2px solid #f2c45c; outline-offset: 2px; }
    @media (prefers-reduced-motion: reduce) { .t { transition: none; } }
  `;

  function show(text, options) {
    const { undoToken, timeoutMs = 5000 } = options || {};
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    const box = document.createElement('div');
    box.className = 't';
    const msg = document.createElement('span');
    msg.className = 'm';
    msg.textContent = String(text == null ? '' : text); // never innerHTML: text can carry a username
    box.append(msg);
    root.append(style, box);

    let timer = 0;
    let gone = false;
    const dismiss = () => {
      if (gone) return;
      gone = true;
      clearTimeout(timer);
      box.classList.remove('in');
      setTimeout(() => host.remove(), 200);
    };

    if (undoToken) {
      const undo = document.createElement('button');
      undo.textContent = 'Undo';
      undo.addEventListener('click', () => {
        undo.remove();
        msg.textContent = 'Reverted';
        try {
          Promise.resolve(AP_API.runtime.sendMessage({ type: AP_MSG.UNDO_LEARN, payload: { undoToken } })).catch(() => {});
        } catch { /* extension context gone */ }
        clearTimeout(timer);
        timer = setTimeout(dismiss, 2000);
      });
      box.append(undo);
    }

    document.documentElement.append(host);
    requestAnimationFrame(() => box.classList.add('in'));
    if (timeoutMs > 0) timer = setTimeout(dismiss, timeoutMs);
    return dismiss;
  }

  AP.toast = { show };
})();
