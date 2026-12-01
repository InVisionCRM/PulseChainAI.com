// When the rescue keeper runs, read from the one place that decides it: the
// /api/cron/hex-rescue entry in vercel.json. The page once stated a computed
// time that drifted false when the cron moved, and still said "every hour"
// after the cron went to every 10 minutes — so the schedule is never typed
// twice. A schedule this module cannot read exactly throws (failing the build)
// rather than letting a countdown tick to the wrong time.

import vercel from '@/vercel.json';

const KEEPER_CRON_PATH = '/api/cron/hex-rescue';
const HOUR = 3_600_000;
const MINUTE = 60_000;

/** Minutes between keeper runs: N in a `*\/N * * * *` cron. */
export function keeperCadenceMinutes(): number {
  const cron = vercel.crons.find((c) => c.path === KEEPER_CRON_PATH);
  if (!cron) throw new Error(`vercel.json has no cron for ${KEEPER_CRON_PATH}`);
  const m = /^\*\/(\d+) \* \* \* \*$/.exec(cron.schedule);
  if (!m) throw new Error(`Keeper cron "${cron.schedule}" is not of the form */N * * * * — keeperSchedule.ts cannot count down to it`);
  const every = Number(m[1]);
  if (every < 1 || every > 59) throw new Error(`Keeper cron step ${every} is out of range`);
  return every;
}

/**
 * Every scheduled run in (from, to], oldest first. A `*\/N` minute field fires
 * at the minutes of each hour divisible by N (UTC on Vercel) and restarts at
 * the top of every hour, which is why this walks hour by hour rather than
 * stepping N minutes from an arbitrary start.
 */
export function sweepsBetween(from: number, to: number, every: number): number[] {
  const out: number[] = [];
  for (let h = Math.floor(from / HOUR) * HOUR; h <= to; h += HOUR) {
    for (let m = 0; m < 60; m += every) {
      const t = h + m * MINUTE;
      if (t > from && t <= to) out.push(t);
    }
  }
  return out;
}

/** The next scheduled run strictly after `now`. */
export function nextSweep(now: number, every: number): number {
  return sweepsBetween(now, now + HOUR, every)[0];
}
