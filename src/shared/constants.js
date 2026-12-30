// Single source of truth for the message protocol, defaults and the browser shim.
//
// This file is deliberately written as a CLASSIC script that only assigns to
// globalThis, so the exact same file works in all three worlds:
//   - content scripts  : listed first in manifest.content_scripts.js
//   - background (ESM) : import '../shared/constants.js'  (side-effect import)
//   - UI pages         : <script src="../shared/constants.js"></script>
// Do NOT add import/export syntax here; it would break the content-script load.

globalThis.AP_API = globalThis.browser ?? globalThis.chrome;

globalThis.AP_MSG = Object.freeze({
  // content -> background
  FORM_DETECTED: 'FORM_DETECTED',
  ATTEMPT_OUTCOME: 'ATTEMPT_OUTCOME',
  CREDENTIAL_SUBMITTED: 'CREDENTIAL_SUBMITTED',
  LEARN_CHECK: 'LEARN_CHECK',
  LEARN_RESOLVE: 'LEARN_RESOLVE',
  UNDO_LEARN: 'UNDO_LEARN',
  // background -> content
  DO_FILL: 'DO_FILL',
  SHOW_TOAST: 'SHOW_TOAST',
  // ui -> background
  GET_POPUP_STATE: 'GET_POPUP_STATE',
  GET_ALL: 'GET_ALL',
  SAVE_SITE: 'SAVE_SITE',
  DELETE_SITE: 'DELETE_SITE',
  SAVE_CREDENTIAL: 'SAVE_CREDENTIAL',
  DELETE_CREDENTIAL: 'DELETE_CREDENTIAL',
  REORDER_CREDENTIALS: 'REORDER_CREDENTIALS',
  SET_ACTIVE_CREDENTIAL: 'SET_ACTIVE_CREDENTIAL',
  SET_ACTIVE_INSTANCE: 'SET_ACTIVE_INSTANCE',
  SAVE_SETTINGS: 'SAVE_SETTINGS',
  EXPORT_DATA: 'EXPORT_DATA',
  IMPORT_DATA: 'IMPORT_DATA',
  LOGIN_NOW: 'LOGIN_NOW',
  CLEAR_LOG: 'CLEAR_LOG',
});

globalThis.AP_DEFAULTS = Object.freeze({
  // Storage schema version. Bump it only together with a new step in
  // background/vault.js MIGRATIONS that upgrades the previous version's data.
  version: 2,
  settings: Object.freeze({
    globalEnabled: true,
    retryDelayMs: 4000,
    // How long a page that still looks busy (locked form, spinner, our password
    // still in the box) may take to answer before the attempt is judged.
    verifyTimeoutMs: 20000,
    maxAttempts: 3,
    learnCredentials: true,
    toastEnabled: true,
    // Set once the introduction tour has been finished or skipped.
    tourSeen: false,
    popupTourSeen: false,
    // Matched case-insensitively against text added to the DOM after a submit.
    errorPatterns: Object.freeze([
      'invalid (username|password|credential|login)',
      'incorrect (username|password)',
      '(username|password) (is )?(incorrect|wrong|invalid)',
      'login failed',
      'authentication failed',
      'wrong (username|password|credentials)',
      'account (is )?(locked|disabled)',
      'these credentials do not match',
      'try again',
    ]),
  }),
  site: Object.freeze({
    enabled: true,
    autoSubmit: true,
    failover: true,
    maxAttempts: 3,
  }),
  LOG_LIMIT: 200,
});
