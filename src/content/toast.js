// In-page toast. Rendered into a CLOSED shadow root so page CSS cannot restyle it
// and page script cannot reach into it.
globalThis.AP = globalThis.AP || {};

(() => {
  // Mirrors ui/theme.css, duplicated because a shadow root inherits nothing from the
  // page and content scripts have no stylesheet of their own on the page.
  const CSS_TEXT = `
    .t {
      position: fixed; right: 16px; bottom: 16px; max-width: 320px;
      display: flex; align-items: center; gap: 12px;
      padding: 12px 14px; border-radius: 10px;
      background: #16181d; color: #e8eaed; border: 1px solid #2c2f36;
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
      background: transparent; border: 1px solid #6c9cff; color: #6c9cff;
    }
    button:hover { background: #6c9cff; color: #0d0f13; }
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
