import { NextRequest, NextResponse } from "next/server";
import { createHash } from "crypto";
import { askJev, jevStatus } from "@/lib/jev";
import { cleanAcquisitionText } from "@/lib/external-source";
import { cleanupQuestions, decideCleanup, titleCandidates } from "@/lib/title-cleanup";

export const dynamic = "force-dynamic";

/**
 * VYNL-15: suggest a clean artist/title for a YouTube/SoundCloud upload before
 * download. Only a suggestion: the download form shows it for the user to
 * confirm or edit. Without Jev, or when Jev fails, the upload's own title and
 * channel come back unchanged.
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const title = cleanAcquisitionText(body?.title);
  const artist = cleanAcquisitionText(body?.artist);
  const original = { title, artist, changed: false };
  if (!title) return NextResponse.json({ error: "Track title is required" }, { status: 400 });
  if (!jevStatus().active) return NextResponse.json({ ...original, jev: null });

  const candidates = titleCandidates(title, artist);
  const { state, questions } = cleanupQuestions(title, artist, candidates);
  const key = createHash("sha1").update(`${title}\n${artist}`).digest("hex").slice(0, 16);
  const res = await askJev(state, questions, { cacheKey: `title-clean:${key}`, timeoutMs: 3000 });
  if (!res.ok) return NextResponse.json({ ...original, jev: `Jev unavailable (${res.reason})` });
  return NextResponse.json({ ...decideCleanup(res.answers, candidates, { title, artist }), jev: "ok" });
}
