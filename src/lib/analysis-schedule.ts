// VYNL-27: background track analysis. When Settings > Library Analysis has the switch on,
// new songs are analysed every night and LLM rows from another model are redone weekly.
// The last-run stamps live in app settings, so a container restart keeps the schedule.

export const ANALYSIS_SCHEDULE_KEY = "analysis_schedule";
const LAST_NIGHTLY_KEY = "analysis_last_nightly";
const LAST_WEEKLY_KEY = "analysis_last_weekly";

/** Runs start from this hour (server local time) on; a missed night runs at the next check. */
export const NIGHTLY_HOUR = 3;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000; // an hour of slack so the weekday doesn't drift
const CHECK_MS = 10 * 60 * 1000;

const localDay = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** Which run is due now. Weekly also covers the nightly new songs. */
export function dueAnalysis(now: Date, lastNightly: string | null, lastWeekly: string | null): "nightly" | "weekly" | null {
  if (now.getHours() < NIGHTLY_HOUR) return null;
  if (!lastWeekly || now.getTime() - Date.parse(lastWeekly) >= WEEK_MS) return "weekly";
  if (lastNightly !== localDay(now)) return "nightly";
  return null;
}

async function tick() {
  const { getSetting, setSetting } = await import("./app-settings");
  if (getSetting(ANALYSIS_SCHEDULE_KEY) !== "1") return;
  const { runFullAnalysis, getAnalysisJob } = await import("./audio-analysis");
  // A manual run or the previous night's run is still going: never two at once.
  if (getAnalysisJob()?.status === "running") return;
  const now = new Date();
  const due = dueAnalysis(now, getSetting(LAST_NIGHTLY_KEY), getSetting(LAST_WEEKLY_KEY));
  if (!due) return;
  // Stamp before running: a run that dies with the container isn't retried in a loop.
  setSetting(LAST_NIGHTLY_KEY, localDay(now));
  if (due === "weekly") setSetting(LAST_WEEKLY_KEY, now.toISOString());
  console.log(`[analysis] scheduled ${due} run starting`);
  await runFullAnalysis(due);
}

const g = globalThis as unknown as { __vynlAnalysisTimer?: ReturnType<typeof setInterval> };

export function startAnalysisSchedule() {
  if (g.__vynlAnalysisTimer) return;
  const run = () => tick().catch((err) => console.error("[analysis] scheduled run failed:", err));
  g.__vynlAnalysisTimer = setInterval(run, CHECK_MS);
  setTimeout(run, 60 * 1000);
}
