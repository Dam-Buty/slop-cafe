/**
 * The daily goals round, at a fixed hour rather than every 24 h after boot: a redeploy or a restart
 * does not post twice the same day. If the process is down at that hour, the day is skipped.
 * @module
 */

/** Hour (UTC) of the daily goals round: 17:00 UTC, i.e. 18:00 in Paris in winter, 19:00 in summer. */
export const DAILY_GOALS_HOUR_UTC = 17;

/** Milliseconds from `now` to the next `hourUtc`:00:00 UTC (strictly in the future). */
export function msUntilNextHour(hourUtc: number, now: Date = new Date()): number {
  const next = new Date(now);
  next.setUTCHours(hourUtc, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - now.getTime();
}

/**
 * Runs `task` every day at `hourUtc`. Returns a function that cancels it. The timer does not keep
 * the process alive, and a failing task does not stop the next runs.
 */
export function scheduleDaily(
  hourUtc: number,
  task: () => Promise<void>,
  onError: (error: unknown) => void,
): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const arm = () => {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        await task();
      } catch (error) {
        onError(error);
      }
      arm();
    }, msUntilNextHour(hourUtc));
    timer.unref();
  };
  arm();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
