import { useEffect, useMemo, useState } from 'react';
import type { Session } from '../../shared/types';
import { formatBytes } from '../../shared/util';
import { Modal } from '../components/common';
import { getStore } from '../lib/extension';
import { deleteAllData, deleteSessions, isLiveSession } from '../lib/free-space';

interface Row {
  session: Session;
  entries: number;
  bytes: number;
}

/** Lists sessions by size so the user can delete some of them, or everything. */
export function FreeSpaceDialog({
  usage,
  onClose,
  onDone,
}: {
  usage: { entryCount: number; totalBytes: number };
  onClose: () => void;
  /** After deleting: a summary for the page. */
  onDone: (summary: string) => void;
}) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const store = await getStore();
      const [sessions, perSession] = await Promise.all([store.listSessions(), store.sessionUsage()]);
      setRows(
        sessions
          .map((session) => ({ session, ...(perSession.get(session.id) ?? { entries: 0, bytes: 0 }) }))
          .sort((a, b) => b.bytes - a.bytes || b.entries - a.entries),
      );
    })().catch((err: unknown) => setError(String(err)));
  }, []);

  const chosen = useMemo(() => (rows ?? []).filter((r) => selected.has(r.session.id)), [rows, selected]);
  const chosenBytes = chosen.reduce((n, r) => n + r.bytes, 0);
  const chosenLive = chosen.filter((r) => isLiveSession(r.session)).length;
  const allSelected = !!rows?.length && chosen.length === rows.length;

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows?.map((r) => r.session.id)));

  const run = (work: () => Promise<void>, summary: string) => {
    setBusy(true);
    setError(null);
    work()
      .then(() => onDone(summary))
      .catch((err: unknown) => {
        setError(`Could not delete: ${String(err instanceof Error ? err.message : err)}`);
        setBusy(false);
      });
  };
  const deleteSelected = () =>
    run(
      () => deleteSessions(chosen.map((r) => r.session)),
      `Deleted ${chosen.length} session${chosen.length === 1 ? '' : 's'} (${formatBytes(chosenBytes)}).` +
        (chosenLive ? ' Active recordings among them keep running.' : ''),
    );
  const deleteEverything = () =>
    run(deleteAllData, 'All captured data deleted. Active recordings keep running.');

  return (
    <Modal title="Free up storage space" onClose={onClose} className="free-space">
      <p className="muted small">
        Stored now: {usage.entryCount} requests, about {formatBytes(usage.totalBytes)}. Largest sessions
        first. Deleting an active session clears its data; recording continues.
      </p>
      {error && <div className="notice notice-error">{error}</div>}
      {!rows ? (
        <p className="muted">Measuring sessions…</p>
      ) : !rows.length ? (
        <p className="muted">There are no sessions.</p>
      ) : (
        <div className="free-space-list" role="group" aria-label="Sessions">
          <label className="check free-space-all">
            <input type="checkbox" checked={allSelected} onChange={toggleAll} disabled={busy} /> Select all
          </label>
          {rows.map((r) => (
            <label key={r.session.id} className="check free-space-row">
              <input
                type="checkbox"
                checked={selected.has(r.session.id)}
                onChange={() => toggle(r.session.id)}
                disabled={busy}
              />
              <span className="free-space-label" title={r.session.label}>
                {r.session.label}
                {isLiveSession(r.session) && <span className="tag">active</span>}
              </span>
              <span className="free-space-size">
                {r.entries} req · {formatBytes(r.bytes)}
              </span>
            </label>
          ))}
        </div>
      )}
      {confirmAll ? (
        <div className="notice notice-warning">
          Delete all requests, timeline events, realtime messages, server spans, sessions and saved
          investigations? This cannot be undone.
          <div className="modal-actions">
            <button type="button" className="btn" disabled={busy} onClick={() => setConfirmAll(false)}>
              Keep data
            </button>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={deleteEverything}>
              Delete everything
            </button>
          </div>
        </div>
      ) : (
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-danger btn-ghost"
            disabled={busy}
            onClick={() => setConfirmAll(true)}
          >
            Delete all data…
          </button>
          <span className="spacer" />
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !chosen.length}
            onClick={deleteSelected}
          >
            {chosen.length
              ? `Delete ${chosen.length} selected (${formatBytes(chosenBytes)})`
              : 'Delete selected'}
          </button>
        </div>
      )}
    </Modal>
  );
}
