import test from "node:test";
import assert from "node:assert/strict";
import { matchedFields } from "../src/lib/search-match.ts";

test("matches genre, refined genre and style tags", () => {
  assert.deepEqual(
    matchedFields(
      { title: "Sunday", genre: "House", genreRefined: "Deep House", styleTags: '["groovy","house-y"]' },
      "house"
    ),
    ["genre: House", "Deep House", "style: house-y"]
  );
});

test("treats % literally", () => {
  assert.deepEqual(matchedFields({ title: "100% Pure" }, "100%"), ["title"]);
});

test("ignores invalid style JSON", () => {
  assert.deepEqual(matchedFields({ styleTags: "not json" }, "x"), []);
});
