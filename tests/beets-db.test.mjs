import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { parseRemap, beetsPathCandidates, scanQuery } from "../src/lib/beets-db.ts";

const rules = parseRemap("/Volumes/Music::/music;/Volumes/Music-1::/music");

test("parseRemap reads from::to rules and skips empty ones", () => {
  assert.deepEqual(rules, [{ from: "/Volumes/Music", to: "/music" }, { from: "/Volumes/Music-1", to: "/music" }]);
  assert.deepEqual(parseRemap(undefined), []);
  assert.deepEqual(parseRemap(";broken"), []);
});

test("candidates cover as-is, un-remapped and relative forms, never outside the library", () => {
  assert.deepEqual(beetsPathCandidates("/music/library/A/B/01 x.mp3", "/music/library", rules), [
    "/music/library/A/B/01 x.mp3",
    "/Volumes/Music/library/A/B/01 x.mp3",
    "/Volumes/Music-1/library/A/B/01 x.mp3",
    "A/B/01 x.mp3",
  ]);
  assert.deepEqual(beetsPathCandidates("/music/import/x.mp3", "/music/library", []), ["/music/import/x.mp3"]);
});

test("the housekeeping delete removes BLOB and TEXT rows in every form, and nothing else", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, path BLOB)");
  const ins = db.prepare("INSERT INTO items (path) VALUES (?)");
  ins.run(new Uint8Array(Buffer.from("/Volumes/Music/library/A/B/01 x.mp3"))); // production: absolute, un-remapped
  ins.run(new Uint8Array(Buffer.from("C/D/02 y.mp3"))); // Beets 2.x: relative
  ins.run("E/F/03 z.mp3"); // relative, stored as TEXT
  ins.run(new Uint8Array(Buffer.from("A/B/01 keep.mp3")));
  const del = db.prepare("DELETE FROM items WHERE path = ? OR path = ?");
  for (const f of ["/music/library/A/B/01 x.mp3", "/music/library/C/D/02 y.mp3", "/music/library/E/F/03 z.mp3"]) {
    for (const p of beetsPathCandidates(f, "/music/library", rules)) del.run(new Uint8Array(Buffer.from(p, "utf-8")), p);
  }
  assert.deepEqual(db.prepare("SELECT CAST(path AS TEXT) p FROM items").all().map((r) => r.p), ["A/B/01 keep.mp3"]);
});

// Real Beets databases, made by tests/fixtures/beets/make-fixtures.sh. Production
// on 2026-11-29 matches library-old-2.11.0.db (both genre columns).
const FIXTURES = {
  "library-old.db": ["Soundtrack", "Soundtrack", "R&B / Hip-Hop"],
  "library-old-2.11.0.db": ["Soundtrack", "Soundtrack", "R&B\\␀Hip-Hop"],
  "library-old-2.14.1.db": ["Soundtrack", "Soundtrack", "R&B\\␀Hip-Hop"],
  "library-2.14.1.db": ["Soundtrack", "Soundtrack", "R&B / Hip-Hop"],
};
for (const [file, genres] of Object.entries(FIXTURES)) {
  test(`scanQuery reads every track, genre and path from ${file}`, () => {
    const db = new DatabaseSync(new URL(`./fixtures/beets/${file}`, import.meta.url).pathname, { readOnly: true });
    const cols = (t) => db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map((r) => r.name);
    const rows = db.prepare(scanQuery(cols("items"), cols("albums"))).all();
    assert.deepEqual(rows.map((r) => r.genre), genres);
    // Same resolution as the adapter: relative paths are inside the Beets directory
    const files = rows
      .map((r) => Buffer.from(r.path).toString("utf-8"))
      .map((p) => (path.isAbsolute(p) ? p : path.join("/fx/music", p)));
    assert.deepEqual(files, [
      "/fx/music/Fixture Composer/Fixture Score/01 Opening Titles.mp3",
      "/fx/music/Fixture Composer/Fixture Score/02 End Credits.mp3",
      "/fx/music/Fixture Singer/Fixture Soul/01 Late Night.mp3",
    ]);
  });
}
