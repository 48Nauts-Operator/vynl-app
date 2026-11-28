import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isValidSourceId, sourceUrl, searchArgs, parseSearchLine, streamPath, parseStreamParams, pickThumbnail } from "../src/lib/external-source.ts";

test("isValidSourceId", () => {
  assert.equal(isValidSourceId("youtube", "abc_DEF-123"), true);
  assert.equal(isValidSourceId("youtube", "../etc"), false);
  assert.equal(isValidSourceId("soundcloud", "123456"), true);
  assert.equal(isValidSourceId("soundcloud", "abc"), false);
});

test("sourceUrl", () => {
  assert.equal(sourceUrl("soundcloud", "42"), "https://api.soundcloud.com/tracks/42");
  assert.equal(sourceUrl("youtube", "abc_DEF-123"), "https://www.youtube.com/watch?v=abc_DEF-123");
  assert.throws(() => sourceUrl("youtube", "x;rm"), /Invalid/);
  assert.throws(() => sourceUrl("spotify", "123456"), /Invalid/);
});

test("searchArgs", () => {
  assert.equal(searchArgs("soundcloud", "Film Music\n", 99)[0], "scsearch25:Film Music");
  assert.equal(searchArgs("youtube", "house", 0)[0], "ytsearch1:house");
  assert.deepEqual(searchArgs("youtube", "x", 3).slice(1), ["--dump-json", "--flat-playlist", "--no-warnings", "--ignore-errors", "--no-playlist"]);
});

for (const [source, file] of [["youtube", "ytsearch"], ["soundcloud", "scsearch"]]) {
  test(`parseSearchLine fixtures: ${source}`, () => {
    const lines = readFileSync(new URL(`./fixtures/${file}.jsonl`, import.meta.url), "utf8").split("\n").filter(Boolean);
    assert.ok(lines.length > 0);
    for (const line of lines) {
      const t = parseSearchLine(source, line);
      assert.ok(t);
      assert.equal(t.source, source);
      assert.ok(isValidSourceId(source, t.id));
      assert.ok(t.title);
      assert.equal(t.url, sourceUrl(source, t.id));
    }
  });
}

test("parseSearchLine rejects bad input", () => {
  assert.equal(parseSearchLine("youtube", "not json"), null);
  assert.equal(parseSearchLine("youtube", "  "), null);
  assert.equal(parseSearchLine("soundcloud", JSON.stringify({ id: "abc", title: "x" })), null);
});

test("stream paths", () => {
  assert.equal(streamPath("youtube", "abc_DEF-123"), "/api/stream/youtube/abc_DEF-123.mp3");
  assert.deepEqual(parseStreamParams("youtube", "abc_DEF-123.mp3"), { source: "youtube", id: "abc_DEF-123" });
  assert.equal(parseStreamParams("youtube", "abc_DEF-123"), null);
  assert.equal(parseStreamParams("spotify", "123.mp3"), null);
  assert.equal(parseStreamParams("soundcloud", "1/2.mp3"), null);
});

test("SoundCloud thumbnail prefers t500x500 over original", () => {
  const line = readFileSync(new URL("./fixtures/scsearch.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean)[0];
  const t = parseSearchLine("soundcloud", line);
  assert.match(t.thumbnail, /-t500x500\.jpg$/);
});

test("pickThumbnail fallbacks", () => {
  assert.equal(pickThumbnail([{ id: "a", url: "https://x/a" }, { id: "original", url: "https://x/o" }]), "https://x/o");
  assert.equal(pickThumbnail([{ id: "a", url: "http://x/a" }]), null);
  assert.equal(pickThumbnail([null, {}]), null);
});
