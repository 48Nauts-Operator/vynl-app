/**
 * VYNL-18: near-duplicate review queue. Jev proposes, the user decides in
 * Library → Duplicates; removal goes through FireStorage only. Nothing here
 * runs on its own or removes anything without a per-pair user decision.
 */
import { createHash } from "crypto";
import { db } from "@/lib/db";
import { tracks, duplicateReviewQueue } from "@/lib/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { askJev, jevStatus } from "@/lib/jev";
import { moveTrackToFireStorage } from "@/lib/track-firestorage";
import {
  findCandidatePairs,
  nearDuplicateQuestions,
  interpretAnswers,
  sameIsrc,
  pairKey,
  chunk,
  PAIRS_PER_REQUEST,
  type CandidatePair,
} from "@/lib/near-duplicates";

/** ponytail: pairs asked per scan click; the user scans again for the rest */
export const MAX_PAIRS_PER_SCAN = 48;

export interface ScanResult {
  skipped?: "jev_off";
  candidates: number;
  asked: number;
  queued: number;
  rejected: number;
  remaining: number;
  failures: string[];
}

function insertVerdict(pair: CandidatePair, row: { pSame: number; version: string; source: string; status: string; model?: string }) {
  db.insert(duplicateReviewQueue)
    .values({
      trackAId: pair.a.id,
      trackBId: pair.b.id,
      pSame: row.pSame,
      versionVerdict: row.version,
      source: row.source,
      status: row.status,
      model: row.model ?? null,
    })
    .onConflictDoNothing()
    .run();
}

/** Ask Jev about candidate pairs not yet in the queue. A no-op while Jev is off. */
export async function scanNearDuplicates(opts: { ask?: typeof askJev; active?: boolean; maxPairs?: number } = {}): Promise<ScanResult> {
  const result: ScanResult = { candidates: 0, asked: 0, queued: 0, rejected: 0, remaining: 0, failures: [] };
  if (!(opts.active ?? jevStatus().active)) return { ...result, skipped: "jev_off" };
  const ask = opts.ask ?? askJev;

  const library = db
    .select({
      id: tracks.id,
      title: tracks.title,
      artist: tracks.artist,
      album: tracks.album,
      duration: tracks.duration,
      year: tracks.year,
      format: tracks.format,
      isrc: tracks.isrc,
    })
    .from(tracks)
    .all();
  const known = new Set(
    db
      .select({ a: duplicateReviewQueue.trackAId, b: duplicateReviewQueue.trackBId })
      .from(duplicateReviewQueue)
      .all()
      .map((r) => pairKey(r.a, r.b))
  );
  const fresh = findCandidatePairs(library).filter((p) => !known.has(pairKey(p.a.id, p.b.id)));
  result.candidates = fresh.length;

  // Same ISRC is the same recording: queued without asking Jev.
  const toAsk: CandidatePair[] = [];
  for (const p of fresh) {
    if (sameIsrc(p)) {
      insertVerdict(p, { pSame: 1, version: "isrc", source: "isrc", status: "pending" });
      result.queued++;
    } else {
      toAsk.push(p);
    }
  }

  const batch = toAsk.slice(0, opts.maxPairs ?? MAX_PAIRS_PER_SCAN);
  result.remaining = toAsk.length - batch.length;
  const chunks = chunk(batch, PAIRS_PER_REQUEST);
  for (let ci = 0; ci < chunks.length; ci++) {
    const pairs = chunks[ci];
    const { state, questions } = nearDuplicateQuestions(pairs);
    const cacheKey = "near-dup:" + createHash("sha1").update(JSON.stringify(state)).digest("hex");
    const res = await ask(state, questions, { cacheKey, timeoutMs: 20000 });
    if (!res.ok) {
      // Unasked pairs stay out of the queue and are asked on the next scan. Stop at the
      // first failure so a down or slow Jev can't hold the scan for every chunk.
      result.failures.push(res.reason);
      result.remaining += chunks.slice(ci).reduce((n, c) => n + c.length, 0);
      break;
    }
    result.asked += pairs.length;
    for (const v of interpretAnswers(res.answers, pairs)) {
      insertVerdict(v.pair, {
        pSame: v.pSame,
        version: v.version,
        source: "jev",
        status: v.enqueue ? "pending" : "rejected",
        model: res.model,
      });
      if (v.enqueue) result.queued++;
      else result.rejected++;
    }
  }
  return result;
}

const trackFields = {
  id: tracks.id,
  title: tracks.title,
  artist: tracks.artist,
  album: tracks.album,
  duration: tracks.duration,
  year: tracks.year,
  format: tracks.format,
  bitrate: tracks.bitrate,
  fileSize: tracks.fileSize,
  filePath: tracks.filePath,
};
type QueueTrack = { [K in keyof typeof trackFields]: (typeof tracks.$inferSelect)[K] };

export interface PendingPair {
  id: number;
  pSame: number;
  versionVerdict: string | null;
  source: string;
  a: QueueTrack;
  b: QueueTrack;
}

/** Pending pairs whose two tracks still exist, most likely first. */
export function listPendingPairs(): PendingPair[] {
  const rows = db.select().from(duplicateReviewQueue).where(eq(duplicateReviewQueue.status, "pending")).all();
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.flatMap((r) => [r.trackAId, r.trackBId]))];
  const byId = new Map(db.select(trackFields).from(tracks).where(inArray(tracks.id, ids)).all().map((t) => [t.id, t]));
  return rows
    .filter((r) => byId.has(r.trackAId) && byId.has(r.trackBId))
    .map((r) => ({ id: r.id, pSame: r.pSame, versionVerdict: r.versionVerdict, source: r.source, a: byId.get(r.trackAId)!, b: byId.get(r.trackBId)! }))
    .sort((x, y) => y.pSame - x.pSame || x.id - y.id);
}

/** The user's decision for one pair: keep both, or move one track to FireStorage. */
export function decidePair(input: { id: number; decision: "keep" | "remove"; removeTrackId?: number }) {
  const row = db
    .select()
    .from(duplicateReviewQueue)
    .where(and(eq(duplicateReviewQueue.id, input.id), eq(duplicateReviewQueue.status, "pending")))
    .get();
  if (!row) throw new Error(`review pair ${input.id} is not pending`);
  const decidedAt = new Date().toISOString();

  if (input.decision === "keep") {
    db.update(duplicateReviewQueue).set({ status: "kept", decidedAt }).where(eq(duplicateReviewQueue.id, row.id)).run();
    return { status: "kept" as const };
  }

  const removeId = input.removeTrackId;
  if (removeId !== row.trackAId && removeId !== row.trackBId) throw new Error("removeTrackId must be one of the pair");
  const keptId = removeId === row.trackAId ? row.trackBId : row.trackAId;
  const [track, kept] = [removeId, keptId].map((id) => db.select().from(tracks).where(eq(tracks.id, id)).get());
  if (!track || !kept) throw new Error("a track of this pair no longer exists");

  const entry = moveTrackToFireStorage({
    trackId: track.id,
    filePath: track.filePath,
    action: "duplicate_clean",
    description: `Near-duplicate removed after review: ${track.artist} — ${track.title} (${track.album}), kept track ${kept.id}`,
    metadata: { source: "near_duplicate_review", reviewId: row.id, keptTrackId: kept.id },
  });
  db.update(duplicateReviewQueue)
    .set({ status: "removed", decidedAt, removedTrackId: track.id, firestorageEntryId: entry.entryId })
    .where(eq(duplicateReviewQueue.id, row.id))
    .run();
  return { status: "removed" as const, firestorageEntryId: entry.entryId };
}
