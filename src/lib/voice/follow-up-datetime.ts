/** Device-local `datetime-local` value: YYYY-MM-DDTHH:mm */

const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export function parseLocalDatetime(value: string): { year: number; month: number; day: number; hour: number; minute: number } | null {
  const match = LOCAL_DATETIME.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const probe = new Date(year, month - 1, day, hour, minute);
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month - 1 ||
    probe.getDate() !== day ||
    probe.getHours() !== hour ||
    probe.getMinutes() !== minute
  ) {
    return null;
  }
  return { year, month, day, hour, minute };
}

export function formatLocalDatetime(parts: { year: number; month: number; day: number; hour: number; minute: number }): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

/** When only a calendar date is known, default to 10:00 local unless a time was already set. */
export function ensureDefaultFollowUpTime(localValue: string, defaultHour = 10, defaultMinute = 0): string {
  const parsed = parseLocalDatetime(localValue);
  if (!parsed) return localValue;
  if (parsed.hour === 0 && parsed.minute === 0) {
    return formatLocalDatetime({ ...parsed, hour: defaultHour, minute: defaultMinute });
  }
  return localValue;
}

export function compareLocalDatetimes(a: string, b: string): number {
  const pa = parseLocalDatetime(a);
  const pb = parseLocalDatetime(b);
  if (!pa || !pb) return NaN;
  const da = new Date(pa.year, pa.month - 1, pa.day, pa.hour, pa.minute).getTime();
  const db = new Date(pb.year, pb.month - 1, pb.day, pb.hour, pb.minute).getTime();
  return da - db;
}

export type FollowUpValidation =
  | { ok: true; value: string }
  | { ok: false; warning: string };

/** `nowLocal` is wall time in the user's timezone as YYYY-MM-DDTHH:mm (no Z). */
export function validateFollowUpAt(followUpAt: string, nowLocal: string): FollowUpValidation {
  const normalized = ensureDefaultFollowUpTime(followUpAt.trim());
  const parsed = parseLocalDatetime(normalized);
  if (!parsed) return { ok: false, warning: "Follow-up date could not be understood; only notes were filled." };
  const nowParsed = parseLocalDatetime(nowLocal.trim());
  if (!nowParsed) return { ok: false, warning: "Could not validate follow-up time against device clock." };
  const startOfToday = formatLocalDatetime({ ...nowParsed, hour: 0, minute: 0 });
  if (compareLocalDatetimes(normalized, startOfToday) < 0) {
    return { ok: false, warning: "Follow-up date was in the past; it was not applied." };
  }
  return { ok: true, value: normalized };
}

function weekdayInZone(year: number, month: number, day: number, timeZone: string): number {
  const utc = zonedInstantToUtc({ year, month, day, hour: 12, minute: 0 }, timeZone);
  const name = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(utc);
  const map: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return map[name] ?? 0;
}

function zonedInstantToUtc(
  parts: { year: number; month: number; day: number; hour: number; minute: number },
  timeZone: string,
): Date {
  let guess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  for (let i = 0; i < 3; i++) {
    const d = new Date(guess);
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const got = Object.fromEntries(fmt.formatToParts(d).filter(p => p.type !== "literal").map(p => [p.type, p.value]));
    const target = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
    );
    const asUtc = Date.UTC(Number(got.year), Number(got.month) - 1, Number(got.day), Number(got.hour), Number(got.minute));
    const diff = target - asUtc;
    if (diff === 0) return d;
    guess += diff;
  }
  return new Date(guess);
}

function utcToZonedParts(instant: Date, timeZone: string) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const got = Object.fromEntries(fmt.formatToParts(instant).filter(p => p.type !== "literal").map(p => [p.type, p.value]));
  return {
    year: Number(got.year),
    month: Number(got.month),
    day: Number(got.day),
    hour: Number(got.hour),
    minute: Number(got.minute),
  };
}

function addCalendarDays(
  base: { year: number; month: number; day: number },
  days: number,
  timeZone: string,
): { year: number; month: number; day: number } {
  const utc = zonedInstantToUtc({ ...base, hour: 12, minute: 0 }, timeZone);
  utc.setUTCDate(utc.getUTCDate() + days);
  const z = utcToZonedParts(utc, timeZone);
  return { year: z.year, month: z.month, day: z.day };
}

const WEEKDAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

/**
 * Best-effort relative follow-up parsing when the model omits `followUpAt`.
 * Returns a `datetime-local` string or null.
 */
export function resolveRelativeFollowUpAt(text: string, nowLocal: string, timeZone: string): string | null {
  const now = parseLocalDatetime(nowLocal);
  if (!now) return null;
  const lower = text.toLowerCase();
  let hour = 10;
  let minute = 0;
  if (/\bafternoon\b/.test(lower)) {
    hour = 14;
    minute = 0;
  } else if (/\bmorning\b/.test(lower)) {
    hour = 10;
    minute = 0;
  }
  const atMatch = lower.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/);
  if (atMatch) {
    let h = Number(atMatch[1]);
    const m = atMatch[2] ? Number(atMatch[2]) : 0;
    const meridiem = atMatch[3];
    if (meridiem === "pm" && h < 12) h += 12;
    if (meridiem === "am" && h === 12) h = 0;
    if (!meridiem && h >= 1 && h <= 7) h += 12;
    hour = h;
    minute = m;
  }

  const baseDate = { year: now.year, month: now.month, day: now.day };

  if (/\btomorrow\b/.test(lower)) {
    const d = addCalendarDays(baseDate, 1, timeZone);
    return formatLocalDatetime({ ...d, hour, minute });
  }

  const inWeeks = lower.match(/\bin\s+(\d+|one|two|three|four)\s+weeks?\b/);
  if (inWeeks) {
    const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4 };
    const n = words[inWeeks[1]] ?? Number(inWeeks[1]);
    if (Number.isFinite(n) && n > 0) {
      const d = addCalendarDays(baseDate, n * 7, timeZone);
      return formatLocalDatetime({ ...d, hour, minute });
    }
  }

  const nextDay = lower.match(/\bnext\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/);
  if (nextDay) {
    const target = WEEKDAYS[nextDay[1]];
    const today = weekdayInZone(now.year, now.month, now.day, timeZone);
    let delta = (target - today + 7) % 7;
    if (delta === 0) delta = 7;
    const d = addCalendarDays(baseDate, delta, timeZone);
    return formatLocalDatetime({ ...d, hour, minute });
  }

  return null;
}

export function formatVoiceNotesDateStamp(now: Date): string {
  const month = now.toLocaleString("en-US", { month: "short" });
  return `${month} ${now.getDate()}:`;
}

export function appendVoiceCallNotes(existing: string, newParagraph: string, now = new Date()): string {
  const stamp = formatVoiceNotesDateStamp(now);
  const chunk = `${stamp} ${newParagraph.trim()}`;
  if (!existing.trim()) return chunk;
  return `${existing.trimEnd()}\n\n${chunk}`;
}