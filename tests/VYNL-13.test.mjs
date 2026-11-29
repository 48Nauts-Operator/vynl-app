import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  EVAL_SAMPLE,
  FEATURE_BATCH_SIZE,
  THRESHOLDS,
  UPSERT_JEV_SQL,
  energyLevel,
  estimateCost,
  featureQuestions,
  readFeatures,
  scoreEval,
  upsertParams,
} from "../src/lib/track-features.ts";
import { familyQuestions, genreParts, readFamilies, soundSummary, topEntries, trackFamily, trackRawGenre } from "../src/lib/taste.ts";
import { BEATS, GENRE_FAMILIES, MOODS, REFINED_GENRES, STYLE_TAGS } from "../src/lib/jev-vocab.ts";
import { validAnswer } from "../src/lib/jev-core.ts";

const track = (id, title = "Song", artist = "Artist") => ({ id, title, artist, album: "Album", genre: "Pop", year: 2000 });

const choiceA = (q, pick, p) => {
  const keys = Object.keys(q.criteria);
  const rest = (1 - p) / (keys.length - 1);
  return { type: "choice", choice: pick, confidence: p, probabilities: Object.fromEntries(keys.map((k) => [k, k === pick ? p : rest])) };
};
const scoreA = (score, confidence) => ({ type: "score", score, confidence, probabilities: { 0: 0.2, 1: 0.2, 2: 0.2, 3: 0.2, 4: 0.2 } });

/** Answers for a batch: per track [known, genre, genreP, mood, moodP, beat, beatP, energyScore, energyConf, danceScore, tagP]. */
function answersFor(batch, specs) {
  const { questions } = featureQuestions(batch);
  const a = {};
  specs.forEach(([known, genre, gp, mood, mp, beat, bp, es, ec, ds, tagP], i) => {
    a[`t${i}_known`] = { type: "noul", noul: known };
    a[`t${i}_genre`] = choiceA(questions[`t${i}_genre`], genre, gp);
    a[`t${i}_mood`] = choiceA(questions[`t${i}_mood`], mood, mp);
    a[`t${i}_beat`] = choiceA(questions[`t${i}_beat`], beat, bp);
    a[`t${i}_energy`] = scoreA(es, ec);
    a[`t${i}_dance`] = scoreA(ds, ec);
    STYLE_TAGS.forEach((_, s) => (a[`t${i}_s${s}`] = { type: "noul", noul: s === 0 ? tagP : 0.1 }));
  });
  for (const [id, q] of Object.entries(questions)) assert.ok(validAnswer(q, a[id]), `fixture answer ${id} must be valid`);
  return a;
}

test("featureQuestions: 6 + one Noul per style tag for each track, state paths exist, unknown offered", () => {
  const batch = [track(1), track(2)];
  const { state, questions } = featureQuestions(batch);
  assert.equal(Object.keys(questions).length, batch.length * (6 + STYLE_TAGS.length));
  assert.equal(state.tracks.t1.title, "Song");
  assert.match(questions.t1_genre.instructions, /`tracks\.t1\.title` by `tracks\.t1\.artist`/);
  assert.ok("unknown" in questions.t0_genre.criteria && "unknown" in questions.t0_mood.criteria && "unknown" in questions.t0_beat.criteria);
  assert.deepEqual(Object.keys(questions.t0_genre.criteria).slice(0, -1), [...REFINED_GENRES]);
  assert.deepEqual(Object.keys(questions.t0_beat.criteria).slice(0, -1), [...BEATS]);
  assert.equal(questions.t0_energy.criteria.length, 5);
  assert.ok(!JSON.stringify(questions).match(/bpm|key/i), "BPM and key stay out of Jev");
});

test("readFeatures: confident answers are kept, unsure ones and unknown tracks come out null", () => {
  const batch = [track(10), track(11), track(12)];
  const answers = answersFor(batch, [
    [0.95, "House", 0.8, "Euphoric", 0.7, "Four-on-the-floor", 0.9, 3.2, 0.8, 3.6, 0.9],
    [0.9, "Trap", 0.3, "unknown", 0.9, "Hip-hop and trap", 0.45, 2.0, 0.3, 1.0, 0.69],
    [0.2, "Pop", 0.9, "Upbeat", 0.9, "Mid-tempo groove", 0.9, 4, 0.9, 4, 0.99],
  ]);
  const [a, b, c] = readFeatures(answers, batch);
  assert.equal(a.trackId, 10);
  assert.equal(a.genreRefined, "House");
  assert.equal(a.mood, "Euphoric");
  assert.equal(a.beat, "Four-on-the-floor");
  assert.equal(a.energy, 0.75, "score 3.2 -> level 4 -> stored (4-1)/4");
  assert.equal(a.danceability, 0.9);
  assert.deepEqual(a.styleTags, [STYLE_TAGS[0]]);
  assert.ok(a.confidence > 0.7 && a.confidence <= 1);

  assert.equal(b.genreRefined, null, `genre p 0.3 < ${THRESHOLDS.genre}`);
  assert.equal(b.mood, null, "unknown option -> null");
  assert.equal(b.beat, null, `beat p 0.45 < ${THRESHOLDS.beat}`);
  assert.equal(b.energy, null, "score confidence 0.3 -> null");
  assert.deepEqual(b.styleTags, [], "tag p 0.69 < 0.7");

  assert.deepEqual(
    { e: c.energy, d: c.danceability, g: c.genreRefined, m: c.mood, b: c.beat, t: c.styleTags },
    { e: null, d: null, g: null, m: null, b: null, t: [] },
    "Jev does not know the track: everything unknown"
  );
  assert.ok(c.confidence < 0.2, "confidence carries the low known probability");
});

test("energyLevel maps stored energy back to 1..5", () => {
  assert.deepEqual([0, 0.25, 0.5, 0.75, 1, null].map(energyLevel), [1, 2, 3, 4, 5, null]);
});

test("estimateCost: ~15k tracks cost about a dollar", () => {
  const sample = Array.from({ length: 20 }, (_, i) => track(i, `A typical song title ${i}`, "Some Artist Name"));
  const est = estimateCost(15000, sample);
  assert.equal(est.requests, Math.ceil(15000 / FEATURE_BATCH_SIZE));
  assert.ok(est.estimatedUsd > 0.3 && est.estimatedUsd < 3, `estimate ${est.estimatedUsd}`);
  assert.match(est.assumption, /per million input tokens/);
  assert.equal(estimateCost(0, []).estimatedUsd, 0);
});

test("UPSERT_JEV_SQL never touches audio or manual rows, keeps LLM bpm/key, never deletes", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE tracks (id INTEGER PRIMARY KEY);
    CREATE TABLE track_audio_features (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      track_id INTEGER NOT NULL UNIQUE REFERENCES tracks(id) ON DELETE CASCADE,
      bpm REAL, energy REAL, danceability REAL, key TEXT, camelot TEXT, genre_refined TEXT, style_tags TEXT,
      analysis_method TEXT NOT NULL DEFAULT 'llm', confidence REAL DEFAULT 0.5, analyzed_at TEXT DEFAULT (datetime('now')),
      mood TEXT, beat TEXT);
    INSERT INTO tracks (id) VALUES (1), (2), (3), (4);
    INSERT INTO track_audio_features (track_id, bpm, energy, key, genre_refined, analysis_method) VALUES
      (1, 120, 0.9, 'A minor', 'Audio Genre', 'audio'),
      (2, 98, 0.1, 'C major', 'Manual Genre', 'manual'),
      (3, 128, 0.5, 'F minor', 'Philly Soul', 'llm');`);
  const f = (trackId) => ({ trackId, energy: 0.25, danceability: 0.4, genreRefined: "Soul", mood: "Calm", beat: "Slow ballad", styleTags: ["chill"], confidence: 0.8, known: 0.9 });
  const stmt = db.prepare(UPSERT_JEV_SQL);
  const changes = [1, 2, 3, 4].map((id) => Number(stmt.run(...upsertParams(f(id))).changes));
  assert.deepEqual(changes, [0, 0, 1, 1]);
  const rows = db.prepare("SELECT * FROM track_audio_features ORDER BY track_id").all();
  assert.equal(rows.length, 4);
  assert.deepEqual([rows[0].analysis_method, rows[0].energy, rows[0].genre_refined], ["audio", 0.9, "Audio Genre"]);
  assert.deepEqual([rows[1].analysis_method, rows[1].energy, rows[1].genre_refined], ["manual", 0.1, "Manual Genre"]);
  assert.deepEqual(
    [rows[2].analysis_method, rows[2].bpm, rows[2].key, rows[2].genre_refined, rows[2].mood, rows[2].confidence],
    ["jev", 128, "F minor", "Soul", "Calm", 0.8]
  );
  assert.deepEqual([rows[3].analysis_method, rows[3].bpm, rows[3].style_tags, rows[3].beat], ["jev", null, '["chill"]', "Slow ballad"]);
});

test("EVAL_SAMPLE uses the fixed vocabularies and includes made-up tracks", () => {
  assert.ok(EVAL_SAMPLE.length >= 20);
  assert.ok(EVAL_SAMPLE.filter((i) => i.unknown).length >= 2);
  for (const i of EVAL_SAMPLE) {
    for (const g of i.genre ?? []) assert.ok(REFINED_GENRES.includes(g), g);
    for (const m of i.mood ?? []) assert.ok(MOODS.includes(m), m);
    for (const b of i.beat ?? []) assert.ok(BEATS.includes(b), b);
    for (const e of i.energy ?? []) assert.ok(e >= 1 && e <= 5);
  }
});

test("scoreEval: per-field accuracy, unknown tracks must be all null", () => {
  const items = [EVAL_SAMPLE[0], EVAL_SAMPLE.find((i) => i.unknown)];
  const perfect = [
    { trackId: -1, energy: 1, danceability: 0.5, genreRefined: "Alternative", mood: "Aggressive", beat: "Rock and live drums", styleTags: [], confidence: 0.9, known: 0.95 },
    { trackId: -2, energy: null, danceability: null, genreRefined: null, mood: null, beat: null, styleTags: [], confidence: 0.05, known: 0.1 },
  ];
  const r = scoreEval(items, perfect);
  assert.deepEqual(r.accuracy.genre, { correct: 2, total: 2, accuracy: 1 });
  assert.deepEqual(r.unknownTracks, { correct: 1, total: 1 });
  const guessed = [{ ...perfect[0], mood: "Calm" }, { ...perfect[1], genreRefined: "Pop" }];
  const r2 = scoreEval(items, guessed);
  assert.equal(r2.accuracy.mood.accuracy, 0.5);
  assert.equal(r2.accuracy.genre.accuracy, 0.5);
  assert.deepEqual(r2.unknownTracks, { correct: 0, total: 1 });
});

// ---------- VYNL-23 taste ----------

test("genreParts keeps the raw order and drops catch-alls", () => {
  assert.deepEqual(genreParts("R&B, Pop, Hip-Hop"), ["R&B", "Pop", "Hip-Hop"]);
  assert.deepEqual(genreParts("Other; Misc"), []);
  assert.equal(trackRawGenre("R&B, Pop"), "R&B");
  assert.equal(trackRawGenre("Other"), "Other");
  assert.equal(trackRawGenre(null), null);
});

test("familyQuestions + readFamilies + trackFamily: majority family, first part on a tie, unsure -> Other", () => {
  const genres = [
    { name: "Hip-Hop", artists: ["Nas"] },
    { name: "Pop", artists: ["Madonna"] },
    { name: "R&B", artists: ["Usher"] },
    { name: "Weird", artists: ["X"] },
  ];
  const { state, questions } = familyQuestions(genres);
  assert.equal(state.genres.g2.name, "R&B");
  assert.deepEqual(Object.keys(questions.g0.criteria), [...GENRE_FAMILIES]);
  const answers = {
    g0: choiceA(questions.g0, "Hip-Hop & R&B", 0.9),
    g1: choiceA(questions.g1, "Pop", 0.9),
    g2: choiceA(questions.g2, "Hip-Hop & R&B", 0.8),
    g3: choiceA(questions.g3, "Rock", 0.2),
  };
  const map = readFamilies(answers, genres);
  assert.equal(map.get("weird"), "Other");
  assert.equal(trackFamily("R&B, Pop, Hip-Hop", map), "Hip-Hop & R&B");
  assert.equal(trackFamily("Pop, Hip-Hop", map), "Pop");
  assert.equal(trackFamily("Unknown", map), "Other");
  assert.equal(trackFamily("", map), null);
});

test("topEntries: at most 8, Other last holding the rest, shares sum to 1", () => {
  const m = new Map(Object.entries({ A: 50, B: 40, C: 30, D: 20, E: 10, F: 9, G: 8, H: 7, I: 6, Other: 5 }));
  const e = topEntries(m);
  assert.equal(e.length, 8);
  assert.deepEqual(e.map((x) => x.name), ["A", "B", "C", "D", "E", "F", "G", "Other"]);
  assert.equal(e[7].plays, 7 + 6 + 5);
  assert.ok(Math.abs(e.reduce((s, x) => s + x.share, 0) - 1) < 0.001);
  assert.deepEqual(topEntries(new Map([["Other", 3], ["Pop", 1]])).map((x) => x.name), ["Pop", "Other"]);
  assert.deepEqual(topEntries(new Map()), []);
});

test("soundSummary: 5 energy levels, play-weighted moods and beats, summary line", () => {
  const s = soundSummary(
    [
      { plays: 10, energy: 0.75, mood: "Upbeat", beat: "Mid-tempo groove" },
      { plays: 5, energy: 0.5, mood: "Dark", beat: "Mid-tempo groove" },
      { plays: 3, energy: null, mood: "Calm", beat: "No beat" },
      { plays: 2, energy: 1, mood: null, beat: null },
    ],
    "Hip-Hop & R&B"
  );
  assert.equal(s.tracks, 3);
  assert.equal(s.plays, 17);
  assert.deepEqual(s.energy.map((x) => x.plays), [0, 0, 5, 10, 2]);
  assert.equal(s.energy[0].label, "Very calm");
  assert.equal(s.energyAverage, Math.round(((3 * 5 + 4 * 10 + 5 * 2) / 17) * 10) / 10);
  assert.deepEqual(s.moods.map((x) => x.name), ["Upbeat", "Dark"]);
  assert.deepEqual(s.beats, [{ name: "Mid-tempo groove", plays: 15, share: 1 }]);
  assert.equal(s.summary, "Mostly Hip-Hop & R&B: mid-tempo groove, upbeat");
  assert.equal(soundSummary([{ plays: 4, energy: null, mood: "Calm", beat: null }], "Pop"), null);
});

test("UPSERT_JEV_SQL: an unknown Jev answer keeps the stored LLM value instead of erasing it", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE track_audio_features (
      id INTEGER PRIMARY KEY AUTOINCREMENT, track_id INTEGER NOT NULL UNIQUE,
      bpm REAL, energy REAL, danceability REAL, key TEXT, camelot TEXT, genre_refined TEXT, style_tags TEXT,
      analysis_method TEXT NOT NULL DEFAULT 'llm', confidence REAL DEFAULT 0.5, analyzed_at TEXT, mood TEXT, beat TEXT);
    INSERT INTO track_audio_features (track_id, bpm, energy, danceability, genre_refined, style_tags, analysis_method)
      VALUES (1, 124, 0.8, 0.7, 'House', '["party"]', 'llm');`);
  const unknown = { trackId: 1, energy: null, danceability: null, genreRefined: null, mood: null, beat: null, styleTags: [], confidence: 0.1, known: 0.1 };
  db.prepare(UPSERT_JEV_SQL).run(...upsertParams(unknown));
  const r = db.prepare("SELECT * FROM track_audio_features").get();
  assert.deepEqual([r.bpm, r.energy, r.danceability, r.genre_refined, r.style_tags], [124, 0.8, 0.7, "House", '["party"]']);
});
