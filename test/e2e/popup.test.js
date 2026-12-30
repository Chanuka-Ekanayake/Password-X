// E2E: the toolbar popup - its own tour, the instance dropdown, and a Log in button
// that stays reachable however many logins a site has.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, stopFixtures, site, cred, ORIGIN } from './helpers.mjs';

after(stopFixtures);

// The popup reads "the active tab"; opened as a page, point that at a fixture URL.
async function openPopup(h, { height = 600 } = {}) {
  const p = await h.browser.newPage();
  await p.setViewport({ width: 380, height });
  await p.evaluateOnNewDocument((url) => {
    chrome.tabs.query = async () => [{ id: 424242, url, title: 'Login' }];
  }, `${ORIGIN}/spa-error.html`);
  await p.goto(`chrome-extension://${h.extensionId}/ui/popup.html`);
  await p.waitForSelector('#host');
  return p;
}

test('popup: first open runs its tour; once seen it stays away', async (t) => {
  const h = await startHarness({});
  t.after(() => h.close());
  const p = await openPopup(h);
  await p.waitForSelector('.tour-card:not([hidden])', { timeout: 5000 });
  await p.click('#tour-skip');
  assert.equal((await h.getVault()).settings.popupTourSeen, true);

  const again = await openPopup(h);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(await again.$eval('.tour-card', (c) => c.hidden), true);
  await again.click('#start-tour');
  assert.equal(await again.$eval('.tour-card', (c) => c.hidden), false, 'Take the tour replays it');
});

test('popup: many logins scroll in their own list; Log in now never leaves the window', async (t) => {
  const creds = Array.from({ length: 15 }, (_, i) => cred(`user${i}@test.local`, `p${i}`));
  const devDb = site({ label: 'HRM', instance: 'Dev DB', credentials: creds });
  const qaDb = site({ label: 'HRM', instance: 'QA DB', credentials: [cred('qa@test.local', 'q')] });
  const h = await startHarness({ settings: { popupTourSeen: true }, sites: [devDb, qaDb] });
  t.after(() => h.close());

  const p = await openPopup(h);
  await p.waitForSelector('#chain li');
  const layout = await p.evaluate(() => {
    const btn = document.getElementById('login-now').getBoundingClientRect();
    const chain = document.getElementById('chain');
    return {
      buttonBottom: btn.bottom,
      windowHeight: innerHeight,
      pageScrolls: document.documentElement.scrollHeight > innerHeight + 1,
      chainScrolls: chain.scrollHeight > chain.clientHeight,
    };
  });
  assert.ok(layout.chainScrolls, 'fifteen logins scroll inside the list');
  assert.ok(layout.buttonBottom <= layout.windowHeight, `Log in now must be on screen: ${JSON.stringify(layout)}`);
  assert.equal(layout.pageScrolls, false, 'the popup itself never needs scrolling');

  // Two instances of this address: a dropdown, and switching it switches the chain.
  assert.equal(await p.$eval('#instance-row', (r) => r.hidden), false);
  await p.select('#instance-select', qaDb.id);
  await p.waitForFunction(() => document.querySelectorAll('#chain li').length === 1);
  assert.equal(await p.$eval('#chain .who', (w) => w.textContent), 'qa@test.local');
});
