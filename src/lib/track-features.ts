/**
 * VYNL-13: track features from Jev (TypeSafe System One), calibrated.
 * Pure: builds the questions, reads the answers, prices a run. No db, no Next,
 * so node tests can load it. src/lib/jev-features.ts does the db and askJev.
 *
 * Jev rates energy, danceability, refined genre, mood, beat and style tags
 * from metadata only (title, artist, album, genre tag, year). BPM and key are
 * exact numbers and stay out of Jev.
 */
import { choice, noul, score, type JevAnswer, type JevQuestion } from "./jev-core.ts";
import { BEATS, ENERGY_LEVELS, MOODS, REFINED_GENRES, STYLE_TAGS } from "./jev-vocab.ts";

export interface FeatureTrack {
  id: number;
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  year: number | null;
}

export interface JevFeatures {
  trackId: number;
  /** (level - 1) / 4, so 0, 0.25, 0.5, 0.75 or 1; null when unknown. */
  energy: number | null;
  /** 0..1; null when unknown. */
  danceability: number | null;
  genreRefined: string | null;
  mood: string | null;
  beat: string | null;
  styleTags: string[];
  /** known x mean probability of the five main answers, 0..1. */
  confidence: number;
  /** Probability that Jev knows this recording. */
  known: number;
}

/** Tracks per request. 28 questions each, so 10 tracks is ~280 questions and ~13k input tokens. */
export const FEATURE_BATCH_SIZE = 10;
/** Batch requests carry many questions; allow more than the 2.5 s default. */
export const FEATURE_TIMEOUT_MS = 25_000;

/**
 * Thresholds. ponytail: starting values from the TypeSafe confidence guide,
 * tune them with the eval route (POST api/library/jev-features {mode:"eval"}).
 * - KNOWN: below this Jev says it does not know the recording, so every field is
 *   unknown (null) instead of a guess from the genre tag.
 * - GENRE: refined genres have close siblings (Hip-Hop / Trap, House / Deep House)
 *   that split the probability; a near-miss costs little in search and DJ scoring.
 * - MOOD / BEAT: keep a value only when it is more likely than all others combined.
 * - SCORE: Score confidence 0.5 is the guide's "clear enough to act on" line; below
 *   it the probability is spread over distant levels.
 * - TAG: tags are positive claims that search matches on; the guide reads a Noul
 *   as yes above 0.7, so a tag needs a clear yes.
 */
export const THRESHOLDS = { known: 0.5, genre: 0.4, mood: 0.5, beat: 0.5, score: 0.5, tag: 0.7 } as const;

const UNKNOWN = "unknown";
const UNKNOWN_DESC = "You do not know this song, or none of the options fits";

const BEAT_DESC: Record<(typeof BEATS)[number], string> = {
  "No beat": "No drums or steady pulse, such as ambient, solo piano or a cappella",
  "Slow ballad": "A slow, gentle beat",
  "Mid-tempo groove": "A steady medium-tempo groove, as in funk, soul, R&B or pop",
  "Four-on-the-floor": "A kick drum on every beat, as in house, disco, techno or dance-pop",
  "Hip-hop and trap": "Hip-hop or trap drums: boom-bap, or 808s with fast hi-hats",
  "Breakbeat and drum & bass": "Fast broken beats: breakbeat, jungle, drum & bass",
  "Rock and live drums": "A live drum kit driving the song, as in rock, punk or metal",
};

const ENERGY_DESC = [
  "Very calm: ambient, lullaby, soft solo piano",
  "Calm: gentle, relaxed, low intensity",
  "Moderate: steady, neither relaxed nor intense",
  "Energetic: lively, driving, high intensity",
  "Intense: loud, fast, aggressive or anthemic peak energy",
];
ENERGY_DESC.forEach((d, i) => {
  if (!d.startsWith(ENERGY_LEVELS[i])) throw new Error("ENERGY_DESC out of step with ENERGY_LEVELS");
});

const DANCE_DESC = [
  "Not danceable at all",
  "Hard to dance to",
  "Somewhat danceable",
  "Danceable",
  "Made for the dance floor",
];

const withUnknown = (names: readonly string[], desc: Record<string, string> = {}) => ({
  ...Object.fromEntries(names.map((n) => [n, desc[n] ?? null])),
  [UNKNOWN]: UNKNOWN_DESC,
});

/** One request for a batch of tracks: 6 + one Noul per style tag, per track. */
export function featureQuestions(batch: FeatureTrack[]) {
  const state = {
    tracks: Object.fromEntries(
      batch.map((t, i) => [
        `t${i}`,
        { title: t.title, artist: t.artist, album: t.album || null, genre_tag: t.genre || null, year: t.year ?? null },
      ])
    ),
  };
  const questions: Record<string, JevQuestion> = {};
  batch.forEach((_, i) => {
    const t = `tracks.t${i}`;
    const song = `the song \`${t}.title\` by \`${t}.artist\` (album \`${t}.album\`, genre tag \`${t}.genre_tag\`, year \`${t}.year\`)`;
    questions[`t${i}_known`] = noul(
      `Do you know ${song} well enough to say how this recording sounds? Answer no if the artist or song is unfamiliar to you, or the details look generic or made up.`
    );
    questions[`t${i}_genre`] = choice(
      `Which genre best describes ${song}? Pick unknown if you do not know this song.`,
      withUnknown(REFINED_GENRES)
    );
    questions[`t${i}_mood`] = choice(
      `Which mood best describes ${song}? Pick unknown if you do not know this song.`,
      withUnknown(MOODS)
    );
    questions[`t${i}_beat`] = choice(
      `Which beat best describes ${song}? Pick unknown if you do not know this song.`,
      withUnknown(BEATS, BEAT_DESC)
    );
    questions[`t${i}_energy`] = score(`How energetic is ${song}?`, ENERGY_DESC);
    questions[`t${i}_dance`] = score(`How danceable is ${song}?`, DANCE_DESC);
    STYLE_TAGS.forEach((tag, s) => {
      questions[`t${i}_s${s}`] = noul(
        `Would a music fan tag the song \`${t}.title\` by \`${t}.artist\` as "${tag}"? Answer no if you do not know the song.`
      );
    });
  });
  return { state, questions };
}

type Choice = Extract<JevAnswer, { type: "choice" }>;
type Score = Extract<JevAnswer, { type: "score" }>;

const pick = (a: JevAnswer | undefined, threshold: number): { value: string | null; p: number } => {
  if (a?.type !== "choice") return { value: null, p: 0 };
  const p = (a as Choice).probabilities[a.choice] ?? a.confidence;
  return { value: a.choice !== UNKNOWN && p >= threshold ? a.choice : null, p };
};

const rate = (a: JevAnswer | undefined): { score: number | null; conf: number } => {
  if (a?.type !== "score") return { score: null, conf: 0 };
  const s = a as Score;
  return { score: s.confidence >= THRESHOLDS.score ? s.score : null, conf: s.confidence };
};

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Turn one batch's answers into features. Low confidence comes out null, never a guess. */
export function readFeatures(answers: Record<string, JevAnswer>, batch: FeatureTrack[]): JevFeatures[] {
  return batch.map((track, i) => {
    const k = answers[`t${i}_known`];
    const known = k?.type === "noul" ? k.noul : 0;
    const genre = pick(answers[`t${i}_genre`], THRESHOLDS.genre);
    const mood = pick(answers[`t${i}_mood`], THRESHOLDS.mood);
    const beat = pick(answers[`t${i}_beat`], THRESHOLDS.beat);
    const energy = rate(answers[`t${i}_energy`]);
    const dance = rate(answers[`t${i}_dance`]);
    const confidence = round3(known * ((genre.p + mood.p + beat.p + energy.conf + dance.conf) / 5));
    if (known < THRESHOLDS.known) {
      return { trackId: track.id, energy: null, danceability: null, genreRefined: null, mood: null, beat: null, styleTags: [], confidence, known: round3(known) };
    }
    const styleTags = STYLE_TAGS.filter((_, s) => {
      const a = answers[`t${i}_s${s}`];
      return a?.type === "noul" && a.noul >= THRESHOLDS.tag;
    });
    return {
      trackId: track.id,
      energy: energy.score == null ? null : Math.round(energy.score) / 4,
      danceability: dance.score == null ? null : round3(dance.score / 4),
      genreRefined: genre.value,
      mood: mood.value,
      beat: beat.value,
      styleTags: [...styleTags],
      confidence,
      known: round3(known),
    };
  });
}

/** Energy level 1..5 from a stored energy value (0..1), or null. */
export function energyLevel(energy: number | null | undefined): number | null {
  if (energy == null || !Number.isFinite(energy)) return null;
  return Math.min(5, Math.max(1, Math.round(energy * 4) + 1));
}

// ---------- Storage ----------

/**
 * Insert or refresh a Jev row. Never touches rows from audio analysis or manual
 * edits, never deletes. BPM, key and camelot are not in the SET list, so values
 * an LLM run stored there stay. A field Jev answers "unknown" (NULL, or no tags)
 * keeps the value already stored, so Jev never erases an earlier LLM value.
 */
export const UPSERT_JEV_SQL = `
INSERT INTO track_audio_features
  (track_id, energy, danceability, genre_refined, style_tags, mood, beat, analysis_method, confidence, analyzed_at)
VALUES (?, ?, ?, ?, ?, ?, ?, 'jev', ?, datetime('now'))
ON CONFLICT(track_id) DO UPDATE SET
  energy = COALESCE(excluded.energy, track_audio_features.energy),
  danceability = COALESCE(excluded.danceability, track_audio_features.danceability),
  genre_refined = COALESCE(excluded.genre_refined, track_audio_features.genre_refined),
  style_tags = CASE WHEN excluded.style_tags IS NULL OR excluded.style_tags = '[]'
                    THEN track_audio_features.style_tags ELSE excluded.style_tags END,
  mood = COALESCE(excluded.mood, track_audio_features.mood),
  beat = COALESCE(excluded.beat, track_audio_features.beat),
  analysis_method = 'jev',
  confidence = excluded.confidence,
  analyzed_at = excluded.analyzed_at
WHERE track_audio_features.analysis_method NOT IN ('audio', 'manual')`;

export const upsertParams = (f: JevFeatures) => [
  f.trackId,
  f.energy,
  f.danceability,
  f.genreRefined,
  JSON.stringify(f.styleTags),
  f.mood,
  f.beat,
  f.confidence,
];

// ---------- Cost ----------

/** jev-1.14.0 price, docs.typesafe.ai/models (2026-11): $0.042 per million input tokens, output free. */
export const USD_PER_MTOK = 0.042;
/** Rough tokens per character of the JSON request body (English text and JSON keys). */
export const CHARS_PER_TOKEN = 4;

export function estimateCost(trackCount: number, sample: FeatureTrack[]) {
  const batch = sample.slice(0, FEATURE_BATCH_SIZE);
  const charsPerTrack = batch.length ? JSON.stringify(featureQuestions(batch)).length / batch.length : 0;
  const tokensPerTrack = Math.ceil(charsPerTrack / CHARS_PER_TOKEN);
  const tokens = tokensPerTrack * trackCount;
  return {
    tracks: trackCount,
    requests: Math.ceil(trackCount / FEATURE_BATCH_SIZE),
    tracksPerRequest: FEATURE_BATCH_SIZE,
    tokensPerTrack,
    estimatedTokens: tokens,
    estimatedUsd: Math.round((tokens / 1e6) * USD_PER_MTOK * 10000) / 10000, // to 0.01 cent; small libraries showed $0
    assumption: `Input tokens ~ request JSON characters / ${CHARS_PER_TOKEN}, measured on ${batch.length} of these tracks; $${USD_PER_MTOK} per million input tokens (jev-1.14.0, output free). The state is billed once per request, the questions per track.`,
  };
}

// ---------- Evaluation ----------

export interface EvalItem {
  track: Omit<FeatureTrack, "id">;
  /** Accepted refined genres, or null when Jev must say unknown. */
  genre: string[] | null;
  mood: string[] | null;
  beat: string[] | null;
  /** Accepted energy levels 1..5, or null when Jev must say unknown. */
  energy: number[] | null;
  /** Made-up or obscure: every field must come out unknown. */
  unknown?: boolean;
}

const t = (title: string, artist: string, album: string, genre: string | null, year: number | null) => ({ title, artist, album, genre, year });

/** Hand-labelled sample (VYNL-13). Several answers are accepted where listeners would disagree. */
export const EVAL_SAMPLE: EvalItem[] = [
  { track: t("Smells Like Teen Spirit", "Nirvana", "Nevermind", "Rock", 1991), genre: ["Alternative", "Rock", "Punk"], mood: ["Aggressive", "Dark"], beat: ["Rock and live drums"], energy: [4, 5] },
  { track: t("Billie Jean", "Michael Jackson", "Thriller", "Pop", 1982), genre: ["Pop", "Dance-Pop", "Funk"], mood: ["Upbeat", "Dark"], beat: ["Mid-tempo groove", "Four-on-the-floor"], energy: [3, 4] },
  { track: t("One More Time", "Daft Punk", "Discovery", "Electronic", 2000), genre: ["House", "Disco", "EDM", "Dance-Pop"], mood: ["Euphoric", "Upbeat"], beat: ["Four-on-the-floor"], energy: [4, 5] },
  { track: t("Lose Yourself", "Eminem", "8 Mile", "Hip-Hop", 2002), genre: ["Hip-Hop"], mood: ["Aggressive", "Dark"], beat: ["Hip-hop and trap"], energy: [4, 5] },
  { track: t("Someone Like You", "Adele", "21", "Pop", 2011), genre: ["Pop", "Singer-Songwriter", "Soul"], mood: ["Melancholic"], beat: ["No beat", "Slow ballad"], energy: [1, 2] },
  { track: t("Clair de lune", "Claude Debussy", "Suite bergamasque", "Classical", 1905), genre: ["Classical"], mood: ["Calm", "Romantic", "Melancholic"], beat: ["No beat"], energy: [1] },
  { track: t("SICKO MODE", "Travis Scott", "Astroworld", "Hip-Hop", 2018), genre: ["Trap", "Hip-Hop"], mood: ["Dark", "Aggressive"], beat: ["Hip-hop and trap"], energy: [4, 5] },
  { track: t("Enter Sandman", "Metallica", "Metallica", "Metal", 1991), genre: ["Metal", "Hard Rock"], mood: ["Dark", "Aggressive"], beat: ["Rock and live drums"], energy: [5] },
  { track: t("Take Five", "The Dave Brubeck Quartet", "Time Out", "Jazz", 1959), genre: ["Jazz"], mood: ["Calm"], beat: null, energy: [2, 3] },
  { track: t("Levels", "Avicii", "Levels", "Electronic", 2011), genre: ["EDM", "House"], mood: ["Euphoric", "Upbeat"], beat: ["Four-on-the-floor"], energy: [4, 5] },
  { track: t("No Woman, No Cry", "Bob Marley & The Wailers", "Live!", "Reggae", 1975), genre: ["Reggae"], mood: ["Melancholic", "Calm", "Romantic"], beat: ["Mid-tempo groove", "Slow ballad"], energy: [2, 3] },
  { track: t("Despacito", "Luis Fonsi feat. Daddy Yankee", "Vida", "Latin", 2017), genre: ["Reggaeton", "Latin"], mood: ["Romantic", "Upbeat"], beat: ["Mid-tempo groove"], energy: [3, 4] },
  { track: t("Hurt", "Johnny Cash", "American IV: The Man Comes Around", "Country", 2002), genre: ["Country", "Folk", "Singer-Songwriter"], mood: ["Melancholic", "Dark"], beat: ["No beat", "Slow ballad"], energy: [1, 2] },
  { track: t("Superstition", "Stevie Wonder", "Talking Book", "Soul", 1972), genre: ["Funk", "Soul"], mood: ["Upbeat"], beat: ["Mid-tempo groove"], energy: [3, 4] },
  { track: t("Dynamite", "BTS", "BE", "K-Pop", 2020), genre: ["K-Pop", "Dance-Pop", "Disco", "Pop"], mood: ["Upbeat", "Euphoric"], beat: ["Four-on-the-floor", "Mid-tempo groove"], energy: [4] },
  { track: t("Weightless", "Marconi Union", "Weightless", "Ambient", 2012), genre: ["Ambient", "Chill-Out"], mood: ["Calm"], beat: ["No beat"], energy: [1] },
  { track: t("Blinding Lights", "The Weeknd", "After Hours", "Pop", 2019), genre: ["Synthwave", "Dance-Pop", "Pop"], mood: ["Upbeat", "Euphoric", "Melancholic"], beat: ["Four-on-the-floor"], energy: [4, 5] },
  { track: t("Back in Black", "AC/DC", "Back in Black", "Rock", 1980), genre: ["Hard Rock", "Classic Rock", "Rock"], mood: ["Aggressive", "Upbeat"], beat: ["Rock and live drums"], energy: [4, 5] },
  { track: t("Hotel California", "Eagles", "Hotel California", "Rock", 1976), genre: ["Classic Rock", "Rock"], mood: ["Melancholic", "Dark"], beat: ["Rock and live drums", "Mid-tempo groove"], energy: [3] },
  { track: t("Atemlos durch die Nacht", "Helene Fischer", "Farbenspiel", "Schlager", 2013), genre: ["Schlager"], mood: ["Euphoric", "Upbeat"], beat: ["Four-on-the-floor"], energy: [4, 5] },
  // Made up: Jev cannot know these, so every field must come out unknown.
  { track: t("Velvet Tidepool Static", "Marrow Kinfolk Collective", "Unmarked Tapes Vol. 3", null, null), genre: null, mood: null, beat: null, energy: null, unknown: true },
  { track: t("Lieder aus dem Keller 7", "Quentin Ovrebø & die Nachtfalter", "Kellerband Demo", null, null), genre: null, mood: null, beat: null, energy: null, unknown: true },
  { track: t("Track 04", "Unknown Artist", "Untitled", null, null), genre: null, mood: null, beat: null, energy: null, unknown: true },
];

type Field = "genre" | "mood" | "beat" | "energy";

/** Per-field accuracy. A null label expects null; `null` on a labelled field counts as a miss. */
export function scoreEval(items: EvalItem[], features: JevFeatures[]) {
  const fields: Field[] = ["genre", "mood", "beat", "energy"];
  const tally = Object.fromEntries(fields.map((f) => [f, { correct: 0, total: 0 }])) as Record<Field, { correct: number; total: number }>;
  let unknownCorrect = 0;
  let unknownTotal = 0;
  const rows = items.map((item, i) => {
    const f = features[i];
    const got: Record<Field, string | number | null> = {
      genre: f?.genreRefined ?? null,
      mood: f?.mood ?? null,
      beat: f?.beat ?? null,
      energy: energyLevel(f?.energy),
    };
    const ok: Partial<Record<Field, boolean>> = {};
    for (const field of fields) {
      const want = item[field] as (string | number)[] | null;
      if (want === null && !item.unknown) continue; // not labelled
      const hit = want === null ? got[field] === null : got[field] !== null && want.includes(got[field] as never);
      ok[field] = hit;
      tally[field].total++;
      if (hit) tally[field].correct++;
    }
    if (item.unknown) {
      unknownTotal++;
      if (Object.values(ok).every(Boolean)) unknownCorrect++;
    }
    return { title: item.track.title, artist: item.track.artist, known: f?.known ?? null, confidence: f?.confidence ?? null, got, ok };
  });
  const accuracy = Object.fromEntries(
    fields.map((f) => [f, { ...tally[f], accuracy: tally[f].total ? Math.round((tally[f].correct / tally[f].total) * 100) / 100 : null }])
  );
  return { accuracy, unknownTracks: { correct: unknownCorrect, total: unknownTotal }, rows };
}
