import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { tracks, wishList, wishlistMatchReviews } from "@/lib/db/schema";
import { and, desc, eq, inArray } from "drizzle-orm";
import { wishlistVerifyStatus } from "@/lib/wishlist-reconciler";

/** VYNL-14: GET — open Jev match reviews (wish + proposed local track) and verification progress. */
export async function GET() {
  const rows = db
    .select({
      id: wishlistMatchReviews.id,
      wishlistId: wishlistMatchReviews.wishlistId,
      score: wishlistMatchReviews.score,
      reason: wishlistMatchReviews.reason,
      createdAt: wishlistMatchReviews.createdAt,
      wishTitle: wishList.seedTitle,
      wishArtist: wishList.seedArtist,
      wishAlbum: wishList.seedAlbum,
      coverUrl: wishList.coverUrl,
      trackId: tracks.id,
      trackTitle: tracks.title,
      trackArtist: tracks.artist,
      trackAlbum: tracks.album,
    })
    .from(wishlistMatchReviews)
    // Inner joins skip reviews whose wish item or local track no longer exists.
    .innerJoin(wishList, eq(wishList.id, wishlistMatchReviews.wishlistId))
    .innerJoin(tracks, eq(tracks.id, wishlistMatchReviews.localTrackId))
    .where(and(eq(wishlistMatchReviews.status, "open"), inArray(wishList.status, ["pending", "downloading"])))
    .orderBy(desc(wishlistMatchReviews.score))
    .all();
  return NextResponse.json({ items: rows, verify: wishlistVerifyStatus() });
}

/** POST { id, action: "accept" | "reject" } — the user's decision on one review. */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const id = Number(body.id);
  const action = body.action;
  if (!id || (action !== "accept" && action !== "reject")) {
    return NextResponse.json({ error: "id and action (accept|reject) required" }, { status: 400 });
  }
  const review = db.select().from(wishlistMatchReviews).where(eq(wishlistMatchReviews.id, id)).get();
  if (!review || review.status !== "open") {
    return NextResponse.json({ error: "review not found or already decided" }, { status: 404 });
  }
  const now = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(wishlistMatchReviews)
      .set({ status: action === "accept" ? "accepted" : "rejected", decidedBy: "user", decidedAt: now })
      .where(eq(wishlistMatchReviews.id, id))
      .run();
    if (action === "accept") {
      tx.update(wishList)
        .set({ status: "completed" })
        .where(and(eq(wishList.id, review.wishlistId), inArray(wishList.status, ["pending", "downloading"])))
        .run();
    }
  });
  return NextResponse.json({ ok: true, wishlistId: review.wishlistId, status: action === "accept" ? "accepted" : "rejected" });
}
