# AutoPassword — Design Spec

Date: 2026-10-19
Status: Approved

## Purpose

A browser extension that reproduces KeePass 2's auto-type behaviour in the browser:
detect a login form, fill username + password, press Sign In, and — if that credential
pair fails — automatically try the next pair stored for that environment. Credentials
are managed entirely from the extension UI, and credentials the user types by hand are
learned and written back to the store.

## Decisions (locked)

| Question | Decision |
|---|---|
| Storage at rest | Plaintext in `storage.local`. No master password. Format kept pluggable for a later encryption retrofit. |
| Auto-login aggressiveness | Fill **and** submit automatically; per-site `autoSubmit:false` override for fill-only. |
| Failure detection | Heuristic bundle: login form still present after `retryDelayMs`, OR error-regex text appears in newly added DOM. |
| Targets | Chrome/Edge MV3 **and** Firefox MV3, from one `src/` tree. |

### Accepted risk

Plaintext storage means read access to the browser profile directory, or a devtools
session on the extension, exposes every password in cleartext. This was chosen
deliberately for zero-friction auto-login. Mitigation: the vault module is the only
code that touches `storage.local`, so adding AES-GCM + PBKDF2 later is a change to one
file plus an unlock gate.

## Architecture

Three processes. The content script is a sensor/actuator with no decision-making; all
state and policy live in the background service worker.

    content.js (per tab)            background SW                  UI (popup/options)
      detect login form      ──▶      match site, pick cred   ◀──▶   CRUD, toggles, log
      fill + submit          ◀──      attempt state machine
      watch for outcome      ──▶      advance / stop
      capture manual typing  ──▶      learn (update or add)

**Why state lives in the background, in `storage.session`:** MV3 service workers are
killed after ~30s idle, and the page navigates mid-login, so neither process can hold
the attempt chain in memory. `storage.session` is memory-only (never written to disk),
survives SW restart, and is cleared when the browser closes.

## Data model

`storage.local`:

    {
      version: 1,
      settings: { globalEnabled, retryDelayMs, maxAttempts, learnCredentials,
                  toastEnabled, errorPatterns: [string] },
      sites: [ {
        id, label, urlPattern,            // glob, defaults to "<origin>/*"
        enabled, autoSubmit, failover, maxAttempts,
        fieldHints: { user, pass, submit },   // learned CSS selectors, optional
        credentials: [ { id, username, password, priority,
                         lastSuccessAt, lastFailAt, note } ]
      } ],
      log: [ { at, siteId, credentialId, event, detail } ]   // ring buffer, 200
    }

`storage.session`: `attempt:<tabId>` →
`{ siteId, currentCredentialId, triedCredentialIds[], startedAt, phase }`

Credential order on login: most recent `lastSuccessAt` first, then `priority` ascending.

## Field detection

Scoring, not a hardcoded selector list.

- **Password**: `input[type=password]`, visible, first in document order.
- **Username**: nearest preceding visible `text|email|tel` input, scored on
  `autocomplete=username`, and `name`/`id`/`placeholder`/associated-label regex.
- **Submit**: the form's submit control, else a button whose text matches
  `sign ?in|log ?in|continue|submit|next`, else `form.requestSubmit()`.
- Learned `fieldHints` selectors take priority over the heuristic when they resolve.
- **Two-step logins** (username page → password page) are handled by filling whichever
  field exists and continuing the same attempt across the navigation.

## Failover state machine

After a submit, the content script watches for `retryDelayMs` (default 4000):

- error-regex text appears in newly added DOM → **fail** immediately
- login form still present at timeout → **fail**
- form gone, no error → **success**: stamp `lastSuccessAt`, clear attempt state

On fail, the background advances to the next untried credential, subject to:
one full pass maximum, never the same credential twice in a chain, hard cap
`maxAttempts`. When the chain is exhausted: stop, red badge, notification. The cap is a
safety requirement, not a nicety — unbounded retry against a real IdP locks accounts.

## Learning

When the extension is active for a site, the content script captures field values at
submit time. The background diffs them against the stored entry:

- username known, password differs → update that credential
- username unknown → append a new credential
- otherwise → no-op

Either outcome shows an in-page toast naming what changed, with a 5-second **Undo**.

## UI

No framework, no build step; plain ES modules and CSS custom properties. Dark-first.

- **Popup**: current-site card, active credential, one-tap switch between sets, toggles
  (site enabled / auto-submit / failover), "Login now".
- **Options**: full CRUD, drag-to-reorder priority, show/hide password, JSON
  import/export, global settings, activity log.

## Build

`node build.mjs` copies `src/` to `dist/chrome` and `dist/firefox`. The only difference
is the manifest: `background.service_worker` vs `background.scripts`, plus
`browser_specific_settings.gecko.id`. Cross-browser API access is one shim line:
`const api = globalThis.browser ?? globalThis.chrome`. Zero runtime dependencies.

## QA

- **Unit** (`node:test`, zero deps): URL matching, credential ordering, failover state
  machine, learning diff, vault CRUD against a fake storage.
- **E2E** (Puppeteer, `--load-extension`): plain form, SPA with inline error, two-step
  username/password, and a wrong-then-right credential chain, against local fixtures.
  Puppeteer is the single devDependency; an extension whose job is DOM automation
  cannot be verified any other way.

## Out of scope

TOTP/2FA, cloud sync, password generator, breach checking, master password.
