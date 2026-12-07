// @vitest-environment jsdom
// Picking another session in the dashboard must load that session's data. Data
// still on screen from the previous choice must never switch the choice back.
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/shared/types';
import { EntryStore } from '../../src/storage/database';
import { useSelectedSession } from '../../src/ui/lib/session-data';
import { entry } from '../helpers/entries';
import { installDomStubs } from '../helpers/dom';

const session = (id: string, origin: string, startedAt: number): Session => ({
  id,
  tabId: startedAt,
  origin,
  startedAt,
  label: `${new URL(origin).host} · auto`,
});

beforeAll(async () => {
  // The dashboard reads the default database (getStore).
  const store = await EntryStore.open();
  await store.putSession(session('azure', 'https://dev.azure.com', 1));
  await store.putSession(session('shop', 'https://shop.example.net', 2));
  await store.putSession(session('local', 'http://localhost:9903', 3));
  await store.upsertEntry(
    entry({ id: 'a1', sessionId: 'azure', url: 'https://dev.azure.com/_apis/x' }),
    undefined,
    'start',
  );
  await store.upsertEntry(
    entry({ id: 's1', sessionId: 'shop', url: 'https://shop.example.net/api/cart' }),
    undefined,
    'start',
  );
  await store.upsertEntry(
    entry({ id: 's2', sessionId: 'shop', url: 'https://shop.example.net/api/items' }),
    undefined,
    'start',
  );
});

beforeEach(() => {
  installDomStubs();
  const c = (globalThis as unknown as { chrome: Record<string, Record<string, unknown>> }).chrome;
  c.runtime!.sendMessage = vi.fn(async () => ({ recording: null }));
  c.storage!.session = { get: vi.fn(async () => ({})) };
});

describe('useSelectedSession', () => {
  it('with no choice, settles on the newest session', async () => {
    const { result } = renderHook(() => useSelectedSession('', undefined, 0, 0));
    await waitFor(() => expect(result.current.sessionId).toBe('local'));
    expect(result.current.data.sessionId).toBe('local');
  });

  it('a pick sticks and loads that site’s data', async () => {
    const { result } = renderHook(() => useSelectedSession('azure', undefined, 0, 0));
    await waitFor(() => expect(result.current.data.entries.map((e) => e.id)).toEqual(['a1']));
    act(() => result.current.setSessionId('shop'));
    await waitFor(() => expect(result.current.data.sessionId).toBe('shop'));
    expect(result.current.sessionId).toBe('shop');
    expect(result.current.data.entries.map((e) => e.id).sort()).toEqual(['s1', 's2']);
    expect(result.current.data.session?.origin).toBe('https://shop.example.net');
  });

  it('"All sessions" sticks too', async () => {
    const { result } = renderHook(() => useSelectedSession('azure', undefined, 0, 0));
    await waitFor(() => expect(result.current.data.sessionId).toBe('azure'));
    act(() => result.current.setSessionId('all'));
    await waitFor(() => expect(result.current.data.sessionId).toBe('all'));
    expect(result.current.data.entries).toHaveLength(3);
  });

  it('a session that no longer exists falls back to the default', async () => {
    const { result } = renderHook(() => useSelectedSession('gone', undefined, 0, 0));
    await waitFor(() => expect(result.current.sessionId).toBe('local'));
  });
});
