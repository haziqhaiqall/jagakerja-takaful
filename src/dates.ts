// Business dates are plain ISO calendar dates ("YYYY-MM-DD") in Malaysia local time.
// Malaysia uses UTC+8 all year (no daylight saving), so the conversion is a fixed offset.

export const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today's calendar date in Malaysia. JK_FAKE_TODAY (YYYY-MM-DD) overrides it for automated tests only. */
export function todayMY(now: Date = new Date()): string {
  const fake = process.env.JK_FAKE_TODAY;
  if (fake && isValidDate(fake) && process.env.APP_ENV !== 'production') return fake;
  return new Date(now.getTime() + MALAYSIA_OFFSET_MS).toISOString().slice(0, 10);
}

export function nowISO(): string {
  return new Date().toISOString();
}

export function isValidDate(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = ISO_DATE.exec(s);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12) return false;
  return d >= 1 && d <= daysInMonth(y, mo);
}

export function parts(s: string): { y: number; m: number; d: number } {
  const m = ISO_DATE.exec(s);
  if (!m) throw new Error(`Invalid date: ${s}`);
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function toMs(s: string): number {
  const { y, m, d } = parts(s);
  return Date.UTC(y, m - 1, d);
}

function fromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(s: string, n: number): string {
  return fromMs(toMs(s) + n * DAY_MS);
}

/** Whole calendar days from a to b (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((toMs(b) - toMs(a)) / DAY_MS);
}

/**
 * Add calendar months, keeping the day of month where possible and
 * clamping to the last day of shorter months (31 Jan + 1 month = 28/29 Feb).
 */
export function addMonthsClamped(s: string, n: number): string {
  const { y, m, d } = parts(s);
  const total = (y * 12 + (m - 1)) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const nd = Math.min(d, daysInMonth(ny, nm));
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function minDate(a: string, b: string): string { return a < b ? a : b; }
export function maxDate(a: string, b: string): string { return a > b ? a : b; }

/** Age in completed years on a given date. A 29 Feb birthday counts as reached on 1 Mar in non-leap years. */
export function ageOn(birth: string, on: string): number {
  const b = parts(birth), o = parts(on);
  let age = o.y - b.y;
  if (o.m < b.m || (o.m === b.m && o.d < b.d)) age -= 1;
  return age;
}

const MONTHS: Record<'en' | 'ms', string[]> = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  ms: ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ogo', 'Sep', 'Okt', 'Nov', 'Dis'],
};
const MONTHS_LONG: Record<'en' | 'ms', string[]> = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  ms: ['Januari', 'Februari', 'Mac', 'April', 'Mei', 'Jun', 'Julai', 'Ogos', 'September', 'Oktober', 'November', 'Disember'],
};
const WEEKDAYS: Record<'en' | 'ms', string[]> = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  ms: ['Ahd', 'Isn', 'Sel', 'Rab', 'Kha', 'Jum', 'Sab'],
};

export function weekdayIndex(s: string): number {
  return new Date(toMs(s)).getUTCDay();
}

export function weekdayShort(s: string, lang: 'en' | 'ms'): string {
  return WEEKDAYS[lang][weekdayIndex(s)];
}

export function weekdayNames(lang: 'en' | 'ms'): string[] { return WEEKDAYS[lang]; }

export function monthLong(m: number, lang: 'en' | 'ms'): string { return MONTHS_LONG[lang][m - 1]; }

export function fmtDate(s: string | null | undefined, lang: 'en' | 'ms'): string {
  if (!s || !isValidDate(s)) return '—';
  const { y, m, d } = parts(s);
  return `${d} ${MONTHS[lang][m - 1]} ${y}`;
}

/** Format a UTC timestamp in Malaysia time, e.g. "13 Dec 2026, 2:05 pm (MYT)". */
export function fmtDateTimeMY(iso: string | null | undefined, lang: 'en' | 'ms', withZone = false): string {
  if (!iso) return '—';
  const t = new Date(new Date(iso).getTime() + MALAYSIA_OFFSET_MS);
  if (Number.isNaN(t.getTime())) return '—';
  const date = fmtDate(t.toISOString().slice(0, 10), lang);
  let h = t.getUTCHours();
  const min = String(t.getUTCMinutes()).padStart(2, '0');
  const pm = h >= 12;
  h = h % 12 || 12;
  const ampm = lang === 'ms' ? (pm ? 'ptg' : 'pg') : (pm ? 'pm' : 'am');
  return `${date}, ${h}:${min} ${ampm}${withZone ? ' (MYT)' : ''}`;
}

/** Malaysia local date of a UTC timestamp. */
export function dateOfTimestampMY(iso: string): string {
  return new Date(new Date(iso).getTime() + MALAYSIA_OFFSET_MS).toISOString().slice(0, 10);
}

/** Convert a Malaysia local date + "HH:MM" into a UTC ISO timestamp. */
export function malaysiaLocalToUTC(date: string, hhmm: string): string {
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(toMs(date) + (hh * 60 + mm) * 60000 - MALAYSIA_OFFSET_MS).toISOString();
}
