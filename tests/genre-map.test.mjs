import test from "node:test";
import assert from "node:assert/strict";
import { splitGenres, genreQuestions, pickGenres } from "../src/lib/genre-map.ts";

const rows = [
  { genre: "House, Dance &Trance", artist: "Benny Benassi" },
  { genre: "R&B / Hip-Hop", artist: "Usher" },
  { genre: "Soundtrack", artist: "Hans Zimmer" },
  { genre: "soundtrack", artist: "John Williams" },
  { genre: "House", artist: "Basement Jaxx" },
  { genre: null, artist: "Nobody" },
  { genre: "Other", artist: "Armin Van Buuren" },
  { genre: "Unknown; Misc", artist: "Someone" },
];

test("splitGenres splits on , ; and ' / ' but keeps R&B, dedupes case-insensitively and drops catch-alls like Other", () => {
  const g = splitGenres(rows);
  assert.deepEqual(g.map((x) => x.name), ["Dance &Trance", "Hip-Hop", "House", "R&B", "Soundtrack"]);
  assert.deepEqual(g.find((x) => x.name === "House").artists, ["Benny Benassi", "Basement Jaxx"]);
  assert.deepEqual(g.find((x) => x.name === "Soundtrack").artists, ["Hans Zimmer", "John Williams"]);
});

test("genreQuestions asks the kind plus one noul per genre, referencing state paths", () => {
  const genres = splitGenres(rows);
  const { state, questions } = genreQuestions("Film-Music", genres);
  assert.equal(state.query, "Film-Music");
  assert.equal(state.genres.g4.name, "Soundtrack");
  assert.equal(Object.keys(questions).length, 1 + genres.length);
  assert.equal(questions.kind.type, "choice");
  assert.equal(questions.g4.type, "noul");
  assert.match(questions.g4.instructions, /`genres\.g4\.name`/);
});

test("pickGenres keeps genres at or above the threshold, best first, only for genre queries", () => {
  const genres = splitGenres(rows);
  const answers = {
    kind: { type: "choice", choice: "genre_or_mood", confidence: 0.9, probabilities: {} },
    g0: { type: "noul", noul: 0.1 },
    g1: { type: "noul", noul: 0.2 },
    g2: { type: "noul", noul: 0.55 },
    g3: { type: "noul", noul: 0.05 },
    g4: { type: "noul", noul: 0.97 },
  };
  assert.deepEqual(pickGenres(answers, genres), { kind: "genre_or_mood", genres: ["Soundtrack", "House"] });
  assert.deepEqual(
    pickGenres({ ...answers, kind: { ...answers.kind, choice: "artist" } }, genres),
    { kind: "artist", genres: [] }
  );
});
