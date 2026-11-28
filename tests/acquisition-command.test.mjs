import test from "node:test";
import assert from "node:assert/strict";
import { buildYtDlpArgs, normalizeTrackRequest } from "../src/lib/acquisition-command.ts";
test("normalizes input and rejects unsafe ids and artwork", () => {
  assert.equal(normalizeTrackRequest({ source: "youtube", sourceId: "abc_DEF-123", title: " Song\nTitle " }).title, "Song Title");
  assert.throws(() => normalizeTrackRequest({ source: "youtube", sourceId: "https://evil", title: "Song" }), /Invalid/);
  assert.throws(() => normalizeTrackRequest({ source: "youtube", sourceId: "abc_DEF-123", title: "Song", artworkUrl: "http://example.test/art.jpg" }), /HTTPS/);
});
test("accepts SoundCloud ids and builds their API url", () => {
  assert.equal(normalizeTrackRequest({ source: "soundcloud", sourceId: "123456", title: "X" }).sourceId, "123456");
  assert.throws(() => normalizeTrackRequest({ source: "soundcloud", sourceId: "abc", title: "X" }), /Invalid/);
  assert.equal(buildYtDlpArgs({ source: "soundcloud", sourceId: "42", title: "X" }, "/s/%(ext)s")[0], "https://api.soundcloud.com/tracks/42");
});
test("command preserves artwork, disc, and track metadata", () => {
  const args = buildYtDlpArgs({ source: "youtube", sourceId: "abc_DEF-123", title: "Song", artist: "Artist", album: "Album", trackNumber: 3, discNumber: 2 }, "/safe/source.%(ext)s");
  assert.ok(args.includes("--embed-thumbnail")); assert.ok(args.includes("ffmpeg:-metadata track=3")); assert.ok(args.includes("ffmpeg:-metadata disc=2"));
});
