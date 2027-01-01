import { getCurrentPublishedTimetableInfo } from './data';
import { timetableAboutSummary } from './timetable-about';

describe('timetable About summary', () => {
  it('uses the official PDF update date and confirmed status for the bundled timetable', () => {
    const info = getCurrentPublishedTimetableInfo();
    expect(info.updatedAt).toBe('2026-12-11');
    const summary = timetableAboutSummary(info, null, 'sr-Latn');
    expect(summary).toMatchObject({ updatedAt: '2026-12-11', status: 'confirmed' });
    expect(summary.updatedAtLabel).toMatch(/2026/);
  });

  it('labels a provisional timetable as preliminary', () => {
    const summary = timetableAboutSummary({ updatedAt: '2026-12-11', provisional: true }, null, 'sr-Cyrl');
    expect(summary.status).toBe('preliminary');
    expect(summary.updatedAt).toBe('2026-12-11');
    expect(summary.updatedAtLabel).toMatch(/2026/);
  });

  it('prefers a downloaded server-cache timestamp over the bundled source date', () => {
    const cachedAt = new Date(2026, 11, 30, 12).getTime();
    const summary = timetableAboutSummary({ updatedAt: '2026-12-11', provisional: false }, cachedAt, 'en');
    expect(summary.updatedAt).toBe('2026-12-30');
    expect(summary.status).toBe('confirmed');
    expect(summary.updatedAtLabel).toMatch(/2026/);
  });

  it('falls back to the bundled date when the cache timestamp is invalid', () => {
    expect(timetableAboutSummary({ updatedAt: '2026-12-11', provisional: false }, Number.NaN, 'en')).toMatchObject({
      updatedAt: '2026-12-11',
      status: 'confirmed',
    });
  });

  it('returns no date label when metadata is missing or invalid', () => {
    expect(timetableAboutSummary({ updatedAt: null, provisional: false }, null, 'en')).toEqual({ updatedAt: null, updatedAtLabel: null, status: 'confirmed' });
    expect(timetableAboutSummary({ updatedAt: '2026-02-30', provisional: true }, Number.NaN, 'en')).toEqual({ updatedAt: null, updatedAtLabel: null, status: 'preliminary' });
  });
});
