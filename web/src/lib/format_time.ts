const EXACT = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const CLOCK = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const CLOCK_SECONDS = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/** SQLite CURRENT_TIMESTAMP is UTC written without a zone. */
const SQLITE_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function parseTimestamp(iso: string): Date | null {
  const parsed = new Date(SQLITE_TIMESTAMP_RE.test(iso) ? `${iso.replace(" ", "T")}Z` : iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

const startOfDay = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** The full local date and time, for tooltips, exports and records that must be exact. */
export function formatExactTime(iso: string | null | undefined, emptyLabel = "—"): string {
  const parsed = iso ? parseTimestamp(iso) : null;
  return parsed ? EXACT.format(parsed) : emptyLabel;
}

/** The clock to the second, to tell apart records listed under a time already given. */
export function formatClockSeconds(iso: string): string {
  const parsed = parseTimestamp(iso);
  return parsed ? CLOCK_SECONDS.format(parsed) : "—";
}

/** A timestamp as people say it: the clock for today and yesterday, otherwise the date. */
export function formatTime(
  iso: string | null | undefined,
  emptyLabel = "—",
  now: Date = new Date(),
): string {
  const parsed = iso ? parseTimestamp(iso) : null;
  if (!parsed) return emptyLabel;
  const days = Math.round((startOfDay(now) - startOfDay(parsed)) / 86_400_000);
  if (days === 0) return `今天 ${CLOCK.format(parsed)}`;
  if (days === 1) return `昨天 ${CLOCK.format(parsed)}`;
  const date = `${parsed.getMonth() + 1}月${parsed.getDate()}日`;
  return parsed.getFullYear() === now.getFullYear() ? date : `${parsed.getFullYear()}年${date}`;
}
