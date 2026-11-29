import test from "node:test";
import assert from "node:assert/strict";
import { toSonosUri } from "../src/lib/sonos-uri.ts";

test("prefixes relative stream paths with the LAN base", () => {
  assert.equal(
    toSonosUri("/api/stream/youtube/abc_DEF-123.mp3", "http://192.168.1.5:3101/"),
    "http://192.168.1.5:3101/api/stream/youtube/abc_DEF-123.mp3"
  );
});

test("leaves absolute URIs unchanged", () => {
  assert.equal(toSonosUri("http://radio.example/stream", "http://x"), "http://radio.example/stream");
});
