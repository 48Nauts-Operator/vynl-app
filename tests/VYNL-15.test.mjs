import test from "node:test";
import assert from "node:assert/strict";
import { KEEP, cleanChannel, stripNoise, titleCandidates, cleanupQuestions, decideCleanup } from "../src/lib/title-cleanup.ts";
import { WEB_FLAGS, flagQuestions, pickFlags } from "../src/lib/web-flags.ts";
import { validAnswer } from "../src/lib/jev-core.ts";

const pick = (c, p = 0.9) => ({ type: "choice", choice: c, confidence: p, probabilities: { [c]: p } });

// [upload title, channel, expected artist, expected title, candidates that must be offered]
const CASES = [
  ["Rick Astley - Never Gonna Give You Up (Official Music Video)", "Rick Astley", "Rick Astley", "Never Gonna Give You Up"],
  ["Taylor Swift - Anti-Hero (Official Music Video)", "TaylorSwiftVEVO", "Taylor Swift", "Anti-Hero"],
  ["Never Gonna Give You Up", "Rick Astley - Topic", "Rick Astley", "Never Gonna Give You Up"],
  ["Calvin Harris ft. Rihanna - This Is What You Came For [Official Video]", "CalvinHarrisVEVO", "Calvin Harris", "This Is What You Came For"],
  ['Radiohead "Creep" | Live at Glastonbury 1997', "Radiohead Archive", "Radiohead", "Creep"],
  ["Billie Eilish – bad guy (Lyrics)", "7clouds", "Billie Eilish", "bad guy"],
  ["Avicii - Levels | Official Video HD", "AviciiOfficialVEVO", "Avicii", "Levels"],
  ["The Weeknd - Blinding Lights (Official Audio) #shorts", "TheWeekndVEVO", "The Weeknd", "Blinding Lights"],
  ["Gotye - Somebody That I Used To Know (feat. Kimbra) - official music video", "gotye", "Gotye", "Somebody That I Used To Know (feat. Kimbra)"],
  ["Rammstein - Du Hast (Official 4K Video)", "Rammstein Official", "Rammstein", "Du Hast"],
  ["Queen – Bohemian Rhapsody (Official Video Remastered)", "Queen Official", "Queen", "Bohemian Rhapsody"],
];

test("titleCandidates offers the real artist and title for common upload titles", () => {
  for (const [title, channel, artist, song] of CASES) {
    const c = titleCandidates(title, channel);
    assert.ok(c.includes(artist), `${title}: artist "${artist}" missing from ${JSON.stringify(c)}`);
    assert.ok(c.includes(song), `${title}: title "${song}" missing from ${JSON.stringify(c)}`);
    assert.ok(c.length <= 8);
    assert.ok(!c.some((x) => /official|lyrics\)|#shorts/i.test(x)), `${title}: noise left in ${JSON.stringify(c)}`);
  }
});

test("decideCleanup applies Jev's picks for the common cases", () => {
  for (const [title, channel, artist, song] of CASES) {
    const c = titleCandidates(title, channel);
    const got = decideCleanup({ artist: pick(artist), title: pick(song) }, c, { title, artist: channel });
    assert.deepEqual(got, { title: song, artist, changed: true }, title);
  }
});

test("noise stripping keeps meaningful brackets and song names", () => {
  assert.equal(stripNoise("Song (Live at Wembley) (Official Video)"), "Song (Live at Wembley)");
  assert.equal(stripNoise("Song (Remastered 2011)"), "Song (Remastered 2011)");
  assert.equal(stripNoise("Home Video"), "Home Video");
  assert.equal(stripNoise("Song Official Music Video"), "Song");
  assert.equal(cleanChannel("RickAstleyVEVO"), "Rick Astley");
  assert.equal(cleanChannel("ACDCVEVO"), "ACDC");
  assert.equal(cleanChannel("Rick Astley - Topic"), "Rick Astley");
  assert.equal(cleanChannel(null), "");
  // feat is split off as an alternative, the full piece stays
  const c = titleCandidates("Daft Punk - Get Lucky (Official Audio) ft. Pharrell Williams", "Daft Punk");
  assert.ok(c.includes("Get Lucky ft. Pharrell Williams") && c.includes("Get Lucky"));
});

test("cleanupQuestions: two Choice questions over the candidates plus keep", () => {
  const c = titleCandidates("Avicii - Levels (Official Video)", "AviciiVEVO");
  const { state, questions } = cleanupQuestions("Avicii - Levels (Official Video)", "AviciiVEVO", c);
  assert.equal(state.upload.title, "Avicii - Levels (Official Video)");
  assert.deepEqual(Object.keys(questions), ["artist", "title"]);
  for (const q of Object.values(questions)) {
    assert.equal(q.type, "choice");
    assert.deepEqual(Object.keys(q.criteria), [...c, KEEP]);
    assert.match(q.instructions, /`upload\.title`/);
  }
  assert.ok(validAnswer(questions.artist, pick("Avicii")));
  assert.ok(!validAnswer(questions.artist, pick("Made Up Artist")));
});

test("decideCleanup falls back to the upload on keep, low probability, same piece or unknown option", () => {
  const original = { title: "Avicii - Levels (Official Video)", artist: "AviciiVEVO" };
  const c = titleCandidates(original.title, original.artist);
  const keepAll = { ...original, changed: false };
  assert.deepEqual(decideCleanup({ artist: pick(KEEP), title: pick(KEEP) }, c, original), keepAll);
  assert.deepEqual(decideCleanup({ artist: pick("Avicii", 0.4), title: pick("Levels", 0.4) }, c, original), keepAll);
  assert.deepEqual(decideCleanup({ artist: pick("Levels"), title: pick("Levels") }, c, original), keepAll);
  assert.deepEqual(decideCleanup({ artist: pick("Invented"), title: pick("Invented") }, c, original), keepAll);
  assert.deepEqual(decideCleanup({}, c, original), keepAll);
  // one field confident, the other kept
  assert.deepEqual(decideCleanup({ artist: pick(KEEP), title: pick("Levels") }, c, original), { title: "Levels", artist: "AviciiVEVO", changed: true });
});

test("flagQuestions: state r0..rN and one Noul per result and flag", () => {
  const items = [
    { title: "Song (Live at Wembley)", channel: "Queen", duration: 300 },
    { title: "Song - Karaoke Version", channel: "Sing King", duration: null },
  ];
  const { state, questions } = flagQuestions(items);
  assert.deepEqual(Object.keys(state.results), ["r0", "r1"]);
  assert.equal(state.results.r1.channel, "Sing King");
  assert.equal(Object.keys(questions).length, items.length * WEB_FLAGS.length);
  assert.equal(questions.r1_karaoke.type, "noul");
  assert.match(questions.r1_karaoke.instructions, /`results\.r1\.title`/);
});

test("pickFlags keeps flags at or above 0.7 and ignores missing answers", () => {
  const n = (p) => ({ type: "noul", noul: p });
  const flags = pickFlags({ r0_live: n(0.95), r0_cover: n(0.69), r1_karaoke: n(0.7), r1_sped_up: n(0.1) }, 3);
  assert.deepEqual(flags, [["live"], ["karaoke"], []]);
});
