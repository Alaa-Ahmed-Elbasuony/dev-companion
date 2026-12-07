import { useEffect, useState } from 'react';
import { STORAGE_WARNING_DISMISSED_KEY, shouldWarn, storagePressure } from '../../shared/storage-pressure';
import type { Settings } from '../../shared/types';
import { formatBytes } from '../../shared/util';
import { Notice } from '../components/common';

/**
 * Asks the user to free space before (or while) the oldest requests are deleted
 * automatically, and whenever the browser refused to store more.
 */
export function StorageWarning({
  usage,
  settings,
  quotaMessage,
  onFreeSpace,
  onRaiseLimit,
}: {
  usage: { entryCount: number; totalBytes: number };
  settings: Settings;
  /** The browser's own storage refused a write (see the worker's storage status). */
  quotaMessage: string | undefined;
  onFreeSpace: () => void;
  onRaiseLimit: () => void;
}) {
  // undefined: not dismissed in this browser session; null: still loading.
  const [dismissedAt, setDismissedAt] = useState<number | undefined | null>(null);
  useEffect(() => {
    void chrome.storage.session
      .get(STORAGE_WARNING_DISMISSED_KEY)
      .then((d) => setDismissedAt(d[STORAGE_WARNING_DISMISSED_KEY] as number | undefined))
      .catch(() => setDismissedAt(undefined));
  }, []);

  const pressure = storagePressure(usage, settings);
  if (dismissedAt === null) return null;
  if (!quotaMessage && !shouldWarn(pressure, dismissedAt)) return null;

  const percent = Math.min(100, Math.round(pressure.fraction * 100));
  const amount =
    pressure.limitedBy === 'size'
      ? `${formatBytes(usage.totalBytes)} of ${settings.maxStorageMB} MB`
      : `${usage.entryCount} of ${settings.maxEntries} requests`;
  const dismiss = () => {
    setDismissedAt(pressure.fraction);
    void chrome.storage.session
      .set({ [STORAGE_WARNING_DISMISSED_KEY]: pressure.fraction })
      .catch(() => undefined);
  };

  return (
    <div className="storage-warning">
      <Notice kind={quotaMessage || pressure.level === 'full' ? 'error' : 'warning'}>
        <strong>
          {quotaMessage || pressure.level === 'full' ? 'Storage is full' : 'Storage almost full'}
        </strong>
        {' · '}
        {quotaMessage ? (
          <>The browser refused to store more data ({quotaMessage}).</>
        ) : (
          <>
            {percent}% used ({amount}).{' '}
            {pressure.level === 'full'
              ? 'The oldest requests are being deleted automatically to make room.'
              : 'At the limit, the oldest requests are deleted automatically.'}
          </>
        )}{' '}
        Choose what to delete instead:
        <div className="button-row">
          <button type="button" className="btn btn-primary btn-small" onClick={onFreeSpace}>
            Free up space…
          </button>
          <button type="button" className="btn btn-small" onClick={onRaiseLimit}>
            Raise the limit
          </button>
          {!quotaMessage && (
            <button type="button" className="btn btn-small btn-ghost" onClick={dismiss}>
              Dismiss
            </button>
          )}
        </div>
      </Notice>
    </div>
  );
}
