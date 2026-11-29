/**
 * VYNL-18: near-duplicate candidates and the Jev questions about them. Pure
 * (no db, no Next) so node tests can load it.
 *
 * Code proposes pairs: same artist, same normalized title, durations within
 * 3 s, not an exact duplicate (those stay with findDuplicates) and no clear
 * version difference in the titles ("Live", "Remix", ...). Jev then answers
 * whether a pair is the same recording and whether one is another version.
 * Nothing here deletes; high-probability pairs only go to a review queue.
 */
import { choice, noul, type JevAnswer, type JevQuestion } from "./jev-core.ts";

export interface NearDupTrack {
  id: number;
  title: string;
  artist: string;
  album: string;
  duration: number;
  year: number | null;
  format: string | null;
  isrc: string | null;
}

export interface CandidatePair {
  a: NearDupTrack;
  b: NearDupTrack;
}

export const MAX_DURATION_DIFF_S = 3;
/** Pairs per Jev request (two questions each). */
export const PAIRS_PER_REQUEST = 8;
/** ponytail: fixed cut-offs; tune once Jev has seen the real library */
export const SAME_THRESHOLD = 0.8;
export const VERSION_THRESHOLD = 0.5;

const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
const words = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");

export function normalizeArtist(artist: string): string {
  return words(fold(artist).replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/, "").replace(/^the\s+/, ""));
}

/** Title without bracketed qualifiers, " - ..." suffixes and featured artists. */
export function normalizeTitle(title: string): string {
  return words(
    fold(title)
      .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
      .replace(/\s+[-–—]\s+.*$/, "")
      .replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/, "")
  );
}

// Words in a title that mark a different version of the song.
const VERSION_WORDS: [string, RegExp][] = [
  ["live", /\blive\b/],
  ["remix", /\b(remix|rmx|mix|dub)\b/],
  ["edit", /\bedit\b/],
  ["acoustic", /\b(acoustic|unplugged)\b/],
  ["demo", /\bdemo\b/],
  ["instrumental", /\b(instrumental|karaoke|a ?cappella|acapella)\b/],
  ["extended", /\bextended\b/],
];

export function versionTags(title: string): string[] {
  const t = words(fold(title));
  return VERSION_WORDS.filter(([, re]) => re.test(t)).map(([tag]) => tag);
}

/** Same key as findDuplicates in src/lib/duplicates.ts. */
export function exactKey(t: Pick<NearDupTrack, "artist" | "album" | "title">): string {
  return [(t.artist || "").toLowerCase().trim(), (t.album || "").toLowerCase().trim(), (t.title || "").toLowerCase().trim()].join("|");
}

export const pairKey = (aId: number, bId: number) => (aId < bId ? `${aId}-${bId}` : `${bId}-${aId}`);

/** Candidate pairs, lower track id first, in a stable order. */
export function findCandidatePairs(tracks: NearDupTrack[], maxGroup = 12): CandidatePair[] {
  const groups = new Map<string, NearDupTrack[]>();
  for (const t of tracks) {
    const artist = normalizeArtist(t.artist || "");
    const title = normalizeTitle(t.title || "");
    if (!artist || !title) continue;
    const key = `${artist}|${title}`;
    const g = groups.get(key) ?? groups.set(key, []).get(key)!;
    g.push(t);
  }
  const pairs: CandidatePair[] = [];
  for (const group of groups.values()) {
    // ponytail: a title with more than 12 copies is skipped, not split
    if (group.length < 2 || group.length > maxGroup) continue;
    group.sort((x, y) => x.id - y.id);
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        if (exactKey(a) === exactKey(b)) continue;
        if (!(a.duration > 0 && b.duration > 0) || Math.abs(a.duration - b.duration) > MAX_DURATION_DIFF_S) continue;
        if (versionTags(a.title).join() !== versionTags(b.title).join()) continue;
        pairs.push({ a, b });
      }
    }
  }
  return pairs.sort((p, q) => p.a.id - q.a.id || p.b.id - q.b.id);
}

/** Exact rule kept in code: the same ISRC is the same recording. */
export function sameIsrc(p: CandidatePair): boolean {
  const a = (p.a.isrc || "").trim().toUpperCase();
  return !!a && a === (p.b.isrc || "").trim().toUpperCase();
}

const describe = (t: NearDupTrack) => ({
  title: t.title,
  artist: t.artist,
  album: t.album,
  duration_seconds: Math.round(t.duration),
  year: t.year,
  file_format: t.format,
  isrc: t.isrc,
});

export const VERSION_CRITERIA = {
  same_version: "Both are the same version of the song",
  live: "One is a live recording and the other is not",
  remix: "One is a remix of the other",
  edit: "One is a radio, single or extended edit of the other",
  other_version: "They are otherwise different versions, such as acoustic, demo, instrumental, re-recording or cover",
  unknown: "Cannot tell from this information",
} as const;
const DIFFERENT_VERSIONS = ["live", "remix", "edit", "other_version"];

/** One request for up to PAIRS_PER_REQUEST pairs: a noul and a choice per pair. */
export function nearDuplicateQuestions(pairs: CandidatePair[]) {
  const state = { pairs: Object.fromEntries(pairs.map((p, i) => [`p${i}`, { a: describe(p.a), b: describe(p.b) }])) };
  const questions: Record<string, JevQuestion> = {};
  pairs.forEach((_, i) => {
    const a = `\`pairs.p${i}.a\``;
    const b = `\`pairs.p${i}.b\``;
    questions[`p${i}_same`] = noul(
      `Are the music library tracks ${a} and ${b} the same recording of the same song, for example one recording released on two albums or stored in two file formats? Answer no if they are different performances or versions, such as a live recording, remix, radio or extended edit, acoustic version, demo, instrumental, re-recording or cover.`
    );
    questions[`p${i}_version`] = choice(
      `Compare the music library tracks ${a} and ${b} by title, album, year and duration. Which describes the two versions best?`,
      { ...VERSION_CRITERIA }
    );
  });
  return { state, questions };
}

export interface PairVerdict {
  pair: CandidatePair;
  pSame: number;
  /** Most likely version answer from Jev, or "isrc" for the code rule. */
  version: string;
  enqueue: boolean;
}

/** Queue a pair only when Jev says "same recording" and not "different version". */
export function interpretAnswers(answers: Record<string, JevAnswer>, pairs: CandidatePair[]): PairVerdict[] {
  return pairs.map((pair, i) => {
    const same = answers[`p${i}_same`];
    const ver = answers[`p${i}_version`];
    const pSame = same?.type === "noul" ? same.noul : 0;
    let pDifferent = 1;
    let version = "unknown";
    if (ver?.type === "choice") {
      version = ver.choice;
      pDifferent = DIFFERENT_VERSIONS.reduce((sum, k) => sum + (ver.probabilities[k] ?? 0), 0);
    }
    return { pair, pSame, version, enqueue: pSame >= SAME_THRESHOLD && pDifferent < VERSION_THRESHOLD };
  });
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
