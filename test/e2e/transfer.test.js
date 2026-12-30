// E2E: a CSV uploaded through the real message path is what auto-login uses,
// and the CSV download gives it back.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, stopFixtures, GOOD, BAD, AP_MSG, ORIGIN, waitForState, attempts } from './helpers.mjs';

after(stopFixtures);

test('uploaded CSV logs in, chain in file order; downloaded CSV round-trips it', async (t) => {
  const h = await startHarness({ settings: { retryDelayMs: 1200 } });
  t.after(() => h.close());

  const csv = [
    'name,instance,url,username,password,note',
    `Fixture,,${ORIGIN}/spa-error.html,${BAD[0].username},${BAD[0].password},`,
    `Fixture,,${ORIGIN}/spa-error.html,${GOOD.username},${GOOD.password},`,
  ].join('\r\n');
  const reply = await h.sendMessage({ type: AP_MSG.IMPORT_DATA, payload: { text: csv, format: 'csv', mode: 'merge' } });
  assert.equal(reply?.ok, true, JSON.stringify(reply));
  assert.deepEqual([reply.sites, reply.added, reply.updated], [1, 2, 0]);

  const page = await h.open('spa-error.html');
  await waitForState(page, 'success', 30_000);
  assert.deepEqual((await attempts(page)).map((a) => a.username), [BAD[0].username, GOOD.username]);

  const out = await h.sendMessage({ type: AP_MSG.EXPORT_DATA, payload: { format: 'csv' } });
  assert.ok(out.csv.includes(`${ORIGIN}/*,${GOOD.username},${GOOD.password}`), out.csv);
});
