import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  splitDiscSuffix,
  findSplitCandidates,
  albumsMissingCover,
  splitQuestions,
  readSplitVerdict,
  splitArtistClusters,
} from "../src/lib/library-checks.ts";
import { prepareSplitMerge } from "../src/lib/split-merge.ts";

const g = (album, albumArtist, discs, extra = {}) => ({
  album,
  albumArtist,
  trackCount: extra.trackCount ?? 10,
  discs,
  isCompilation: extra.isCompilation ?? false,
  year: extra.year ?? null,
  sampleTitles: [],
});

test("splitDiscSuffix strips Disc / CD / Disk suffixes but not volumes or titles that are only a number", () => {
  assert.deepEqual(splitDiscSuffix("Abbey Road [Disc 3]"), { title: "Abbey Road", disc: 3 });
  assert.deepEqual(splitDiscSuffix("Abbey Road (CD2)"), { title: "Abbey Road", disc: 2 });
  assert.deepEqual(splitDiscSuffix("Abbey Road - Disk 1 of 2"), { title: "Abbey Road", disc: 1 });
  assert.deepEqual(splitDiscSuffix("Abbey Road CD 3"), { title: "Abbey Road", disc: 3 });
  assert.deepEqual(splitDiscSuffix("Now 100, Vol. 2"), { title: "Now 100, Vol. 2", disc: null });
  assert.deepEqual(splitDiscSuffix("CD 2"), { title: "CD 2", disc: null });
});

test("Disc 1+2 in one group and Disc 3 in another is one candidate, named without the suffix", () => {
  const rows = [
    g("The Wall", "Pink Floyd", [1, 2], { trackCount: 26 }),
    g("The Wall [Disc 3]", "Pink Floyd", [3], { trackCount: 8 }),
    g("Animals", "Pink Floyd", [1]),
  ];
  const c = findSplitCandidates(rows);
  assert.equal(c.length, 1);
  assert.deepEqual(c[0].parts.map((p) => p.album), ["The Wall", "The Wall [Disc 3]"]);
  assert.deepEqual(c[0].signals, ["disc-suffix", "complementary-discs"]);
  assert.equal(c[0].nameOptions[0], "The Wall");
  assert.deepEqual(c[0].nameOptions, ["The Wall", "The Wall [Disc 3]"]);
  assert.equal(c[0].suggestedArtist, "Pink Floyd");
});

test("same name, complementary disc numbers, artist credited with a feature, still one candidate", () => {
  const c = findSplitCandidates([g("Live", "Queen", [1]), g("Live", "Queen feat. David Bowie", [2])]);
  assert.equal(c.length, 1);
  assert.deepEqual(c[0].signals, ["complementary-discs"]);
});

test("two different albums both named Greatest Hits by different artists are not a candidate", () => {
  const c = findSplitCandidates([g("Greatest Hits", "Queen", [1]), g("Greatest Hits", "ABBA", [2]), g("Greatest Hits [Disc 2]", "Bee Gees", [2])]);
  assert.equal(c.length, 0);
});

test("same name and same artist with the same disc numbers is a duplicate, not a split", () => {
  assert.equal(findSplitCandidates([g("Thriller", "Michael Jackson", [1]), g("Thriller", "Michael Jackson ", [1])]).length, 0);
});

test("compilations split by disc are one candidate even with different album artists", () => {
  const c = findSplitCandidates([
    g("Now 100 [CD1]", "Various Artists", [1], { isCompilation: true }),
    g("Now 100 [CD2]", "Kylie Minogue", [2], { isCompilation: true }),
  ]);
  assert.equal(c.length, 1);
  assert.equal(c[0].nameOptions[0], "Now 100");
});

test("albumsMissingCover: empty paths and gone local files count as missing, remote URLs as present", () => {
  const rows = [
    { album: "A", albumArtist: "X", trackCount: 3, coverPaths: [null, ""] },
    { album: "B", albumArtist: "X", trackCount: 3, coverPaths: ["/api/covers/gone.jpg"] },
    { album: "C", albumArtist: "X", trackCount: 3, coverPaths: ["/api/covers/here.jpg", null] },
    { album: "D", albumArtist: "X", trackCount: 3, coverPaths: ["https://example.org/c.jpg"] },
    { album: "E", albumArtist: "X", trackCount: 3, coverPaths: ["/covers/here.jpg"] },
  ];
  const missing = albumsMissingCover(rows, (f) => f === "here.jpg");
  assert.deepEqual(missing.map((r) => r.album), ["A", "B"]);
});

test("Jev questions and answer reading: probability, name pick, low-confidence name falls back", () => {
  const [c] = findSplitCandidates([g("The Wall", "Pink Floyd", [1, 2]), g("The Wall [Disc 3]", "Pink Floyd", [3])]);
  const { state, questions } = splitQuestions(c);
  assert.equal(state.album_groups.p1.album, "The Wall [Disc 3]");
  assert.deepEqual(Object.keys(questions.name.criteria), ["n0", "n1"]);
  assert.equal(questions.same.type, "noul");
  const v = readSplitVerdict({ same: { type: "noul", noul: 0.93 }, name: { type: "choice", choice: "n1", confidence: 0.8, probabilities: {} } }, c);
  assert.deepEqual(v, { probability: 0.93, keepName: "The Wall [Disc 3]", keepConfidence: 0.8 });
  const low = readSplitVerdict({ same: { type: "noul", noul: 0.2 }, name: { type: "choice", choice: "n1", confidence: 0.3, probabilities: {} } }, c);
  assert.equal(low.keepName, "The Wall");
  assert.equal(readSplitVerdict({}, c), null);
});

// ── prepareSplitMerge on node:sqlite ──

function fixture() {
  const vynl = new DatabaseSync(":memory:");
  vynl.exec(`
    CREATE TABLE tracks (id INTEGER PRIMARY KEY, title TEXT, artist TEXT, album TEXT, album_artist TEXT,
      file_path TEXT UNIQUE, source TEXT DEFAULT 'local', user_overridden_fields TEXT);
    CREATE TABLE metadata_edits (id INTEGER PRIMARY KEY, track_id INTEGER, field_name TEXT, old_value TEXT, new_value TEXT, edit_batch_id TEXT);
  `);
  const add = vynl.prepare(`INSERT INTO tracks (id, title, artist, album, album_artist, file_path) VALUES (?, ?, ?, ?, ?, ?)`);
  add.run(1, "In the Flesh?", "Pink Floyd", "The Wall", "Pink Floyd", "/lib/Pink Floyd/The Wall/1-01 In the Flesh.mp3");
  add.run(2, "Hey You", "Pink Floyd", "The Wall", "Pink Floyd", "/lib/Pink Floyd/The Wall/2-01 Hey You.mp3");
  add.run(3, "Outside the Wall (Demo)", "Pink Floyd", "The Wall [Disc 3]", null, "/lib/Pink Floyd/The Wall [Disc 3]/3-01 Outside.mp3");
  add.run(4, "Bohemian Rhapsody", "Queen", "Greatest Hits", "Queen", "/lib/Queen/Greatest Hits/01 Bohemian.mp3");

  const beets = new DatabaseSync(":memory:");
  beets.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, album TEXT, albumartist TEXT, path BLOB, album_id INTEGER);
              CREATE TABLE albums (id INTEGER PRIMARY KEY, album TEXT, albumartist TEXT);`);
  beets.prepare(`INSERT INTO albums VALUES (10, 'The Wall', 'Pink Floyd'), (11, 'The Wall [Disc 3]', 'Pink Floyd')`).run();
  const item = beets.prepare(`INSERT INTO items VALUES (?, ?, 'Pink Floyd', ?, ?)`);
  item.run(100, "The Wall", Buffer.from("/lib/Pink Floyd/The Wall/1-01 In the Flesh.mp3"), 10);
  item.run(101, "The Wall", Buffer.from("/lib/Pink Floyd/The Wall/2-01 Hey You.mp3"), 10);
  // Beets 2.x relative path
  item.run(102, "The Wall [Disc 3]", Buffer.from("Pink Floyd/The Wall [Disc 3]/3-01 Outside.mp3"), 11);
  const files = new Set(vynl.prepare(`SELECT file_path FROM tracks`).all().map((r) => r.file_path));
  return { vynl, beets, files };
}

const parts = [
  { album: "The Wall", albumArtist: "Pink Floyd" },
  { album: "The Wall [Disc 3]", albumArtist: "Pink Floyd" },
];

test("prepareSplitMerge renames Disc 3 to the kept name in Vynl and Beets, marks overrides, audits, no file changes", () => {
  const { vynl, beets, files } = fixture();
  const opts = { libraryPath: "/lib", remap: [], fileExists: (p) => files.has(p), batchId: "b1" };
  const r = prepareSplitMerge(vynl, beets, parts, "The Wall", "Pink Floyd", opts);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.renamedTracks, 1);
  assert.equal(r.beetsItemsRenamed, 1);
  assert.equal(r.beetsAlbumsRenamed, 1);
  const t3 = vynl.prepare(`SELECT album, album_artist, user_overridden_fields FROM tracks WHERE id = 3`).get();
  assert.deepEqual({ ...t3 }, { album: "The Wall", album_artist: "Pink Floyd", user_overridden_fields: '["album","album_artist"]' });
  assert.equal(vynl.prepare(`SELECT user_overridden_fields AS o FROM tracks WHERE id = 1`).get().o, null);
  assert.equal(vynl.prepare(`SELECT COUNT(*) AS n FROM metadata_edits WHERE edit_batch_id = 'b1'`).get().n, 2);
  assert.equal(beets.prepare(`SELECT album FROM items WHERE id = 102`).get().album, "The Wall");
  assert.equal(beets.prepare(`SELECT album FROM albums WHERE id = 11`).get().album, "The Wall");
  assert.equal(vynl.prepare(`SELECT album FROM tracks WHERE id = 4`).get().album, "Greatest Hits");
});

test("prepareSplitMerge refuses when another album already carries the kept name, and writes nothing", () => {
  const { vynl, beets, files } = fixture();
  vynl.prepare(`INSERT INTO tracks (id, title, artist, album, album_artist, file_path) VALUES (5, 'x', 'Tribute Band', 'The Wall', 'Tribute Band', '/lib/t.mp3')`).run();
  files.add("/lib/t.mp3");
  const r = prepareSplitMerge(vynl, beets, parts, "The Wall", "Pink Floyd", { libraryPath: "/lib", remap: [], fileExists: (p) => files.has(p), batchId: "b2" });
  assert.equal(r.ok, false);
  assert.match(r.error, /other track/);
  assert.equal(vynl.prepare(`SELECT album FROM tracks WHERE id = 3`).get().album, "The Wall [Disc 3]");
  assert.equal(vynl.prepare(`SELECT COUNT(*) AS n FROM metadata_edits`).get().n, 0);
});

test("prepareSplitMerge refuses names that are not one of the groups, missing files and file name clashes", () => {
  const { vynl, beets, files } = fixture();
  const opts = (exists) => ({ libraryPath: "/lib", remap: [], fileExists: exists, batchId: "b3" });
  assert.match(prepareSplitMerge(vynl, beets, parts, "Something Else", "Pink Floyd", opts((p) => files.has(p))).error, /not a name/);
  assert.match(prepareSplitMerge(vynl, beets, parts, "The Wall", "Queen", opts((p) => files.has(p))).error, /not an album artist/);
  assert.match(prepareSplitMerge(vynl, beets, parts, "The Wall", "Pink Floyd", opts(() => false)).error, /missing on disk/);
  vynl.prepare(`UPDATE tracks SET file_path = '/lib/Pink Floyd/The Wall [Disc 3]/1-01 In the Flesh.mp3' WHERE id = 3`).run();
  files.add("/lib/Pink Floyd/The Wall [Disc 3]/1-01 In the Flesh.mp3");
  assert.match(prepareSplitMerge(vynl, beets, parts, "The Wall", "Pink Floyd", opts((p) => files.has(p))).error, /would both become/);
  assert.equal(vynl.prepare(`SELECT album FROM tracks WHERE id = 3`).get().album, "The Wall [Disc 3]");
});

test("split albums: same title by different artists is not a split", () => {
  const c = splitArtistClusters([
    { name: "Lionel Richie", trackCount: 24 },
    { name: "Usher", trackCount: 22 },
    { name: "Falco", trackCount: 32 },
    { name: "Falco, Mixer", trackCount: 1 },
    { name: "Lionel Richie feat. Usher", trackCount: 1 },
  ]);
  assert.deepEqual(c.map((g) => g.map((a) => a.name)), [
    ["Lionel Richie", "Lionel Richie feat. Usher"],
    ["Falco", "Falco, Mixer"],
  ]);
});

test("analysis schedule: weekly first, then nightly once a day, nothing before 3:00", async () => {
  const { dueAnalysis } = await import("../src/lib/analysis-schedule.ts");
  const at = (d, h) => new Date(2026, 10, d, h, 0);
  const day = (d) => `2026-11-${d}`;
  assert.equal(dueAnalysis(at(29, 2), null, null), null);
  assert.equal(dueAnalysis(at(29, 3), null, null), "weekly");
  assert.equal(dueAnalysis(at(29, 4), day(29), at(29, 3).toISOString()), null);
  assert.equal(dueAnalysis(at(30, 3), day(29), at(29, 3).toISOString()), "nightly");
  // a week after the last weekly run (Dec 6), the weekly refresh is due again
  assert.equal(dueAnalysis(new Date(2026, 11, 6, 3), "2026-12-5", at(29, 3).toISOString()), "weekly");
});
