import type { PublishedTimetableInfo } from './data';

export type TimetableAboutStatus = 'preliminary' | 'confirmed';

export type TimetableAboutSummary = {
  /** ISO date (YYYY-MM-DD) used for the label, or null when unavailable. */
  updatedAt: string | null;
  /** Localized date-only label for the About section. */
  updatedAtLabel: string | null;
  status: TimetableAboutStatus;
};

function formatDate(date: Date, locale: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

function parseIsoDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

/**
 * Combine the active timetable metadata with an optional server-cache timestamp.
 * A downloaded server cache wins over the bundled document's update date; the
 * provisional flag from the timetable version decides the visible status.
 */
export function timetableAboutSummary(info: Pick<PublishedTimetableInfo, 'updatedAt' | 'provisional'>, cachedUpdatedAt: number | null, locale: string): TimetableAboutSummary {
  const status: TimetableAboutStatus = info.provisional ? 'preliminary' : 'confirmed';
  if (cachedUpdatedAt !== null && Number.isFinite(cachedUpdatedAt)) {
    const cached = new Date(cachedUpdatedAt);
    if (!Number.isNaN(cached.getTime())) {
      try {
        const updatedAt = `${cached.getFullYear()}-${String(cached.getMonth() + 1).padStart(2, '0')}-${String(cached.getDate()).padStart(2, '0')}`;
        return { updatedAt, updatedAtLabel: formatDate(cached, locale), status };
      } catch {
        // Fall through to the bundled date if the locale formatter is unavailable.
      }
    }
  }
  if (info.updatedAt) {
    const parsed = parseIsoDate(info.updatedAt);
    if (parsed) {
      try {
        return { updatedAt: info.updatedAt, updatedAtLabel: formatDate(parsed, locale, 'UTC'), status };
      } catch {
        return { updatedAt: info.updatedAt, updatedAtLabel: info.updatedAt, status };
      }
    }
  }
  return { updatedAt: null, updatedAtLabel: null, status };
}
