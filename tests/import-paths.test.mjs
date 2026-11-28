import test from "node:test";
import assert from "node:assert/strict";
import {
  isInside,
  parseSources,
  uniqueName,
  parseImportLog,
  fileOutcome,
  isAudioFile,
} from "../src/lib/import-paths.ts";

test("isInside accepts the root and children, rejects escapes and siblings", () => {
  assert.equal(isInside("/external", "/external"), true);
  assert.equal(isInside("/external/sdg2/06. ELAR", "/external"), true);
  assert.equal(isInside("/external/../music", "/external"), false);
  assert.equal(isInside("/externalx/a", "/external"), false);
  assert.equal(isInside("/music/import", "/external"), false);
});

test("parseSources splits, trims and drops empties", () => {
  assert.deepEqual(parseSources(" /external , /mnt/x ,"), ["/external", "/mnt/x"]);
  assert.deepEqual(parseSources(undefined), []);
});

test("uniqueName adds (2), (3) until free", () => {
  const taken = new Set(["New", "New (2)"]);
  assert.equal(uniqueName("New", (n) => taken.has(n)), "New (3)");
  assert.equal(uniqueName("Other", (n) => taken.has(n)), "Other");
});

test("parseImportLog reads statuses and multi-path lines; later lines win", () => {
  const log = [
    "import started Fri Nov 28 16:40:00 2026",
    "skip /music/import/New/Album A",
    "duplicate-skip /music/import/New/Album B; /music/import/New/Album C",
    "asis /music/import/New/Album A",
    "",
  ].join("\n");
  const m = parseImportLog(log);
  assert.equal(m.get("/music/import/New/Album A"), "asis");
  assert.equal(m.get("/music/import/New/Album B"), "duplicate-skip");
  assert.equal(m.get("/music/import/New/Album C"), "duplicate-skip");
  assert.equal(m.size, 3);
});

test("fileOutcome: gone = imported, else reason from file or folder", () => {
  const m = parseImportLog("duplicate-skip /i/B\nskip /i/C/x.mp3\nskip /i/E/1.mp3\nduplicate-keep /i/E/1.mp3\n");
  assert.equal(fileOutcome("/i/A/1.mp3", false, m), "imported");
  assert.equal(fileOutcome("/i/B/1.mp3", true, m), "duplicate");
  // Seen live with Beets 2.14.1: quiet run logs skip, the --noautotag retry logs duplicate-keep, file stays
  assert.equal(fileOutcome("/i/E/1.mp3", true, m), "duplicate");
  assert.equal(fileOutcome("/i/C/x.mp3", true, m), "no-match");
  assert.equal(fileOutcome("/i/D/1.mp3", true, m), "not-imported");
});

test("isAudioFile is case-insensitive and ignores covers", () => {
  assert.equal(isAudioFile("01 Track.FLAC"), true);
  assert.equal(isAudioFile("cover.jpg"), false);
});
