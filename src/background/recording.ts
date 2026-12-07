// Recording lifecycle: per-tab state, content-script registration for granted
// origins, injection into already-open pages and the toolbar badge.
import { autoRecordMatchPatterns, autoRecordMatches } from '../shared/auto-record';
import type { StartResult } from '../shared/messages';
import { captureConfigFrom } from '../shared/settings';
import { DISARMED, isArmedOrigin } from '../shared/simulation';
import { recordSimulationSent } from './simulation';
import type { SimulationState } from '../shared/simulation';
import type { RecordingState, Session, Settings } from '../shared/types';
import { createId } from '../shared/util';
import type { EntryStore } from '../storage/database';
import { checkRecordableUrl, originToPattern } from './url-policy';

const STATE_KEY = 'recordingTabs';
/** Tabs where the user stopped an auto-started recording: auto-record leaves them alone. */
const AUTO_OPT_OUT_KEY = 'autoRecordOptOut';
const SCRIPT_IDS = {
  main: 'dc-main-world',
  armed: 'dc-main-world-armed',
  bridge: 'dc-bridge',
  autoMain: 'dc-auto-main-world',
  autoBridge: 'dc-auto-bridge',
} as const;

type StateMap = Record<string, RecordingState>;

export class RecordingController {
  constructor(
    private readonly store: EntryStore,
    private readonly settings: () => Promise<Settings>,
    private readonly broadcast: () => void,
    private readonly simulation: () => Promise<SimulationState> = async () => DISARMED,
  ) {}

  async loadState(): Promise<StateMap> {
    const data = await chrome.storage.session.get(STATE_KEY);
    return (data[STATE_KEY] as StateMap | undefined) ?? {};
  }

  private async saveState(state: StateMap) {
    await chrome.storage.session.set({ [STATE_KEY]: state });
  }

  async get(tabId: number): Promise<RecordingState | null> {
    return (await this.loadState())[String(tabId)] ?? null;
  }

  async start(
    tabId: number,
    url: string,
    options: { auto?: boolean; inject?: boolean } = {},
  ): Promise<StartResult> {
    const auto = options.auto === true;
    const policy = checkRecordableUrl(url);
    if (!policy.ok) return { ok: false, reason: 'restricted-url', message: policy.message };
    const granted = await chrome.permissions.contains({ origins: [policy.pattern] });
    if (!granted) {
      return {
        ok: false,
        reason: 'permission-required',
        message: `Dev Companion needs permission to access ${policy.origin}.`,
      };
    }

    const state = await this.loadState();
    const existing = state[String(tabId)];
    if (existing && existing.origin === policy.origin) {
      const session = await this.store.getSession(existing.sessionId);
      if (session) {
        // Started from the popup: the recording is the user's now, not auto-record's.
        if (!auto && existing.auto) await this.patchState(tabId, { auto: false });
        if (!auto) await this.setAutoOptOut(tabId, false);
        return { ok: true, session, injected: true };
      }
    }
    if (existing) await this.stop(tabId, 'Recording moved to another origin');

    const now = Date.now();
    const session: Session = {
      id: createId(),
      tabId,
      origin: policy.origin,
      startedAt: now,
      label: `${new URL(policy.origin).host} · ${new Date(now).toLocaleString()}${auto ? ' · auto' : ''}`,
    };
    await this.store.putSession(session);
    if (!auto) await this.setAutoOptOut(tabId, false);
    const fresh = await this.loadState();
    fresh[String(tabId)] = {
      sessionId: session.id,
      tabId,
      origin: policy.origin,
      startedAt: now,
      ...(auto ? { auto: true } : {}),
    };
    await this.saveState(fresh);
    await this.syncRegistration(fresh);
    await this.store.putTimeline({
      id: createId(),
      sessionId: session.id,
      tabId,
      origin: policy.origin,
      pageId: '',
      pageUrl: '',
      kind: 'recording',
      timestamp: now,
      message: auto ? 'Recording started automatically (auto-record)' : 'Recording started',
    });

    // Auto-record usually starts from a page whose registered recorder is already
    // running; a page that was open before auto-record was turned on needs injecting.
    const injected = auto && !options.inject ? true : await this.injectIntoTab(tabId);
    await this.notifyTab(tabId, true);
    await this.setBadge(tabId, true);
    this.broadcast();
    return { ok: true, session, injected };
  }

  async stop(tabId: number, reason = 'Recording stopped'): Promise<void> {
    const state = await this.loadState();
    const rec = state[String(tabId)];
    if (!rec) return;
    delete state[String(tabId)];
    await this.saveState(state);
    const session = await this.store.getSession(rec.sessionId);
    if (session) await this.store.putSession({ ...session, endedAt: Date.now() });
    await this.store.markSessionIncomplete(rec.sessionId, 'Recording stopped before this request completed');
    await this.store.markConnectionsUnobserved(
      rec.sessionId,
      'Recording stopped while this connection was open; the page connection itself was not closed',
    );
    await this.store.putTimeline({
      id: createId(),
      sessionId: rec.sessionId,
      tabId,
      origin: rec.origin,
      pageId: '',
      pageUrl: '',
      kind: 'recording',
      timestamp: Date.now(),
      message: reason,
    });
    await this.syncRegistration(state);
    await this.notifyTab(tabId, false);
    await this.setBadge(tabId, false);
    this.broadcast();
  }

  private async autoOptOuts(): Promise<number[]> {
    const data = await chrome.storage.session.get(AUTO_OPT_OUT_KEY);
    return (data[AUTO_OPT_OUT_KEY] as number[] | undefined) ?? [];
  }

  /** Stopping a tab by hand keeps auto-record off it until it is started again or closed. */
  async setAutoOptOut(tabId: number, optOut: boolean): Promise<void> {
    const list = await this.autoOptOuts();
    if (list.includes(tabId) === optOut) return;
    const next = optOut ? [...list, tabId] : list.filter((id) => id !== tabId);
    await chrome.storage.session.set({ [AUTO_OPT_OUT_KEY]: next });
  }

  /**
   * Starts recording a top-level page that auto-record covers, unless the tab
   * already records that origin or the user stopped it. True when the tab records it now.
   */
  async ensureAuto(tabId: number, url: string): Promise<boolean> {
    const settings = await this.settings();
    if (!autoRecordMatches(settings.autoRecord, url)) return false;
    const existing = await this.get(tabId);
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return false;
    }
    if (existing?.origin === origin) return true;
    if ((await this.autoOptOuts()).includes(tabId)) return false;
    // A recording the user started on another origin is not auto-record's to replace.
    if (existing && !existing.auto) return false;
    const result = await this.start(tabId, url, { auto: true });
    return result.ok;
  }

  /**
   * Auto-record was just turned on for this tab's page (from the popup): clear a
   * manual stop and start now, injecting into the page that is already open.
   */
  async autoRecordOpenTab(tabId: number, url: string): Promise<StartResult | null> {
    await this.setAutoOptOut(tabId, false);
    const settings = await this.settings();
    if (!autoRecordMatches(settings.autoRecord, url)) return null;
    const existing = await this.get(tabId);
    // A recording the user started is theirs: auto-record does not take it over.
    if (existing && !existing.auto) return null;
    return this.start(tabId, url, { auto: true, inject: true });
  }

  /** After the auto-record settings changed: stop auto-started recordings they no longer cover. */
  async reconcileAuto(): Promise<void> {
    const settings = await this.settings();
    for (const rec of Object.values(await this.loadState())) {
      if (rec.auto && !autoRecordMatches(settings.autoRecord, rec.origin)) {
        await this.stop(rec.tabId, 'Recording stopped (auto-record no longer covers this site)');
      }
    }
  }

  /** The tab currently recording into a session, if any. */
  async tabForSession(sessionId: string): Promise<number | undefined> {
    return Object.values(await this.loadState()).find((r) => r.sessionId === sessionId)?.tabId;
  }

  /**
   * Closes a session that is not recording any more but was never marked ended
   * (e.g. the browser restarted mid-recording). Recording sessions go through stop().
   */
  async closeSession(sessionId: string): Promise<void> {
    const session = await this.store.getSession(sessionId);
    if (!session || session.endedAt) return;
    await this.store.putSession({ ...session, endedAt: Date.now() });
    await this.store.markSessionIncomplete(sessionId, 'Session closed before this request completed');
    await this.store.markConnectionsUnobserved(sessionId, 'Session closed while this connection was open');
    this.broadcast();
  }

  /**
   * Registers the recorder for every origin that has an active recording. Origins
   * where simulation is armed (and the recording is not paused) get the armed
   * build instead, which holds startup requests until the rules have arrived.
   * Match patterns have no port, so the armed build covers every port of the
   * host; the worker still sends rules only to allowlisted origins.
   */
  async syncRegistration(state?: StateMap): Promise<void> {
    const current = Object.values(state ?? (await this.loadState()));
    const patterns = [...new Set(current.map((r) => originToPattern(r.origin)))];
    const settings = await this.settings();
    const simulation = await this.simulation();
    const auto = await this.autoRegistration(settings);
    const armed = [
      ...new Set([
        ...current
          .filter((r) => !r.paused && isArmedOrigin(settings, simulation, r.origin))
          .map((r) => originToPattern(r.origin)),
        // Auto-recorded pages are recorded from their first load, so they get the armed build too.
        ...(auto.matches.length
          ? settings.simulationOrigins
              .filter(
                (o) => isArmedOrigin(settings, simulation, o) && autoRecordMatches(settings.autoRecord, o),
              )
              .map(originToPattern)
          : []),
      ]),
    ];
    const desired: Record<string, string[]> = {
      [SCRIPT_IDS.main]: patterns.filter((p) => !armed.includes(p)),
      [SCRIPT_IDS.armed]: armed,
      [SCRIPT_IDS.bridge]: patterns,
      [SCRIPT_IDS.autoMain]: auto.matches,
      [SCRIPT_IDS.autoBridge]: auto.matches,
    };
    // The armed build must be the first recorder in its pages: the plain one would install instead.
    const autoMainExclude = [...new Set([...auto.excludeMatches, ...armed])];
    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: Object.values(SCRIPT_IDS),
    });
    const key = (list: readonly string[] | undefined) => [...(list ?? [])].sort().join('\n');
    const unchanged =
      Object.values(SCRIPT_IDS).every(
        (id) => key(existing.find((s) => s.id === id)?.matches) === key(desired[id]),
      ) &&
      key(existing.find((s) => s.id === SCRIPT_IDS.autoMain)?.excludeMatches) ===
        key(auto.matches.length ? autoMainExclude : []) &&
      key(existing.find((s) => s.id === SCRIPT_IDS.autoBridge)?.excludeMatches) ===
        key(auto.matches.length ? auto.excludeMatches : []);
    if (unchanged) return;
    if (existing.length) {
      await chrome.scripting.unregisterContentScripts({ ids: existing.map((s) => s.id) });
    }
    if (!patterns.length && !auto.matches.length) return;
    const base = { runAt: 'document_start', allFrames: false, persistAcrossSessions: false } as const;
    const scripts: chrome.scripting.RegisteredContentScript[] = [
      {
        ...base,
        id: SCRIPT_IDS.main,
        js: ['main-world.js'],
        matches: desired[SCRIPT_IDS.main],
        world: 'MAIN',
      },
      { ...base, id: SCRIPT_IDS.armed, js: ['main-world-armed.js'], matches: armed, world: 'MAIN' },
      { ...base, id: SCRIPT_IDS.bridge, js: ['content-script.js'], matches: patterns },
      {
        ...base,
        id: SCRIPT_IDS.autoMain,
        js: ['main-world.js'],
        matches: auto.matches,
        world: 'MAIN',
        ...(autoMainExclude.length ? { excludeMatches: autoMainExclude } : {}),
      },
      {
        ...base,
        id: SCRIPT_IDS.autoBridge,
        js: ['content-script.js'],
        matches: auto.matches,
        ...(auto.excludeMatches.length ? { excludeMatches: auto.excludeMatches } : {}),
      },
    ];
    // Chrome rejects a registration without match patterns.
    await chrome.scripting.registerContentScripts(scripts.filter((s) => s.matches?.length));
  }

  /** Auto-record patterns the extension has host access to (the rest are waiting for permission). */
  private async autoRegistration(
    settings: Settings,
  ): Promise<{ matches: string[]; excludeMatches: string[] }> {
    const { matches, excludeMatches } = autoRecordMatchPatterns(settings.autoRecord);
    const granted: string[] = [];
    for (const pattern of matches) {
      if (await chrome.permissions.contains({ origins: [pattern] }).catch(() => false)) granted.push(pattern);
    }
    return { matches: granted, excludeMatches: granted.length ? excludeMatches : [] };
  }

  /** Re-applies registration and page configs after the master switch, rules or allowlist changed. */
  async applySimulationChange(): Promise<void> {
    await this.syncRegistration();
    await this.notifyAllRecordingTabs();
  }

  /** Injects into the already-loaded document so recording starts without a reload. */
  private async injectIntoTab(tabId: number): Promise<boolean> {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['main-world.js'],
        world: 'MAIN',
        injectImmediately: true,
      });
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content-script.js'],
        injectImmediately: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Sends the capture configuration to the tab's bridge. Capture is enabled only while recording and not paused. */
  async notifyTab(tabId: number, recording: boolean): Promise<void> {
    const rec = recording ? await this.get(tabId) : null;
    const enabled = recording && !rec?.paused;
    const config = captureConfigFrom(await this.settings(), enabled, rec?.origin, await this.simulation());
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'recording-state', recording: enabled, config });
    } catch {
      return; /* no bridge in this tab (yet) */
    }
    await recordSimulationSent(tabId, config.simulation?.revision).catch(() => undefined);
  }

  async notifyAllRecordingTabs(): Promise<void> {
    const state = await this.loadState();
    await Promise.all(Object.values(state).map((r) => this.notifyTab(r.tabId, true)));
  }

  /**
   * Pausing suspends capture but keeps the session, the script registration and
   * everything stored. It never touches the page's own connections or requests.
   */
  async setPaused(tabId: number, paused: boolean): Promise<boolean> {
    const state = await this.loadState();
    const rec = state[String(tabId)];
    if (!rec || !!rec.paused === paused) return !!rec;
    state[String(tabId)] = { ...rec, paused };
    await this.saveState(state);
    await this.store.putTimeline({
      id: createId(),
      sessionId: rec.sessionId,
      tabId,
      origin: rec.origin,
      pageId: '',
      pageUrl: '',
      kind: 'recording',
      timestamp: Date.now(),
      message: paused
        ? 'Recording paused (nothing is captured until resumed)'
        : 'Recording resumed (events while paused were not captured)',
    });
    // Pausing also pauses simulation: the page config drops the rules and the
    // origin goes back to the plain recorder until recording resumes.
    await this.syncRegistration(state);
    await this.notifyTab(tabId, true);
    await this.setBadge(tabId, true, paused);
    this.broadcast();
    return true;
  }

  /** Persists a flag on the tab's recording state (e.g. advanced capture attached). */
  async patchState(tabId: number, patch: Partial<RecordingState>): Promise<void> {
    const state = await this.loadState();
    const rec = state[String(tabId)];
    if (!rec) return;
    state[String(tabId)] = { ...rec, ...patch };
    await this.saveState(state);
  }

  async setBadge(tabId: number, recording: boolean, paused = false): Promise<void> {
    try {
      await chrome.action.setBadgeText({ tabId, text: recording ? (paused ? 'II' : 'REC') : '' });
      if (recording) {
        await chrome.action.setBadgeBackgroundColor({ tabId, color: paused ? '#b45309' : '#dc2626' });
      }
    } catch {
      /* tab may be gone */
    }
  }
}
