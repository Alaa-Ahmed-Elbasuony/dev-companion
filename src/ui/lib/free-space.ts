// Deleting stored data by choice (as opposed to automatic retention).
import { STORAGE_WARNING_DISMISSED_KEY } from '../../shared/storage-pressure';
import type { Session } from '../../shared/types';
import { getStore, notifyDataChanged } from './extension';

/**
 * After freeing space: a past quota error no longer applies, and a dismissed
 * warning must come back when usage climbs again.
 */
async function resetStorageWarnings() {
  await chrome.storage.session
    .remove(['storageStatus', STORAGE_WARNING_DISMISSED_KEY])
    .catch(() => undefined);
}

/** A session still recording keeps its record so capture goes on into it. */
export const isLiveSession = (s: Session) => !s.endedAt && !s.imported;

/**
 * Deletes the chosen sessions' data. Ended sessions disappear; live ones are
 * emptied and keep recording.
 */
export async function deleteSessions(sessions: Session[]): Promise<void> {
  const store = await getStore();
  for (const s of sessions) await store.clearSession(s.id, !isLiveSession(s));
  await resetStorageWarnings();
  notifyDataChanged();
}

/** Deletes everything stored. Active recordings keep running into their (now empty) sessions. */
export async function deleteAllData(): Promise<void> {
  const store = await getStore();
  const sessions = await store.listSessions();
  await store.clearAll(sessions.filter(isLiveSession).map((s) => s.id));
  await resetStorageWarnings();
  notifyDataChanged();
}
