/**
 * VYNL-23: pure parts of GET api/stats/taste (contract: Agent Vault handover
 * 20261129T092600 vynl-taste-api-handover-to-vynlspot). No db, no Next.
 */
import { choice, type JevAnswer, type JevQuestion } from "./jev-core.ts";
import { splitGenres, type LibraryGenre } from "./genre-map.ts";
import { BEATS, ENERGY_LEVELS, GENRE_FAMILIES, MOODS } from "./jev-vocab.ts";
import { energyLevel } from "./track-features.ts";

export const OTHER = "Other";
export const MAX_ENTRIES = 8;
export const SOUND_TRACKS = 60;
/** Below this the family is a coin toss between several; the play goes to Other. */
export const FAMILY_THRESHOLD = 0.4;

export interface Entry {
  name: string;
  plays: number;
  share: number;
}

/** A raw genre string's parts, split like splitGenres and in their original order. Catch-alls are dropped. */
export function genreParts(raw: string | null): string[] {
  if (!raw) return [];
  const lower = raw.toLowerCase();
  return splitGenres([{ genre: raw, artist: "" }])
    .map((g) => g.name)
    .sort((a, b) => lower.indexOf(a.toLowerCase()) - lower.indexOf(b.toLowerCase()));
}

/** One Choice per distinct genre part: which family it belongs to. */
export function familyQuestions(genres: LibraryGenre[]) {
  const state = {
    genres: Object.fromEntries(genres.map((g, i) => [`g${i}`, { name: g.name, example_artists: g.artists }])),
  };
  const criteria = Object.fromEntries(
    GENRE_FAMILIES.map((f) => [f, f === OTHER ? "None of these, or the tag is not a music genre" : null])
  );
  const questions: Record<string, JevQuestion> = {};
  genres.forEach((_, i) => {
    questions[`g${i}`] = choice(
      `Which broad music family does the genre tag \`genres.g${i}.name\` belong to? Artists tagged with it include \`genres.g${i}.example_artists\`.`,
      criteria
    );
  });
  return { state, questions };
}

/** Genre part (lower case) to family. Unsure answers go to Other. */
export function readFamilies(answers: Record<string, JevAnswer>, genres: LibraryGenre[]): Map<string, string> {
  const map = new Map<string, string>();
  genres.forEach((g, i) => {
    const a = answers[`g${i}`];
    const ok = a?.type === "choice" && (a.probabilities[a.choice] ?? a.confidence) >= FAMILY_THRESHOLD;
    map.set(g.name.toLowerCase(), ok ? (a as { choice: string }).choice : OTHER);
  });
  return map;
}

/**
 * The family a track counts for: the family most of its genre parts map to,
 * the first part's on a tie. A genre made only of catch-alls ("Other") is Other;
 * no genre at all is null (left out).
 */
export function trackFamily(raw: string | null, families: Map<string, string>): string | null {
  if (!raw || !raw.trim()) return null;
  const parts = genreParts(raw);
  if (parts.length === 0) return OTHER;
  const votes = new Map<string, number>();
  for (const p of parts) {
    const f = families.get(p.toLowerCase()) ?? OTHER;
    votes.set(f, (votes.get(f) ?? 0) + 1);
  }
  let best = families.get(parts[0].toLowerCase()) ?? OTHER;
  for (const [f, n] of votes) if (n > (votes.get(best) ?? 0)) best = f;
  return best;
}

/** Fallback without Jev: the track's first raw genre part. */
export function trackRawGenre(raw: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  return genreParts(raw)[0] ?? OTHER;
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

/** Sorted by plays, at most 8, Other last and holding the rest. Shares sum to 1. */
export function topEntries(plays: Map<string, number>, max = MAX_ENTRIES): Entry[] {
  const named = [...plays.entries()]
    .filter(([name, n]) => name !== OTHER && n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  let other = plays.get(OTHER) ?? 0;
  const roomForNamed = named.length + (other > 0 ? 1 : 0) > max ? max - 1 : named.length;
  for (const [, n] of named.slice(roomForNamed)) other += n;
  const list: [string, number][] = [...named.slice(0, roomForNamed), ...(other > 0 ? [[OTHER, other] as [string, number]] : [])];
  const total = list.reduce((s, [, n]) => s + n, 0);
  return list.map(([name, n]) => ({ name, plays: n, share: total ? round(n / total, 4) : 0 }));
}

export interface RatedTrack {
  plays: number;
  energy: number | null;
  mood: string | null;
  beat: string | null;
}

const ranked = (rows: RatedTrack[], key: "mood" | "beat", names: readonly string[]): Entry[] => {
  const m = new Map<string, number>();
  for (const r of rows) {
    const v = r[key];
    if (v && names.includes(v)) m.set(v, (m.get(v) ?? 0) + r.plays);
  }
  const list = [...m.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const total = list.reduce((s, [, n]) => s + n, 0);
  return list.map(([name, n]) => ({ name, plays: n, share: round(n / total, 4) }));
};

/** The "sound" block from the most-played tracks' features. Only tracks with an energy level count as rated. */
export function soundSummary(rows: RatedTrack[], favourite: string | null) {
  const rated = rows.filter((r) => energyLevel(r.energy) != null && r.plays > 0);
  if (rated.length === 0) return null;
  const plays = rated.reduce((s, r) => s + r.plays, 0);
  const energy = ENERGY_LEVELS.map((label, i) => ({
    level: i + 1,
    label,
    plays: rated.filter((r) => energyLevel(r.energy) === i + 1).reduce((s, r) => s + r.plays, 0),
  }));
  const energyAverage = round(rated.reduce((s, r) => s + energyLevel(r.energy)! * r.plays, 0) / plays, 1);
  const moods = ranked(rated, "mood", MOODS);
  const beats = ranked(rated, "beat", BEATS);
  const traits = [beats[0]?.name, moods[0]?.name].filter(Boolean).map((s) => s!.toLowerCase());
  const summary = favourite
    ? `Mostly ${favourite}${traits.length ? `: ${traits.join(", ")}` : ""}`
    : traits.join(", ").replace(/^./, (c) => c.toUpperCase());
  return { tracks: rated.length, plays, energyAverage, energy, moods, beats, summary };
}

export const NOTES = {
  disabled: "Turn on Jev in Vynl Settings to see your sound.",
  no_key: "Add a TypeSafe key in the Jev card in Vynl Settings to see your sound.",
  failed: "Jev could not rate your tracks just now. Try again later.",
  none: "Jev does not know your most-played tracks well enough to describe their sound.",
} as const;
