// When the rescue keeper runs, read from the one place that decides it: the
// /api/cron/hex-rescue entry in vercel.json. The page once stated a computed
// time that drifted false when the cron moved, and still said "every hour"
// after the cron went to every 10 minutes — so the schedule is never typed
// twice. A schedule this module cannot read exactly throws (failing the build)
// rather than letting a countdown tick to the wrong time.
//
// Standard 5-field cron cannot say "every 14 days" across month boundaries, so
// the keeper runs twice a month: 05:00 UTC on the 1st and the 15th. That is
// the form this module parses (`M H D[,D…] * *`).

import vercel from '@/vercel.json';

const KEEPER_CRON_PATH = '/api/cron/hex-rescue';
const DAY_MS = 86_400_000;

interface KeeperCron {
  minute: number;
  hour: number;
  days: number[];
}

function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  switch (n % 10) {
    case 1: return `${n}st`;
    case 2: return `${n}nd`;
    case 3: return `${n}rd`;
    default: return `${n}th`;
  }
}

function readKeeperCron(): KeeperCron {
  const cron = vercel.crons.find((c) => c.path === KEEPER_CRON_PATH);
  if (!cron) throw new Error(`vercel.json has no cron for ${KEEPER_CRON_PATH}`);
  const m = /^(\d+) (\d+) ([\d,]+) \* \*$/.exec(cron.schedule);
  if (!m) {
    throw new Error(
      `Keeper cron "${cron.schedule}" is not of the form "M H D[,D…] * *" — keeperSchedule.ts cannot count down to it`,
    );
  }
  const minute = Number(m[1]);
  const hour = Number(m[2]);
  const days = [...new Set(m[3].split(',').map(Number))].sort((a, b) => a - b);
  if (minute > 59 || hour > 23 || days.length === 0 || days.some((d) => d < 1 || d > 31)) {
    throw new Error(`Keeper cron "${cron.schedule}" has a field out of range`);
  }
  return { minute, hour, days };
}

/** Plain-language schedule for the Rescue Wall, derived from vercel.json. */
export function keeperScheduleLabel(): string {
  const { minute, hour, days } = readKeeperCron();
  const clock = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} UTC`;
  const dayList = days.map(ordinal).join(' and ');
  return `${dayList} of each month, ${clock}`;
}

/** UTC instant of `day` at the keeper clock, or null when that day does not exist in the month. */
function sweepAt(year: number, monthIndex: number, day: number, hour: number, minute: number): number | null {
  const t = Date.UTC(year, monthIndex, day, hour, minute, 0, 0);
  const dt = new Date(t);
  if (dt.getUTCDate() !== day) return null;
  return t;
}

/**
 * Every scheduled run in (from, to], oldest first. Walks calendar months so a
 * 31st that a short month does not have is skipped rather than rolling into
 * the next month.
 */
export function sweepsBetween(from: number, to: number): number[] {
  const { minute, hour, days } = readKeeperCron();
  const out: number[] = [];
  const start = new Date(from);
  let year = start.getUTCFullYear();
  let month = start.getUTCMonth() - 1;
  if (month < 0) {
    month = 11;
    year -= 1;
  }
  const end = new Date(to);
  const endYear = end.getUTCFullYear();
  const endMonth = end.getUTCMonth() + 1;
  while (year < endYear || (year === endYear && month <= endMonth)) {
    for (const day of days) {
      const t = sweepAt(year, month, day, hour, minute);
      if (t != null && t > from && t <= to) out.push(t);
    }
    month += 1;
    if (month > 11) {
      month = 0;
      year += 1;
    }
  }
  return out;
}

/** The next scheduled run strictly after `now`. */
export function nextSweep(now: number): number {
  // Longest gap on a 1st-and-15th clock is 17 days (15 Jan → 1 Feb). 40 days
  // covers that even if `now` sits just after a run.
  const next = sweepsBetween(now, now + 40 * DAY_MS)[0];
  if (next == null) throw new Error('keeperSchedule.ts found no sweep in the next 40 days');
  return next;
}
