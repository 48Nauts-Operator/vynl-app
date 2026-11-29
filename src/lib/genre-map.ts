import { choice, noul, type JevAnswer, type JevQuestion } from "./jev-core.ts";

export interface LibraryGenre {
  name: string;
  /** A few artists that carry this genre, as context for Jev. */
  artists: string[];
}

/** Catch-all tags that say nothing about the music; never offered to Jev as a match. */
const CATCH_ALL = new Set(["other", "others", "unknown", "misc", "miscellaneous", "various", "none", "n/a", "genre"]);

/**
 * Distinct genres from raw genre strings. "House, Dance &Trance" and
 * "R&B / Hip-Hop" are split on ", ", "; " and " / ", never on "&".
 */
export function splitGenres(rows: { genre: string | null; artist: string }[], maxArtists = 3): LibraryGenre[] {
  const byKey = new Map<string, LibraryGenre>();
  for (const row of rows) {
    if (!row.genre) continue;
    for (const part of row.genre.split(/\s*[,;]\s*|\s+\/\s+/)) {
      const name = part.trim();
      const key = name.toLowerCase();
      if (!name || CATCH_ALL.has(key)) continue;
      const g = byKey.get(key) ?? byKey.set(key, { name, artists: [] }).get(key)!;
      if (g.artists.length < maxArtists && !g.artists.includes(row.artist)) g.artists.push(row.artist);
    }
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const QUERY_KINDS = ["genre_or_mood", "artist", "title", "album", "other"] as const;
export type QueryKind = (typeof QUERY_KINDS)[number];

/** One request: what kind of query this is, and one yes/no per library genre. */
export function genreQuestions(query: string, genres: LibraryGenre[]) {
  const state = {
    query,
    genres: Object.fromEntries(genres.map((g, i) => [`g${i}`, { name: g.name, example_artists: g.artists }])),
  };
  const questions: Record<string, JevQuestion> = {
    kind: choice("What is the person searching their music library for with `query`?", {
      genre_or_mood: "A style, genre, mood, scene or use such as film music, house, chill or workout",
      artist: "A specific artist or band",
      title: "A specific song title",
      album: "A specific album",
      other: "None of these",
    }),
  };
  genres.forEach((_, i) => {
    questions[`g${i}`] = noul(
      `Would someone searching their music library for \`query\` want tracks from the genre \`genres.g${i}.name\`? Its example artists are \`genres.g${i}.example_artists\`.`
    );
  });
  return { state, questions };
}

/**
 * Genres Jev says fit, best first. Only used when the query is a genre or mood.
 * ponytail: fixed 0.5 cut-off and top 8; tune on real queries once Jev runs on the library
 */
export function pickGenres(
  answers: Record<string, JevAnswer>,
  genres: LibraryGenre[],
  threshold = 0.5,
  max = 8
): { kind: QueryKind | null; genres: string[] } {
  const k = answers.kind;
  const kind = k?.type === "choice" ? (k.choice as QueryKind) : null;
  if (kind !== "genre_or_mood") return { kind, genres: [] };
  const scored = genres
    .map((g, i) => ({ name: g.name, p: answers[`g${i}`]?.type === "noul" ? (answers[`g${i}`] as { noul: number }).noul : 0 }))
    .filter((g) => g.p >= threshold)
    .sort((a, b) => b.p - a.p)
    .slice(0, max);
  return { kind, genres: scored.map((g) => g.name) };
}
