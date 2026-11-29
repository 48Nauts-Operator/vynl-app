import { db } from "@/lib/db";
import { tracks } from "@/lib/db/schema";
import { sql } from "drizzle-orm";
import { askJev, jevStatus } from "@/lib/jev";
import { splitGenres, genreQuestions, pickGenres } from "@/lib/genre-map";
import { genreMatchSql } from "@/lib/mood-pool";
import { createHash } from "crypto";

/**
 * Ask Jev which library genres a genre/mood query means. One request per
 * query, cached. Returns no genres (plain text matching only) when Jev is off,
 * has no key, fails, or reads the query as an artist, title or album.
 *
 * `anyKind` (mood playlists, VYNL-16) keeps the genres even when Jev reads the
 * query as something other than a genre or mood; `timeoutMs` is passed to Jev.
 * Search uses neither, so its behaviour is unchanged.
 */
export async function mapQueryToGenres(
  query: string,
  opts: { anyKind?: boolean; timeoutMs?: number } = {}
): Promise<{ genres: string[]; note: string | null }> {
  if (!jevStatus().active) return { genres: [], note: null };
  const rows = db
    .selectDistinct({ genre: tracks.genre, artist: tracks.artist })
    .from(tracks)
    .where(sql`${tracks.genre} IS NOT NULL AND ${tracks.genre} != ''`)
    .all();
  const genres = splitGenres(rows);
  // ponytail: one question per genre; a library past ~300 genres needs a pre-filter (e.g. by play count)
  if (genres.length === 0 || genres.length > 300) return { genres: [], note: null };

  const norm = query.trim().toLowerCase();
  const genreKey = createHash("sha1").update(genres.map((g) => g.name).join("\n")).digest("hex").slice(0, 12);
  const { state, questions } = genreQuestions(query.trim(), genres);
  const res = await askJev(state, questions, { cacheKey: `genre-map:${genreKey}:${norm}`, timeoutMs: opts.timeoutMs });
  if (!res.ok) return { genres: [], note: `Jev unavailable (${res.reason}); plain text matching only` };
  // pickGenres only keeps genres for a genre/mood query; anyKind treats every query as one
  const answers = opts.anyKind
    ? { ...res.answers, kind: { type: "choice" as const, choice: "genre_or_mood", confidence: 1, probabilities: {} } }
    : res.answers;
  const picked = pickGenres(answers, genres);
  return { genres: picked.genres, note: picked.kind ? `Jev read the query as: ${picked.kind.replace(/_/g, " ")}` : null };
}

/** Ids of tracks whose raw genre contains one of `genres` (same LIKE rule as search). */
export function trackIdsForGenres(genres: string[]): Set<number> {
  if (genres.length === 0) return new Set();
  const m = genreMatchSql(genres, "genre");
  const rows = db.$client.prepare(`SELECT id FROM tracks WHERE ${m.text}`).all(...m.params) as { id: number }[];
  return new Set(rows.map((r) => r.id));
}
