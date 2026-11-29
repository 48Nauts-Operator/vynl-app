/**
 * VYNL-14: pure match logic for wishlist reconciliation with Jev.
 * No db, no Next imports, so node tests can load it.
 *
 * Tiers: ISRC and strict exact match are decided in code. Everything the old
 * substring fallback would have accepted becomes a candidate list; Jev picks
 * one or none and says whether it is the same recording. Code rules cap the
 * result: a version difference (live, remix, acoustic...) or a title that only
 * matches as a character substring ("Love" in "Lovely Day") never auto-accepts.
 */
import { choice, noul, type JevAnswer, type JevQuestion } from "./jev-core.ts";

/** Normalize a string for fuzzy matching (moved unchanged from spotify-matcher.ts). */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/\(feat\.?[^)]*\)/gi, "")    // strip (feat. ...)
    .replace(/\(ft\.?[^)]*\)/gi, "")       // strip (ft. ...)
    .replace(/\(with [^)]*\)/gi, "")       // strip (with ...)
    .replace(/\(remix\)/gi, "")            // strip (remix)
    .replace(/\(remastered[^)]*\)/gi, "")  // strip (remastered ...)
    .replace(/\(deluxe[^)]*\)/gi, "")      // strip (deluxe ...)
    .replace(/\(live[^)]*\)/gi, "")        // strip (live ...)
    .replace(/\(bonus[^)]*\)/gi, "")       // strip (bonus ...)
    .replace(/['']/g, "'")                 // normalize quotes
    .replace(/[""]/g, '"')
    .replace(/[^\w\s'"-]/g, "")            // strip remaining punctuation
    .replace(/\s+/g, " ")                  // collapse whitespace
    .trim();
}

/** Normalize artist name — also handles "Artist1, Artist2" vs "Artist1 & Artist2" */
export function normalizeArtist(s: string): string {
  return normalize(s)
    .replace(/\s*[,&]\s*/g, " ")  // "artist1, artist2" → "artist1 artist2"
    .replace(/\s+and\s+/g, " ");  // "artist1 and artist2" → "artist1 artist2"
}

/** Words that mark a different recording when they appear in a title's (...), [...] or " - ..." suffix. */
const VERSION_WORDS = [
  "live", "remix", "mix", "acoustic", "demo", "instrumental", "karaoke", "cover",
  "unplugged", "edit", "rework", "bootleg", "session", "rehearsal", "orchestral", "reprise",
];

/**
 * Version markers of a raw title, sorted. Only the bracketed parts and a " - "
 * suffix count, so "Live Forever" is not live but "Song (Live at Wembley)" is.
 * Remaster, deluxe, bonus and feat. are not version markers.
 */
export function versionTags(rawTitle: string): string[] {
  const parts: string[] = [];
  for (const m of rawTitle.matchAll(/[([]([^)\]]*)[)\]]/g)) parts.push(m[1]);
  const dash = rawTitle.match(/\s[-–—]\s(.+)$/);
  if (dash) parts.push(dash[1]);
  const tags = new Set<string>();
  for (const p of parts) {
    for (const w of p.toLowerCase().split(/[^a-z]+/)) {
      if (VERSION_WORDS.includes(w)) tags.add(w === "mix" ? "remix" : w);
    }
  }
  return [...tags].sort();
}

export const sameTags = (a: string[], b: string[]) => a.length === b.length && a.every((t, i) => t === b[i]);

/** How two normalized titles relate: equal, one contains the other as whole words, or only as characters. */
export type TitleRelation = "equal" | "word" | "partial" | "none";
export function titleRelation(a: string, b: string): TitleRelation {
  if (a === b) return "equal";
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (!short || !long.includes(short)) return "none";
  const esc = short.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|\\s)${esc}(\\s|$)`).test(long) ? "word" : "partial";
}

/** Same shape as spotify-matcher's TrackIndex (structural), plus the optional album/duration it now carries. */
export interface IndexTrack {
  id: number;
  artist: string;
  title: string;
  album?: string;
  duration?: number;
  normalizedArtist: string;
  normalizedTitle: string;
}
export interface MatchIndex {
  byIsrc: Map<string, number>;
  allTracks: IndexTrack[];
}

export interface Seed {
  title: string;
  artist: string;
  album?: string | null;
  isrc?: string | null;
  /** Seconds, when known (from spotify_tracks.duration_ms). */
  duration?: number | null;
}

export interface Candidate {
  track: IndexTrack;
  relation: TitleRelation;
  /** Wish and candidate carry different version markers (e.g. studio vs live). */
  versionDiffers: boolean;
}

export type Classification =
  | { kind: "isrc"; trackId: number }
  | { kind: "exact"; trackId: number }
  | { kind: "candidates"; candidates: Candidate[] }
  | { kind: "none" };

const RELATION_RANK: Record<TitleRelation, number> = { equal: 0, word: 1, partial: 2, none: 3 };

// Every track per normalized key (the index's byNormalizedKey keeps only the last one), built once per index.
const keyCache = new WeakMap<MatchIndex, Map<string, IndexTrack[]>>();
function tracksByKey(index: MatchIndex): Map<string, IndexTrack[]> {
  let m = keyCache.get(index);
  if (!m) {
    m = new Map();
    for (const t of index.allTracks) {
      const k = `${t.normalizedArtist}|||${t.normalizedTitle}`;
      const list = m.get(k);
      if (list) list.push(t);
      else m.set(k, [t]);
    }
    keyCache.set(index, m);
  }
  return m;
}

/**
 * ISRC, then strict exact (normalized artist + title equal AND same version
 * markers), then the candidates the old substring fallback considered: same
 * artist prefix, title equal or contained. Best first, at most `max`.
 */
export function classifySeed(seed: Seed, index: MatchIndex, max = 3): Classification {
  if (seed.isrc) {
    const id = index.byIsrc.get(seed.isrc.toUpperCase());
    if (id) return { kind: "isrc", trackId: id };
  }
  const nArtist = normalizeArtist(seed.artist);
  const nTitle = normalize(seed.title);
  const seedTags = versionTags(seed.title);

  for (const t of tracksByKey(index).get(`${nArtist}|||${nTitle}`) ?? []) {
    if (sameTags(seedTags, versionTags(t.title))) return { kind: "exact", trackId: t.id };
  }

  // Same guard and artist test as matchTrack's strategy 3.
  if (nArtist.split(" ")[0].length < 3) return { kind: "none" };
  const artistPrefix = nArtist.split(" ").slice(0, 2).join(" ");
  const found: Candidate[] = [];
  for (const t of index.allTracks) {
    if (!t.normalizedArtist.includes(artistPrefix)) continue;
    const relation = titleRelation(nTitle, t.normalizedTitle);
    if (relation === "none") continue;
    found.push({ track: t, relation, versionDiffers: !sameTags(seedTags, versionTags(t.title)) });
  }
  if (found.length === 0) return { kind: "none" };
  found.sort(
    (a, b) =>
      RELATION_RANK[a.relation] - RELATION_RANK[b.relation] ||
      Number(a.versionDiffers) - Number(b.versionDiffers) ||
      Math.abs(a.track.normalizedTitle.length - nTitle.length) - Math.abs(b.track.normalizedTitle.length - nTitle.length)
  );
  return { kind: "candidates", candidates: found.slice(0, max) };
}

export interface VerifyItem {
  /** Caller's id, e.g. the wish_list row id. */
  id: number;
  seed: Seed;
  candidates: Candidate[];
}

const describe = (t: { artist: string; title: string; album?: string | null }) =>
  `${t.artist} - ${t.title}${t.album ? ` (album: ${t.album})` : ""}`;

const trackState = (t: { artist: string; title: string; album?: string | null; duration?: number | null }) => ({
  artist: t.artist,
  title: t.title,
  album: t.album || null,
  duration_seconds: t.duration ? Math.round(t.duration) : null,
});

/**
 * One request for a batch of items: per item a choice (which candidate, or
 * none) and one yes/no per candidate (same recording, not live/remix/cover).
 */
export function verifyQuestions(items: VerifyItem[]) {
  const state: { wishes: Record<string, unknown> } = { wishes: {} };
  const questions: Record<string, JevQuestion> = {};
  items.forEach((item, i) => {
    const w = `w${i}`;
    state.wishes[w] = {
      wanted: trackState(item.seed),
      candidates: Object.fromEntries(item.candidates.map((c, j) => [`c${j}`, trackState(c.track)])),
    };
    const criteria: Record<string, string> = {};
    item.candidates.forEach((c, j) => (criteria[`c${j}`] = describe(c.track)));
    criteria.none = "None of these local tracks is the wanted recording";
    questions[`${w}_pick`] = choice(
      `Someone wants the recording \`wishes.${w}.wanted\`. Which track from their local library, listed in \`wishes.${w}.candidates\`, is that same recording? A remaster or radio edit counts as the same recording; a live version, remix or cover does not. Pick none if no candidate is the same recording.`,
      criteria
    );
    item.candidates.forEach((_, j) => {
      questions[`${w}_c${j}`] = noul(
        `Is the local track \`wishes.${w}.candidates.c${j}\` the same recording as the wanted track \`wishes.${w}.wanted\`: the same song by the same artist, and not a live version, remix, cover, acoustic, demo or other different version of it? A remaster, "Remastered" suffix, single or radio edit, or explicit/clean label counts as the same recording.`
      );
    });
  });
  return { state, questions };
}

// ponytail: thresholds picked without real-library data; tune once Jev has run on a real wishlist
export const ACCEPT_THRESHOLD = 0.85;
export const REVIEW_THRESHOLD = 0.5;

export type Outcome = "accept" | "review" | "reject";
export interface Decision {
  outcome: Outcome;
  /** Index into item.candidates, or null when Jev picked none / answered nothing. */
  candidate: number | null;
  score: number;
  reason: string;
}

/**
 * Turn Jev's answers for item `i` into accept / review / reject.
 * score = min(P(same recording | picked), 1 - P(none)). Code caps: a version
 * difference or a character-only title overlap can reach review, never accept.
 */
export function decideItem(answers: Record<string, JevAnswer>, i: number, item: VerifyItem): Decision {
  const pick = answers[`w${i}_pick`];
  if (!pick || pick.type !== "choice") return { outcome: "reject", candidate: null, score: 0, reason: "no Jev answer" };
  if (pick.choice === "none") {
    return { outcome: "reject", candidate: null, score: 0, reason: `Jev: none of ${item.candidates.length} candidate(s) is this recording` };
  }
  const j = Number(pick.choice.slice(1));
  const cand = item.candidates[j];
  if (!cand) return { outcome: "reject", candidate: null, score: 0, reason: "Jev picked an unknown candidate" };
  const same = answers[`w${i}_c${j}`];
  const pSame = same?.type === "noul" ? same.noul : 0;
  const pNone = pick.probabilities?.none ?? 0;
  const score = Math.min(pSame, 1 - pNone);

  let outcome: Outcome = score >= ACCEPT_THRESHOLD ? "accept" : score >= REVIEW_THRESHOLD ? "review" : "reject";
  const notes = [`Jev ${Math.round(score * 100)}% same recording`];
  if (cand.versionDiffers) {
    const wish = versionTags(item.seed.title).join(", ") || "original";
    const local = versionTags(cand.track.title).join(", ") || "original";
    notes.push(`version differs (wanted: ${wish}, local: ${local})`);
    if (outcome === "accept") outcome = "review";
  }
  if (cand.relation === "partial") {
    notes.push("title only overlaps partly");
    if (outcome === "accept") outcome = "review";
  }
  return { outcome, candidate: j, score, reason: notes.join("; ") };
}

/** Split into request-sized batches. ponytail: fixed 8 items (≤ 32 questions) per request */
export function batches<T>(list: T[], size = 8): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
