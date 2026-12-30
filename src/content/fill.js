// Filling and submitting. The native-setter dance below is the whole point of this
// file - see setValue.
globalThis.AP = globalThis.AP || {};

(() => {
  // React/Vue keep their own copy of the input value and overwrite anything they did
  // not see change. `el.value = x` is a plain property write on the instance that
  // shadows the prototype setter, so the framework never gets an input event with a
  // real target value and silently reverts the field. Going through the prototype's
  // own setter is what makes the change real.
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;

  function setValue(el, value) {
    if (!el) return false;
    try { el.focus(); } catch { /* detached or unfocusable */ }
    nativeSetter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    // Angular marks a control touched on blur; validators that gate the submit button
    // will not run until it fires.
    try { el.blur(); } catch { /* ignore */ }
    return true;
  }

  function pressEnter(el) {
    if (!el) return false;
    const init = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    for (const type of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(type, init));
    return true;
  }

  function submit(form, submitEl, target) {
    if (submitEl) { submitEl.click(); return true; }
    if (form && form.requestSubmit) { form.requestSubmit(); return true; }
    return pressEnter(target);
  }

  function fillAndSubmit(opts) {
    const o = opts || {};
    let filled = false;
    let last = null;
    // Two-step logins supply only one of the two fields; fill whichever is there.
    if (o.user && o.username) { filled = setValue(o.user, o.username) || filled; last = o.user; }
    if (o.pass && o.password) { filled = setValue(o.pass, o.password) || filled; last = o.pass; }
    if (!filled || o.autoSubmit === false) return { filled, submitted: false };
    if (o.beforeSubmit) o.beforeSubmit();
    return { filled, submitted: submit(o.form, o.submit, o.pass || last) };
  }

  AP.fill = { setValue, fillAndSubmit };
})();
