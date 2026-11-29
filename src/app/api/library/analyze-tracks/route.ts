// [VynlDJ] — extractable: Track analysis background job API
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { tracks, trackAudioFeatures } from "@/lib/db/schema";
import { count } from "drizzle-orm";
import {
  runFullAnalysis,
  getAnalysisJob,
  cancelAnalysisJob,
  type AnalysisRun,
} from "@/lib/audio-analysis";
import { getSetting, setSetting } from "@/lib/app-settings";
import { getActiveSettings } from "@/lib/llm";
import { ANALYSIS_SCHEDULE_KEY, NIGHTLY_HOUR } from "@/lib/analysis-schedule";

/** Background schedule and the last finished run (VYNL-27). */
function background() {
  let lastRun: AnalysisRun | null = null;
  try {
    lastRun = JSON.parse(getSetting("analysis_last_run") || "null");
  } catch {}
  const { provider, model } = getActiveSettings();
  return { schedule: getSetting(ANALYSIS_SCHEDULE_KEY) === "1", nightlyHour: NIGHTLY_HOUR, lastRun, provider, model };
}

// GET — poll job status
export async function GET() {
  const job = getAnalysisJob();

  // Also fetch DB counts for display
  const [totalResult] = db.select({ c: count() }).from(tracks).all();
  const [analyzedResult] = db.select({ c: count() }).from(trackAudioFeatures).all();

  if (!job || job.status !== "running") {
    return NextResponse.json({
      status: job?.status ?? "idle",
      phase: job?.phase ?? null,
      processed: job?.processed ?? 0,
      total: job?.total ?? 0,
      enriched: job?.enriched ?? 0,
      errors: job?.errors ?? 0,
      totalTracks: totalResult.c,
      analyzedTracks: analyzedResult.c,
      ...background(),
    });
  }

  return NextResponse.json({
    status: job.status,
    phase: job.phase,
    processed: job.processed,
    total: job.total,
    enriched: job.enriched,
    errors: job.errors,
    totalTracks: totalResult.c,
    analyzedTracks: analyzedResult.c,
    ...background(),
  });
}

// PUT — { schedule: boolean } switches the nightly/weekly background analysis
export async function PUT(request: NextRequest) {
  const { schedule } = await request.json();
  if (typeof schedule !== "boolean") {
    return NextResponse.json({ error: "schedule must be true or false" }, { status: 400 });
  }
  setSetting(ANALYSIS_SCHEDULE_KEY, schedule ? "1" : "0");
  return NextResponse.json(background());
}

// POST — start analysis job
export async function POST() {
  const existingJob = getAnalysisJob();
  if (existingJob?.status === "running") {
    return NextResponse.json(
      { error: "Analysis already running", status: "running" },
      { status: 409 }
    );
  }

  // Fire and forget
  runFullAnalysis().catch((err) => {
    console.error("Analysis job failed:", err);
  });

  return NextResponse.json({ status: "started" });
}

// DELETE — cancel running job
export async function DELETE() {
  cancelAnalysisJob();
  return NextResponse.json({ status: "cancelling" });
}
