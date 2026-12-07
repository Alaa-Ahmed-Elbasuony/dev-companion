import { describe, expect, it } from 'vitest';
import { shouldWarn, storagePressure } from '../../src/shared/storage-pressure';

const MB = 1024 * 1024;
const limits = { maxEntries: 1000, maxStorageMB: 100 };

describe('storagePressure', () => {
  it('uses whichever limit is closer', () => {
    expect(storagePressure({ entryCount: 100, totalBytes: 85 * MB }, limits)).toMatchObject({
      level: 'nearly-full',
      limitedBy: 'size',
    });
    expect(storagePressure({ entryCount: 950, totalBytes: 10 * MB }, limits)).toMatchObject({
      level: 'full',
      limitedBy: 'requests',
    });
    expect(storagePressure({ entryCount: 100, totalBytes: 10 * MB }, limits).level).toBe('ok');
  });

  it('is full from the point where automatic deletion trims to', () => {
    expect(storagePressure({ entryCount: 0, totalBytes: 89 * MB }, limits).level).toBe('nearly-full');
    expect(storagePressure({ entryCount: 0, totalBytes: 90 * MB }, limits).level).toBe('full');
  });
});

describe('shouldWarn', () => {
  const at = (mb: number) => storagePressure({ entryCount: 0, totalBytes: mb * MB }, limits);
  it('warns from 80%; a dismissal holds until usage grows 5 more points', () => {
    expect(shouldWarn(at(79), undefined)).toBe(false);
    expect(shouldWarn(at(80), undefined)).toBe(true);
    expect(shouldWarn(at(83), 0.8)).toBe(false);
    expect(shouldWarn(at(85), 0.8)).toBe(true);
  });
});
