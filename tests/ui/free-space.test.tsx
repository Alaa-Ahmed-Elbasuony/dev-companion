// @vitest-environment jsdom
// Storage warning and free-space dialog: warn before automatic deletion, let the
// user delete chosen sessions (live ones are emptied, not removed) or everything.
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { Session } from '../../src/shared/types';
import { getStore } from '../../src/ui/lib/extension';
import { FreeSpaceDialog } from '../../src/ui/dashboard/FreeSpaceDialog';
import { StorageWarning } from '../../src/ui/dashboard/StorageWarning';
import { entry } from '../helpers/entries';
import { installDomStubs } from '../helpers/dom';

const MB = 1024 * 1024;
let sessionStore: Map<string, unknown>;

const session = (id: string, startedAt: number, endedAt?: number): Session => ({
  id,
  tabId: startedAt,
  origin: `https://${id}.test`,
  startedAt,
  endedAt,
  label: `${id}.test · auto`,
});

beforeEach(async () => {
  installDomStubs();
  sessionStore = new Map();
  const c = (globalThis as unknown as { chrome: Record<string, Record<string, unknown>> }).chrome;
  c.storage!.session = {
    get: vi.fn(async (key: string) => (sessionStore.has(key) ? { [key]: sessionStore.get(key) } : {})),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) sessionStore.set(k, v);
    }),
    remove: vi.fn(async (keys: string[]) => keys.forEach((k) => sessionStore.delete(k))),
  };
  const store = await getStore();
  await store.clearAll();
  await store.putSession(session('big', 1, 5));
  await store.putSession(session('live', 2));
  await store.putSession(session('small', 3, 6));
  await store.upsertEntry(entry({ id: 'b1', sessionId: 'big', bytes: 3 * MB }), undefined, 'start');
  await store.upsertEntry(entry({ id: 'b2', sessionId: 'big', bytes: 2 * MB }), undefined, 'start');
  await store.upsertEntry(entry({ id: 'l1', sessionId: 'live', bytes: 1 * MB }), undefined, 'start');
  await store.upsertEntry(entry({ id: 's1', sessionId: 'small', bytes: 1000 }), undefined, 'start');
});
afterEach(cleanup);

describe('FreeSpaceDialog', () => {
  const open = () => {
    const onDone = vi.fn();
    render(
      <FreeSpaceDialog
        usage={{ entryCount: 4, totalBytes: 6 * MB }}
        onClose={() => undefined}
        onDone={onDone}
      />,
    );
    return onDone;
  };

  it('lists sessions largest first with their size', async () => {
    open();
    const rows = await screen.findAllByRole('checkbox');
    expect(rows.map((r) => r.parentElement?.textContent)).toEqual([
      ' Select all',
      expect.stringMatching(/^big\.test · auto.*2 req · 5(\.0)? MB/),
      expect.stringMatching(/^live\.test · autoactive.*1 req/),
      expect.stringMatching(/^small\.test · auto.*1 req/),
    ]);
  });

  it('deletes the selected sessions; a live one is emptied and keeps recording', async () => {
    const onDone = open();
    fireEvent.click(await screen.findByRole('checkbox', { name: /big\.test/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /live\.test/ }));
    fireEvent.click(screen.getByRole('button', { name: /Delete 2 selected/ }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone.mock.calls[0]![0]).toMatch(/Deleted 2 sessions.*Active recordings among them keep running/);
    const store = await getStore();
    expect((await store.listSessions()).map((s) => s.id).sort()).toEqual(['live', 'small']);
    expect((await store.listEntries()).map((e) => e.id)).toEqual(['s1']);
  });

  it('deletes everything only after confirming', async () => {
    const onDone = open();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete all data…' }));
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete everything' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const store = await getStore();
    expect(await store.listEntries()).toEqual([]);
    expect((await store.listSessions()).map((s) => s.id)).toEqual(['live']);
  });

  it('clears a stale quota error and dismissal after deleting', async () => {
    sessionStore.set('storageStatus', { message: 'quota', at: Date.now() });
    sessionStore.set('storageWarningDismissedAt', 0.85);
    const onDone = open();
    fireEvent.click(await screen.findByRole('checkbox', { name: /small\.test/ }));
    fireEvent.click(screen.getByRole('button', { name: /Delete 1 selected/ }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(sessionStore.size).toBe(0);
  });
});

describe('StorageWarning', () => {
  const settings = { ...DEFAULT_SETTINGS, maxStorageMB: 100, maxEntries: 10_000 };
  const show = (mb: number, quotaMessage?: string) => {
    const onFreeSpace = vi.fn();
    render(
      <StorageWarning
        usage={{ entryCount: 10, totalBytes: mb * MB }}
        settings={settings}
        quotaMessage={quotaMessage}
        onFreeSpace={onFreeSpace}
        onRaiseLimit={() => undefined}
      />,
    );
    return onFreeSpace;
  };

  it('stays hidden below 80%', async () => {
    show(70);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Storage/)).toBeNull();
  });

  it('asks to free space when almost full, and says when deletion has started', async () => {
    const onFreeSpace = show(85);
    expect(await screen.findByText('Storage almost full')).toBeTruthy();
    expect(screen.getByText(/85% used/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Free up space…' }));
    expect(onFreeSpace).toHaveBeenCalled();
    cleanup();
    show(95);
    expect(await screen.findByText('Storage is full')).toBeTruthy();
    expect(screen.getByText(/oldest requests are being deleted/)).toBeTruthy();
  });

  it('Dismiss hides it until usage grows 5 more points', async () => {
    show(85);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Storage almost full')).toBeNull();
    expect(sessionStore.get('storageWarningDismissedAt')).toBeCloseTo(0.85);
    cleanup();
    show(88);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Storage/)).toBeNull();
    cleanup();
    show(91);
    expect(await screen.findByText('Storage is full')).toBeTruthy();
  });

  it('a browser quota error shows even below the limits, without Dismiss', async () => {
    show(10, 'Storage quota exceeded: stored request without bodies.');
    expect(await screen.findByText('Storage is full')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });
});
