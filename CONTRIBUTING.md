# Contributing to AutoPassword

Thanks for helping. This page covers how to get set up, how to make a change, and how it gets into `main`.

## Ground rules

- `main` is protected. Nobody pushes to it directly, including the owner. Every change goes through a pull request.
- Every pull request needs CI to pass and an approval from the code owner (@Chanuka-Ekanayake) before it can merge.
- Never commit real passwords, usernames, internal host names or keys, not even in tests, fixtures or screenshots. Use the placeholders in `test/fixtures/credentials.js`.
- Found a security problem? Don't open an issue. Follow [SECURITY.md](SECURITY.md).

## Set up

You need Node.js 22 or later (the test commands rely on it) and Chrome.

```sh
git clone https://github.com/Chanuka-Ekanayake/Password-X.git
cd Password-X
npm ci
npm run build          # writes dist/chrome and dist/firefox
npm test               # unit tests
npm run test:e2e       # end-to-end tests in headless Chrome
```

To try your build by hand, load `dist/chrome` as an unpacked extension (see the README). Run `npm run build` again after each change, then click the reload icon on the extension's card.

## Making a change

1. Open an issue first for anything bigger than a small fix, so we can agree on the approach.
2. Branch from the latest `main`. If you can't create branches here, fork the repository and work in your fork.

   | Kind of change | Branch name |
   | --- | --- |
   | New feature | `feature/short-description` |
   | Bug fix | `fix/short-description` |
   | Docs, tooling, tidy-up | `chore/short-description` |

3. Write a failing test first, then the code. Unit tests live in `test/unit`, browser tests in `test/e2e`.
4. Keep commits focused and write messages in the [Conventional Commits](https://www.conventionalcommits.org/) style used in the history: `feat: ...`, `fix: ...`, `chore: ...`, `docs: ...`, `test: ...`.
5. Push and open a pull request into `main`. Fill in the template.
6. Address review comments with new commits. Don't force-push once review has started. Pull requests are squash-merged, and the branch is deleted after merging.

## Things that need extra care

- **Stored data.** People keep their logins in `storage.local` across updates. If you change the vault's shape, bump `AP_DEFAULTS.version` in `src/shared/constants.js`, add a step to `MIGRATIONS` in `src/background/vault.js`, and add a unit test that upgrades old data. Never drop fields you don't recognise.
- **Extension ID.** Don't change or remove `key` in `src/manifest.chrome.json` or `gecko.id` in `src/manifest.firefox.json`. Changing either one gives the extension a new ID, and every user loses their saved data.
- **Permissions.** Adding a permission to a manifest needs a reason in the pull request description.
- **Dependencies.** The extension itself has no runtime dependencies. Keep it that way unless there's no reasonable alternative. Dev dependencies are fine.
- **UI.** Use the tokens in `src/ui/theme.css`. Check light and dark themes, and keyboard focus.

## Releasing

The owner bumps the version in `package.json` and both manifests, merges, and tags the merge commit `vX.Y.Z`.
