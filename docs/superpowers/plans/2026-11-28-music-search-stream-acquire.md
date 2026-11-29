# Music Search, Stream and Acquire Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `/search` page that finds music in the library (including by genre/style) and on YouTube and SoundCloud, streams any external result through the Vynl player (browser and Sonos), and downloads it into the library via Beets.

**Architecture:** Builds on PR #9074 (`agent/nautbot/chat-bf90d4fcf872377775d863a2`): yt-dlp search, persisted `acquisition_jobs`, Beets import and rescan. Pure, dependency-free helpers live in small `src/lib/*.ts` modules so `node --test` can import them directly. Streaming is a server route that pipes `yt-dlp` into `ffmpeg` and returns MP3, so the player only ever holds a stable Vynl URL.

**Tech Stack:** Next.js 15 (App Router), React 19, zustand, Drizzle + better-sqlite3, Tailwind 4, lucide-react, yt-dlp + ffmpeg (already in the Docker image), Node 26 `node --test` (native TS type stripping).

**Spec:** `docs/superpowers/specs/2026-11-28-music-search-stream-acquire-design.md`. Mockup: Paper file "Vynl.music", page "App · Search & Acquire".

## Global Constraints

- No new npm or system dependencies.
- Never pass user input to a shell; `spawn(cmd, args, { shell: false })` only. Every external id is validated against its source's pattern before use.
- Pure modules used by tests must import only relative paths (no `@/`, no `server-only`, no DB).
- RULE #1: never delete a downloaded file before Beets import has succeeded.
- RULE #2: when renaming a shared field, grep every consumer and update all of them in the same task.
- Do not touch `src/app/api/audio/[...path]/route.ts` (unrelated uncommitted change in the main checkout).
- English in code and commits. Commit after every task; never push (the user releases).
- Test command: `node --test tests/`. Also `npm run typecheck` and `npm run lint` must pass at the end of every task.

## Review Focus

1. A stream request for a deleted/private video: yt-dlp exits non-zero. Expect the route to end the response with an error (browser fires `error`, player stops) and no orphan `yt-dlp`/`ffmpeg` processes. Pinned in Task 2.
2. The listener skips or closes the tab mid-stream: expect both child processes killed within a second. Pinned in Task 2.
3. A search where one source fails or times out (no network to SoundCloud): expect the other sources' results to still return. Pinned in Task 3.
4. Download fails at the Beets step: expect the staged file kept and its path in the job error. Pinned in Task 5.
5. Query with SQL `LIKE` wildcards (`100%`, `_`) or quotes: expect no crash and literal matching good enough (Drizzle parameterises; wildcard over-match is acceptable). Pinned in Task 3.

---

### Task 0: Branch and worktree

- [ ] **Step 1:** Outside the sandbox (worktree commands need it), from the main checkout:
  `git worktree add ../vynl-worktrees/music-search -b feature/music-search agent/nautbot/chat-bf90d4fcf872377775d863a2`
- [ ] **Step 2:** Copy the spec and this plan from the main checkout's `docs/superpowers/` into the same paths in the worktree. `npm ci` in the worktree.
- [ ] **Step 3:** Run `node --test tests/` → expect the 2 existing tests PASS.
- [ ] **Step 4:** Commit: `docs: design and plan for music search, stream and acquire`.

All later tasks run in `../vynl-worktrees/music-search`.

### Task 1: External source helpers (pure)

**Files:**
- Create: `src/lib/external-source.ts`
- Test: `tests/external-source.test.mjs`, fixture `tests/fixtures/scsearch.jsonl`, `tests/fixtures/ytsearch.jsonl`

**Interfaces:**
- Consumes: `cleanAcquisitionText(value, fallback?)` from `./acquisition-command`.
- Produces:
  - `type ExternalSource = "youtube" | "soundcloud"`; `const EXTERNAL_SOURCES: readonly ExternalSource[]`
  - `type ExternalTrack = { source: ExternalSource; id: string; title: string; artist: string | null; duration: number | null; thumbnail: string | null; url: string }`
  - `isValidSourceId(source: ExternalSource, id: string): boolean` (youtube `/^[A-Za-z0-9_-]{6,32}$/`, soundcloud `/^\d{1,20}$/`)
  - `sourceUrl(source, id): string` (youtube `https://www.youtube.com/watch?v=<id>`, soundcloud `https://api.soundcloud.com/tracks/<id>`); throws `Error("Invalid external track id")` on a bad id or unknown source
  - `searchArgs(source, query: string, count: number): string[]` → `["ytsearch<n>:<q>" | "scsearch<n>:<q>", "--dump-json", "--flat-playlist", "--no-warnings", "--ignore-errors", "--no-playlist"]`, count clamped to 1..25, query cleaned
  - `parseSearchLine(source, line: string): ExternalTrack | null` (null for blank, non-JSON or invalid id; youtube thumbnail `https://i.ytimg.com/vi/<id>/hqdefault.jpg`; soundcloud thumbnail = last `thumbnails[].url` if it starts with `https://`, else null; `artist` = `channel || uploader` cleaned, or null)
  - `streamPath(source, id): string` → `/api/stream/<source>/<id>.mp3`
  - `parseStreamParams(source: string, idWithExt: string): { source: ExternalSource; id: string } | null` (requires `.mp3` suffix, valid source and id)

- [ ] **Step 1:** Record real fixtures: `yt-dlp "ytsearch2:deep house mix" --dump-json --flat-playlist --no-warnings > tests/fixtures/ytsearch.jsonl` and the same with `scsearch2:` into `scsearch.jsonl`. Confirm each SoundCloud line has a numeric `id`. If not, stop and report: the id scheme above is wrong.
- [ ] **Step 2: Write the failing tests** in `tests/external-source.test.mjs`:
  - `isValidSourceId("youtube","abc_DEF-123") === true`; `("youtube","../etc") === false`; `("soundcloud","123456") === true`; `("soundcloud","abc") === false`
  - `sourceUrl("soundcloud","42") === "https://api.soundcloud.com/tracks/42"`; `assert.throws(() => sourceUrl("youtube","x;rm"), /Invalid/)`
  - `searchArgs("soundcloud","Film Music\n",99)[0] === "scsearch25:Film Music"`; `searchArgs("youtube","house",0)[0] === "ytsearch1:house"`
  - every line of each fixture parses to a non-null `ExternalTrack` with matching `source` and `isValidSourceId(source, id)`; `parseSearchLine("youtube","not json") === null`
  - `parseStreamParams("youtube","abc_DEF-123.mp3")` deep-equals `{ source:"youtube", id:"abc_DEF-123" }`; `parseStreamParams("youtube","abc_DEF-123")`, `("spotify","123.mp3")`, `("soundcloud","1/2.mp3")` all `null`
- [ ] **Step 3:** Run `node --test tests/external-source.test.mjs` → FAIL (module missing).
- [ ] **Step 4:** Implement `src/lib/external-source.ts`.
- [ ] **Step 5:** Run `node --test tests/` → all PASS.
- [ ] **Step 6:** Commit: `feat(search): external source helpers for YouTube and SoundCloud`.

### Task 2: Stream route

**Files:**
- Modify: `src/lib/acquisition.ts` (search function + stream opener)
- Modify: `src/app/api/acquisition/search/route.ts` (caller of the renamed search)
- Create: `src/app/api/stream/[source]/[id]/route.ts`

**Interfaces:**
- Consumes: Task 1 helpers.
- Produces:
  - `searchExternal(source: ExternalSource, query: string, limit = 12): Promise<ExternalTrack[]>` replaces `searchExternalTracks`; update its only caller (`/api/acquisition/search`) to `searchExternal("youtube", query)`. Remove the old function and the local `ExternalTrack`/`VIDEO_ID` duplicates in `acquisition.ts`.
  - `openAudioStream(source: ExternalSource, id: string, signal: AbortSignal): ReadableStream<Uint8Array>`
  - `GET /api/stream/<source>/<id>.mp3` → 200 `audio/mpeg`, `Cache-Control: no-store`, `Accept-Ranges: none`, no `Content-Length`; 400 JSON `{ error: "Invalid stream" }` when `parseStreamParams` returns null.

`openAudioStream`: spawn `yt-dlp -f bestaudio --no-playlist --no-warnings -o - <sourceUrl>` and `ffmpeg -hide_banner -loglevel error -i pipe:0 -vn -f mp3 -b:a 320k pipe:1`; pipe yt-dlp stdout into ffmpeg stdin; enqueue ffmpeg stdout chunks, pausing ffmpeg stdout when `controller.desiredSize <= 0` and resuming in `pull`. On `signal` abort or stream `cancel`, kill both with SIGKILL. If either exits non-zero before ffmpeg stdout ends, `controller.error(new Error("Stream failed"))` and log stderr tail server-side only. Route passes `request.signal`; `export const dynamic = "force-dynamic"`.

- [ ] **Step 1:** Implement the above.
- [ ] **Step 2:** Start `npm run dev`. Take one id from `tests/fixtures/ytsearch.jsonl` and one from `scsearch.jsonl`. For each: `curl -s -o $TMPDIR/s.mp3 --max-time 20 http://localhost:3101/api/stream/<source>/<id>.mp3; file $TMPDIR/s.mp3` → contains `MPEG ADTS, layer III` (or `Audio file with ID3`). Delete the file in the same command.
- [ ] **Step 3 (Review Focus 1):** `curl -s -o /dev/null -w "%{http_code}" http://localhost:3101/api/stream/youtube/AAAAAAAAAAA.mp3` (nonexistent video) → curl ends within 30 s; then `pgrep -fl "yt-dlp|ffmpeg"` shows none from this request.
- [ ] **Step 4 (Review Focus 2):** start a valid stream with `curl ... --max-time 3`, then after 2 s `pgrep -fl "yt-dlp|ffmpeg"` → empty.
- [ ] **Step 5:** `curl -s -w "%{http_code}" http://localhost:3101/api/stream/youtube/..%2Fetc.mp3` → `400`.
- [ ] **Step 6:** Stop the dev server. `node --test tests/ && npm run typecheck && npm run lint` → pass. Commit: `feat(stream): stream YouTube/SoundCloud audio as MP3 through Vynl`.

### Task 3: Search API with genre matching and web sources

**Files:**
- Create: `src/lib/search-match.ts`; Test: `tests/search-match.test.mjs`
- Modify: `src/app/api/library/search/route.ts`

**Interfaces:**
- Consumes: `searchExternal`, `streamPath` (Tasks 1–2); `trackAudioFeatures` from `@/lib/db/schema` (`genreRefined`, `styleTags`, keyed by `trackId`).
- Produces:
  - `matchedFields(row: { title?: string|null; artist?: string|null; album?: string|null; genre?: string|null; genreRefined?: string|null; styleTags?: string|null }, query: string): string[]` → labels in this order: `"title"`, `"artist"`, `"album"`, `"genre: <genre>"`, `"<genreRefined>"`, `"style: <tag>"` for each JSON tag containing the query (case-insensitive; invalid JSON ignored).
  - `SearchResult` gains `source: "local" | "spotify" | "youtube" | "soundcloud" | "radio"`, `externalId?: string`, `thumbnail?: string`, `matchedOn?: string[]`. Response stays `{ results: SearchResult[] }`.
  - Sources `youtube` and `soundcloud` accepted in `sources=`; default stays `local,spotify,radio` so existing callers are unchanged.

- [ ] **Step 1: Write failing tests** in `tests/search-match.test.mjs`:
  - `matchedFields({ title:"Sunday", genre:"House", genreRefined:"Deep House", styleTags:'["groovy","house-y"]' }, "house")` deep-equals `["genre: House","Deep House","style: house-y"]`
  - `matchedFields({ title:"100% Pure" }, "100%")` deep-equals `["title"]` (Review Focus 5)
  - `matchedFields({ styleTags:"not json" }, "x")` deep-equals `[]`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement `search-match.ts`. **Step 4:** Run → PASS.
- [ ] **Step 5:** In the route, local search: left join `trackAudioFeatures` on `trackId`, match `title|artist|album|tracks.genre|genreRefined|styleTags` with `LIKE %q%`, dedupe by track id, limit 50, attach `matchedOn`. Web sources: run each requested source with `Promise.allSettled` (one failing source must not fail the response); map each `ExternalTrack` to `{ source, title, artist: artist ?? "Unknown", duration, thumbnail, externalId: id, streamUrl: streamPath(source,id) }`.
- [ ] **Step 6 (Review Focus 3):** with dev server running, `curl "localhost:3101/api/library/search?q=house&sources=local,youtube,soundcloud,radio"` → JSON with results for each source. Then temporarily force `searchExternal("soundcloud", …)` to throw (edit, request, revert in one step) → response still 200 with the other sources.
- [ ] **Step 7:** Tests, typecheck, lint pass. Commit: `feat(search): genre/style matching and YouTube/SoundCloud sources`.

### Task 4: Streams in the player and on Sonos

**Files:**
- Create: `src/lib/sonos-uri.ts`; Test: `tests/sonos-uri.test.mjs`
- Modify: `src/store/player.ts` (Track.source union), `src/app/api/sonos/control/route.ts` (play-uri), `src/components/library/UnifiedSearch.tsx` (source union only)

**Interfaces:**
- Produces: `toSonosUri(uri: string, base: string): string` → if `uri` starts with `/`, return `base.replace(/\/$/,"") + uri`; otherwise `uri` unchanged. `Track.source` adds `"soundcloud"`.

- [ ] **Step 1: Failing tests:** `toSonosUri("/api/stream/youtube/abc_DEF-123.mp3","http://192.168.1.5:3101/")` → `"http://192.168.1.5:3101/api/stream/youtube/abc_DEF-123.mp3"`; `toSonosUri("http://radio.example/stream","http://x")` → unchanged.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; in `play-uri`, call `sonos.playUri(speaker, toSonosUri(uri, resolveSonosAudioBase(request)), isRadio)`. Add `"soundcloud"` to every `source` union (grep `"local" | "spotify" | "youtube"` across `src/`). **Step 4:** Run → PASS.
- [ ] **Step 5:** Manual: in the browser, set a Track with `source:"youtube"`, `streamUrl` from Task 2 via the dev console or Task 6 page; confirm audio plays. Sonos: if a speaker is reachable, play the same; otherwise record "Sonos not verified" in the commit body.
- [ ] **Step 6:** Tests, typecheck, lint. Commit: `feat(player): play external streams in browser and on Sonos`.

### Task 5: SoundCloud downloads and safe staging

**Files:**
- Modify: `src/lib/acquisition-command.ts`, `src/lib/acquisition.ts`, `src/lib/db/schema.ts`, `src/lib/db/index.ts`, `src/app/acquire/page.tsx` (caller), `tests/acquisition-command.test.mjs`

**Interfaces:**
- Consumes: `isValidSourceId`, `sourceUrl`, `ExternalSource` (Task 1).
- Produces:
  - `TrackRequest` renames `videoId` → `sourceId` and adds `source: ExternalSource`. All consumers updated (`src/app/acquire/page.tsx:49`, tests, `startTrackAcquisition`).
  - `normalizeTrackRequest` throws `"Invalid external track id"` via `isValidSourceId`; `buildYtDlpArgs` uses `sourceUrl(input.source, input.sourceId)` as its first arg.
  - `acquisition_jobs.source TEXT NOT NULL DEFAULT 'youtube'`: add to the `CREATE TABLE`, to `schema.ts` (`source: text("source").notNull().default("youtube")`), and a guarded `ALTER TABLE acquisition_jobs ADD COLUMN source …` in `try/catch` (pattern at `src/lib/db/index.ts:416`).
  - `POST /api/acquisition/jobs` body: `{ source, sourceId, title, artist?, album?, artworkUrl?, trackNumber?, discNumber?, wishlistId? }`.

- [ ] **Step 1: Update and add tests:** existing tests use `{ source:"youtube", sourceId:… }`; new: `normalizeTrackRequest({ source:"soundcloud", sourceId:"123456", title:"X" }).sourceId === "123456"`; `assert.throws(() => normalizeTrackRequest({ source:"soundcloud", sourceId:"abc", title:"X" }), /Invalid/)`; `buildYtDlpArgs({ source:"soundcloud", sourceId:"42", title:"X" }, "/s/%(ext)s")[0] === "https://api.soundcloud.com/tracks/42"`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement the interface changes.
- [ ] **Step 4 (Review Focus 4, RULE #1):** in `ingestTrack`, remove the staging dir only after the rescan step succeeds. On any error keep it, set `outputPath` to the job dir, and append `" Staged file kept at <jobDir>"` to `error`.
- [ ] **Step 5:** Run tests → PASS. Manual: with dev server and `PATH` lacking `beet` (`PATH=$(dirname $(which node)):/usr/bin:/bin npm run dev` with yt-dlp/ffmpeg symlinked into a temp bin), POST a short YouTube track → job ends `error` mentioning the staged path, and the file exists there. Remove that staged file in the same shell call.
- [ ] **Step 6:** Typecheck, lint. Commit: `feat(acquire): SoundCloud downloads; keep staged files on failed import`.

### Task 6: `/search` page

**Files:**
- Create: `src/app/search/page.tsx`, `src/lib/acquisition-client.ts`
- Reuse patterns from `src/components/library/UnifiedSearch.tsx` (debounce, `setTrack` mapping); do not delete it.

**Interfaces:**
- Consumes: `GET /api/library/search?sources=local,youtube,soundcloud,radio&q=…` (Task 3), `POST /api/acquisition/jobs` and `GET /api/acquisition/jobs/<id>` (Task 5), `usePlayerStore` `setTrack`/`addToQueue`.
- Produces (`acquisition-client.ts`, `"use client"`):
  - `startDownload(r: { source: ExternalSource; externalId: string; title: string; artist?: string; thumbnail?: string }): Promise<{ id: string }>` (maps to the POST body; `artworkUrl` = thumbnail only if https)
  - `useAcquisitionJob(jobId: string | null): { status: string; progress: number; phase: string; error?: string } | null` polling every 2000 ms, stopping at `complete` or `error`.

Layout per the approved mockup: big search field (debounce 300 ms, min 2 chars); chips All / Library / YouTube / SoundCloud / Radio with counts; left column "In your library" (first 5, "Show all N" expands; "Matched on" chips from the union of `matchedOn`) with Radio below; right column "From the web" grouped YouTube then SoundCloud. External rows: thumbnail with duration, MIX badge when `duration > 1200`, fixed-width action slot with Play (`setTrack`), Queue (`addToQueue`), Download (→ progress ring while running → check + "Added to library" when complete; error shows the message in the subtitle). Track mapping for external results: `{ id: 0, title, artist, album: "", duration, coverPath: thumbnail, source, sourceId: externalId, streamUrl }`. Use Vynl tokens (`bg-background`, `text-muted-foreground`, `bg-primary`, accent cyan) and plain `<img>` for external thumbnails.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** Verify in a real browser (headless Chrome via CDP is fine): load `/search`, type "house", see all groups; click Play on a YouTube row → `audio.currentTime` advances within 15 s; click Download on a short track → ring appears, job reaches `complete` (requires Beets locally; if unavailable, confirm it reaches `error` with the staged path and say so). Console has no errors.
- [ ] **Step 3:** Typecheck, lint. Commit: `feat(search): /search page with stream and download`.

### Task 7: Sidebar, Keep button, `/acquire` tabs

**Files:**
- Modify: `src/components/layout/Sidebar.tsx`, `src/components/player/PlayerBar.tsx`, `src/app/acquire/page.tsx`

- [ ] **Step 1:** Sidebar: add `{ href: "/search", label: "Search", icon: Search }` to the top group and `{ href: "/acquire", label: "Downloads", icon: Download }` to Discovery with a count of jobs whose status is `queued|running` (poll `/api/acquisition/jobs` every 5000 ms; hide the badge at 0). Remove the `/youtube` item (its page doesn't exist). If PR #9074 already added an `/acquire` item, replace it rather than duplicating.
- [ ] **Step 2:** PlayerBar: when `currentTrack.source` is `youtube` or `soundcloud` and `streamUrl` is set, show "Streaming from <YouTube|SoundCloud> · not in library" under the title and a **Keep** button calling `startDownload`; after it starts, show progress via `useAcquisitionJob` and "Added to library" on completion.
- [ ] **Step 3:** `/acquire`: two tabs (Radix Tabs, already a dependency): **Downloads** (the existing jobs list) and **Albums** (the existing Lidarr album search and request, unchanged). Remove the track-search mode from this page; `/search` replaces it.
- [ ] **Step 4:** Browser check: every sidebar link resolves (no 404); Keep on a streaming track starts a job visible on `/acquire` Downloads; Albums tab still searches when Lidarr is configured (if not configured, it shows the existing "Lidarr is not configured" message).
- [ ] **Step 5:** Typecheck, lint, tests. Commit: `feat(ui): Search and Downloads nav, Keep from player, acquire tabs`.

### Task 8: Changelog and final verification

- [ ] **Step 1:** Bump `package.json` version to `0.6.40`. Create `CHANGELOG.md` (project's first) with a `0.6.40` entry: what changed and why, affected areas, actual verification done (including anything not verified, e.g. Sonos, live Beets), known limits (no seeking in streams; YouTube/SoundCloud extractor breakage depends on yt-dlp version), next steps (Jev query mapping for fuzzy genres).
- [ ] **Step 2:** `node --test tests/ && npm run typecheck && npm run lint && npm run build` → all pass.
- [ ] **Step 3:** Commit: `chore(release): v0.6.40 changelog`. Do not push.
