/**
 * Wishlist Reconciler
 *
 * Matches pending/downloading wishlist items against the local library
 * using ISRC exact match + fuzzy artist/title matching.
 * Marks matched items as "completed".
 */

import { createHash } from "crypto";
import { db } from "@/lib/db";
import { wishList, wishlistMatchReviews } from "@/lib/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { buildTrackIndex, matchTrack } from "@/lib/spotify-matcher";
import { askJev, jevStatus } from "@/lib/jev";
import { batches, classifySeed, decideItem, verifyQuestions, type Decision, type VerifyItem } from "@/lib/match-verify";

export interface ReconcileResult {
  totalItems: number;
  matched: number;
  itemsUpdated: Array<{
    id: number;
    title: string;
    artist: string;
    matchMethod: "isrc" | "fuzzy";
    confidence: number;
  }>;
  /** VYNL-14: items handed to Jev for verification in the background (Jev on only). */
  jevQueued?: number;
}

export function reconcileWishlist(): ReconcileResult {
  // VYNL-14: with Jev on, fuzzy matches are verified instead of completed silently.
  if (jevStatus().active) return reconcileWithJev();
  // Load pending/downloading wishlist items
  const sqlite = (db as any).session?.client || (db as any).$client;
  const pendingItems = sqlite
    .prepare(
      `SELECT id, seed_title, seed_artist, seed_album, isrc
       FROM wish_list
       WHERE status IN ('pending', 'downloading')`
    )
    .all() as Array<{
    id: number;
    seed_title: string | null;
    seed_artist: string | null;
    seed_album: string | null;
    isrc: string | null;
  }>;

  if (pendingItems.length === 0) {
    return { totalItems: 0, matched: 0, itemsUpdated: [] };
  }

  // Build track index once for all matching
  const index = buildTrackIndex();

  // A wish + track pairing Jev or the user already rejected stays rejected with Jev off.
  const rejectedPairs = new Set(
    (sqlite
      .prepare(`SELECT wishlist_id, local_track_id FROM wishlist_match_reviews WHERE status = 'rejected' AND local_track_id IS NOT NULL`)
      .all() as Array<{ wishlist_id: number; local_track_id: number }>)
      .map((r) => `${r.wishlist_id}:${r.local_track_id}`)
  );

  const itemsUpdated: ReconcileResult["itemsUpdated"] = [];
  const idsToComplete: number[] = [];

  for (const item of pendingItems) {
    if (!item.seed_title || !item.seed_artist) continue;

    const match = matchTrack(
      item.seed_artist,
      item.seed_title,
      item.isrc,
      index
    );

    if (match && match.matchMethod !== "isrc" && rejectedPairs.has(`${item.id}:${match.localTrackId}`)) continue;

    if (match) {
      idsToComplete.push(item.id);
      itemsUpdated.push({
        id: item.id,
        title: item.seed_title,
        artist: item.seed_artist,
        matchMethod: match.matchMethod,
        confidence: match.matchConfidence,
      });
    }
  }

  // Batch update matched items to completed
  if (idsToComplete.length > 0) {
    db.update(wishList)
      .set({ status: "completed" })
      .where(inArray(wishList.id, idsToComplete))
      .run();
  }

  return {
    totalItems: pendingItems.length,
    matched: itemsUpdated.length,
    itemsUpdated,
  };
}

// ── VYNL-14: Jev verification ──────────────────────────────────────────────

// ponytail: at most 200 items per run (25 requests); the rest wait for the next scan/reconcile
const MAX_VERIFY_PER_RUN = 200;

export interface WishVerifyStatus {
  running: boolean;
  queued: number;
  done: number;
  lastError: string | null;
}
const g = globalThis as unknown as { __vynlWishVerify?: WishVerifyStatus };
const verifyState = (g.__vynlWishVerify ??= { running: false, queued: 0, done: 0, lastError: null });

export function wishlistVerifyStatus(): WishVerifyStatus {
  return { ...verifyState };
}

/**
 * ISRC and strict exact matches complete as before. Items the substring
 * fallback would have completed go to Jev in the background; nothing below
 * the accept threshold is completed. Items with an open review, or whose
 * candidates were all rejected before, are not asked again.
 */
function reconcileWithJev(): ReconcileResult {
  const sqlite = (db as any).session?.client || (db as any).$client;
  const pendingItems = sqlite
    .prepare(
      `SELECT w.id, w.seed_title, w.seed_artist, w.seed_album, w.isrc, st.duration_ms
       FROM wish_list w
       LEFT JOIN spotify_tracks st ON st.id = w.spotify_track_id
       WHERE w.status IN ('pending', 'downloading')`
    )
    .all() as Array<{
    id: number;
    seed_title: string | null;
    seed_artist: string | null;
    seed_album: string | null;
    isrc: string | null;
    duration_ms: number | null;
  }>;

  if (pendingItems.length === 0) {
    return { totalItems: 0, matched: 0, itemsUpdated: [], jevQueued: 0 };
  }

  const reviews = db
    .select({ wishlistId: wishlistMatchReviews.wishlistId, localTrackId: wishlistMatchReviews.localTrackId, status: wishlistMatchReviews.status })
    .from(wishlistMatchReviews)
    .where(inArray(wishlistMatchReviews.status, ["open", "rejected"]))
    .all();
  const openWish = new Set(reviews.filter((r) => r.status === "open").map((r) => r.wishlistId));
  const rejected = new Set(reviews.filter((r) => r.status === "rejected").map((r) => `${r.wishlistId}:${r.localTrackId}`));

  const index = buildTrackIndex();
  const itemsUpdated: ReconcileResult["itemsUpdated"] = [];
  const idsToComplete: number[] = [];
  const queue: VerifyItem[] = [];

  for (const item of pendingItems) {
    if (!item.seed_title || !item.seed_artist) continue;
    const seed = {
      title: item.seed_title,
      artist: item.seed_artist,
      album: item.seed_album,
      isrc: item.isrc,
      duration: item.duration_ms ? item.duration_ms / 1000 : null,
    };
    const c = classifySeed(seed, index);
    if (c.kind === "isrc" || c.kind === "exact") {
      idsToComplete.push(item.id);
      itemsUpdated.push({
        id: item.id,
        title: item.seed_title,
        artist: item.seed_artist,
        matchMethod: c.kind === "isrc" ? "isrc" : "fuzzy",
        confidence: c.kind === "isrc" ? 1.0 : 0.95,
      });
    } else if (c.kind === "candidates" && !openWish.has(item.id)) {
      const candidates = c.candidates.filter((x) => !rejected.has(`${item.id}:${x.track.id}`));
      if (candidates.length > 0) queue.push({ id: item.id, seed, candidates });
    }
  }

  if (idsToComplete.length > 0) {
    db.update(wishList).set({ status: "completed" }).where(inArray(wishList.id, idsToComplete)).run();
  }

  // Background: scan and reconcile requests return now; the review list fills as Jev answers.
  if (queue.length > 0 && !verifyState.running) {
    void verifyWithJev(queue.slice(0, MAX_VERIFY_PER_RUN));
  }

  return { totalItems: pendingItems.length, matched: itemsUpdated.length, itemsUpdated, jevQueued: queue.length };
}

async function verifyWithJev(queue: VerifyItem[]): Promise<void> {
  Object.assign(verifyState, { running: true, queued: queue.length, done: 0, lastError: null });
  try {
    for (const batch of batches(queue)) {
      const { state, questions } = verifyQuestions(batch);
      const cacheKey = `wish-verify:${createHash("sha1").update(JSON.stringify(state)).digest("hex")}`;
      const res = await askJev(state, questions, { timeoutMs: 30000, cacheKey });
      if (!res.ok) {
        // Jev failed: the items stay pending (no silent completion) and are retried on the next reconcile.
        verifyState.lastError = res.reason;
        console.warn(`[wishlist] Jev verification stopped: ${res.reason}`);
        break;
      }
      batch.forEach((item, i) => recordDecision(item, decideItem(res.answers, i, item), res.model));
      verifyState.done += batch.length;
    }
  } catch (err) {
    verifyState.lastError = String(err);
    console.error("[wishlist] Jev verification error:", err);
  } finally {
    verifyState.running = false;
  }
}

function recordDecision(item: VerifyItem, d: Decision, model: string) {
  const trackId = d.candidate === null ? null : item.candidates[d.candidate].track.id;
  const now = new Date().toISOString();
  db.transaction((tx) => {
    if (d.outcome === "accept" && trackId !== null) {
      const updated = tx
        .update(wishList)
        .set({ status: "completed" })
        .where(and(eq(wishList.id, item.id), inArray(wishList.status, ["pending", "downloading"])))
        .run();
      if (updated.changes === 0) return; // the user changed it meanwhile
      tx.insert(wishlistMatchReviews)
        .values({ wishlistId: item.id, localTrackId: trackId, score: d.score, reason: d.reason, status: "accepted", decidedBy: "jev", model, decidedAt: now })
        .run();
    } else if (d.outcome === "review" && trackId !== null) {
      tx.insert(wishlistMatchReviews)
        .values({ wishlistId: item.id, localTrackId: trackId, score: d.score, reason: d.reason, status: "open", decidedBy: "jev", model })
        .run();
    } else {
      // Remember each candidate Jev saw and turned down, so it is not asked again.
      for (const c of item.candidates) {
        tx.insert(wishlistMatchReviews)
          .values({ wishlistId: item.id, localTrackId: c.track.id, score: d.score, reason: d.reason, status: "rejected", decidedBy: "jev", model, decidedAt: now })
          .run();
      }
    }
  });
}
