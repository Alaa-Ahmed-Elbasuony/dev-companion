// @vitest-environment jsdom
// Popup auto-record controls: each action asks Chrome for the right host access,
// saves the settings and records the open tab when the new settings cover it.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { Settings } from '../../src/shared/types';
import { AutoRecordControls } from '../../src/ui/popup/AutoRecordControls';
import { installDomStubs } from '../helpers/dom';

let stored: Settings;
let granted: boolean;
let request: ReturnType<typeof vi.fn>;
let sendMessage: ReturnType<typeof vi.fn>;
let onMessage: ReturnType<typeof vi.fn<(m: unknown) => void>>;
let onStartedHere: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  installDomStubs();
  stored = DEFAULT_SETTINGS;
  granted = true;
  request = vi.fn(async () => granted);
  sendMessage = vi.fn(async () => ({ ok: true, injected: true, session: { id: 's' } }));
  onMessage = vi.fn<(m: unknown) => void>();
  onStartedHere = vi.fn<() => void>();
  const c = (globalThis as unknown as { chrome: Record<string, Record<string, unknown>> }).chrome;
  c.runtime!.sendMessage = sendMessage;
  c.permissions = { request };
  c.storage!.local = {
    get: vi.fn(async () => ({ settings: stored })),
    set: vi.fn(async (items: { settings: Settings }) => {
      stored = items.settings;
    }),
  };
});
afterEach(cleanup);

const renderControls = (url = 'https://dev.azure.com/org/project', recordingThisTab = false) =>
  render(
    <AutoRecordControls
      tabId={4}
      url={url}
      recordingThisTab={recordingThisTab}
      onMessage={onMessage}
      onStartedHere={onStartedHere}
      onManage={() => undefined}
    />,
  );

describe('AutoRecordControls', () => {
  it('"Record all sites" asks for every site, saves and records the open tab', async () => {
    renderControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Record all sites' }));
    await waitFor(() => expect(onStartedHere).toHaveBeenCalled());
    expect(request).toHaveBeenCalledWith({ origins: ['http://*/*', 'https://*/*'] });
    expect(stored.autoRecord).toMatchObject({ enabled: true, scope: 'all' });
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'auto-record-tab',
      tabId: 4,
      url: 'https://dev.azure.com/org/project',
    });
  });

  it('"Always record this site" covers the host; a dev server keeps its port', async () => {
    renderControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Always record this site' }));
    await waitFor(() => expect(stored.autoRecord.enabled).toBe(true));
    expect(request).toHaveBeenCalledWith({ origins: ['*://*.dev.azure.com/*'] });
    expect(stored.autoRecord).toMatchObject({ scope: 'sites', sites: ['dev.azure.com'] });

    cleanup();
    stored = DEFAULT_SETTINGS;
    renderControls('http://localhost:5173/app');
    fireEvent.click(await screen.findByRole('button', { name: 'Always record this site' }));
    await waitFor(() => expect(stored.autoRecord.sites).toEqual(['http://localhost:5173']));
  });

  it('changes nothing when access is refused', async () => {
    granted = false;
    renderControls();
    fireEvent.click(await screen.findByRole('button', { name: 'Record all sites' }));
    await waitFor(() =>
      expect(onMessage).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'error' })),
    );
    expect(stored.autoRecord.enabled).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('in all-sites mode, excludes this site; turning off asks for nothing', async () => {
    stored = { ...DEFAULT_SETTINGS, autoRecord: { enabled: true, scope: 'all', sites: [], exclude: [] } };
    renderControls('https://dev.azure.com/x', true);
    expect(await screen.findByText(/this site included/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Never record this site' }));
    await waitFor(() => expect(stored.autoRecord.exclude).toEqual(['dev.azure.com']));
    expect(await screen.findByRole('button', { name: 'Record this site again' })).toBeTruthy();

    request.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(stored.autoRecord.enabled).toBe(false));
    expect(request).not.toHaveBeenCalled();
  });

  it('does not take over a tab that is already recording', async () => {
    renderControls('https://dev.azure.com/x', true);
    fireEvent.click(await screen.findByRole('button', { name: 'Record all sites' }));
    await waitFor(() => expect(stored.autoRecord.enabled).toBe(true));
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
