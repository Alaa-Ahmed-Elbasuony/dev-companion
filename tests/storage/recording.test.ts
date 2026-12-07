import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RecordingController } from '../../src/background/recording';
import { checkRecordableUrl } from '../../src/background/url-policy';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { EntryStore } from '../../src/storage/database';
import { entry } from '../helpers/entries';
import { installFakeChrome } from '../helpers/fake-chrome';

let store: EntryStore;
let fake: ReturnType<typeof installFakeChrome>;
let controller: RecordingController;
let broadcasts = 0;
let n = 0;

beforeEach(async () => {
  fake = installFakeChrome({ grantedPatterns: ['http://localhost/*'] });
  store = await EntryStore.open(`rec-${++n}`);
  broadcasts = 0;
  controller = new RecordingController(
    store,
    async () => DEFAULT_SETTINGS,
    () => broadcasts++,
  );
});
afterEach(() => store.close());

describe('RecordingController', () => {
  it('starts recording: creates a session, registers early scripts, injects into the open page', async () => {
    const result = await controller.start(5, 'http://localhost:5173/shop');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.session).toMatchObject({ tabId: 5, origin: 'http://localhost:5173' });
    expect(await controller.get(5)).toMatchObject({
      sessionId: result.session.id,
      origin: 'http://localhost:5173',
    });

    const main = fake.registered.get('dc-main-world')!;
    expect(main).toMatchObject({ world: 'MAIN', runAt: 'document_start', matches: ['http://localhost/*'] });
    expect(fake.registered.get('dc-bridge')).toMatchObject({ runAt: 'document_start' });
    expect(fake.executed.map((e) => e.files[0])).toEqual(['main-world.js', 'content-script.js']);
    expect(fake.badges.get(5)).toBe('REC');
    expect(fake.tabMessages[0]).toMatchObject({
      tabId: 5,
      message: { type: 'recording-state', recording: true },
    });
    expect(broadcasts).toBe(1);
  });

  it('refuses without host permission and on restricted pages', async () => {
    expect(await controller.start(1, 'https://example.com/')).toMatchObject({
      ok: false,
      reason: 'permission-required',
    });
    expect(await controller.start(1, 'chrome://extensions')).toMatchObject({
      ok: false,
      reason: 'restricted-url',
    });
    expect(await controller.start(1, 'https://chromewebstore.google.com/detail/x')).toMatchObject({
      ok: false,
      reason: 'restricted-url',
    });
    expect(fake.registered.size).toBe(0);
  });

  it('is idempotent for the same tab and origin', async () => {
    const a = await controller.start(5, 'http://localhost:5173/');
    const b = await controller.start(5, 'http://localhost:5173/other');
    expect(a.ok && b.ok && a.session.id === b.session.id).toBe(true);
  });

  it('stops recording: ends the session, marks pending requests incomplete, unregisters scripts', async () => {
    const started = await controller.start(5, 'http://localhost:5173/');
    if (!started.ok) throw new Error('start failed');
    await store.upsertEntry(
      entry({ id: 'p', sessionId: started.session.id, state: 'pending' }),
      undefined,
      'start',
    );
    await controller.stop(5);
    expect(await controller.get(5)).toBeNull();
    expect((await store.getSession(started.session.id))!.endedAt).toBeDefined();
    expect((await store.getEntry('p'))!.state).toBe('incomplete');
    expect(fake.registered.size).toBe(0);
    expect(fake.badges.get(5)).toBe('');
    expect(fake.tabMessages.at(-1)).toMatchObject({
      message: { recording: false, config: { enabled: false } },
    });
    const kinds = (await store.listTimeline({ sessionId: started.session.id })).map((t) => t.message);
    expect(kinds).toEqual(['Recording started', 'Recording stopped']);
  });

  it('keeps scripts registered while another tab still records the same host', async () => {
    await controller.start(1, 'http://localhost:3000/');
    await controller.start(2, 'http://localhost:3000/');
    await controller.stop(1);
    expect(fake.registered.get('dc-main-world')!.matches).toEqual(['http://localhost/*']);
  });
});

describe('url policy', () => {
  it('builds port-less match patterns', () => {
    expect(checkRecordableUrl('http://localhost:5173/a?b')).toEqual({
      ok: true,
      origin: 'http://localhost:5173',
      pattern: 'http://localhost/*',
    });
    expect(checkRecordableUrl('file:///C:/x.html').ok).toBe(false);
    expect(checkRecordableUrl(undefined).ok).toBe(false);
  });
});

describe('RecordingController auto-record', () => {
  let settings = DEFAULT_SETTINGS;
  beforeEach(() => {
    fake = installFakeChrome({
      grantedPatterns: ['http://localhost/*', '*://*.example.com/*', 'https://app.example.com/*'],
    });
    settings = {
      ...DEFAULT_SETTINGS,
      autoRecord: { enabled: true, scope: 'sites', sites: ['example.com'], exclude: [] },
    };
    controller = new RecordingController(
      store,
      async () => settings,
      () => broadcasts++,
    );
  });

  it('registers the recorder on the auto-record sites at startup', async () => {
    await controller.syncRegistration();
    expect(fake.registered.get('dc-auto-main-world')).toMatchObject({
      world: 'MAIN',
      runAt: 'document_start',
      matches: ['*://*.example.com/*'],
    });
    expect(fake.registered.get('dc-auto-bridge')).toMatchObject({ matches: ['*://*.example.com/*'] });
  });

  it('skips sites without host access', async () => {
    settings = { ...settings, autoRecord: { ...settings.autoRecord, sites: ['other.org'] } };
    await controller.syncRegistration();
    expect(fake.registered.has('dc-auto-main-world')).toBe(false);
  });

  it('starts a session for a covered page without injecting again, and ignores other sites', async () => {
    expect(await controller.ensureAuto(3, 'https://app.example.com/home')).toBe(true);
    expect(await controller.get(3)).toMatchObject({ origin: 'https://app.example.com', auto: true });
    expect(fake.executed).toEqual([]);
    expect(await controller.ensureAuto(4, 'http://localhost:5173/')).toBe(false);
    expect(await controller.get(4)).toBeNull();
  });

  it('does not restart a tab the user stopped, until it is started by hand', async () => {
    await controller.ensureAuto(3, 'https://app.example.com/');
    await controller.setAutoOptOut(3, true);
    await controller.stop(3);
    expect(await controller.ensureAuto(3, 'https://app.example.com/')).toBe(false);
    await controller.start(3, 'https://app.example.com/');
    await controller.stop(3);
    expect(await controller.ensureAuto(3, 'https://app.example.com/')).toBe(true);
  });

  it('never replaces a recording the user started on another origin', async () => {
    await controller.start(3, 'http://localhost:5173/');
    expect(await controller.ensureAuto(3, 'https://app.example.com/')).toBe(false);
    expect(await controller.get(3)).toMatchObject({ origin: 'http://localhost:5173' });
  });

  it('stops auto-started recordings the settings no longer cover', async () => {
    await controller.ensureAuto(3, 'https://app.example.com/');
    await controller.start(4, 'http://localhost:5173/');
    settings = { ...settings, autoRecord: { ...settings.autoRecord, enabled: false } };
    await controller.reconcileAuto();
    expect(await controller.get(3)).toBeNull();
    expect(await controller.get(4)).not.toBeNull();
    expect(fake.registered.has('dc-auto-main-world')).toBe(false);
  });

  it('records an already-open page when auto-record is turned on from the popup', async () => {
    await controller.ensureAuto(3, 'https://app.example.com/');
    await controller.setAutoOptOut(3, true);
    await controller.stop(3);
    const result = await controller.autoRecordOpenTab(3, 'https://app.example.com/');
    expect(result).toMatchObject({ ok: true, injected: true });
    expect(await controller.get(3)).toMatchObject({ auto: true });
    expect(fake.executed.map((e) => e.files[0])).toEqual(['main-world.js', 'content-script.js']);
    expect(await controller.autoRecordOpenTab(4, 'http://localhost:5173/')).toBeNull();
  });
});
