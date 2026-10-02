import test from "node:test";
import assert from "node:assert/strict";
import { buildYtDlpArgs, normalizeTrackRequest } from "../src/lib/acquisition-command.ts";
test("normalizes input and rejects unsafe ids and artwork", () => {
  assert.equal(normalizeTrackRequest({ videoId: "abc_DEF-123", title: " Song\nTitle " }).title, "Song Title");
  assert.throws(() => normalizeTrackRequest({ videoId: "https://evil", title: "Song" }), /Invalid/);
  assert.throws(() => normalizeTrackRequest({ videoId: "abc_DEF-123", title: "Song", artworkUrl: "http://example.test/art.jpg" }), /HTTPS/);
});
test("command preserves artwork, disc, and track metadata", () => {
  const args = buildYtDlpArgs({ videoId: "abc_DEF-123", title: "Song", artist: "Artist", album: "Album", trackNumber: 3, discNumber: 2 }, "/safe/source.%(ext)s");
  assert.ok(args.includes("--embed-thumbnail")); assert.ok(args.includes("ffmpeg:-metadata track=3")); assert.ok(args.includes("ffmpeg:-metadata disc=2"));
});
