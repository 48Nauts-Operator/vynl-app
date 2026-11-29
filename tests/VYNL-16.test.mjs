import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { splitGenres, genreQuestions, pickGenres } from "../src/lib/genre-map.ts";
import {
  EMPTY_PROFILE,
  chunkQuestions,
  discoverSampleSql,
  fitQuestions,
  genreMatchSql,
  moodPoolSql,
  moodProfileQuestions,
  pickFittingTracks,
  pickMoodProfile,
} from "../src/lib/mood-pool.ts";
import { STYLE_TAGS, REFINED_GENRES } from "../src/lib/jev-vocab.ts";

// Fixture library: 60 tracks that do not fit a rainy Sunday, 10 that do.
// "fits" marks the tracks a rainy-Sunday playlist should draw from.
const LIBRARY = [];
let nextId = 1;
const add = (genre, n, extra = {}) => {
  for (let i = 0; i < n; i++) LIBRARY.push({ id: nextId++, title: `${genre} song ${i}`, artist: `${genre} Artist ${i % 3}`, genre, ...extra });
};
add("Rock", 15);
add("Metal", 10);
add("House", 15);
add("Hip-Hop", 10);
add("Pop", 10);
add("Jazz", 4, { fits: true });
add("Ambient", 3, { fits: true });
add("Singer-Songwriter", 2, { fits: true });
add("Soundtrack", 5);
// A Pop track that Jev analysis (VYNL-13) tagged as calm and acoustic: matches via features only.
LIBRARY.push({ id: nextId++, title: "Quiet Pop", artist: "Soft Singer", genre: "Pop", fits: true,
  features: { energy: 0.25, mood: "Melancholic", style_tags: JSON.stringify(["chill", "acoustic"]) } });
// A Rock track with only a calm energy value: energy alone must not pull it into the pool.
LIBRARY.push({ id: nextId++, title: "Slow Rock", artist: "Rock Artist 9", genre: "Rock",
  features: { energy: 0.25, mood: null, style_tags: null } });

function fixtureDb(withFeatures = true) {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE tracks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, genre TEXT, year INTEGER);
    CREATE TABLE track_audio_features (id INTEGER PRIMARY KEY AUTOINCREMENT, track_id INTEGER NOT NULL UNIQUE,
      bpm REAL, energy REAL, mood TEXT, beat TEXT, genre_refined TEXT, style_tags TEXT);`);
  const ins = db.prepare("INSERT INTO tracks (id, title, artist, genre, year) VALUES (?, ?, ?, ?, NULL)");
  const feat = db.prepare("INSERT INTO track_audio_features (track_id, energy, mood, style_tags) VALUES (?, ?, ?, ?)");
  for (const t of LIBRARY) {
    ins.run(t.id, t.title, t.artist, t.genre);
    if (withFeatures && t.features) feat.run(t.id, t.features.energy, t.features.mood, t.features.style_tags);
  }
  return db;
}

const fitting = new Set(LIBRARY.filter((t) => t.fits).map((t) => t.id));
const noul = (p) => ({ type: "noul", noul: p });
const choiceAns = (c, p) => ({ type: "choice", choice: c, confidence: p, probabilities: { [c]: p } });

// What Jev would answer for "rainy sunday" (stubbed: the test checks the code around Jev, not Jev).
function rainySundayGenres() {
  const genres = splitGenres(LIBRARY);
  const { questions } = genreQuestions("rainy sunday", genres);
  const like = { Jazz: 0.8, Ambient: 0.85, "Singer-Songwriter": 0.7 };
  const answers = { kind: choiceAns("genre_or_mood", 0.7) };
  genres.forEach((g, i) => (answers[`g${i}`] = noul(like[g.name] ?? 0.1)));
  assert.equal(Object.keys(questions).length, Object.keys(answers).length);
  return pickGenres(answers, genres).genres;
}

function rainySundayProfile() {
  const { questions } = moodProfileQuestions("rainy sunday");
  const tagP = { chill: 0.85, melancholic: 0.75, acoustic: 0.7, dreamy: 0.62 };
  const rgP = { Jazz: 0.7, Ambient: 0.8, "Lo-Fi": 0.75 };
  const answers = { mood: choiceAns("Melancholic", 0.55), energy: choiceAns("Calm", 0.6), beat: choiceAns("none", 0.5) };
  STYLE_TAGS.forEach((t, i) => (answers[`tag${i}`] = noul(tagP[t] ?? 0.1)));
  REFINED_GENRES.forEach((g, i) => (answers[`rg${i}`] = noul(rgP[g] ?? 0.05)));
  assert.deepEqual(Object.keys(answers).sort(), Object.keys(questions).sort());
  return pickMoodProfile(answers);
}

test("rainy sunday: the mood profile reads mood, energy range and tags; 'none' beat stays open", () => {
  const p = rainySundayProfile();
  assert.equal(p.mood, "Melancholic");
  assert.equal(p.beat, null);
  assert.deepEqual(p.energy, [0, 0.5]);
  assert.deepEqual(p.styleTags, ["chill", "melancholic", "acoustic", "dreamy"]);
  assert.deepEqual(p.refinedGenres, ["Ambient", "Lo-Fi", "Jazz"]);
});

test("rainy sunday: the SQL pool holds only relevant tracks (genre map + features), not random ones", () => {
  const db = fixtureDb();
  const genres = rainySundayGenres();
  assert.deepEqual(genres, ["Ambient", "Jazz", "Singer-Songwriter"]);
  const q = moodPoolSql(genres, rainySundayProfile());
  const pool = db.prepare(q.text).all(...q.params);
  assert.deepEqual(new Set(pool.map((t) => t.id)), fitting, "pool = exactly the fitting tracks");
  assert.ok(pool.some((t) => t.title === "Quiet Pop"), "feature-only match is in");
  assert.ok(!pool.some((t) => t.title === "Slow Rock"), "energy alone does not qualify");
});

test("rainy sunday without any audio features still narrows by the genre map", () => {
  const db = fixtureDb(false);
  const q = moodPoolSql(rainySundayGenres(), rainySundayProfile());
  const ids = new Set(db.prepare(q.text).all(...q.params).map((t) => t.id));
  assert.equal(ids.size, 9);
  for (const id of ids) assert.ok(fitting.has(id));
});

test("rainy sunday: scored candidates give a playlist drawn only from the pool's best fits", () => {
  const db = fixtureDb();
  const q = moodPoolSql(rainySundayGenres(), rainySundayProfile());
  const pool = db.prepare(q.text).all(...q.params);
  const { state, questions } = fitQuestions("rainy sunday", pool);
  assert.deepEqual(state, { request: "rainy sunday" });
  assert.equal(Object.keys(questions).length, pool.length);
  const quiet = pool.find((t) => t.title === "Quiet Pop");
  assert.match(questions[`t${quiet.id}`].instructions, /mood Melancholic; energy calm; tags chill, acoustic/);
  // Jev stub: jazz and ambient fit well, singer-songwriter so-so, one Jazz track not at all.
  const answers = {};
  for (const t of pool) answers[`t${t.id}`] = noul(t.title === "Jazz song 3" ? 0.2 : t.genre === "Singer-Songwriter" ? 0.55 : 0.9);
  const picked = pickFittingTracks(answers, pool, 20);
  assert.equal(picked.length, 9);
  for (const id of picked) assert.ok(fitting.has(id));
  assert.ok(!picked.includes(LIBRARY.find((t) => t.title === "Jazz song 3").id));
  assert.deepEqual(pickFittingTracks(answers, pool, 3).length, 3);
});

test("nothing to match on (Jev off or no answers) gives no pool, so the caller keeps today's behaviour", () => {
  assert.equal(moodPoolSql([], EMPTY_PROFILE), null);
  // energy or beat alone are not enough either
  assert.equal(moodPoolSql([], { ...EMPTY_PROFILE, energy: [0, 0.5], beat: "Slow ballad" }), null);
});

test("500 candidates are split into requests that stay well under Jev's 64k-token limit", () => {
  const pool = Array.from({ length: 500 }, (_, i) => ({
    id: i + 1, title: `A fairly long track title number ${i} (Extended Remix)`, artist: "Some Artist feat. Another Artist",
    genre: "Electronic, Dance", year: 1999, energy: 0.5, mood: "Upbeat", beat: null, genreRefined: "House",
    styleTags: JSON.stringify(["groovy", "party", "late-night"]),
  }));
  const { state, questions } = fitQuestions("friday night pre-party", pool);
  const chunks = chunkQuestions(questions);
  assert.ok(chunks.length >= 1 && chunks.length <= 3);
  const ids = chunks.flatMap((c) => Object.keys(c));
  assert.equal(new Set(ids).size, 500);
  for (const c of chunks) {
    const body = JSON.stringify({ model: "jev-latest", state, questions: c });
    assert.ok(body.length / 4 < 40_000, `request ~${Math.round(body.length / 4)} tokens`);
  }
  // a single huge question still goes out on its own
  assert.equal(chunkQuestions({ a: { type: "noul", instructions: "x".repeat(200) } }, 10).length, 1);
});

test("VYNL-12: a DJ request mapped to Soundtrack selects exactly the Soundtrack tracks", () => {
  const db = fixtureDb();
  const m = genreMatchSql(["Soundtrack"], "genre");
  const ids = db.prepare(`SELECT id FROM tracks WHERE ${m.text}`).all(...m.params).map((r) => r.id);
  assert.deepEqual(ids, LIBRARY.filter((t) => t.genre === "Soundtrack").map((t) => t.id));
  // LIKE wildcards in a genre are literal
  assert.deepEqual(genreMatchSql(["100%_x"], "genre").params, ["%100\\%\\_x%"]);
});

test("VYNL-12: Discover samples come from the mapped genres, calmest first for a low energy slider", () => {
  const db = fixtureDb();
  db.prepare("INSERT INTO track_audio_features (track_id, energy, bpm) VALUES (?, ?, ?)").run(
    LIBRARY.find((t) => t.title === "House song 0").id, 0.9, 128);
  db.prepare("INSERT INTO track_audio_features (track_id, energy, bpm) VALUES (?, ?, ?)").run(
    LIBRARY.find((t) => t.title === "House song 1").id, 0.05, 90);
  const q = discoverSampleSql(["House"], 3, 1);
  const rows = db.prepare(q.text).all(...q.params);
  assert.equal(rows.length, 15);
  const houseIds = new Set(LIBRARY.filter((t) => t.genre === "House").map((t) => t.id));
  for (const r of rows) assert.ok(houseIds.has(r.id));
  assert.equal(rows[0].id, LIBRARY.find((t) => t.title === "House song 1").id);
  assert.equal(rows.at(-1).id, LIBRARY.find((t) => t.title === "House song 0").id);
});
