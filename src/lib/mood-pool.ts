/**
 * VYNL-12 / VYNL-16: candidate pools for mood playlists, DJ special requests
 * and Discover samples. Pure (no db, no Next): builds the SQL and the Jev
 * questions and reads the answers, so node tests can run it against node:sqlite.
 * SQL comes back as `{ text, params }` with `?` placeholders.
 */
import { choice, noul, type JevAnswer, type JevQuestion } from "./jev-core.ts";
import { MOODS, BEATS, ENERGY_LEVELS, STYLE_TAGS, REFINED_GENRES } from "./jev-vocab.ts";

export interface SqlPart {
  text: string;
  params: (string | number)[];
}

/** LIKE pattern that matches `s` literally anywhere (same escaping as library search). */
export const likeAnywhere = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&")}%`;

/** `(col LIKE ? OR ...)` for each genre; `col` is a trusted column expression. */
export function genreMatchSql(genres: string[], col: string): SqlPart {
  if (genres.length === 0) return { text: "0", params: [] };
  return {
    text: `(${genres.map(() => `${col} LIKE ? ESCAPE '\\'`).join(" OR ")})`,
    params: genres.map(likeAnywhere),
  };
}

// ---------- VYNL-16: what a mood means in track_audio_features terms ----------

export interface MoodProfile {
  mood: string | null;
  beat: string | null;
  /** Inclusive range on track_audio_features.energy (0..1), or null for any. */
  energy: [number, number] | null;
  refinedGenres: string[];
  styleTags: string[];
}

export const EMPTY_PROFILE: MoodProfile = { mood: null, beat: null, energy: null, refinedGenres: [], styleTags: [] };

const NONE = "none";

/** One request: mood, energy and beat (each may be "none"), one yes/no per style tag and refined genre. */
export function moodProfileQuestions(request: string) {
  const state = { request };
  const questions: Record<string, JevQuestion> = {
    mood: choice("Which mood fits music for a playlist described as `request`?", {
      ...Object.fromEntries(MOODS.map((m) => [m, null])),
      [NONE]: "No single mood fits, or `request` does not suggest a mood",
    }),
    energy: choice("How energetic should music for a playlist described as `request` be?", {
      ...Object.fromEntries(ENERGY_LEVELS.map((e) => [e, null])),
      [NONE]: "Any energy level fits",
    }),
    beat: choice("Which kind of beat fits music for a playlist described as `request`?", {
      ...Object.fromEntries(BEATS.map((b) => [b, null])),
      [NONE]: "Any beat fits, or `request` says nothing about rhythm",
    }),
  };
  STYLE_TAGS.forEach((tag, i) => {
    questions[`tag${i}`] = noul(`Would tracks with the style tag "${tag}" suit a playlist described as \`request\`?`);
  });
  REFINED_GENRES.forEach((g, i) => {
    questions[`rg${i}`] = noul(`Would tracks of the genre "${g}" suit a playlist described as \`request\`?`);
  });
  return { state, questions };
}

const pick = (a: JevAnswer | undefined, min: number): string | null => {
  if (a?.type !== "choice" || a.choice === NONE) return null;
  return (a.probabilities[a.choice] ?? a.confidence) >= min ? a.choice : null;
};

const yeses = (answers: Record<string, JevAnswer>, prefix: string, names: readonly string[], min: number, max: number) =>
  names
    .map((name, i) => ({ name, p: answers[`${prefix}${i}`]?.type === "noul" ? (answers[`${prefix}${i}`] as { noul: number }).noul : 0 }))
    .filter((x) => x.p >= min)
    .sort((a, b) => b.p - a.p)
    .slice(0, max)
    .map((x) => x.name);

/**
 * Read the profile answers.
 * ponytail: fixed cut-offs (0.4 for a choice, 0.6 for a tag or genre, at most 5 tags and 6 genres); tune on real moods
 */
export function pickMoodProfile(answers: Record<string, JevAnswer>): MoodProfile {
  const level = pick(answers.energy, 0.4);
  const idx = level ? ENERGY_LEVELS.indexOf(level as (typeof ENERGY_LEVELS)[number]) : -1;
  const centre = idx / 4;
  return {
    mood: pick(answers.mood, 0.4),
    beat: pick(answers.beat, 0.4),
    energy: idx >= 0 ? [Math.max(0, centre - 0.25), Math.min(1, centre + 0.25)] : null,
    styleTags: yeses(answers, "tag", STYLE_TAGS, 0.6, 5),
    refinedGenres: yeses(answers, "rg", REFINED_GENRES, 0.6, 6),
  };
}

export interface PoolTrack {
  id: number;
  title: string;
  artist: string;
  genre: string | null;
  year: number | null;
  energy: number | null;
  mood: string | null;
  beat: string | null;
  genreRefined: string | null;
  styleTags: string | null;
}

/**
 * Tracks that match the mapped library genres or the profile, best match
 * first. A track needs a content match (library genre, refined genre, mood or
 * style tag); energy and beat only rank. Null when there is nothing to match
 * on, so the caller keeps today's behaviour. Empty feature columns never match.
 */
export function moodPoolSql(genres: string[], profile: MoodProfile, limit = 500): SqlPart | null {
  const content: SqlPart[] = [];
  const bonus: SqlPart[] = [];
  if (genres.length) {
    const g = genreMatchSql(genres, "t.genre");
    content.push({ text: `COALESCE(${g.text}, 0) * 3`, params: g.params });
  }
  if (profile.refinedGenres.length) {
    content.push({
      text: `COALESCE(f.genre_refined IN (${profile.refinedGenres.map(() => "?").join(", ")}), 0) * 2`,
      params: profile.refinedGenres,
    });
  }
  if (profile.mood) content.push({ text: "COALESCE(f.mood = ?, 0) * 2", params: [profile.mood] });
  for (const tag of profile.styleTags) {
    content.push({ text: "COALESCE(f.style_tags LIKE ? ESCAPE '\\', 0)", params: [likeAnywhere(`"${tag}"`)] });
  }
  if (content.length === 0) return null;
  if (profile.beat) bonus.push({ text: "COALESCE(f.beat = ?, 0)", params: [profile.beat] });
  if (profile.energy) bonus.push({ text: "COALESCE(f.energy BETWEEN ? AND ?, 0)", params: profile.energy });

  const sum = (parts: SqlPart[]): SqlPart =>
    parts.length ? { text: parts.map((p) => p.text).join(" + "), params: parts.flatMap((p) => p.params) } : { text: "0", params: [] };
  const c = sum(content);
  const b = sum(bonus);
  return {
    text: `SELECT * FROM (
  SELECT t.id, t.title, t.artist, t.genre, t.year, f.energy, f.mood, f.beat,
         f.genre_refined AS genreRefined, f.style_tags AS styleTags,
         (${c.text}) AS fitContent, (${b.text}) AS fitBonus
  FROM tracks t LEFT JOIN track_audio_features f ON f.track_id = t.id
) WHERE fitContent > 0
ORDER BY fitContent + fitBonus DESC, RANDOM()
LIMIT ?`,
    params: [...c.params, ...b.params, limit],
  };
}

// ---------- VYNL-16: score each candidate's fit ----------

const clip = (s: string | null | undefined, n = 80) => (s ?? "").replace(/`/g, "'").slice(0, n);

/** Compact one-line description of a track for a scoring question. */
export function describeTrack(t: PoolTrack): string {
  const parts = [`"${clip(t.title)}" by ${clip(t.artist, 60)}`];
  if (t.genre) parts.push(`genre ${clip(t.genre, 50)}`);
  if (t.genreRefined && t.genreRefined !== "unknown") parts.push(`style ${clip(t.genreRefined, 30)}`);
  if (t.year) parts.push(`year ${t.year}`);
  if (t.mood) parts.push(`mood ${t.mood}`);
  if (t.energy != null) parts.push(`energy ${ENERGY_LEVELS[Math.round(Math.min(1, Math.max(0, t.energy)) * 4)].toLowerCase()}`);
  if (t.styleTags) {
    try {
      const tags: unknown = JSON.parse(t.styleTags);
      if (Array.isArray(tags) && tags.length) parts.push(`tags ${tags.filter((x) => typeof x === "string").slice(0, 6).join(", ")}`);
    } catch {
      /* not JSON; skip */
    }
  }
  return parts.join("; ");
}

/**
 * One yes/no per candidate. Track details sit in each question and the state
 * holds only the request, so the state stays small for every question.
 */
export function fitQuestions(request: string, pool: PoolTrack[]) {
  const state = { request };
  const questions: Record<string, JevQuestion> = {};
  for (const t of pool) {
    questions[`t${t.id}`] = noul(`Does this track belong in a playlist described as \`request\`? Track: ${describeTrack(t)}.`);
  }
  return { state, questions };
}

/**
 * Split questions so each request stays far below Jev's 64k-token limit
 * (state + all questions). ~4 characters per token; 100k characters is ~25k tokens.
 */
export function chunkQuestions(questions: Record<string, JevQuestion>, maxChars = 100_000): Record<string, JevQuestion>[] {
  const chunks: Record<string, JevQuestion>[] = [];
  let current: Record<string, JevQuestion> = {};
  let size = 0;
  for (const [id, q] of Object.entries(questions)) {
    const len = id.length + q.instructions.length + 40;
    if (size + len > maxChars && size > 0) {
      chunks.push(current);
      current = {};
      size = 0;
    }
    current[id] = q;
    size += len;
  }
  if (size > 0) chunks.push(current);
  return chunks;
}

/**
 * Best-fitting track ids, best first.
 * ponytail: fixed 0.5 cut-off; tune once Jev runs on real libraries
 */
export function pickFittingTracks(answers: Record<string, JevAnswer>, pool: PoolTrack[], count = 20, threshold = 0.5): number[] {
  return pool
    .map((t) => {
      const a = answers[`t${t.id}`];
      return { id: t.id, p: a?.type === "noul" ? a.noul : 0 };
    })
    .filter((x) => x.p >= threshold)
    .sort((a, b) => b.p - a.p)
    .slice(0, count)
    .map((x) => x.id);
}

// ---------- VYNL-12: Discover samples for chosen genres + sliders ----------

/**
 * Track ids for Discover: tracks of the mapped genres, closest to the tempo and
 * energy sliders first (1..10). Tracks without analysis rank in the middle.
 * The small random term varies the samples between sessions.
 */
export function discoverSampleSql(genres: string[], tempo: number, energy: number, limit = 20): SqlPart {
  const clamp = (n: number) => Math.min(10, Math.max(1, Number.isFinite(n) ? n : 5));
  const targetEnergy = (clamp(energy) - 1) / 9;
  const targetBpm = 60 + (clamp(tempo) - 1) * 10; // 60..150
  const g = genreMatchSql(genres, "t.genre");
  return {
    text: `SELECT t.id FROM tracks t LEFT JOIN track_audio_features f ON f.track_id = t.id
WHERE ${g.text}
ORDER BY (CASE WHEN f.energy IS NULL THEN 0.3 ELSE ABS(f.energy - ?) END)
       + (CASE WHEN f.bpm IS NULL OR f.bpm <= 0 THEN 0.3 ELSE MIN(ABS(f.bpm - ?), ABS(f.bpm * 2 - ?), ABS(f.bpm / 2 - ?)) / 100.0 END)
       + (ABS(RANDOM()) % 1000) / 4000.0
LIMIT ?`,
    params: [...g.params, targetEnergy, targetBpm, targetBpm, targetBpm, limit],
  };
}
