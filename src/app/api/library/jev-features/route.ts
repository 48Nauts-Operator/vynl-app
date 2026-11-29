// VYNL-13: Jev track features. Shadow compare, live evaluation, and a full run
// that needs an explicit confirm. The LLM job at api/library/analyze-tracks is separate.
import { NextRequest, NextResponse } from "next/server";
import { jevStatus } from "@/lib/jev";
import {
  cancelFullRun,
  fullRunCandidates,
  getFullRunJob,
  methodCounts,
  mostPlayedTracks,
  rateTracks,
  runFullJevAnalysis,
  storedFeatures,
  tracksById,
} from "@/lib/jev-features";
import { EVAL_SAMPLE, THRESHOLDS, estimateCost, scoreEval } from "@/lib/track-features";

function jevInfo() {
  const s = jevStatus();
  return { active: s.active, enabled: s.enabled, hasKey: s.hasKey, model: s.model };
}

const inactive = () =>
  NextResponse.json({ error: "Jev is off or has no TypeSafe key (Settings → Jev)", jev: jevInfo() }, { status: 409 });

// GET: Jev status, rows per analysis method, the full-run job and its cost estimate
export async function GET() {
  const candidates = fullRunCandidates();
  return NextResponse.json({
    jev: jevInfo(),
    rowsByMethod: methodCounts(),
    job: getFullRunJob(),
    fullRunEstimate: estimateCost(candidates.length, candidates),
    thresholds: THRESHOLDS,
  });
}

/**
 * POST { mode: "shadow", limit?: number, ids?: number[] }  Jev features next to the stored ones; writes nothing.
 * POST { mode: "eval" }                                     Run the labelled sample live; per-field accuracy.
 * POST { mode: "full", confirm?: true }                     Without confirm: the cost estimate only.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { mode?: string; limit?: number; ids?: unknown; confirm?: unknown };

  if (body.mode === "full") {
    const candidates = fullRunCandidates();
    const estimate = estimateCost(candidates.length, candidates);
    if (body.confirm !== true) {
      return NextResponse.json({
        confirmRequired: true,
        estimate,
        hint: 'Nothing was sent to Jev. POST { "mode": "full", "confirm": true } to start.',
      });
    }
    if (!jevStatus().active) return inactive();
    if (getFullRunJob()?.status === "running") {
      return NextResponse.json({ error: "A Jev feature run is already running", job: getFullRunJob() }, { status: 409 });
    }
    runFullJevAnalysis(candidates).catch((err) => console.error("Jev feature run failed:", err));
    return NextResponse.json({ status: "started", estimate }, { status: 202 });
  }

  if (body.mode === "shadow") {
    if (!jevStatus().active) return inactive();
    const ids = Array.isArray(body.ids) ? body.ids.filter((n): n is number => Number.isInteger(n)).slice(0, 50) : [];
    const limit = Math.min(50, Math.max(1, Number(body.limit) || 10));
    const list = ids.length ? tracksById(ids) : mostPlayedTracks(limit);
    const { features, failures } = await rateTracks(list, { concurrency: 3 });
    const current = storedFeatures(list.map((t) => t.id));
    const byId = new Map(features.map((f) => [f.trackId, f]));
    return NextResponse.json({
      mode: "shadow",
      written: 0,
      tracks: list.map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        genre: t.genre,
        current: current.get(t.id) ?? null,
        jev: byId.get(t.id) ?? null,
      })),
      failures,
    });
  }

  if (body.mode === "eval") {
    if (!jevStatus().active) return inactive();
    // Negative ids: these tracks are not in the library and nothing is stored.
    const list = EVAL_SAMPLE.map((item, i) => ({ id: -(i + 1), ...item.track }));
    const { features, failures } = await rateTracks(list, { concurrency: 3 });
    const byId = new Map(features.map((f) => [f.trackId, f]));
    const ordered = list.map((t) => byId.get(t.id)!);
    if (failures.length) {
      return NextResponse.json({ mode: "eval", error: "Some Jev requests failed; accuracy not computed", failures }, { status: 502 });
    }
    return NextResponse.json({ mode: "eval", thresholds: THRESHOLDS, ...scoreEval(EVAL_SAMPLE, ordered) });
  }

  return NextResponse.json({ error: 'mode must be "shadow", "eval" or "full"' }, { status: 400 });
}

// DELETE: cancel a running full run (rows already written stay)
export async function DELETE() {
  cancelFullRun();
  return NextResponse.json({ status: "cancelling", job: getFullRunJob() });
}
