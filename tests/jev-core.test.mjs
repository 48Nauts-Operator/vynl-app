import test from "node:test";
import assert from "node:assert/strict";
import { callJev, choice, noul, score, createCache } from "../src/lib/jev-core.ts";

const config = { apiKey: "k", url: "https://api.typesafe.ai/v1/systemone", model: "jev-latest", timeoutMs: 200 };
const questions = {
  kind: choice("Is this a genre or an artist?", { genre: null, artist: null }),
  film: noul("Does 'Soundtrack' fit the query?"),
  energy: score("How energetic?", ["calm", "medium", "high"]),
};
const goodBody = {
  model: "jev-1",
  answers: {
    kind: { type: "choice", choice: "genre", confidence: 0.8, probabilities: { genre: 0.9, artist: 0.1 } },
    film: { type: "noul", noul: 0.93 },
    energy: { type: "score", score: 1.2, confidence: 0.5, probabilities: { 0: 0.2, 1: 0.4, 2: 0.4 } },
  },
};
const reply = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("success returns typed answers and sends key, model and questions", async () => {
  let sent;
  const r = await callJev(config, { q: "film" }, questions, async (url, init) => {
    sent = { url, init };
    return reply(200, goodBody)();
  });
  assert.equal(r.ok, true);
  assert.equal(r.answers.kind.choice, "genre");
  assert.equal(r.answers.film.noul, 0.93);
  assert.equal(r.model, "jev-1");
  assert.equal(sent.init.headers.Authorization, "Bearer k");
  const body = JSON.parse(sent.init.body);
  assert.equal(body.model, "jev-latest");
  assert.deepEqual(Object.keys(body.questions), ["kind", "film", "energy"]);
});

test("no key fails without calling the network", async () => {
  let called = false;
  const r = await callJev({ ...config, apiKey: "" }, {}, questions, async () => { called = true; return reply(200, goodBody)(); });
  assert.deepEqual([r.ok, r.reason, called], [false, "no_key", false]);
});

test("HTTP error carries the status", async () => {
  const r = await callJev(config, {}, questions, reply(401, { detail: "bad key" }));
  assert.deepEqual([r.ok, r.reason, r.status], [false, "http", 401]);
});

test("timeout is reported as timeout", async () => {
  const hang = (_url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  const r = await callJev({ ...config, timeoutMs: 30 }, {}, questions, hang);
  assert.deepEqual([r.ok, r.reason], [false, "timeout"]);
});

test("network error is transport", async () => {
  const r = await callJev(config, {}, questions, async () => { throw new TypeError("fetch failed"); });
  assert.deepEqual([r.ok, r.reason], [false, "transport"]);
});

test("missing, mistyped or out-of-range answers are invalid_response", async () => {
  for (const bad of [
    { answers: { ...goodBody.answers, film: undefined } },
    { answers: { ...goodBody.answers, kind: { ...goodBody.answers.kind, choice: "album" } } },
    { answers: { ...goodBody.answers, film: { type: "noul", noul: 1.5 } } },
    { answers: { ...goodBody.answers, energy: { ...goodBody.answers.energy, score: 3 } } },
  ]) {
    const r = await callJev(config, {}, questions, reply(200, bad));
    assert.deepEqual([r.ok, r.reason], [false, "invalid_response"]);
  }
});

test("cache expires entries and evicts the oldest past the cap", () => {
  let t = 0;
  const c = createCache(2, 100, () => t);
  c.set("a", 1); c.set("b", 2); c.set("c", 3);
  assert.equal(c.get("a"), undefined);
  assert.equal(c.get("c"), 3);
  t = 101;
  assert.equal(c.get("b"), undefined);
});
