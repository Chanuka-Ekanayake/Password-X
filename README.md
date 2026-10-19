# AutoPassword

KeePass 2's auto-type, rebuilt for the browser. It finds the login form, types your
username and password, presses Sign In — and if that credential pair is rejected, it
automatically tries the next one you have stored for that environment.

Chrome, Edge and Firefox. No accounts, no sync, no runtime dependencies.

## What it does

- **Auto-login.** When a site you have configured opens a login form, the extension
  fills it and submits. No clicking.
- **Multiple credentials per environment, with failover.** Store as many username and
  password pairs as you like per site. If the first is rejected, the next is tried
  automatically. Failover is a per-site switch, so you can turn it off where retries
  are risky.
- **It learns.** Type a new password by hand and the extension notices: a known
  username with a changed password updates that credential, an unknown username is
  added as a new one. A toast tells you what changed and offers **Undo** for five
  seconds.
- **Two-step logins work.** Username page, then password page, the Microsoft and
  Google pattern, is handled as a single attempt.
- **It knows what not to touch.** Signup and change-password forms (two password
  fields, or `autocomplete="new-password"`) are left alone.

## Security: read this before you store anything

**Passwords are stored unencrypted** in the browser's extension storage. There is no
master password, by design, because requiring one would mean typing it before
auto-login could work.

The practical consequence: anyone who can read your browser profile directory, or open
devtools against the extension, can read every password in plain text. That includes
malware running as your user account, anyone with physical access to an unlocked
machine, and your device backups.

Use it for test, staging and internal environments where that trade is reasonable.
Think hard before putting a production banking password in it.

Encryption is a contained change if you want it later — `src/background/vault.js` is
the only module that touches storage, so AES-GCM with a PBKDF2-derived key plus an
unlock gate goes in one file.

## Install

Build first:

```bash
npm install
node build.mjs
```

**Chrome / Edge** — open `chrome://extensions`, turn on *Developer mode*, click
*Load unpacked*, select `dist/chrome`.

**Firefox** — open `about:debugging#/runtime/this-firefox`, click
*Load Temporary Add-on*, select `dist/firefox/manifest.json`. Firefox 128 or newer.
Temporary add-ons are cleared when Firefox restarts.

## Using it

Click the toolbar icon on any login page and choose **Save this site** — the extension
creates an entry from the current URL. Add your credentials, and the next time that
page loads it logs you in.

The popup is the per-site control surface: which credential is active, and switches for
site enabled / auto-submit / failover. The options page is the full dashboard — every
site, every credential, drag to reorder which one is tried first, global settings,
JSON import and export, and an activity log of what the extension did and why.

### Settings that matter

| Setting | Default | What it controls |
| --- | --- | --- |
| Retry delay | 4000 ms | How long to wait after submitting before judging the attempt failed. Raise it for slow sites. |
| Max attempts | 3 | Hard cap on credentials tried per login chain. |
| Auto-submit | on | Off means fill only — you press the button. |
| Failover | on | Off means one attempt, then stop. |
| Learn credentials | on | Whether manually typed credentials are written back. |

**On max attempts:** the cap exists because repeated failed logins lock accounts. The
extension never loops — it tries each credential at most once per chain, stops at the
cap, and shows a red badge. Set the cap below your identity provider's lockout
threshold.

### How failure is detected

After submitting, the extension watches the page for the retry delay. It treats the
attempt as failed if an error message matching one of the configured patterns appears,
or if the login form is still sitting there when the timer runs out. Anything else
counts as success. The error patterns are editable in settings — add one if a site of
yours reports failures in wording the defaults miss.

## Development

```
src/shared/constants.js   the contract: AP_API shim, message types, defaults
src/background/           vault, URL matching, failover state machine, learning, router
src/content/              field detection, fill, toast, outcome watcher, orchestrator
src/ui/                   popup and options dashboard
test/unit/                node:test, no browser, no dependencies
test/e2e/                 Puppeteer against dist/chrome and local fixture login pages
```

The background service worker holds all state and policy; the content script only
senses and acts. Attempt state lives in `storage.session` because MV3 service workers
are killed after about 30 seconds idle and the page navigates mid-login.

```bash
npm test          # unit tests
npm run test:e2e  # end-to-end, needs a build first
npm run test:all  # build, unit, e2e
```

`node build.mjs` copies `src/` to `dist/chrome` and `dist/firefox`, swapping in the
right manifest. There is no bundler — the files that ship are the files in `src/`.
