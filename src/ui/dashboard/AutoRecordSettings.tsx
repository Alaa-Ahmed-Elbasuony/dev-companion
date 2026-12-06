import { useEffect, useState } from 'react';
import { autoRecordMatchPatterns, normalizeAutoRecord, parseSitePattern } from '../../shared/auto-record';
import type { AutoRecordScope, AutoRecordSettings } from '../../shared/auto-record';
import { Notice } from '../components/common';
import { canRequestPermissions } from '../lib/extension';

type Msg = { kind: 'info' | 'error' | 'warning'; text: string } | null;

const toLines = (list: string[]) => list.join('\n');
const fromLines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

async function hasAccess(auto: AutoRecordSettings): Promise<boolean> {
  const { matches } = autoRecordMatchPatterns(auto);
  if (!matches.length || typeof chrome.permissions?.contains !== 'function') return true;
  return chrome.permissions.contains({ origins: matches }).catch(() => false);
}

/**
 * Settings for recording every page of the chosen sites automatically. Saved on
 * its own button: the host-permission prompt must come straight from that click.
 */
export function AutoRecordSettingsSection({
  saved,
  onSave,
}: {
  saved: AutoRecordSettings;
  onSave: (auto: AutoRecordSettings) => Promise<void>;
}) {
  const [enabled, setEnabled] = useState(saved.enabled);
  const [scope, setScope] = useState<AutoRecordScope>(saved.scope);
  const [sitesText, setSitesText] = useState(toLines(saved.sites));
  const [excludeText, setExcludeText] = useState(toLines(saved.exclude));
  const [message, setMessage] = useState<Msg>(null);
  const [missingAccess, setMissingAccess] = useState(false);

  useEffect(() => {
    let live = true;
    void hasAccess(saved).then((ok) => live && setMissingAccess(saved.enabled && !ok));
    return () => {
      live = false;
    };
  }, [saved]);

  const save = () => {
    const invalid = [...fromLines(sitesText), ...fromLines(excludeText)].filter((l) => !parseSitePattern(l));
    const next = normalizeAutoRecord({
      enabled,
      scope,
      sites: fromLines(sitesText),
      exclude: fromLines(excludeText),
    });
    if (next.enabled && next.scope === 'sites' && !next.sites.length) {
      setMessage({ kind: 'error', text: 'Add at least one site, or choose “All sites”.' });
      return;
    }
    const { matches } = autoRecordMatchPatterns(next);
    // Nothing may be awaited before the request: Chrome needs the click's user gesture.
    const ask =
      next.enabled && matches.length && canRequestPermissions()
        ? chrome.permissions.request({ origins: matches })
        : Promise.resolve(true);
    void ask.then(async (granted) => {
      if (!granted) {
        setMessage({
          kind: 'error',
          text: 'Access to those sites was not granted, so auto-record was not turned on.',
        });
        return;
      }
      await onSave(next);
      setSitesText(toLines(next.sites));
      setExcludeText(toLines(next.exclude));
      setMissingAccess(false);
      setMessage({
        kind: invalid.length ? 'warning' : 'info',
        text:
          (invalid.length ? `Ignored invalid site(s): ${invalid.join(', ')}. ` : '') +
          (next.enabled
            ? 'Auto-record saved. It starts on pages loaded from now on; reload tabs that are already open.'
            : 'Auto-record is off. Recordings it started have been stopped.'),
      });
    });
  };

  return (
    <section id="auto-record">
      <h2>Auto-record</h2>
      <p className="muted small">
        Records every page you visit on the chosen sites without clicking Record in each tab. Each tab and
        site gets its own session. Stopping a tab from the popup keeps auto-record off that tab until you
        start it again or close it.
      </p>
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      {missingAccess && (
        <Notice kind="warning">
          Auto-record is on, but the extension no longer has access to these sites. Click Save auto-record to
          grant access again.
        </Notice>
      )}
      <label className="check">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Record
        automatically while I browse
      </label>
      <fieldset className="radio-group" disabled={!enabled}>
        <legend className="small">Which sites</legend>
        <label>
          <input
            type="radio"
            name="auto-scope"
            checked={scope === 'sites'}
            onChange={() => setScope('sites')}
          />{' '}
          Only these sites
        </label>
        <label>
          <input type="radio" name="auto-scope" checked={scope === 'all'} onChange={() => setScope('all')} />{' '}
          All sites (except excluded ones)
        </label>
      </fieldset>
      {enabled && scope === 'all' && (
        <Notice kind="warning">
          This records requests, responses and console output on every site you open, including e-mail,
          banking and other accounts. Redaction rules still apply before anything is stored. Add the sites you
          do not want recorded to the exclusion list.
        </Notice>
      )}
      <div className="form-grid two">
        <label>
          Sites to record (one per line)
          <textarea
            rows={5}
            value={sitesText}
            disabled={!enabled || scope === 'all'}
            placeholder={'localhost\nexample.com\nhttp://localhost:3000'}
            onChange={(e) => setSitesText(e.target.value)}
          />
        </label>
        <label>
          Never record (one per line)
          <textarea
            rows={5}
            value={excludeText}
            disabled={!enabled}
            placeholder={'mail.google.com\nmybank.com'}
            onChange={(e) => setExcludeText(e.target.value)}
          />
        </label>
      </div>
      <p className="muted small">
        <code>example.com</code> covers example.com and all of its subdomains (<code>*.example.com</code>{' '}
        works too). <code>http://localhost:3000</code> covers exactly that origin, port included.
      </p>
      <div className="button-row">
        <button type="button" className="btn btn-primary" onClick={save}>
          Save auto-record
        </button>
      </div>
    </section>
  );
}
