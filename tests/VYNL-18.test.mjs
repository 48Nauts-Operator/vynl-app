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
