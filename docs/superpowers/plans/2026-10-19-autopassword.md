# AutoPassword Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Chrome/Edge/Firefox MV3 extension that auto-fills and submits login forms, falls over to the next stored credential pair when one fails, and learns credentials the user types by hand.

**Architecture:** Content script is a sensor/actuator (detect, fill, submit, watch, report). The background service worker owns all state and policy (vault in `storage.local`, per-tab attempt chain in `storage.session`). UI pages talk only to the background. Spec: `docs/superpowers/specs/2026-10-19-autopassword-design.md`.

**Tech Stack:** Vanilla ES2022. Zero runtime dependencies. `node:test` for unit tests, Puppeteer for E2E. `node build.mjs` emits `dist/chrome` and `dist/firefox`.

## Global Constraints

- **No runtime dependencies.** Puppeteer is the only devDependency.
- **No bundler.** Shipped files are the authored files.
- **Browser API access is `AP_API`** (`globalThis.browser ?? globalThis.chrome`), already defined in `src/shared/constants.js`. Never reference `chrome.*` directly.
- **`src/shared/constants.js` is the contract** (`AP_MSG`, `AP_DEFAULTS`, `AP_API`). It is a classic script that only assigns to `globalThis`; never add `import`/`export` to it. Extend it only by adding keys.
- **Background and UI are ES modules.** Content scripts are **classic scripts** (MV3 forbids modules there) that share the `globalThis.AP` namespace and are loaded in manifest order: `shared/constants.js`, `content/detect.js`, `content/fill.js`, `content/toast.js`, `content/watch.js`, `content/index.js`.
- **Pure logic must be unit-testable without a browser:** `matcher.js`, `attempts.js`, `learning.js` import nothing from `AP_API`; `vault.js` takes its storage area by injection.
- **Message envelope:** `{type, payload}` in, `{ok: true, ...data}` or `{ok: false, error}` out.
- **Never retry unbounded.** The failover chain stops after one pass over the credential list, capped by `min(site.maxAttempts, settings.maxAttempts)`.
- Code style: 2-space indent, single quotes, semicolons. Comments explain *why*, not *what*.

---

## File Structure

```
src/
  manifest.chrome.json        done   MV3 manifest (Chrome/Edge)
  manifest.firefox.json       done   identical + background.scripts + gecko id
  shared/constants.js         done   AP_API, AP_MSG, AP_DEFAULTS
  background/
    vault.js                  T1     storage.local CRUD, import/export, log
    matcher.js                T2     URL glob matching, credential ordering
    attempts.js               T3     failover state machine + storage.session
    learning.js               T4     diff submitted credentials against vault
    index.js                  T5     message router, badge, notifications
  content/
    detect.js                 T6     login-field detection by scoring
    fill.js                   T7     native-setter fill + submit
    toast.js                  T8     shadow-DOM toast with Undo
    watch.js                  T9     post-submit success/failure watcher
    index.js                  T10    in-page orchestrator
  ui/
    theme.css                 T11    design tokens
    popup.html/.js/.css       T12    per-site control surface
    options.html/.js/.css     T13    full CRUD dashboard
  icons/icon{16,48,128}.png   T11    generated, no binary deps
test/
  unit/*.test.js              T1-T4  node:test
  fixtures/*.html, server.mjs T14    local login pages
  e2e/*.test.js               T15    Puppeteer against dist/chrome
```

---

### Task 1: Vault (`src/background/vault.js`)

**Files:** Create `src/background/vault.js`, `test/unit/vault.test.js`

**Interfaces — Produces:**

```js
export function createVault(area)   // area: {get(key), set(obj)} - chrome.storage.local shape
// returns an object with:
//   loadAll(): Promise<{version, settings, sites, log}>   // seeds AP_DEFAULTS on first run
//   getSettings(): Promise<Settings>
//   setSettings(partial): Promise<Settings>
//   listSites(): Promise<Site[]>
//   getSite(siteId): Promise<Site|null>
//   upsertSite(site): Promise<Site>          // assigns id + AP_DEFAULTS.site when new
//   deleteSite(siteId): Promise<void>
//   upsertCredential(siteId, cred): Promise<Credential>   // assigns id + priority when new
//   deleteCredential(siteId, credId): Promise<void>
//   reorderCredentials(siteId, orderedIds): Promise<void> // rewrites priority 0..n
//   stampCredential(siteId, credId, ok): Promise<void>    // lastSuccessAt | lastFailAt
//   appendLog(entry): Promise<void>          // ring buffer, AP_DEFAULTS.LOG_LIMIT
//   clearLog(): Promise<void>
//   exportJson(): Promise<string>
//   importJson(json, mode): Promise<{sites: number}>      // mode 'merge' | 'replace'
export const vault = createVault(AP_API.storage.local)
```

Types (JSDoc typedefs in the file):
`Site = {id, label, urlPattern, enabled, autoSubmit, failover, maxAttempts, fieldHints:{user,pass,submit}, credentials: Credential[]}`
`Credential = {id, username, password, priority, lastSuccessAt, lastFailAt, note}`

**Steps:**
- [ ] Write `test/unit/vault.test.js` with a `fakeArea()` helper (an in-memory `{get,set}`) covering: first load seeds defaults; `upsertSite` assigns an id and site defaults; `upsertSite` on an existing id patches without dropping credentials; `upsertCredential` assigns incrementing priority; `deleteCredential` leaves other credentials intact; `reorderCredentials` rewrites priority to match the given order; `appendLog` caps at `AP_DEFAULTS.LOG_LIMIT`; `exportJson` to `importJson('replace')` round-trips; `importJson('merge')` keeps existing sites and adds new ones; `importJson` rejects malformed JSON with a thrown Error.
- [ ] Run `node --test test/unit/vault.test.js` — expect failures (module missing).
- [ ] Implement `vault.js`. Ids: `crypto.randomUUID()`. All writes go through a single read-modify-write helper so the stored shape stays `{version, settings, sites, log}`.
- [ ] Run `node --test test/unit/vault.test.js` — expect PASS.
- [ ] Commit: `feat(background): vault storage layer`

---

### Task 2: Matcher (`src/background/matcher.js`)

**Files:** Create `src/background/matcher.js`, `test/unit/matcher.test.js`

**Interfaces — Produces:**

```js
export function globToRegExp(pattern)         // '*' => '.*', everything else escaped, anchored
export function defaultPatternFor(url)        // 'https://a.com/x?y' -> 'https://a.com/*'
export function matchSite(sites, url)         // best enabled match, or null
export function orderCredentials(credentials) // sorted copy; does not mutate
```

`matchSite` picks the **most specific** match: among sites whose pattern matches, the one with the longest non-wildcard prefix. Disabled sites are skipped.
`orderCredentials`: credentials with `lastSuccessAt` first (most recent first), then the rest by `priority` ascending.

**Steps:**
- [ ] Write `test/unit/matcher.test.js`: `globToRegExp` escapes regex metacharacters (`a.com` must not match `axcom`); pattern matching is anchored (`https://a.com/*` must not match `https://evil.com/?x=https://a.com/`); `defaultPatternFor` strips path/query/hash and keeps port; `matchSite` prefers `https://a.com/admin/*` over `https://a.com/*`; `matchSite` skips `enabled:false`; `matchSite` returns null on no match; `orderCredentials` puts the most recent `lastSuccessAt` first then priority order, and does not mutate the input array.
- [ ] Run the test — expect failures.
- [ ] Implement `matcher.js`.
- [ ] Run the test — expect PASS.
- [ ] Commit: `feat(background): site matching and credential ordering`

---

### Task 3: Failover state machine (`src/background/attempts.js`)

**Files:** Create `src/background/attempts.js`, `test/unit/attempts.test.js`

**Interfaces — Consumes:** `orderCredentials` from `./matcher.js`.
**Produces:**

```js
export function createAttemptStore(sessionArea)
//   get(tabId): Promise<Attempt|null>
//   set(tabId, attempt): Promise<void>
//   clear(tabId): Promise<void>
// Attempt = {siteId, currentCredentialId, triedCredentialIds: string[], startedAt, phase}
// phase: 'filling' | 'submitted' | 'done'

export function startAttempt(site, settings)
// -> {attempt, credential} | null   (null when the site has no usable credential)

export function decideNext(site, settings, attempt, outcome)
// outcome: {result: 'success' | 'fail', reason}
// -> {action: 'stop', status: 'success' | 'exhausted' | 'disabled', reason}
//  | {action: 'retry', credential, attempt}
```

Rules: `success` always stops with `status:'success'`. On `fail` — stop with `exhausted` if `site.failover === false`, or if every credential is in `triedCredentialIds`, or if `triedCredentialIds.length >= min(site.maxAttempts, settings.maxAttempts)`. Otherwise retry with the first ordered untried credential, returning an updated `attempt`. `decideNext` is pure — it never writes storage.

**Steps:**
- [ ] Write `test/unit/attempts.test.js`: `startAttempt` picks the ordered-first credential and records it in `triedCredentialIds`; `startAttempt` returns null for a site with zero credentials; success stops; fail with `failover:false` stops as `exhausted` after the first try; fail walks credentials in order with no repeats; a 5-credential site with `maxAttempts:3` stops after 3 tries; exhausting all credentials stops as `exhausted`; `decideNext` does not mutate the attempt it was given; `createAttemptStore` round-trips and clears state keyed `attempt:<tabId>`.
- [ ] Run the test — expect failures.
- [ ] Implement `attempts.js`.
- [ ] Run the test — expect PASS.
- [ ] Commit: `feat(background): failover state machine`

---

### Task 4: Learning (`src/background/learning.js`)

**Files:** Create `src/background/learning.js`, `test/unit/learning.test.js`

**Interfaces — Produces:**

```js
export function diffCredentials(site, submitted)
// submitted: {username, password}
// -> {kind: 'none'} | {kind: 'add', credential: {username, password}}
//  | {kind: 'update', credentialId, previousPassword, username}
```

Rules: empty username or password gives `none`. Username matches an existing credential (case-insensitive, trimmed) and password is identical gives `none`. Same username, different password gives `update`. Unknown username gives `add`.

**Steps:**
- [ ] Write `test/unit/learning.test.js`: blank username gives none; blank password gives none; exact match gives none; known username with a new password gives update carrying `previousPassword`; unknown username gives add; username comparison ignores case and surrounding whitespace; a site with no credentials yields add.
- [ ] Run the test — expect failures.
- [ ] Implement `learning.js`.
- [ ] Run the test — expect PASS.
- [ ] Commit: `feat(background): credential learning diff`

---

### Task 5: Background router (`src/background/index.js`)

**Files:** Create `src/background/index.js`
**Consumes:** every export from Tasks 1-4.

Responsibilities, one small handler per message type:

- `FORM_DETECTED {url, hasUser, hasPass}` — if `!settings.globalEnabled` reply `{ok:true, action:'none', reason:'disabled'}`. Match the site. If an attempt exists for this tab in phase `submitted`, treat this as a **failed** login (the form came back) and route through `decideNext`. Otherwise `startAttempt`. Reply `{ok:true, action:'fill', username, password, credentialId, autoSubmit, fieldHints, retryDelayMs, errorPatterns}` or `{ok:true, action:'none', reason}`.
- `ATTEMPT_OUTCOME {credentialId, result, reason}` — `stampCredential`, `appendLog`, `decideNext`. Reply `{ok:true, action:'retry', ...fillPayload}` or `{ok:true, action:'stop', status}`. On `exhausted`: red badge `!` on the tab plus one `notifications.create`. On `success`: clear the badge and the attempt.
- `CREDENTIAL_SUBMITTED {url, username, password, fieldHints}` — only when `settings.learnCredentials`. Match or create the site (new sites use `defaultPatternFor(url)` and the page title as label), persist learned `fieldHints`, apply `diffCredentials`, write the change, mint an undo token into an in-memory `Map` *and* mirror it to `storage.session` (the worker can be killed before Undo is clicked). Reply `{ok:true, learned, message, undoToken}`.
- `UNDO_LEARN {undoToken}` — restore `previousPassword`, or delete the added credential. One-shot: delete the token after use.
- UI messages: `GET_POPUP_STATE`, `GET_ALL`, `SAVE_SITE`, `DELETE_SITE`, `SAVE_CREDENTIAL`, `DELETE_CREDENTIAL`, `REORDER_CREDENTIALS`, `SET_ACTIVE_CREDENTIAL`, `SAVE_SETTINGS`, `EXPORT_DATA`, `IMPORT_DATA`, `CLEAR_LOG` — thin pass-throughs to the vault.
- `LOGIN_NOW {tabId}` — clear the attempt for that tab, `startAttempt`, `AP_API.tabs.sendMessage(tabId, {type: DO_FILL, payload})`.
- `tabs.onRemoved` — clear that tab's attempt state. `runtime.onInstalled` — seed defaults.

**Steps:**
- [ ] Implement `index.js`. Every `onMessage` handler must `return true` (or be wrapped in an async dispatcher that does) so the async reply survives.
- [ ] Wrap the whole dispatch in try/catch and reply `{ok:false, error: String(err)}`; a thrown handler must never leave the content script waiting.
- [ ] `node build.mjs` then load `dist/chrome` unpacked in Chrome; confirm the service worker registers with no console errors.
- [ ] Commit: `feat(background): message router and failover orchestration`

---

### Task 6: Field detection (`src/content/detect.js`)

**Files:** Create `src/content/detect.js`

**Interfaces — Produces** (classic script, attaches to `globalThis.AP`):

```js
AP.detect = {
  isVisible(el),                       // offsetParent/rects + visibility/opacity + not disabled
  findLoginFields(hints),              // hints: {user, pass, submit} | undefined
  //   -> {user: HTMLInputElement|null, pass: HTMLInputElement|null,
  //       form: HTMLFormElement|null, submit: Element|null}
  findSubmit(form, passEl),
  selectorFor(el),                     // stable CSS selector: #id, else [name=], else nth-of-type path
}
```

Detection rules: `pass` is the first visible `input[type=password]`. `user` is the nearest **preceding** visible `input` of type text/email/tel, scored on `autocomplete="username"` (+10), `type=email` (+4), and `/user|email|login|account|phone|mobile/i` against `name`/`id`/`placeholder`/`aria-label`/associated `<label>` text (+3); same-form candidates (+5). Reject `autocomplete="new-password"` fields and any input inside a form that also has 2+ password fields (a signup or change-password form). `findSubmit`: `form.querySelector('[type=submit]')`, else a `button`/`[role=button]`/`input[type=button]` whose text matches `/sign ?in|log ?in|continue|next|submit|anmelden|connexion/i`. Resolve `hints` selectors first and fall back to the heuristic when they do not resolve.

**Steps:**
- [ ] Implement `detect.js`. It must be side-effect free apart from defining `AP.detect` — Task 15 loads it into fixture pages and asserts against it directly.
- [ ] Verify against the Task 14 fixtures in a browser console: each fixture returns the fields its filename promises, and `signup.html` returns `{user:null, pass:null}`.
- [ ] Commit: `feat(content): login field detection`

---

### Task 7: Fill and submit (`src/content/fill.js`)

**Files:** Create `src/content/fill.js`

```js
AP.fill = {
  setValue(el, value),   // native value setter + input & change events, bubbles: true
  fillAndSubmit({user, pass, username, password, autoSubmit, form, submit}) // -> {filled, submitted}
}
```

`setValue` **must** use `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)` before dispatching events — assigning `el.value` directly is invisible to React/Vue controlled inputs and is the single most common reason extensions like this silently fail. Also dispatch `focus` before and `blur` after so Angular validators run. Fill whichever of `user`/`pass` is present (two-step logins supply only one). Submit order: click the resolved submit element, else `form.requestSubmit()`, else dispatch an `Enter` keydown on the password field.

**Steps:**
- [ ] Implement `fill.js`.
- [ ] Commit: `feat(content): native-setter fill and submit`

---

### Task 8: Toast (`src/content/toast.js`)

**Files:** Create `src/content/toast.js`

```js
AP.toast = { show(text, {undoToken, timeoutMs = 5000} = {}) }  // -> dismiss()
```

Renders into a closed shadow root on a `<div>` appended to `documentElement` so page CSS cannot touch it. `z-index: 2147483647`, bottom-right, slide-in. When `undoToken` is present, show an **Undo** button that sends `{type: AP_MSG.UNDO_LEARN, payload:{undoToken}}` and then swaps the text to "Reverted". Must match the UI agent's token palette (Task 11) — dark surface, single accent.

**Steps:**
- [ ] Implement `toast.js`.
- [ ] Commit: `feat(content): in-page toast with undo`

---

### Task 9: Outcome watcher (`src/content/watch.js`)

**Files:** Create `src/content/watch.js`

```js
AP.watch = { start({retryDelayMs, errorPatterns, onOutcome}) }  // -> cancel()
// onOutcome({result: 'success' | 'fail', reason})
```

A `MutationObserver` on `document.body` (subtree, childList + characterData) scans **newly added text only** against `errorPatterns` (compiled case-insensitively, each wrapped in try/catch so one bad user pattern cannot kill the watcher) and fires an immediate `fail`. At `retryDelayMs`, re-run `AP.detect.findLoginFields()`: a visible password field still present gives `fail`, otherwise `success`. Fires `onOutcome` at most once, then disconnects. Must survive the page navigating away (no error on teardown).

**Steps:**
- [ ] Implement `watch.js`.
- [ ] Commit: `feat(content): post-submit outcome watcher`

---

### Task 10: Content orchestrator (`src/content/index.js`)

**Files:** Create `src/content/index.js`

Flow:
1. On `document_idle` and on every SPA URL change (patch `history.pushState`/`replaceState` plus `popstate`), plus a `MutationObserver` that re-checks when a password field appears, call `AP.detect.findLoginFields()`. Debounce to one report per 500ms per URL.
2. If a password or username field exists, send `FORM_DETECTED`. On `{action:'fill'}`, call `AP.fill.fillAndSubmit(...)`, then if submitted start `AP.watch.start(...)` and send `ATTEMPT_OUTCOME` with the result. If the reply to that is `{action:'retry'}`, fill again with the new credential and watch again.
3. Listen for `DO_FILL` (popup "Login now") and run the same fill path.
4. Listen for `SHOW_TOAST`.
5. Capture manual entry: on `submit` (capture phase) of any form holding a password field, and on a click of a resolved submit element, read the current field values and send `CREDENTIAL_SUBMITTED` with `fieldHints` from `AP.detect.selectorFor`. Skip when the values were the ones just auto-filled.
6. Guard against loops: never fill the same credential into the same URL twice in a row without a background instruction.

**Steps:**
- [ ] Implement `index.js`.
- [ ] `node build.mjs`, reload the unpacked extension, and confirm an end-to-end fill against `test/fixtures/simple.html`.
- [ ] Commit: `feat(content): page orchestrator`

---

### Task 11: Design tokens and icons (`src/ui/theme.css`, `src/icons/*`)

**Files:** Create `src/ui/theme.css`, `src/icons/icon{16,48,128}.png`, `tools/make-icons.mjs`

`theme.css` holds CSS custom properties only — colour (dark base, one accent, success/warn/danger), spacing scale, radii, type scale, shadows, transitions — plus a `@media (prefers-color-scheme: light)` block. Everything in Tasks 12 and 13 references these variables; no hard-coded colours anywhere else.

Icons are generated by `tools/make-icons.mjs` using `node:zlib` to emit valid PNGs (no image dependency, no hand-committed binary blobs). A lock glyph in the accent colour on a transparent field.

**Steps:**
- [ ] Write `tools/make-icons.mjs` and run `node tools/make-icons.mjs`; verify the three PNGs decode by loading them in a browser tab.
- [ ] Write `theme.css`.
- [ ] Commit: `feat(ui): design tokens and generated icons`

---

### Task 12: Popup (`src/ui/popup.{html,js,css}`)

**Files:** Create the three files. `popup.html` loads `../shared/constants.js` as a classic script **before** `popup.js` as `type="module"`.

Content: header with the global on/off switch; a current-site card (favicon, host, matched pattern or "Not configured yet"); the active credential with a one-tap switcher over the other sets; three per-site toggles (enabled / auto-submit / failover); a primary **Login now** button; a footer link to the options page. An unconfigured site shows a single "Save this site" action that creates the entry from the current tab URL. State comes from `GET_POPUP_STATE`; every mutation goes through the background and re-renders from the reply.

**Steps:**
- [ ] Implement the popup.
- [ ] Load unpacked, open on a fixture page, and verify every control round-trips to storage.
- [ ] Commit: `feat(ui): popup`

---

### Task 13: Options dashboard (`src/ui/options.{html,js,css}`)

**Files:** Create the three files, same script-loading rule as Task 12.

Content: a sites list (search box, add site) with per-site detail — label, URL pattern, the four toggles, and a credential table (username, masked password with a reveal toggle, note, drag handle to reorder priority, last-success stamp, delete). Global settings: retry delay, max attempts, learn-credentials, toasts, editable error patterns. Data: export to a `.json` download, import with merge or replace. An activity log table with a clear button. Deletes ask for confirmation inline (never `window.confirm`).

**Steps:**
- [ ] Implement the options page.
- [ ] Exercise every CRUD path by hand against the live extension, including an export then import round trip.
- [ ] Commit: `feat(ui): options dashboard`

---

### Task 14: Fixtures (`test/fixtures/`)

**Files:** Create `simple.html`, `spa-error.html`, `two-step.html`, `delayed.html`, `signup.html`, `credentials.js`, `server.mjs`

All fixtures accept `good@test.local` / `correct-horse` and reject everything else. `server.mjs` is a dependency-free `node:http` static server on port 8711 that exports `start()` and `stop()` for the E2E tests.

- `simple.html` — classic form, full page reload, renders "Invalid username or password" on failure.
- `spa-error.html` — no navigation; JS injects an inline error node on failure, swaps to a dashboard view on success. Must use a React-style controlled input so a direct `el.value` assignment would be ignored — this is the fixture that proves Task 7's native setter.
- `two-step.html` — username screen, then password screen.
- `delayed.html` — resolves 2500ms after submit, to exercise `retryDelayMs`.
- `signup.html` — two password fields; the extension must refuse to touch it.

**Steps:**
- [ ] Write the fixtures and the server.
- [ ] Run `node test/fixtures/server.mjs` and load each page by hand to confirm both the success and failure paths behave.
- [ ] Commit: `test: login page fixtures and static server`

---

### Task 15: E2E suite (`test/e2e/`)

**Files:** Create `test/e2e/helpers.mjs`, `test/e2e/autologin.test.js`, `test/e2e/failover.test.js`, `test/e2e/learning.test.js`

`helpers.mjs` launches Puppeteer headless with `--load-extension=dist/chrome --disable-extensions-except=dist/chrome`, resolves the extension id from the service-worker target, and exposes `seedVault(data)` (evaluated in the service-worker context) and `getVault()`.

Cases:
- `simple.html` with one good credential — lands on the success page without any interaction.
- `spa-error.html` with a React-style controlled input — the fill is actually seen by the app (guards the native setter).
- failover bad, bad, good — logs in on the third, `lastSuccessAt` stamped on the third credential only.
- failover with `failover:false` — stops after one failure, no second attempt.
- failover with all-bad credentials — stops after `maxAttempts`, badge set, no infinite loop (assert the attempt count directly).
- `two-step.html` — both screens filled, one attempt.
- `signup.html` — nothing is filled.
- learning — typing a new password for a known username updates that credential; typing an unknown username appends one; Undo restores the previous value.

**Steps:**
- [ ] Run `npm install` (Puppeteer).
- [ ] Write `helpers.mjs`, then one test file at a time, running each as it is written.
- [ ] Run `npm run test:all` — expect PASS.
- [ ] Commit: `test: end-to-end extension suite`

---

### Task 16: Hardening and docs

- [ ] Add `test/unit/protocol.test.js`: the manifest's `content_scripts[0].js` order matches the Global Constraints list; every `AP_MSG` value is referenced somewhere under `src/`; no file under `src/` references `chrome.` or `browser.` outside `shared/constants.js`.
- [ ] Add `test/unit/manifest.test.js`: both manifests parse, carry the same `version`, and every path they reference exists on disk.
- [ ] Write `README.md`: what it does, install-unpacked instructions for Chrome and Firefox, a plain statement that passwords are stored unencrypted and what that means, how failover and learning behave, and how to run the tests.
- [ ] Run `npm run test:all` one final time.
- [ ] Commit: `docs: readme and protocol guards`
