import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  normalize,
  normalizeArtist,
  versionTags,
  titleRelation,
  classifySeed,
  verifyQuestions,
  decideItem,
  batches,
  ACCEPT_THRESHOLD,
} from "../src/lib/match-verify.ts";

/** Build a MatchIndex the way spotify-matcher's buildTrackIndex does. */
function indexOf(rows) {
  const byIsrc = new Map();
  const allTracks = rows.map((r) => {
    if (r.isrc) byIsrc.set(r.isrc.toUpperCase(), r.id);
    return { ...r, normalizedArtist: normalizeArtist(r.artist), normalizedTitle: normalize(r.title) };
  });
  return { byIsrc, allTracks };
}

/** A confident Jev: picks c0 with p, says "same recording" with p. */
const confident = (i, p = 0.97) => ({
  [`w${i}_pick`]: { type: "choice", choice: "c0", confidence: p, probabilities: { c0: p, none: 1 - p } },
  [`w${i}_c0`]: { type: "noul", noul: p },
});

function itemFor(seed, rows) {
  const c = classifySeed(seed, indexOf(rows));
  assert.equal(c.kind, "candidates", `expected candidates, got ${c.kind}`);
  return { id: 1, seed, candidates: c.candidates };
}

test("the old matcher's blind spots: normalize strips (Live)/(Remix), and 'Love' is a substring of 'Lovely Day'", () => {
  assert.equal(normalize("Song (Live)"), normalize("Song"));
  assert.equal(normalize("Song (Remix)"), normalize("Song"));
  assert.ok(normalize("Lovely Day").includes(normalize("Love")));
  assert.equal(titleRelation("love", "lovely day"), "partial");
  assert.equal(titleRelation("bohemian rhapsody", "bohemian rhapsody - remastered 2011"), "word");
});

test("versionTags reads only bracketed parts and ' - ' suffixes", () => {
  assert.deepEqual(versionTags("Song (Live at Wembley)"), ["live"]);
  assert.deepEqual(versionTags("Song [Extended Mix]"), ["remix"]);
  assert.deepEqual(versionTags("Song - Acoustic Version"), ["acoustic"]);
  assert.deepEqual(versionTags("Live Forever"), []);
  assert.deepEqual(versionTags("Song - 2011 Remaster"), []);
  assert.deepEqual(versionTags("Song (feat. X)"), []);
});

test("ISRC and strict exact match stay first", () => {
  const rows = [
    { id: 7, artist: "Bill Withers", title: "Lovely Day", isrc: "USSM17700373" },
    { id: 8, artist: "Bill Withers", title: "Ain't No Sunshine" },
  ];
  assert.deepEqual(classifySeed({ artist: "x", title: "y", isrc: "ussm17700373" }, indexOf(rows)), { kind: "isrc", trackId: 7 });
  assert.deepEqual(classifySeed({ artist: "Bill Withers", title: "Ain't No Sunshine" }, indexOf(rows)), { kind: "exact", trackId: 8 });
  // Studio and live cut share a normalized key; exact picks the one with the same version.
  const both = [
    { id: 1, artist: "Nirvana", title: "Lithium" },
    { id: 2, artist: "Nirvana", title: "Lithium (Live)" },
  ];
  assert.deepEqual(classifySeed({ artist: "Nirvana", title: "Lithium" }, indexOf(both)), { kind: "exact", trackId: 1 });
  assert.deepEqual(classifySeed({ artist: "Nirvana", title: "Lithium (Live)" }, indexOf(both)), { kind: "exact", trackId: 2 });
});

test("'Love' vs 'Lovely Day': even a confident Jev only reaches review, never accept", () => {
  const item = itemFor({ artist: "Bill Withers", title: "Love" }, [{ id: 7, artist: "Bill Withers", title: "Lovely Day" }]);
  assert.equal(item.candidates[0].relation, "partial");
  const d = decideItem(confident(0), 0, item);
  assert.equal(d.outcome, "review");
  assert.match(d.reason, /partly/);
});

test("live vs studio: not an exact match, and a confident Jev only reaches review", () => {
  const item = itemFor({ artist: "Nirvana", title: "Lithium" }, [{ id: 3, artist: "Nirvana", title: "Lithium (Live)" }]);
  assert.equal(item.candidates[0].versionDiffers, true);
  const d = decideItem(confident(0), 0, item);
  assert.equal(d.outcome, "review");
  assert.match(d.reason, /wanted: original, local: live/);
});

test("remix vs original (both directions) goes to review at best", () => {
  const a = itemFor({ artist: "Daft Punk", title: "One More Time" }, [{ id: 4, artist: "Daft Punk", title: "One More Time (Remix)" }]);
  assert.equal(decideItem(confident(0), 0, a).outcome, "review");
  const b = itemFor({ artist: "Daft Punk", title: "One More Time - Romanthony Remix" }, [{ id: 5, artist: "Daft Punk", title: "One More Time" }]);
  assert.equal(decideItem(confident(0), 0, b).outcome, "review");
});

test("a remaster dash-suffix with a confident Jev auto-accepts", () => {
  const item = itemFor({ artist: "Queen", title: "Bohemian Rhapsody - Remastered 2011" }, [{ id: 9, artist: "Queen", title: "Bohemian Rhapsody" }]);
  const d = decideItem(confident(0), 0, item);
  assert.equal(d.outcome, "accept");
  assert.equal(d.candidate, 0);
  assert.ok(d.score >= ACCEPT_THRESHOLD);
});

test("Jev picks none, or is unsure, or says not the same recording: the wish stays pending", () => {
  const item = itemFor({ artist: "Queen", title: "Bohemian Rhapsody - Remastered 2011" }, [{ id: 9, artist: "Queen", title: "Bohemian Rhapsody" }]);
  const none = { w0_pick: { type: "choice", choice: "none", confidence: 0.8, probabilities: { c0: 0.2, none: 0.8 } }, w0_c0: { type: "noul", noul: 0.2 } };
  assert.equal(decideItem(none, 0, item).outcome, "reject");
  const unsure = { w0_pick: { type: "choice", choice: "c0", confidence: 0.6, probabilities: { c0: 0.6, none: 0.4 } }, w0_c0: { type: "noul", noul: 0.9 } };
  assert.equal(decideItem(unsure, 0, item).outcome, "review");
  const notSame = { w0_pick: { type: "choice", choice: "c0", confidence: 0.9, probabilities: { c0: 0.9, none: 0.1 } }, w0_c0: { type: "noul", noul: 0.1 } };
  assert.equal(decideItem(notSame, 0, item).outcome, "reject");
  assert.equal(decideItem({}, 0, item).outcome, "reject");
});

test("verifyQuestions: one choice with a none option plus one noul per candidate, state paths exist", () => {
  const item = itemFor({ artist: "Nirvana", title: "Lithium" }, [
    { id: 3, artist: "Nirvana", title: "Lithium (Live)", album: "Unplugged", duration: 260 },
    { id: 4, artist: "Nirvana", title: "Lithium - Demo" },
  ]);
  const { state, questions } = verifyQuestions([item]);
  assert.deepEqual(Object.keys(questions).sort(), ["w0_c0", "w0_c1", "w0_pick"]);
  assert.deepEqual(Object.keys(questions.w0_pick.criteria).sort(), ["c0", "c1", "none"]);
  assert.equal(questions.w0_c0.type, "noul");
  assert.match(questions.w0_c0.instructions, /`wishes\.w0\.candidates\.c0`/);
  assert.equal(state.wishes.w0.wanted.title, "Lithium");
  assert.equal(state.wishes.w0.candidates.c0.duration_seconds, 260);
});

test("batches of at most 8 items", () => {
  const b = batches(Array.from({ length: 20 }, (_, i) => i));
  assert.deepEqual(b.map((x) => x.length), [8, 8, 4]);
});

test("the VYNL-14 table block in db/index.ts creates a working table", () => {
  const src = readFileSync(new URL("../src/lib/db/index.ts", import.meta.url), "utf8");
  const block = src.split("// VYNL-14:")[1].match(/sqlite\.exec\(`([\s\S]*?)`\);/)[1];
  const db = new DatabaseSync(":memory:");
  db.exec(block);
  db.exec(block); // idempotent
  db.prepare("INSERT INTO wishlist_match_reviews (wishlist_id, local_track_id, score) VALUES (1, 2, 0.7)").run();
  const row = db.prepare("SELECT * FROM wishlist_match_reviews").get();
  assert.equal(row.status, "open");
  assert.equal(row.decided_by, "jev");
  db.close();
});
