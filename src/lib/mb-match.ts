/**
 * VYNL-17: pick the right MusicBrainz recording for a library track and turn
 * its tags into a genre. Pure (no db, no fetch) so node tests can load it;
 * src/lib/metadata-enrichment.ts does the HTTP, the Jev call and the writes.
 */
import { choice, noul, type JevAnswer, type JevQuestion } from "./jev-core.ts";
import { REFINED_GENRES } from "./jev-vocab.ts";

// ── MusicBrainz search response shapes (only the fields we read) ──

export interface MbTag {
  name: string;
  count?: number;
}

export interface MbRelease {
  id?: string;
  title?: string;
  date?: string;
}

export interface MbRecording {
  id: string;
  title: string;
  score?: number;
  length?: number | null;
  disambiguation?: string;
  "first-release-date"?: string;
  "artist-credit"?: { name: string; joinphrase?: string }[];
  releases?: MbRelease[];
  tags?: MbTag[];
}

export interface MbCandidate {
  id: string;
  title: string;
  artistCredit: string;
  /** MusicBrainz search score, 0..100. */
  mbScore: number;
  lengthSeconds: number | null;
  disambiguation: string | null;
  /** Release with the earliest date (title + full date string). */
  firstRelease: { title: string | null; date: string } | null;
  /** Original year: the earliest of first-release-date and every release date. */
  earliestYear: number | null;
  /** Year of releases[0], what the enrichment job used before VYNL-17. */
  firstListedYear: number | null;
  releaseTitles: string[];
  /** Tags in MusicBrainz order, unfiltered. */
  tags: string[];
}

/** Year from a MusicBrainz date ("1985", "1985-03", "1985-03-01"), same 1900..2100 bounds as before. */
export function yearOf(date: string | null | undefined): number | null {
  if (!date) return null;
  const y = parseInt(date.substring(0, 4), 10);
  return !isNaN(y) && y > 1900 && y < 2100 ? y : null;
}

function earliest(rec: MbRecording): { title: string | null; date: string } | null {
  const dates = [
    ...(rec.releases ?? []).map((r) => ({ title: r.title ?? null, date: r.date })),
    { title: null, date: rec["first-release-date"] },
  ];
  let best: { title: string | null; date: string } | null = null;
  for (const d of dates) {
    if (!d.date || !yearOf(d.date)) continue;
    // ISO prefixes compare lexically; a bare "1985" sorts before "1985-03-01", which is fine.
    // Strict < keeps a titled release over first-release-date on the same date.
    if (!best || d.date < best.date) best = { title: d.title, date: d.date };
  }
  return best;
}

/** Normalise a MusicBrainz recording search response into at most `max` candidates, best MB score first. */
export function parseCandidates(data: unknown, max = 5): MbCandidate[] {
  const recs = ((data as { recordings?: MbRecording[] } | null)?.recordings ?? []).filter(
    (r): r is MbRecording => !!r && typeof r.id === "string" && typeof r.title === "string"
  );
  return recs
    .map((r, i) => ({ r, i }))
    // MusicBrainz already sorts by score; the index keeps that order stable on ties.
    .sort((a, b) => (b.r.score ?? 0) - (a.r.score ?? 0) || a.i - b.i)
    .slice(0, max)
    .map(({ r }) => {
      const first = earliest(r);
      return {
        id: r.id,
        title: r.title,
        artistCredit: (r["artist-credit"] ?? []).map((a) => `${a.name}${a.joinphrase ?? ""}`).join("").trim(),
        mbScore: r.score ?? 0,
        lengthSeconds: typeof r.length === "number" && r.length > 0 ? Math.round(r.length / 1000) : null,
        disambiguation: r.disambiguation || null,
        firstRelease: first,
        earliestYear: yearOf(first?.date),
        firstListedYear: yearOf(r.releases?.[0]?.date),
        releaseTitles: [...new Set((r.releases ?? []).map((x) => x.title).filter((t): t is string => !!t))].slice(0, 5),
        tags: (r.tags ?? []).filter((t) => t && typeof t.name === "string" && (t.count ?? 0) >= 0).map((t) => t.name),
      };
    });
}

// ── Non-genre tag filter (applies with and without Jev) ──

/**
 * Tags MusicBrainz users attach that describe the listener, the release or the
 * origin rather than the music. Each group is a single-word or fixed phrase so
 * real genres ("french house", "uk garage", "k-pop", "latin") stay untouched.
 */
const NON_GENRE_TAGS = new Set([
  // listening history and opinion
  "seen live", "live", "favorites", "favourites", "favorite", "favourite", "fav", "favs", "faves",
  "my favorites", "my favourites", "love", "loved", "beautiful", "awesome", "amazing", "best", "cool",
  "good", "great", "epic", "albums i own", "owned", "check out", "to listen", "wishlist", "spotify",
  // performer descriptors, not styles
  "male vocalists", "female vocalists", "male vocalist", "female vocalist", "male vocals", "female vocals",
  // release and format, not style
  "single", "album", "compilation", "ep", "cover", "covers", "remix", "remaster", "remastered", "bonus track", "demo",
  // catch-alls (same idea as genre-map.ts CATCH_ALL)
  "other", "others", "unknown", "misc", "miscellaneous", "various", "none", "n/a", "genre", "music",
  // countries and nationalities: origin, not genre
  "american", "british", "english", "uk", "usa", "us", "german", "deutsch", "french", "italian", "spanish",
  "swedish", "norwegian", "danish", "finnish", "dutch", "belgian", "swiss", "austrian", "irish", "scottish",
  "welsh", "canadian", "australian", "japanese", "korean", "chinese", "russian", "polish", "brazilian",
  "mexican", "jamaican", "icelandic", "united states", "united kingdom", "england", "germany", "france",
  "italy", "spain", "sweden", "norway", "japan", "canada", "australia", "ireland", "scotland", "switzerland",
  "austria", "netherlands", "brazil",
]);

const NON_GENRE_PATTERNS = [
  /^\d+$/, // bare numbers
  /^\d{4}s?$/, // years and decades: 1985, 1980s
  /^'?\d{2}s$/, // short decades: 80s, '90s
  /\bstars?\b/, // ratings: "5 stars"
  /^\d+(\.\d+)?\s*(\/|of)\s*\d+/, // ratings: "8/10", "4 of 5"
];

/** False for tags that are not a genre or style (see NON_GENRE_TAGS), or that just repeat the artist name. */
export function isGenreTag(tag: string, artist?: string): boolean {
  const t = tag.trim().toLowerCase().replace(/\s+/g, " ");
  if (!t) return false;
  if (NON_GENRE_TAGS.has(t)) return false;
  if (NON_GENRE_PATTERNS.some((re) => re.test(t))) return false;
  if (artist && t === artist.trim().toLowerCase()) return false;
  return true;
}

export function genreTags(tags: string[], artist?: string): string[] {
  return tags.filter((t) => isGenreTag(t, artist));
}

/** Pre-VYNL-17 genre: first tag with each word capitalised, now skipping non-genre tags. */
export function fallbackGenre(tags: string[], artist?: string): string | null {
  const tag = genreTags(tags, artist)[0];
  return tag ? tag.replace(/\b\w/g, (c) => c.toUpperCase()) : null;
}

// ── Jev request and decision ──

export interface TrackForMatch {
  title: string;
  artist: string;
  album: string | null;
  /** Seconds; 0 or null when unknown. */
  duration: number | null;
  year: number | null;
}

export interface MatchProposal {
  /** Index into the candidates list, or null when nothing should be written. */
  index: number | null;
  year: number | null;
  genre: string | null;
  reason: "jev" | "jev_none" | "jev_no_match" | "jev_unsure" | "fallback" | "no_candidates";
}

const GENRE_CRITERIA: Record<string, string | null> = {
  ...Object.fromEntries(REFINED_GENRES.map((g) => [g, null])),
  none: "The tags name no genre, or none of these genres fits them",
};

/**
 * One request: which candidate is the track (or none), a companion yes/no on
 * whether any candidate fits, and, when the track needs a genre, one genre
 * choice per candidate that has genre tags. The genre questions are asked
 * speculatively for every candidate because the pick is not known yet.
 */
export function buildMatchRequest(track: TrackForMatch, candidates: MbCandidate[], needsGenre: boolean) {
  const duration = track.duration && track.duration > 0 ? Math.round(track.duration) : null;
  const state = {
    track: {
      title: track.title,
      artist: track.artist,
      album: track.album,
      duration_seconds: duration,
      year: track.year || null,
    },
    candidates: Object.fromEntries(
      candidates.map((c, i) => [
        `c${i}`,
        {
          title: c.title,
          artist_credit: c.artistCredit,
          first_release: c.firstRelease,
          release_titles: c.releaseTitles,
          length_seconds: c.lengthSeconds,
          length_difference_seconds: duration != null && c.lengthSeconds != null ? Math.abs(c.lengthSeconds - duration) : null,
          disambiguation: c.disambiguation,
          tags: genreTags(c.tags, track.artist),
        },
      ])
    ),
  };

  const pickCriteria: Record<string, string | null> = Object.fromEntries(
    candidates.map((_, i) => [`c${i}`, `The MusicBrainz recording \`candidates.c${i}\``])
  );
  pickCriteria.none = "None of the candidates is this song by this artist";

  const questions: Record<string, JevQuestion> = {
    pick: choice(
      "Which MusicBrainz recording in `candidates` is the original studio recording of the song in `track` by the same artist, judged by title, artist credit, the album among the release titles, length and disambiguation? A later re-recording, live, remix, demo or edit is not the original. Choose none if no candidate is the original recording.",
      pickCriteria
    ),
    any_match: noul(
      "Is at least one recording in `candidates` the same song by the same artist as `track` (compare title, artist credit, release titles and length)?"
    ),
  };
  if (needsGenre) {
    candidates.forEach((c, i) => {
      if (state.candidates[`c${i}`].tags.length === 0) return;
      questions[`genre_c${i}`] = choice(
        `Which genre best describes the recording \`candidates.c${i}\` (artist \`candidates.c${i}.artist_credit\`) given its MusicBrainz tags \`candidates.c${i}.tags\`? Choose none if the tags name no genre.`,
        GENRE_CRITERIA
      );
    });
  }
  return { state, questions };
}

const prob = (a: JevAnswer | undefined, key: string): number =>
  a?.type === "choice" ? (a.probabilities[key] ?? 0) : 0;

/**
 * Turn Jev's answers into what to write. A pick needs the choice at or above
 * `pickThreshold` AND the companion noul at or above `anyThreshold`; anything
 * less writes nothing (a missing year beats a wrong one). The year is always
 * the candidate's earliest release, computed in code.
 * ponytail: thresholds 0.6 / 0.5 / 0.5 are first guesses; tune on real enrichment runs
 */
export function decideMatch(
  answers: Record<string, JevAnswer>,
  candidates: MbCandidate[],
  opts: { pickThreshold?: number; anyThreshold?: number; genreThreshold?: number } = {}
): MatchProposal {
  const { pickThreshold = 0.6, anyThreshold = 0.5, genreThreshold = 0.5 } = opts;
  const none = (reason: MatchProposal["reason"]): MatchProposal => ({ index: null, year: null, genre: null, reason });
  if (candidates.length === 0) return none("no_candidates");

  const pick = answers.pick;
  if (pick?.type !== "choice" || !/^c\d+$/.test(pick.choice)) return none("jev_none");
  const index = Number(pick.choice.slice(1));
  if (!candidates[index]) return none("jev_none");
  const any = answers.any_match;
  if (any?.type !== "noul" || any.noul < anyThreshold) return none("jev_no_match");
  if (prob(pick, pick.choice) < pickThreshold) return none("jev_unsure");

  const g = answers[`genre_c${index}`];
  const genre =
    g?.type === "choice" &&
    g.choice !== "none" &&
    (REFINED_GENRES as readonly string[]).includes(g.choice) &&
    prob(g, g.choice) >= genreThreshold
      ? g.choice
      : null;

  return { index, year: candidates[index].earliestYear, genre, reason: "jev" };
}

/** Behaviour without Jev (or when Jev fails): first candidate, year of its first listed release, first genre tag. */
export function fallbackMatch(candidates: MbCandidate[], artist?: string): MatchProposal {
  const c = candidates[0];
  if (!c) return { index: null, year: null, genre: null, reason: "no_candidates" };
  return { index: 0, year: c.firstListedYear, genre: fallbackGenre(c.tags, artist), reason: "fallback" };
}

// ── Writes that respect tracks.user_overridden_fields ──

/** Field names (DB column names) in tracks.user_overridden_fields; malformed JSON counts as none. */
export function parseOverriddenFields(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : []);
  } catch {
    return new Set();
  }
}

export interface TrackFieldsRow {
  year: number | null;
  genre: string | null;
  user_overridden_fields: string | null;
}

/** Which gaps enrichment may fill: empty AND not set by the user in the metadata editor. */
export function fillableFields(row: TrackFieldsRow): { year: boolean; genre: boolean } {
  const overridden = parseOverriddenFields(row.user_overridden_fields);
  return {
    year: (!row.year || row.year === 0) && !overridden.has("year"),
    genre: (!row.genre || row.genre === "") && !overridden.has("genre"),
  };
}

/** Values to write for this row: only fillable gaps, null for everything else. */
export function planWrite(
  row: TrackFieldsRow,
  proposed: { year: number | null; genre: string | null }
): { year: number | null; genre: string | null } {
  const can = fillableFields(row);
  return {
    year: can.year && proposed.year ? proposed.year : null,
    genre: can.genre && proposed.genre ? proposed.genre : null,
  };
}
