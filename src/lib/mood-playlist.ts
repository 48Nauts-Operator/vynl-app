import { db } from "@/lib/db";
import { askJev, jevStatus, type JevAnswer } from "@/lib/jev";
import { mapQueryToGenres } from "@/lib/genre-mapping";
import {
  EMPTY_PROFILE,
  chunkQuestions,
  fitQuestions,
  moodPoolSql,
  moodProfileQuestions,
  pickFittingTracks,
  pickMoodProfile,
  type PoolTrack,
} from "@/lib/mood-pool";
import { generatePlaylist, namePlaylist } from "@/lib/ai";

type Generated = { name: string; description: string; trackIds: number[] };

/** Below this many candidates the narrowed pool is too thin; use the whole library as today. */
const MIN_POOL = 10;
/** Below this many tracks Jev rated as fitting, let the LLM pick from the narrowed pool instead. */
const MIN_FIT = 5;

/**
 * VYNL-16: mood playlist from a scored candidate pool.
 * 1. Jev maps the mood to library genres and to mood/energy/beat/tags/refined genres (two requests in parallel).
 * 2. SQL narrows the library to up to 500 matching tracks.
 * 3. One Jev request (split if large) rates each candidate's fit; the best `count` make the playlist.
 * 4. The LLM only names it.
 * Fallbacks: Jev off or nothing to match on → today's generatePlaylist over the library;
 * fit scoring fails or too few fit → today's generatePlaylist over the narrowed pool.
 */
export async function generateMoodPlaylist(
  profileText: string,
  allTracks: { id: number; title: string; artist: string; genre?: string }[],
  mood: string,
  count = 20
): Promise<Generated & { method: string }> {
  const today = async (pool: typeof allTracks, method: string) => ({
    ...(await generatePlaylist(profileText, pool, mood, count)),
    method,
  });
  if (!jevStatus().active) return today(allTracks, "llm");

  const request = mood.trim();
  const profileQ = moodProfileQuestions(request);
  const [mapped, profileRes] = await Promise.all([
    mapQueryToGenres(request, { anyKind: true, timeoutMs: 8000 }),
    askJev(profileQ.state, profileQ.questions, { cacheKey: `mood-profile:${request.toLowerCase()}`, timeoutMs: 8000 }),
  ]);
  const profile = profileRes.ok ? pickMoodProfile(profileRes.answers) : EMPTY_PROFILE;
  const poolSql = moodPoolSql(mapped.genres, profile);
  const pool = poolSql ? (db.$client.prepare(poolSql.text).all(...poolSql.params) as PoolTrack[]) : [];
  console.log(
    `[mood-playlist] "${request}": genres [${mapped.genres.join(", ")}], mood ${profile.mood ?? "-"}, ` +
      `tags [${profile.styleTags.join(", ")}], refined [${profile.refinedGenres.join(", ")}] → ${pool.length} candidates`
  );
  if (pool.length < MIN_POOL) return today(allTracks, "llm");

  const poolForLlm = pool.map((t) => ({ id: t.id, title: t.title, artist: t.artist, genre: t.genre || undefined }));
  const { state, questions } = fitQuestions(request, pool);
  const results = await Promise.all(chunkQuestions(questions).map((qs) => askJev(state, qs, { timeoutMs: 20000 })));
  if (results.some((r) => !r.ok)) return today(poolForLlm, "jev-pool+llm");
  const answers: Record<string, JevAnswer> = Object.assign({}, ...results.map((r) => (r.ok ? r.answers : {})));
  const trackIds = pickFittingTracks(answers, pool, count);
  if (trackIds.length < Math.min(MIN_FIT, count)) return today(poolForLlm, "jev-pool+llm");

  const byId = new Map(pool.map((t) => [t.id, t]));
  const named = await namePlaylist(
    profileText,
    trackIds.map((id) => byId.get(id)!),
    mood
  );
  return { ...named, trackIds, method: "jev" };
}
