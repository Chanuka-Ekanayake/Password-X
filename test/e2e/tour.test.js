// E2E: the introduction tour shows once for a new user, can be walked or skipped,
// and can be replayed on request.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, stopFixtures, site, cred, GOOD } from './helpers.mjs';

after(stopFixtures);

const openOptions = async (h, hash = '') => {
  const p = await h.browser.newPage();
  await p.goto(`chrome-extension://${h.extensionId}/ui/options.html${hash}`);
  return p;
};
const tourOpen = (p) => p.evaluate(() => !!document.querySelector('.tour-card:not([hidden])'));

test('a new user gets the tour; walking it to the end marks it seen for good', async (t) => {
  const h = await startHarness({ sites: [site({ credentials: [cred(GOOD.username, GOOD.password)] })] });
  t.after(() => h.close());

  const p = await openOptions(h);
  await p.waitForSelector('.tour-card:not([hidden])', { timeout: 5000 });
  assert.match(await p.$eval('.tour-step', (e) => e.textContent), /^1 of \d+$/);

  // Walk it with the keyboard, the way someone who never touches the mouse would.
  for (let i = 0; i < 20 && (await tourOpen(p)); i++) await p.keyboard.press('ArrowRight');
  for (let i = 0; i < 5 && (await tourOpen(p)); i++) await p.keyboard.press('Enter');
  assert.equal(await tourOpen(p), false, 'the last step finishes the tour');

  const v = await h.getVault();
  assert.equal(v.settings.tourSeen, true);
  const again = await openOptions(h);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(await tourOpen(again), false, 'a seen tour does not come back by itself');
});

test('Skip ends it at once; #tour and the Tour button replay it', async (t) => {
  const h = await startHarness({});
  t.after(() => h.close());

  const p = await openOptions(h);
  await p.waitForSelector('.tour-card:not([hidden])', { timeout: 5000 });
  await p.click('#tour-skip');
  assert.equal(await tourOpen(p), false);
  assert.equal((await h.getVault()).settings.tourSeen, true);

  const replay = await openOptions(h, '#tour');
  await replay.waitForSelector('.tour-card:not([hidden])', { timeout: 5000 });
  await replay.keyboard.press('Escape');
  assert.equal(await tourOpen(replay), false, 'Escape closes it');
  await replay.click('#start-tour');
  assert.equal(await tourOpen(replay), true, 'the Tour button starts it again');
});
