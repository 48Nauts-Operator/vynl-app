// VYNL-23: GET api/stats/taste. Genre families and "your sound" for the VynlSpot
// Analytics page. Read-only apart from storing Jev feature rows (VYNL-13) for
// most-played tracks that had none, so the next call is fast.
import { NextResponse } from "next/server";
import { createHash } from "crypto";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { askJev, jevStatus } from "@/lib/jev";
import { createCache } from "@/lib/jev-core";
import { splitGenres } from "@/lib/genre-map";
import { mostPlayedTracks, rateTracks, storeFeatures, storedFeatures } from "@/lib/jev-features";
import {
  NOTES,
  OTHER,
  SOUND_TRACKS,
  familyQuestions,
  readFamilies,
  soundSummary,
  topEntries,
  trackFamily,
  trackRawGenre,
} from "@/lib/taste";

export const dynamic = "force-dynamic";

type Taste = Record<string, unknown>;
// Keyed by play count and newest play id, so a new play shows on the next call.
const g = globalThis as unknown as {
  __vynlTasteCache?: ReturnType<typeof createCache<Taste>>;
  __vynlTasteShortCache?: ReturnType<typeof createCache<Taste>>;
};
const cache = (g.__vynlTasteCache ??= createCache<Taste>(4, 24 * 60 * 60 * 1000));
// A response built while Jev failed is kept only briefly, so it retries soon.
const shortCache = (g.__vynlTasteShortCache ??= createCache<Taste>(4, 5 * 60 * 1000));

// ponytail: one Choice per genre part in one request; past ~400 parts the request nears Jev's 64k context
const MAX_FAMILY_GENRES = 400;
/** Per Jev request; families and sound run in parallel, so the first call waits about this long at worst. */
const JEV_TIMEOUT_MS = 15_000;

export async function GET() {
  try {
    const head = db.get<{ plays: number; lastId: number | null }>(
      sql`SELECT COUNT(*) AS plays, MAX(id) AS lastId FROM listening_history`
    )!;
    const status = jevStatus();
    const key = `${head.plays}:${head.lastId ?? 0}:${status.active ? 1 : 0}`;
    const hit = cache.get(key) ?? shortCache.get(key);
    if (hit) return NextResponse.json(hit);

    const played = db.all<{ id: number; genre: string | null; artist: string; plays: number }>(sql`
      SELECT t.id, t.genre, t.artist, COUNT(h.id) AS plays
      FROM listening_history h JOIN tracks t ON t.id = h.track_id
      GROUP BY t.id`);

    let jevFailed = false;

    // Sound: rate the most-played tracks that have no Jev row yet, in parallel with the families request.
    const top = status.active ? mostPlayedTracks(SOUND_TRACKS) : [];
    const before = storedFeatures(top.map((t) => t.id));
    const missing = top.filter((t) => {
      const m = before.get(t.id)?.analysisMethod;
      return m === undefined || m === "llm";
    });
    // One round of requests (6 x 10 tracks), so the first call stays near one Jev latency.
    const rating = missing.length ? rateTracks(missing, { concurrency: 6, timeoutMs: JEV_TIMEOUT_MS }) : null;

    // Families: Jev maps each distinct genre part; without Jev the raw parts are the entries.
    let familySource: "jev" | "genre" = "genre";
    let familyOf: (raw: string | null) => string | null = trackRawGenre;
    if (status.active) {
      const genres = splitGenres(played);
      if (genres.length > 0 && genres.length <= MAX_FAMILY_GENRES) {
        const hash = createHash("sha1").update(genres.map((x) => x.name).join("\n")).digest("hex").slice(0, 12);
        const { state, questions } = familyQuestions(genres);
        const res = await askJev(state, questions, { cacheKey: `taste-families:${hash}`, timeoutMs: JEV_TIMEOUT_MS });
        if (res.ok) {
          const map = readFamilies(res.answers, genres);
          familySource = "jev";
          familyOf = (raw) => trackFamily(raw, map);
        } else {
          jevFailed = true;
        }
      }
    }
    const familyPlays = new Map<string, number>();
    for (const row of played) {
      const f = familyOf(row.genre);
      if (f) familyPlays.set(f, (familyPlays.get(f) ?? 0) + row.plays);
    }
    const families = topEntries(familyPlays);
    const favourite = families.find((f) => f.name !== OTHER)?.name ?? null;

    let sound: ReturnType<typeof soundSummary> = null;
    let note: string | null = null;
    if (!status.enabled) note = NOTES.disabled;
    else if (!status.hasKey) note = NOTES.no_key;
    else {
      let stored = before;
      let failures = 0;
      if (rating) {
        const rated = await rating;
        failures = rated.failures.length;
        if (rated.features.length) {
          storeFeatures(rated.features);
          stored = storedFeatures(top.map((t) => t.id));
        }
      }
      sound = soundSummary(
        top.map((t) => {
          const f = stored.get(t.id);
          return { plays: t.plays, energy: f?.energy ?? null, mood: f?.mood ?? null, beat: f?.beat ?? null };
        }),
        favourite
      );
      if (failures) jevFailed = true;
      if (!sound) note = failures ? NOTES.failed : NOTES.none;
    }

    const body: Taste = {
      generatedAt: new Date().toISOString(),
      plays: head.plays,
      familySource,
      families,
      favourite: head.plays > 0 ? favourite : null,
      sound,
      jev: { active: status.active, note },
    };
    (jevFailed ? shortCache : cache).set(key, body);
    return NextResponse.json(body);
  } catch (err) {
    console.error("api/stats/taste failed:", err);
    return NextResponse.json({ error: (err as Error).message || "taste failed" }, { status: 500 });
  }
}
