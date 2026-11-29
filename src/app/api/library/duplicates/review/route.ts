/**
 * VYNL-18: near-duplicate review queue.
 * GET                                   → { jevActive, pending }
 * POST { action: "scan" }               → ask Jev about new candidate pairs (no-op when Jev is off)
 * POST { action: "decide", id, decision: "keep" | "remove", removeTrackId? }
 *                                       → keep both, or move one track to FireStorage
 */
import { NextRequest, NextResponse } from "next/server";
import { jevStatus } from "@/lib/jev";
import { scanNearDuplicates, listPendingPairs, decidePair } from "@/lib/duplicate-review";

export async function GET() {
  try {
    return NextResponse.json({ jevActive: jevStatus().active, pending: listPendingPairs() });
  } catch (err) {
    return NextResponse.json({ error: "Failed to load review queue", details: String(err) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  try {
    if (body.action === "scan") {
      return NextResponse.json(await scanNearDuplicates());
    }
    if (body.action === "decide") {
      const id = Number(body.id);
      const decision = body.decision;
      if (!Number.isInteger(id) || (decision !== "keep" && decision !== "remove")) {
        return NextResponse.json({ error: "Provide id and decision (keep | remove)" }, { status: 400 });
      }
      const removeTrackId = body.removeTrackId == null ? undefined : Number(body.removeTrackId);
      return NextResponse.json(decidePair({ id, decision, removeTrackId }));
    }
    return NextResponse.json({ error: "Unknown action. Use: scan, decide" }, { status: 400 });
  } catch (err) {
    // decidePair's own checks (pair not pending, wrong track, track gone) are the caller's error
    const msg = err instanceof Error ? err.message : String(err);
    const status = /not pending|must be one of the pair|no longer exists/.test(msg) ? 400 : 500;
    return NextResponse.json({ error: "Review action failed", details: msg }, { status });
  }
}
