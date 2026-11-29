import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseCandidates,
  isGenreTag,
  genreTags,
  fallbackGenre,
  buildMatchRequest,
  decideMatch,
  fallbackMatch,
  parseOverriddenFields,
  fillableFields,
  planWrite,
  yearOf,
} from "../src/lib/mb-match.ts";
import { validAnswer } from "../src/lib/jev-core.ts";
import { REFINED_GENRES } from "../src/lib/jev-vocab.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/musicbrainz/recording-search-take-on-me.json", import.meta.url), "utf8")
);
const track = { title: "Take On Me", artist: "a-ha", album: "Hunting High and Low", duration: 225.4, year: null };

const choiceAns = (choice, p = 0.9, probabilities = { [choice]: p }) => ({ type: "choice", choice, confidence: p, probabilities });
const noulAns = (p) => ({ type: "noul", noul: p });

test("parseCandidates keeps 5, in MB score order, with earliest year, first listed year and joined artist credit", () => {
  const c = parseCandidates(fixture);
  assert.equal(c.length, 5);
  assert.deepEqual(c.map((x) => x.id.slice(-1)), ["1", "2", "3", "4", "5"]);
  const studio = c[1];
  assert.equal(studio.lengthSeconds, 225);
  // first-release-date 1984-10-19 is earlier than every listed release
  assert.equal(studio.earliestYear, 1984);
  assert.deepEqual(studio.firstRelease, { title: null, date: "1984-10-19" });
  // releases[0] is the 1991 hits compilation: what the old code wrote
  assert.equal(studio.firstListedYear, 1991);
  assert.deepEqual(studio.releaseTitles, ["Headlines and Deadlines: The Hits of a-ha", "Hunting High and Low", "Take On Me"]);
  assert.equal(c[2].artistCredit, "a-ha feat. Alicia Keys");
  assert.equal(c[0].disambiguation, "live, 2017-06-28: Giske, Norway");
  // null length and an invalid "0000" date
  assert.equal(c[3].lengthSeconds, null);
  assert.equal(c[3].earliestYear, null);
  assert.deepEqual(parseCandidates(null), []);
  assert.deepEqual(parseCandidates({ recordings: [{ score: 1 }] }), []);
});

test("earliest release prefers a dated release over first-release-date on the same day", () => {
  const [c] = parseCandidates({
    recordings: [{ id: "x", title: "T", "first-release-date": "1999-05-01", releases: [{ title: "Album", date: "1999-05-01" }, { title: "Later", date: "2003" }] }],
  });
  assert.deepEqual(c.firstRelease, { title: "Album", date: "1999-05-01" });
  assert.equal(c.earliestYear, 1999);
  assert.equal(yearOf("1899"), null);
  assert.equal(yearOf("2026-01"), 2026);
});

test("isGenreTag drops listening history, years, decades, countries, ratings, favourites and the artist name", () => {
  for (const t of ["seen live", "Seen Live", "2017", "1980s", "80s", "'90s", "norwegian", "United Kingdom", "favorites", "my favourites", "5 stars", "8/10", "female vocalists", "covers", "other", "  "]) {
    assert.equal(isGenreTag(t), false, t);
  }
  assert.equal(isGenreTag("a-ha", "a-ha"), false);
  for (const t of ["synth-pop", "new wave", "hip hop", "r&b", "french house", "uk garage", "k-pop", "latin", "2-step", "8-bit", "drum and bass", "soundtrack"]) {
    assert.equal(isGenreTag(t), true, t);
  }
});

test("fallbackGenre is the first remaining tag, title-cased as before; null when only non-genre tags", () => {
  const c = parseCandidates(fixture);
  assert.deepEqual(genreTags(c[1].tags, "a-ha"), ["synth-pop", "new wave"]);
  assert.equal(fallbackGenre(c[1].tags, "a-ha"), "Synth-Pop");
  // old code would have written "Seen Live"
  assert.equal(fallbackGenre(c[0].tags, "a-ha"), null);
  assert.equal(fallbackGenre([]), null);
});

test("fallbackMatch reproduces the pre-Jev behaviour (first candidate, releases[0] year) minus non-genre tags", () => {
  const c = parseCandidates(fixture);
  assert.deepEqual(fallbackMatch(c, "a-ha"), { index: 0, year: 2017, genre: null, reason: "fallback" });
  const studioFirst = parseCandidates({ recordings: [fixture.recordings[1]] });
  assert.deepEqual(fallbackMatch(studioFirst, "a-ha"), { index: 0, year: 1991, genre: "Synth-Pop", reason: "fallback" });
  assert.deepEqual(fallbackMatch([]), { index: null, year: null, genre: null, reason: "no_candidates" });
});

test("buildMatchRequest: track state, candidate state, pick + companion noul, genre choices only for tagged candidates", () => {
  const c = parseCandidates(fixture);
  const { state, questions } = buildMatchRequest(track, c, true);
  assert.deepEqual(state.track, { title: "Take On Me", artist: "a-ha", album: "Hunting High and Low", duration_seconds: 225, year: null });
  assert.equal(state.candidates.c1.length_difference_seconds, 0);
  assert.equal(state.candidates.c0.length_difference_seconds, 3);
  assert.deepEqual(state.candidates.c1.tags, ["synth-pop", "new wave"]);
  assert.deepEqual(state.candidates.c0.tags, []);
  assert.equal(state.candidates.c2.artist_credit, "a-ha feat. Alicia Keys");

  assert.equal(questions.pick.type, "choice");
  assert.deepEqual(Object.keys(questions.pick.criteria), ["c0", "c1", "c2", "c3", "c4", "none"]);
  assert.match(questions.pick.criteria.c1, /`candidates\.c1`/);
  assert.equal(questions.any_match.type, "noul");
  // c0 (only seen live / 2017) and c3 (no tags) get no genre question
  assert.deepEqual(Object.keys(questions).filter((k) => k.startsWith("genre_")), ["genre_c1", "genre_c2", "genre_c4"]);
  const g = questions.genre_c1;
  assert.equal(Object.keys(g.criteria).length, REFINED_GENRES.length + 1);
  assert.ok("none" in g.criteria && "Pop" in g.criteria);
  assert.match(g.instructions, /`candidates\.c1\.tags`/);
  // answers in this shape pass jev-core's validator
  assert.ok(validAnswer(questions.pick, choiceAns("c1")));
  assert.ok(validAnswer(g, choiceAns("Pop")));

  const noGenre = buildMatchRequest(track, c, false).questions;
  assert.deepEqual(Object.keys(noGenre), ["pick", "any_match"]);
});

test("decideMatch writes the picked candidate's earliest year and canonical genre", () => {
  const c = parseCandidates(fixture);
  const d = decideMatch({ pick: choiceAns("c1", 0.85), any_match: noulAns(0.95), genre_c1: choiceAns("Pop", 0.7) }, c);
  assert.deepEqual(d, { index: 1, year: 1984, genre: "Pop", reason: "jev" });
});

test("decideMatch writes nothing for none, a low companion noul, or an unsure pick", () => {
  const c = parseCandidates(fixture);
  const empty = { index: null, year: null, genre: null };
  assert.deepEqual(decideMatch({ pick: choiceAns("none"), any_match: noulAns(0.1) }, c), { ...empty, reason: "jev_none" });
  assert.deepEqual(decideMatch({ pick: choiceAns("c1"), any_match: noulAns(0.3) }, c), { ...empty, reason: "jev_no_match" });
  assert.deepEqual(
    decideMatch({ pick: choiceAns("c1", 0.45, { c1: 0.45, c0: 0.4, none: 0.15 }), any_match: noulAns(0.9) }, c),
    { ...empty, reason: "jev_unsure" }
  );
  assert.deepEqual(decideMatch({ pick: choiceAns("c9"), any_match: noulAns(0.9) }, c), { ...empty, reason: "jev_none" });
  assert.deepEqual(decideMatch({}, []), { ...empty, reason: "no_candidates" });
});

test("decideMatch drops a genre that is none, unsure, or outside REFINED_GENRES, but keeps the year", () => {
  const c = parseCandidates(fixture);
  const base = { pick: choiceAns("c1"), any_match: noulAns(0.9) };
  assert.equal(decideMatch({ ...base, genre_c1: choiceAns("none") }, c).genre, null);
  assert.equal(decideMatch({ ...base, genre_c1: choiceAns("Pop", 0.3) }, c).genre, null);
  assert.equal(decideMatch({ ...base, genre_c1: choiceAns("Seen Live") }, c).genre, null);
  // genre asked for another candidate does not leak into the pick
  assert.equal(decideMatch({ ...base, genre_c2: choiceAns("Pop") }, c).genre, null);
  assert.equal(decideMatch({ ...base, genre_c1: choiceAns("Pop") }, c).year, 1984);
});

test("user_overridden_fields: overridden or filled fields are never written", () => {
  assert.deepEqual([...parseOverriddenFields('["genre","album_artist"]')], ["genre", "album_artist"]);
  assert.equal(parseOverriddenFields("not json").size, 0);
  assert.equal(parseOverriddenFields(null).size, 0);

  const proposed = { year: 1984, genre: "Pop" };
  assert.deepEqual(planWrite({ year: null, genre: null, user_overridden_fields: null }, proposed), proposed);
  // user cleared the genre in the editor: stays empty
  assert.deepEqual(planWrite({ year: null, genre: "", user_overridden_fields: '["genre"]' }, proposed), { year: 1984, genre: null });
  assert.deepEqual(planWrite({ year: 0, genre: null, user_overridden_fields: '["year","genre"]' }, proposed), { year: null, genre: null });
  // already filled (e.g. by an edit during the run)
  assert.deepEqual(planWrite({ year: 1990, genre: "Rock", user_overridden_fields: null }, proposed), { year: null, genre: null });
  assert.deepEqual(fillableFields({ year: 0, genre: "", user_overridden_fields: '["year"]' }), { year: false, genre: true });
});
