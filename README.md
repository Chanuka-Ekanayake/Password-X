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
  added as a new one. Nothing is saved until the site accepts the login, so a typo
  never overwrites a password that works. A toast tells you what changed and offers **Undo** for five
  seconds.
- **Two-step logins work.** Username page, then password page, the Microsoft and
  Google pattern, is handled as a single attempt.
- **Several instances of one address.** The same URL often points at different
  environments (a local build against Dev DB today, QA DB tomorrow). Save the address
  once per instance with **Add instance**, give each its own credential chain, and
  switch between them from the popup. Use `*://*/HRM/*` to cover one path on every host.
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

AutoPassword is not in the Chrome Web Store or on Firefox Add-ons; you build it from this
repository and load it into the browser yourself. It takes about two minutes.

### 1. Get the code and build it

You need [Node.js](https://nodejs.org) 18 or newer and Git.

```bash
git clone https://github.com/Chanuka-Ekanayake/Password-X.git
cd Password-X
npm install
node build.mjs
```

The build writes two folders: `dist/chrome` (Chrome and Edge) and `dist/firefox`.

### 2. Add it to your browser

**Chrome**

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `dist/chrome` folder.
4. Click the puzzle-piece icon in the toolbar and pin **AutoPassword** so its icon is
   always visible.

**Microsoft Edge**

1. Open `edge://extensions`.
2. Turn on **Developer mode** (left-hand panel).
3. Click **Load unpacked** and select the `dist/chrome` folder.
4. Click the puzzle-piece icon in the toolbar and choose the eye icon next to
   **AutoPassword** to show it in the toolbar.

**Firefox** (128 or newer)

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `dist/firefox/manifest.json`.

Firefox removes temporary add-ons when it closes, so you load it again after each
restart. Keep a download of your data (Settings → Your data) so you can upload it back.

### 3. First run

The dashboard opens by itself with a short tour; the toolbar popup has a tour of its own
the first time you open it. To start using it, open a login page, click the AutoPassword
icon, choose **Save this site**, and add your logins in the dashboard - or upload them
from a CSV file (Settings → Your data → Download the template).

### Getting a new version

```bash
git pull
npm install
node build.mjs
```

Then open `chrome://extensions` (or `edge://extensions`) and click the **reload** icon on
AutoPassword. Your sites and passwords stay. **Do not click Remove** - removing an
extension deletes everything it stored.

**Upgrading from a copy loaded before version 1.1** (one time only): earlier builds did
not have a fixed extension id, so the browser treats this version as a different
extension that starts empty. Before upgrading, open the old dashboard → Settings →
**Export to a file**. Then remove the old AutoPassword, load `dist/chrome` as above, and
upload that file under Settings → Your data with **Add to what is here**.

### Troubleshooting

- **"Manifest file is missing or unreadable"** - you selected the repository folder;
  select `dist/chrome` (or `dist/firefox/manifest.json`) instead, after running
  `node build.mjs`.
- **Nothing is filled on a page you already had open** - reload the page; the extension
  only starts on pages loaded after it was installed or reloaded.
- **The page signs in slowly and AutoPassword gives up too early** - raise *Give slow
  servers up to* in Settings.

## Updating without losing your data

Your sites and passwords live in the browser's extension storage and survive updates, as
long as the browser sees the update as the *same* extension:

- **Chrome / Edge** — the manifest carries a fixed `key`, so the extension id is the same
  whichever folder you unpack a new version into. Load the new folder with *Load unpacked*
  (or copy it over the old folder and press *Reload*). **Do not press Remove** — removing
  an extension deletes its storage.
- **Firefox** — the add-on id is fixed (`autopassword@local`). A temporary add-on is still
  cleared when Firefox restarts, so keep a download of your data.

Stored data carries a schema version. When an update changes the stored shape, it upgrades
your data in place the first time it loads; upgrades only add or fill in fields, never
remove them. Backups made by older versions are upgraded the same way when uploaded.

Before any reinstall, use **Settings → Your data → Download**.

## Moving data in and out

Settings → Your data:

- **Download as spreadsheet (CSV)** — one row per login: `name, instance, url, username,
  password, note`. Opens in Excel; values that a spreadsheet would run as a formula are
  written safely and come back exactly on upload.
- **Download full backup (JSON)** — everything, including settings and login history.
- **Upload** a CSV or JSON file. *Add to what is here* updates the password of a username
  that already exists on that site and instance and adds the rest; *Replace everything*
  asks for confirmation first.
- **Download the template** to start fresh. Rows with the same `url` and `instance` become
  one site, tried top to bottom. `url` takes a pattern (`https://app/*`) or a plain page
  address, which covers its folder (`http://host/HRM/Login.aspx` → `http://host/HRM/*`).

## Using it

New here? A short guided tour opens the first time you see the dashboard. Replay it any
time from **Tour** at the top of the dashboard, or **Take the tour** in the popup.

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
| Give slow servers up to | 20000 ms | If the page still looks busy at the retry delay (form locked, spinner, password still in the box), keep waiting up to this long before judging. Error text still fails an attempt immediately. |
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

## Contributing

Changes reach `main` only through a pull request that passes CI and is approved by the
code owner. See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow, and
[SECURITY.md](SECURITY.md) to report a security problem privately.
