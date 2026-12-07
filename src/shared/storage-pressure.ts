// How close stored data is to the limits in Settings. At a limit the oldest
// requests are deleted automatically (down to EVICTION_TARGET), so the user is
// warned before that and offered to free space by choice.
import { EVICTION_TARGET } from '../storage/retention';

/** From here the user is asked to free space. */
export const NEARLY_FULL = 0.8;
/** A dismissed warning comes back once usage has grown this much more. */
export const REWARN_STEP = 0.05;

export interface StoragePressure {
  /** The higher of size used / size limit and requests stored / request limit (0–1+). */
  fraction: number;
  /** 'full': automatic deletion of the oldest requests is (about to be) running. */
  level: 'ok' | 'nearly-full' | 'full';
  /** Which limit is closer: the size or the number of requests. */
  limitedBy: 'size' | 'requests';
}

export function storagePressure(
  usage: { entryCount: number; totalBytes: number },
  limits: { maxEntries: number; maxStorageMB: number },
): StoragePressure {
  const bySize = usage.totalBytes / (limits.maxStorageMB * 1024 * 1024);
  const byCount = usage.entryCount / limits.maxEntries;
  const fraction = Math.max(bySize, byCount);
  return {
    fraction,
    level: fraction >= EVICTION_TARGET ? 'full' : fraction >= NEARLY_FULL ? 'nearly-full' : 'ok',
    limitedBy: bySize >= byCount ? 'size' : 'requests',
  };
}

/** Whether to show the warning, given the fraction at which the user last dismissed it. */
export function shouldWarn(pressure: StoragePressure, dismissedAt: number | undefined): boolean {
  if (pressure.level === 'ok') return false;
  // The small tolerance keeps 0.8 + 0.05 from landing just above 0.85.
  return dismissedAt === undefined || pressure.fraction >= dismissedAt + REWARN_STEP - 1e-9;
}

export const STORAGE_WARNING_DISMISSED_KEY = 'storageWarningDismissedAt';
