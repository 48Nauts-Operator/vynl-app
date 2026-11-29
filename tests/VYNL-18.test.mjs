import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerHooks } from "node:module";
import { resolve } from "./helpers/vynl-alias-hooks.mjs";

// Real src/lib/duplicates.ts + delete-service.ts over a node:sqlite copy of the schema.
registerHooks({ resolve });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vynl-18-"));
process.env.VYNL_FIRESTORAGE_ROOT = path.join(tmp, "firestorage");
const { raw } = await import("./helpers/test-db.mjs");
const { removeDuplicates, findDuplicates } = await import("../src/lib/duplicates.ts");
const { deleteService } = await import("../src/lib/delete-service.ts");
const nd = await import("../src/lib/near-duplicates.ts");
const review = await import("../src/lib/duplicate-review.ts");
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const lib = path.join(tmp, "music");
fs.mkdirSync(path.join(lib, "Artist", "Album"), { recursive: true });
function addTrack({ title, artist = "Artist", album = "Album", format, file, duration = 200, bytes = "audio", isrc = null }) {
  const filePath = path.join(lib, "Artist", "Album", file);
  if (bytes !== null) fs.writeFileSync(filePath, bytes);
  const r = raw
    .prepare(`INSERT INTO tracks (title, artist, album, duration, file_path, file_size, format, isrc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(title, artist, album, duration, filePath, bytes === null ? 0 : bytes.length, format, isrc);
  return { id: Number(r.lastInsertRowid), filePath };
}

test("VYNL-9: dryRun=false moves the lower-quality copy to FireStorage instead of deleting it, and restore brings it back", () => {
  const keep = addTrack({ title: "Song", format: "FLAC", file: "01 Song.flac", bytes: "flac-bytes-longer" });
  const dup = addTrack({ title: "song ", format: "MP3", file: "01 Song.mp3", bytes: "mp3-bytes" });
  const pl = raw.prepare(`INSERT INTO playlists (name) VALUES ('Mix')`).run();
  raw.prepare(`INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, 0)`).run(pl.lastInsertRowid, dup.id);
  raw.prepare(`INSERT INTO track_ratings (track_id, rating) VALUES (?, 4)`).run(dup.id);

  assert.equal(findDuplicates().duplicateSets.length, 1);

  const dry = removeDuplicates(true);
  assert.equal(dry.filesRemoved, 1);
  assert.ok(fs.existsSync(dup.filePath), "dry run leaves the file");
  assert.equal(raw.prepare(`SELECT COUNT(*) AS n FROM firestorage_entries`).get().n, 0);

  const res = removeDuplicates(false);
  assert.deepEqual(res.errors, []);
  assert.equal(res.filesRemoved, 1);
  assert.ok(fs.existsSync(keep.filePath), "best copy kept");
  assert.ok(!fs.existsSync(dup.filePath), "duplicate left the library");
  assert.equal(raw.prepare(`SELECT COUNT(*) AS n FROM tracks WHERE id = ?`).get(dup.id).n, 0);
  assert.equal(raw.prepare(`SELECT COUNT(*) AS n FROM playlist_tracks WHERE track_id = ?`).get(dup.id).n, 0);

  const entry = raw.prepare(`SELECT * FROM firestorage_entries`).get();
  assert.equal(entry.origin_action, "duplicate_clean");
  assert.equal(entry.status, "held");
  assert.equal(entry.origin_path, dup.filePath);
  const held = path.join(entry.storage_path, "files", "01 Song.mp3");
  assert.equal(fs.readFileSync(held, "utf8"), "mp3-bytes", "file moved, not deleted");
  const snap = JSON.parse(entry.snapshot_json);
  assert.deepEqual(snap.map((r) => r.table).sort(), ["playlist_tracks", "track_ratings", "tracks"]);
  assert.equal(snap[0].table, "tracks", "parent row first so restore satisfies foreign keys");
  assert.equal(raw.prepare(`SELECT result FROM destructive_actions WHERE firestorage_entry_id = ?`).get(entry.id).result, "success");

  const restored = deleteService.restore(entry.id);
  assert.deepEqual(restored.warnings, []);
  assert.equal(fs.readFileSync(dup.filePath, "utf8"), "mp3-bytes");
  assert.equal(raw.prepare(`SELECT title FROM tracks WHERE id = ?`).get(dup.id).title, "song ");
  assert.equal(raw.prepare(`SELECT COUNT(*) AS n FROM playlist_tracks WHERE track_id = ?`).get(dup.id).n, 1);
  assert.equal(raw.prepare(`SELECT rating FROM track_ratings WHERE track_id = ?`).get(dup.id).rating, 4);

  // leave the library without duplicates for the next tests
  removeDuplicates(false);
});

test("VYNL-9: a duplicate whose file is already gone still has its row moved, with nothing to copy", () => {
  addTrack({ title: "Gone", format: "FLAC", file: "02 Gone.flac" });
  const dup = addTrack({ title: "Gone", format: "MP3", file: "02 Gone.mp3", bytes: null });
  const res = removeDuplicates(false);
  assert.deepEqual(res.errors, []);
  assert.equal(raw.prepare(`SELECT COUNT(*) AS n FROM tracks WHERE id = ?`).get(dup.id).n, 0);
  const entry = raw.prepare(`SELECT * FROM firestorage_entries WHERE origin_row_id = ?`).get(dup.id);
  assert.equal(entry.origin_path, null);
  assert.equal(JSON.parse(entry.metadata_json).fileMissing, true);
});

test("VYNL-9: restore copies the file back when FireStorage is on another mount (rename fails with EXDEV)", () => {
  addTrack({ title: "Mount", format: "FLAC", file: "03 Mount.flac" });
  const dup = addTrack({ title: "Mount", format: "MP3", file: "03 Mount.mp3", bytes: "mount-bytes" });
  removeDuplicates(false);
  const entry = raw.prepare(`SELECT * FROM firestorage_entries WHERE origin_path = ?`).get(dup.filePath);
  const rename = fs.renameSync;
  fs.renameSync = () => {
    throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
  };
  try {
    assert.deepEqual(deleteService.restore(entry.id).warnings, []);
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(fs.readFileSync(dup.filePath, "utf8"), "mount-bytes");
  assert.ok(!fs.existsSync(path.join(entry.storage_path, "files", "03 Mount.mp3")), "held copy dropped after the copy back");
  removeDuplicates(false);
});

// ---- VYNL-18: near-duplicate review queue ----

const t = (id, title, extra = {}) => ({ id, title, artist: "Queen", album: "A Night at the Opera", duration: 355, year: 1975, format: "FLAC", isrc: null, ...extra });

test("normalizeTitle and versionTags: qualifiers removed for grouping, version words kept for the code rule", () => {
  assert.equal(nd.normalizeTitle("Bohemian Rhapsody (Remastered 2011)"), "bohemian rhapsody");
  assert.equal(nd.normalizeTitle("Bohemian Rhapsody - 2011 Mix"), "bohemian rhapsody");
  assert.equal(nd.normalizeTitle("Déjà Vu feat. Someone"), "deja vu");
  assert.equal(nd.normalizeArtist("The Beatles"), "beatles");
  assert.deepEqual(nd.versionTags("Song (Live at Wembley)"), ["live"]);
  assert.deepEqual(nd.versionTags("Song - Radio Edit"), ["edit"]);
  assert.deepEqual(nd.versionTags("Song (Remastered 2011)"), []);
});

test("findCandidatePairs: same artist + normalized title + duration within 3 s, excluding exact duplicates and clear version differences", () => {
  const pairs = nd.findCandidatePairs([
    t(1, "Bohemian Rhapsody"),
    t(2, "Bohemian Rhapsody (Remastered 2011)", { album: "Greatest Hits", duration: 357 }),
    t(3, "Bohemian Rhapsody", { format: "MP3" }), // exact duplicate of 1: stays with findDuplicates
    t(4, "Bohemian Rhapsody (Live)", { album: "Live Killers", duration: 356 }), // version word differs
    t(5, "Bohemian Rhapsody", { album: "Other", duration: 340 }), // 15 s off
    t(6, "Bohemian Rhapsody", { album: "Unknown length", duration: 0 }),
    t(7, "Bohemian Rhapsody", { artist: "Someone Else", album: "Covers" }),
  ]);
  assert.deepEqual(pairs.map((p) => nd.pairKey(p.a.id, p.b.id)), ["1-2", "2-3"]);
});

test("sameIsrc: the exact ISRC rule stays in code", () => {
  assert.equal(nd.sameIsrc({ a: t(1, "X", { isrc: "gbum71029604" }), b: t(2, "X", { isrc: "GBUM71029604 " }) }), true);
  assert.equal(nd.sameIsrc({ a: t(1, "X"), b: t(2, "X") }), false);
});

test("nearDuplicateQuestions: one noul and one version choice per pair, referencing state paths, no file paths sent", () => {
  const pairs = [{ a: t(1, "X"), b: t(2, "X (Remastered)", { album: "B" }) }];
  const { state, questions } = nd.nearDuplicateQuestions(pairs);
  assert.deepEqual(Object.keys(questions), ["p0_same", "p0_version"]);
  assert.equal(questions.p0_same.type, "noul");
  assert.match(questions.p0_same.instructions, /`pairs\.p0\.a`.*`pairs\.p0\.b`/);
  assert.equal(questions.p0_version.type, "choice");
  assert.ok("unknown" in questions.p0_version.criteria && "live" in questions.p0_version.criteria);
  assert.equal(state.pairs.p0.b.album, "B");
  assert.ok(!JSON.stringify(state).includes("path"));
});

const verdict = (pSame, probs) => ({
  p0_same: { type: "noul", noul: pSame },
  p0_version: { type: "choice", choice: Object.entries(probs).sort((x, y) => y[1] - x[1])[0][0], confidence: 0.9, probabilities: probs },
});

test("interpretAnswers: queue only when same recording >= 0.8 and different-version probability < 0.5", () => {
  const pairs = [{ a: t(1, "X"), b: t(2, "X", { album: "B" }) }];
  assert.equal(nd.interpretAnswers(verdict(0.93, { same_version: 0.8, live: 0.1, unknown: 0.1 }), pairs)[0].enqueue, true);
  assert.equal(nd.interpretAnswers(verdict(0.7, { same_version: 0.9, unknown: 0.1 }), pairs)[0].enqueue, false);
  assert.equal(nd.interpretAnswers(verdict(0.9, { same_version: 0.3, remix: 0.4, edit: 0.3 }), pairs)[0].enqueue, false);
  assert.equal(nd.interpretAnswers({}, pairs)[0].enqueue, false, "missing answers never queue");
});

// Fake Jev: "same recording" when either album is a "Greatest Hits", "a remix" otherwise.
function fakeJev(calls) {
  return async (state, questions) => {
    calls.push(Object.keys(questions).length);
    const answers = {};
    for (const [key, pair] of Object.entries(state.pairs)) {
      const same = pair.a.album.includes("Greatest") || pair.b.album.includes("Greatest");
      const v = verdict(same ? 0.95 : 0.2, same ? { same_version: 0.9, unknown: 0.1 } : { remix: 0.7, same_version: 0.3 });
      answers[`${key}_same`] = v.p0_same;
      answers[`${key}_version`] = v.p0_version;
    }
    return { ok: true, answers, model: "fake-jev", latencyMs: 1 };
  };
}

test("Jev off: scan adds nothing to the queue and exact duplicates behave as before", async () => {
  const before = findDuplicates();
  addTrack({ title: "Bohemian Rhapsody", artist: "Queen", album: "A Night at the Opera", format: "FLAC", file: "q1.flac", duration: 355 });
  addTrack({ title: "Bohemian Rhapsody (Remastered 2011)", artist: "Queen", album: "Greatest Hits", format: "MP3", file: "q2.mp3", duration: 357 });
  addTrack({ title: "Bohemian Rhapsody", artist: "Queen", album: "Remixes", format: "MP3", file: "q3.mp3", duration: 354 });
  const res = await review.scanNearDuplicates(); // real jevStatus(): no jev_enabled setting, no key
  assert.equal(res.skipped, "jev_off");
  assert.equal(raw.prepare(`SELECT COUNT(*) AS n FROM duplicate_review_queue`).get().n, 0);
  assert.deepEqual(review.listPendingPairs(), []);
  assert.deepEqual(findDuplicates().duplicateSets, before.duplicateSets, "near-duplicates are not exact duplicates");
});

test("Jev on: high-probability pairs are queued, others rejected; failures queue nothing; nothing is removed", async () => {
  const failed = await review.scanNearDuplicates({ active: true, ask: async () => ({ ok: false, reason: "timeout", latencyMs: 1 }) });
  assert.deepEqual(failed.failures, ["timeout"]);
  assert.equal(raw.prepare(`SELECT COUNT(*) AS n FROM duplicate_review_queue`).get().n, 0);

  const tracksBefore = raw.prepare(`SELECT COUNT(*) AS n FROM tracks`).get().n;
  const calls = [];
  const res = await review.scanNearDuplicates({ active: true, ask: fakeJev(calls) });
  assert.equal(res.candidates, 3);
  assert.equal(res.queued, 2);
  assert.equal(res.rejected, 1);
  assert.deepEqual(calls, [6], "three pairs in one request, two questions each");
  assert.equal(raw.prepare(`SELECT COUNT(*) AS n FROM tracks`).get().n, tracksBefore, "scan never removes");
  assert.equal(review.listPendingPairs().length, 2);

  const again = await review.scanNearDuplicates({ active: true, ask: fakeJev(calls) });
  assert.equal(again.candidates, 0, "pairs already queued or rejected are not asked again");
});

test("Review decisions: keep marks the pair, remove moves the chosen copy to FireStorage", () => {
  const [first, second] = review.listPendingPairs();
  assert.equal(review.decidePair({ id: first.id, decision: "keep" }).status, "kept");
  assert.throws(() => review.decidePair({ id: second.id, decision: "remove", removeTrackId: 999999 }), /one of the pair/);

  const victim = second.b;
  const out = review.decidePair({ id: second.id, decision: "remove", removeTrackId: victim.id });
  assert.equal(out.status, "removed");
  assert.ok(!fs.existsSync(victim.filePath));
  const entry = raw.prepare(`SELECT * FROM firestorage_entries WHERE id = ?`).get(out.firestorageEntryId);
  assert.equal(entry.origin_path, victim.filePath);
  assert.ok(fs.existsSync(path.join(entry.storage_path, "files", path.basename(victim.filePath))));
  assert.equal(raw.prepare(`SELECT removed_track_id FROM duplicate_review_queue WHERE id = ?`).get(second.id).removed_track_id, victim.id);
  assert.deepEqual(review.listPendingPairs(), []);
  assert.throws(() => review.decidePair({ id: second.id, decision: "keep" }), /not pending/);
});
