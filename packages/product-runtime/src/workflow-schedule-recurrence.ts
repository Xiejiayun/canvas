import type { WorkflowScheduleCadence } from "@societas/persistence-postgres";

interface LocalMinute {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function instant(value: string, path: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TypeError(`${path} must be an ISO timestamp`);
  return parsed;
}

function formatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached !== undefined) return cached;
  let created: Intl.DateTimeFormat;
  try {
    created = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      calendar: "iso8601",
      numberingSystem: "latn",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    throw new TypeError("cadence.timeZone must be a supported IANA time zone");
  }
  formatterCache.set(timeZone, created);
  return created;
}

function localMinute(value: number, timeZone: string): LocalMinute {
  const fields = Object.fromEntries(
    formatter(timeZone).formatToParts(value)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  );
  const result = {
    year: fields["year"],
    month: fields["month"],
    day: fields["day"],
    hour: fields["hour"],
    minute: fields["minute"],
  };
  if (Object.values(result).some((part) => !Number.isSafeInteger(part))) {
    throw new RangeError("The schedule time zone could not be projected");
  }
  return result as LocalMinute;
}

function localDateKey(value: LocalMinute): string {
  return `${String(value.year).padStart(4, "0")}-${String(value.month).padStart(2, "0")}-${String(value.day).padStart(2, "0")}`;
}

function addLocalDays(value: LocalMinute, days: number): LocalMinute {
  const next = new Date(Date.UTC(value.year, value.month - 1, value.day + days));
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
    hour: value.hour,
    minute: value.minute,
  };
}

function sameLocalMinute(left: LocalMinute, right: LocalMinute): boolean {
  return left.year === right.year
    && left.month === right.month
    && left.day === right.day
    && left.hour === right.hour
    && left.minute === right.minute;
}

function possibleInstants(value: LocalMinute, timeZone: string): number[] {
  const wallClockUtc = Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute);
  const offsets = new Set<number>();
  for (const deltaHours of [-36, -12, 0, 12, 36]) {
    const sample = wallClockUtc + deltaHours * 60 * 60 * 1_000;
    const projected = localMinute(sample, timeZone);
    offsets.add(Date.UTC(
      projected.year,
      projected.month - 1,
      projected.day,
      projected.hour,
      projected.minute,
    ) - sample);
  }
  return [...offsets]
    .map((offset) => wallClockUtc - offset)
    .filter((candidate) => sameLocalMinute(localMinute(candidate, timeZone), value))
    .sort((left, right) => left - right);
}

function timeParts(value: string): Pick<LocalMinute, "hour" | "minute"> {
  const match = /^(\d{2}):(\d{2})$/u.exec(value);
  if (match === null) throw new TypeError("cadence.timeOfDay must use HH:mm");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new TypeError("cadence.timeOfDay must use HH:mm");
  return { hour, minute };
}

function isoWeekday(value: LocalMinute): number {
  const weekday = new Date(Date.UTC(value.year, value.month - 1, value.day)).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

/**
 * Returns the first occurrence strictly after `after`.
 *
 * `previousScheduledFor` prevents a repeated wall-clock minute during a DST
 * fallback from triggering twice. Using the actual trigger time as `after`
 * coalesces downtime into one overdue occurrence instead of replaying a backlog.
 */
export function nextWorkflowScheduleOccurrence(
  cadence: WorkflowScheduleCadence,
  after: string,
  previousScheduledFor?: string,
): string {
  const afterMs = instant(after, "after");
  if (cadence.kind === "custom") {
    const startsAt = instant(cadence.startsAt, "cadence.startsAt");
    if (!Number.isSafeInteger(cadence.intervalMinutes)
      || cadence.intervalMinutes < 60
      || cadence.intervalMinutes > 43_200) {
      throw new TypeError("cadence.intervalMinutes must be an integer from 60 through 43200");
    }
    const intervalMs = cadence.intervalMinutes * 60 * 1_000;
    const occurrence = startsAt > afterMs
      ? startsAt
      : startsAt + (Math.floor((afterMs - startsAt) / intervalMs) + 1) * intervalMs;
    if (!Number.isFinite(occurrence)) throw new RangeError("The next schedule occurrence is outside the supported date range");
    return new Date(occurrence).toISOString();
  }

  const time = timeParts(cadence.timeOfDay);
  const afterLocal = localMinute(afterMs, cadence.timeZone);
  const skippedDate = previousScheduledFor === undefined
    ? undefined
    : localDateKey(localMinute(instant(previousScheduledFor, "previousScheduledFor"), cadence.timeZone));
  const weeklyDays = cadence.kind === "weekly" ? cadence.daysOfWeek : undefined;
  const weekdays = weeklyDays === undefined ? undefined : new Set(weeklyDays);
  const weeklyDayCount = weeklyDays?.length ?? 0;
  if (weekdays !== undefined && (
    weekdays.size === 0
    || weekdays.size !== weeklyDayCount
    || [...weekdays].some((day) => !Number.isSafeInteger(day) || day < 1 || day > 7)
  )) throw new TypeError("cadence.daysOfWeek must contain unique ISO weekdays from 1 through 7");

  for (let offsetDays = 0; offsetDays <= 15; offsetDays += 1) {
    const date = addLocalDays({ ...afterLocal, ...time }, offsetDays);
    if (localDateKey(date) === skippedDate || (weekdays !== undefined && !weekdays.has(isoWeekday(date)))) continue;
    const candidate = possibleInstants(date, cadence.timeZone).find((value) => value > afterMs);
    if (candidate !== undefined) return new Date(candidate).toISOString();
  }
  throw new RangeError("No schedule occurrence exists in the next 15 local days");
}
