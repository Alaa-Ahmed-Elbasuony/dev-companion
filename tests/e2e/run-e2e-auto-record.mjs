// Auto-record E2E checks in a real Chrome: pages of the chosen sites are
// recorded from their first request without clicking Record, other sites are
// left alone, a tab stopped by hand stays stopped, and turning auto-record off
// ends the sessions it started.
//
//   npm run build:e2e && node tests/e2e/run-e2e-auto-record.mjs
import { startMockServer } from '../../test-page/mock-server.mjs';
import {
  assert,
  createReporter,
  launchWithExtension,
  readDb,
  sleep,
  tabRequest,
  waitForDb,
  watchdog,
} from './harness.mjs';

watchdog(180_000, 'Auto-record E2E');
const { check, summary } = createReporter();
const STORES = ['entries', 'sessions', 'timeline'];

const serverA = await startMockServer(0);
const serverB = await startMockServer(0);
const originA = `http://127.0.0.1:${serverA.address().port}`;
const originB = `http://127.0.0.1:${serverB.address().port}`;
const { browser, extId } = await launchWithExtension('user-data-auto-record');
const pageErrors = [];
try {
  const ext = await browser.newPage();
  ext.on('pageerror', (e) => pageErrors.push(`extension page: ${e.message}`));
  await ext.goto(`chrome-extension://${extId}/dashboard.html`);
  const waitDb = (predicate, label, timeout) => waitForDb(ext, STORES, predicate, label, timeout);
  const setAutoRecord = async (autoRecord) => {
    await ext.evaluate(async (autoRecord) => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, autoRecord } });
    }, autoRecord);
    await sleep(500); // the worker re-registers on storage.onChanged
  };
  const sessionsFor = async (origin) =>
    (await readDb(ext, STORES)).sessions.filter((s) => s.origin === origin);

  await setAutoRecord({ enabled: true, scope: 'sites', sites: [originA], exclude: [] });

  let sessionId;
  await check(
    'A covered site is recorded from its first page-load request, without clicking Record',
    async () => {
      const app = await browser.newPage();
      app.on('pageerror', (e) => pageErrors.push(`app A: ${e.message}`));
      await app.goto(`${originA}/`);
      const { value } = await waitDb((d) => {
        const session = d.sessions.find((s) => s.origin === originA && !s.endedAt);
        const init =
          session && d.entries.find((e) => e.sessionId === session.id && e.url.endsWith('/api/init'));
        return init && { session, init };
      }, 'auto session with /api/init');
      sessionId = value.session.id;
      assert(value.session.label.endsWith('· auto'), value.session.label);
      const state = await tabRequest(ext, originA, 'get-tab-state');
      assert(
        state.recording?.auto === true && state.recording.sessionId === sessionId,
        JSON.stringify(state),
      );
    },
  );

  await check('Reloading keeps the same session', async () => {
    const [app] = (await browser.pages()).filter((p) => p.url().startsWith(originA));
    await app.reload();
    await waitDb(
      (d) => d.entries.filter((e) => e.sessionId === sessionId && e.url.endsWith('/api/init')).length >= 2,
      'second /api/init in the same session',
    );
    assert((await sessionsFor(originA)).length === 1, 'a second session was created');
  });

  await check('A site outside the list is not recorded', async () => {
    const other = await browser.newPage();
    await other.goto(`${originB}/`);
    await sleep(1500);
    assert((await sessionsFor(originB)).length === 0, 'site B was recorded');
    const state = await tabRequest(ext, originB, 'get-tab-state');
    assert(state.recording === null, JSON.stringify(state));
  });

  await check('Stopping a tab by hand keeps auto-record off it after a reload', async () => {
    await tabRequest(ext, originA, 'stop-recording');
    const [app] = (await browser.pages()).filter((p) => p.url().startsWith(originA));
    await app.reload();
    await sleep(1500);
    const sessions = await sessionsFor(originA);
    assert(sessions.length === 1 && sessions[0].endedAt, JSON.stringify(sessions));
  });

  await check('Exclusions win over the site list (port-specific, filtered by the worker)', async () => {
    await setAutoRecord({ enabled: true, scope: 'sites', sites: [originA, originB], exclude: [originA] });
    const [other] = (await browser.pages()).filter((p) => p.url().startsWith(originB));
    await other.reload();
    await waitDb(
      (d) => d.sessions.find((s) => s.origin === originB && !s.endedAt && s.label.endsWith('· auto')),
      'site B session',
    );
    const fresh = await browser.newPage();
    await fresh.goto(`${originA}/`);
    await sleep(1500);
    assert((await sessionsFor(originA)).length === 1, 'excluded site A was recorded again');
  });

  await check('All-sites scope registers nothing without access to every site', async () => {
    await setAutoRecord({ enabled: true, scope: 'all', sites: [], exclude: [] });
    const scripts = await ext.evaluate(() =>
      chrome.scripting.getRegisteredContentScripts({ ids: ['dc-auto-main-world'] }),
    );
    assert(scripts.length === 0, JSON.stringify(scripts));
  });

  await check('Turning auto-record off stops the sessions it started', async () => {
    await setAutoRecord({ enabled: false, scope: 'sites', sites: [originA, originB], exclude: [originA] });
    await waitDb((d) => {
      const b = d.sessions.filter((s) => s.origin === originB);
      return b.length > 0 && b.every((s) => s.endedAt);
    }, 'site B session ended');
    const state = await tabRequest(ext, originB, 'get-tab-state');
    assert(state.recording === null, JSON.stringify(state));
  });

  await check(
    'Turning it on from the popup records a page that was already open, without a reload',
    async () => {
      // tabRequest addresses the first tab of the site: leave only this one open.
      for (const p of await browser.pages()) if (p.url().startsWith(originB)) await p.close();
      const open = await browser.newPage();
      await open.goto(`${originB}/`);
      await setAutoRecord({ enabled: true, scope: 'sites', sites: [originB], exclude: [] });
      // What the popup sends after saving the settings.
      const result = await tabRequest(ext, originB, 'auto-record-tab');
      assert(result?.ok && result.injected, JSON.stringify(result));
      await open.bringToFront();
      await open.$eval('#products', (el) => el.click());
      await waitDb(
        (d) => d.entries.find((e) => e.sessionId === result.session.id && e.url.endsWith('/api/products')),
        'request captured in the injected page',
      );
    },
  );

  await check('No page or extension errors', async () => {
    assert(pageErrors.length === 0, pageErrors.join('\n'));
  });
} finally {
  await browser.close();
  serverA.close();
  serverB.close();
}

process.exit(summary('Auto-record E2E') ? 1 : 0);
