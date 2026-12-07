import { useEffect, useState } from 'react';
import {
  autoRecordMatchPatterns,
  autoRecordMatches,
  normalizeAutoRecord,
  parseSitePattern,
  siteEntryForUrl,
  siteMatches,
} from '../../shared/auto-record';
import type { AutoRecordSettings } from '../../shared/auto-record';
import type { StartResult } from '../../shared/messages';
import type { Settings } from '../../shared/types';
import { canRequestPermissions, loadSettings, saveSettings, sendToWorker } from '../lib/extension';

type Msg = { kind: 'error' | 'info' | 'warning'; text: string };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Removes every filter that covers the page (an entry may be written differently from ours). */
const without = (list: string[], url: URL) =>
  list.filter((entry) => {
    const p = parseSitePattern(entry);
    return !p || !siteMatches(p, url);
  });

/**
 * Popup controls for auto-record. Every action asks for host access straight
 * from the click (Chrome needs the user gesture), so settings are loaded up front.
 */
export function AutoRecordControls({
  tabId,
  url,
  recordingThisTab,
  onMessage,
  onStartedHere,
  onManage,
}: {
  tabId?: number;
  url?: string;
  recordingThisTab: boolean;
  onMessage: (m: Msg | null) => void;
  onStartedHere: () => void;
  onManage: () => void;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadSettings().then(setSettings);
  }, []);

  if (!settings) return null;
  const auto = settings.autoRecord;
  const site = url ? siteEntryForUrl(url) : null;
  const page = site && url ? new URL(url) : null;
  const covered = !!url && autoRecordMatches(auto, url);
  const excluded =
    !!page &&
    auto.exclude.some((e) => {
      const p = parseSitePattern(e);
      return !!p && siteMatches(p, page);
    });

  /** Saves the new auto-record settings after Chrome granted access, then records this tab if covered. */
  const apply = (next: AutoRecordSettings, done: string) => {
    const normalized = normalizeAutoRecord(next);
    const { matches } = autoRecordMatchPatterns(normalized);
    setBusy(true);
    onMessage(null);
    // Nothing is awaited before the request: Chrome needs the click's user gesture.
    const ask =
      normalized.enabled && matches.length && canRequestPermissions()
        ? chrome.permissions.request({ origins: matches })
        : Promise.resolve(true);
    void ask
      .then(async (granted) => {
        if (!granted) {
          onMessage({ kind: 'error', text: 'Access was not granted, so auto-record was not changed.' });
          return;
        }
        const saved = { ...settings, autoRecord: normalized };
        await saveSettings(saved);
        setSettings(saved);
        let text = done;
        if (tabId !== undefined && url && !recordingThisTab && autoRecordMatches(normalized, url)) {
          const result = await sendToWorker<StartResult>({ type: 'auto-record-tab', tabId, url });
          if (result.ok) {
            onStartedHere();
            if (!result.injected) text += ' Reload this page to start capturing it.';
          }
        }
        onMessage({ kind: 'info', text });
      })
      .catch((err: unknown) => onMessage({ kind: 'error', text: String(err) }))
      .finally(() => setBusy(false));
  };

  const recordThisSite = () =>
    site &&
    apply(
      {
        ...auto,
        enabled: true,
        scope: auto.enabled ? auto.scope : 'sites',
        // Turning it on from here means this site only, not a list saved earlier.
        sites: auto.enabled ? [...auto.sites, site] : [site],
        exclude: page ? without(auto.exclude, page) : auto.exclude,
      },
      `${site} is recorded automatically in every tab.`,
    );
  const recordAll = () =>
    apply(
      { ...auto, enabled: true, scope: 'all' },
      'Every site is recorded automatically. Add sites you never want recorded under Never record this site.',
    );
  const removeThisSite = () =>
    page &&
    apply({ ...auto, sites: without(auto.sites, page) }, `${site} is no longer recorded automatically.`);
  const neverRecordThisSite = () =>
    site &&
    apply({ ...auto, exclude: [...auto.exclude, site] }, `${site} will never be recorded automatically.`);
  const allowThisSiteAgain = () =>
    page &&
    apply({ ...auto, exclude: without(auto.exclude, page) }, `${site} is recorded automatically again.`);
  const turnOff = () =>
    apply({ ...auto, enabled: false }, 'Auto-record is off. Recordings it started have been stopped.');

  const disabled = busy || tabId === undefined;

  return (
    <section className="popup-section auto-record">
      <div className="muted small">Record automatically</div>
      {!auto.enabled ? (
        <>
          <div className="button-row">
            {site && (
              <button type="button" className="btn" disabled={disabled} onClick={recordThisSite}>
                Always record this site
              </button>
            )}
            <button type="button" className="btn" disabled={disabled} onClick={recordAll}>
              Record all sites
            </button>
          </div>
          <p className="muted small">
            Starts recording by itself in every tab and window, without clicking Record each time.
          </p>
        </>
      ) : (
        <>
          <p className="small">
            <strong>On</strong> ·{' '}
            {auto.scope === 'all'
              ? `all sites${auto.exclude.length ? `, ${plural(auto.exclude.length, 'site')} excluded` : ''}`
              : plural(auto.sites.length, 'site')}
            {site && (covered ? ' · this site included' : ' · this site not included')}
          </p>
          <div className="button-row">
            {site && excluded && (
              <button
                type="button"
                className="btn"
                disabled={disabled}
                onClick={auto.scope === 'sites' ? recordThisSite : allowThisSiteAgain}
              >
                Record this site again
              </button>
            )}
            {site && !excluded && auto.scope === 'sites' && !covered && (
              <button type="button" className="btn" disabled={disabled} onClick={recordThisSite}>
                Add this site
              </button>
            )}
            {site && !excluded && auto.scope === 'sites' && covered && (
              <button type="button" className="btn" disabled={disabled} onClick={removeThisSite}>
                Remove this site
              </button>
            )}
            {site && !excluded && auto.scope === 'all' && (
              <button type="button" className="btn" disabled={disabled} onClick={neverRecordThisSite}>
                Never record this site
              </button>
            )}
            <button type="button" className="btn" disabled={disabled} onClick={turnOff}>
              Turn off
            </button>
          </div>
          <button type="button" className="link small" onClick={onManage}>
            Manage sites
          </button>
        </>
      )}
    </section>
  );
}
