## What and why
<!-- What does this change, and what problem does it solve? Link the issue: Closes #123 -->

## How it was tested
- [ ] `npm test` passes
- [ ] `npm run test:e2e` passes (or CI is green)
- [ ] Loaded `dist/chrome` in the browser and tried the change by hand

## Checklist
- [ ] No real passwords, usernames, hosts or keys in code, tests, fixtures or screenshots
- [ ] Stored data stays readable: any change to the vault shape has a migration in `src/background/vault.js` and a test
- [ ] README updated if behaviour or settings changed
- [ ] UI changes checked in light and dark
