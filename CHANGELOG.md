# Changelog

## 2026-11-29: Sonos skipped tracks with "&" (and other reserved characters) in the path

- **Bug:** VynlSpot played one track on Sonos, then stopped while still showing "playing". The next track was "Top Gun Anthem" by "Harold Faltermeyer & Steve Stevens".
- **Cause (read in code, reproduced with the library's own encoder):**
  - `play-file` builds the stream URL with `encodeURIComponent`, so `&` becomes `%26`.
  - `setUriWithMetadata` ran `decodeURI`, which keeps reserved escapes (`%26`, `%2C`, `%2B` and so on). `@svrooij/sonos` 2.5.0 then runs `encodeURI` on `CurrentURI`, which turns `%26` into `%2526`.
  - The speaker requested `…Harold%20Faltermeyer%20%2526%20Steve…`, got 404 and stayed STOPPED. The control call still returned OK.
- **Fix (`src/lib/sonos.ts`):** for http URIs, `CurrentURI` is now the fully decoded URL with `&` written as `&amp;`. `encodeURI` leaves `&` raw in the SOAP XML, so it has to be an entity. The metadata is unchanged.
- **Verified:**
  - Ran the library's `generateRequestBody` with the old and the new code for four real paths (`&`, `[ ]`, `'`, and a plain path). The SOAP XML parses in both cases.
  - Fetching each resulting URL from the live server: the old code gets 404 for the `&` path and 206 for the others; the new code gets 206 for all four.
  - `tsc --noEmit` and `eslint src/lib/sonos.ts` pass.
- **Not verified:** playback on a speaker after deploy.
- **Known limit:** `#`, `?` and `%` in a file name still can't get through `encodeURI`. The fix would be serving Sonos audio by track id.

## Unreleased: Beets 2.x hardening and pinned tools (2026-11-29)

Agent: Claude Code. Ticket: VYNL-19 (plus a VYNL-11 fix). Branch: feature/jev.

### Change and reason
- Dockerfile installs beets, yt-dlp, spotdl and all 83 Python packages from docker/requirements-tools.txt (pip freeze of the tested image: beets 2.14.1, yt-dlp 2026.11.23, spotdl 4.6.0). Before, every build took whatever was newest, and a Beets upgrade migrates library.db.
- Duplicate removal (housekeeping and duplicate-clean) deleted the Beets row by Vynl's path only. Production stores `/Volumes/Music/library/...` while Vynl sees `/music/library/...`, so the Beets row was never removed; Beets 2.x relative paths missed too. The delete now tries every form (src/lib/beets-db.ts `beetsPathCandidates`).
- Beets Doctor reads `genre` when a database has no `genres` column (it failed with "no such column: genres") and splits Beets' `\␀` multi-values.
- vynl.db is snapshotted once per app version (`vynl.db.pre-<version>.bak`, VACUUM INTO) before the startup CREATE/ALTER statements.
- The scan's SELECT moved into `scanQuery` (src/lib/beets-db.ts) so it can be tested against real Beets databases.
- Jev genre mapping skips catch-all genres (Other, Unknown, Misc...): "Film-Music" had mapped to "Other".

### Verification
- node --test 41/41, including 4 real Beets fixtures (tests/fixtures/beets, made by make-fixtures.sh): an old Beets 2.0.0 library, it after 2.11.0, it after 2.14.1, and a fresh 2.14.1 library. Each returns all tracks, genres and paths. Doctor's query fails on the 2.0.0 fixture without the fix and works with it. Typecheck clean; no new lint warnings.
- Test container rebuilt: beets 2.14.1, yt-dlp 2026.11.23, spotdl 4.6.0; pip freeze equals the lock. Startup wrote vynl.db.pre-0.6.40.bak (integrity ok, 34 tracks, same as live); a restart wrote no second copy. Scan: 34 tracks, 0 errors.
- Real Jev (key in Settings): "Film-Music" maps to nothing on this library, "hiphop" to Hip-Hop and Rap (30 tracks), "chill rap" to Rap and Hip-Hop. Cache misses took 0.16 to 0.34 s.
- Production, read-only (cosmos): Beets 2.11.0, yt-dlp 2026.03.17, spotdl 4.5.0; library.db 9.6 MB with both `genre` and `genres`; all 14,372 paths absolute under `/Volumes/Music/library`; Beets `directory` is `/music/library`.
- PyPI and OSV (2026-11-29 07:28 UTC): the 8 direct packages are the latest stable releases with no advisories.

### Learnings
- The multi-valued `genres` field and relative paths came by Beets 2.11.0 at the latest, not with 2.14.1. The 2.11.0 migration splits "R&B / Hip-Hop" into two values.
- Production's paths stay absolute after upgrading: Beets makes a path relative only when it starts with `directory`, and `/Volumes/Music/library` does not start with `/music/library`.
- Beets 2.14.1 writes a full backup of library.db before each of its 11 migrations: about 106 MB for production's 9.6 MB file.
- Production's yt-dlp 2026.03.17 gets HTTP 403 from YouTube; streaming there needs the new image.

### Known issues
- soupsieve 2.10 (via beautifulsoup4, used by spotdl and syncedlyrics) has GHSA-6655-6qjp-jx7x and GHSA-mmhr-3c5m-f64f (HIGH) and GHSA-7g44-g9rc-x53w (MODERATE): denial of service from crafted CSS selectors. The fix (3.0.2+) needs Python 3.11.5; Debian 12 in node:20-slim has 3.11.2. Release decision open.
- The image runs Node 20, which reached end of life in April 2026.
- The fixture tests need Node 22.6+ (type stripping, node:sqlite); CI runs Node 20, so they run locally only.
- Duplicate removal still deletes files with fs.unlinkSync instead of FireStorage: VYNL-9.

## Unreleased: Jev switch, client and genre search (2026-11-28)

Agent: Claude Code. Tickets: VYNL-10, VYNL-11. Branch: feature/jev (on top of feature/external-import). Design: docs/superpowers/specs/2026-11-28-jev-provider-genre-map-design.md.

### Change and reason
- Settings has a "Jev (TypeSafe)" card: a "Use Jev" switch (off by default), the TypeSafe API key (stored server-side, shown masked), and Test connection. Jev runs only with the switch on and a key saved; otherwise every feature behaves as before. Andre asked for the switch and the key to live in Settings.
- One shared Jev client: src/lib/jev-core.ts (plain HTTP to POST /v1/systemone, typed answers, typed failures, never throws) and src/lib/jev.ts (settings, 2.5 s timeout, 24 h cache). The TypeSafe JS SDK needs Node 22; the image runs Node 20.
- Library search maps genre and mood queries to the library's genres with one cached Jev request per query (query kind plus one yes/no per genre). /search shows which genres were used. Without Jev, or when Jev fails, search uses plain text matching and says so.

### Verification
- node --test 34/34 (client: success, no key, HTTP status, timeout, network error, malformed answers, cache; genre splitting, questions, picking). Typecheck clean; no new lint warnings.
- Test container: switch off leaves search unchanged; switch on without a key makes Test connection say "No TypeSafe API key saved."; a fake key reached the real TypeSafe API and got "TypeSafe rejected the API key." (HTTP 401, 182 ms); search then fell back in 0.13 s with the note. The fake key was removed and the switch turned off afterwards.
- Headless Chrome: the Settings card renders with switch, key field and Test connection; no console errors.

### Not verified
- Real Jev answers: no TypeSafe key was available. "Film-Music" finding Soundtrack, the 0.5 threshold and miss latency are untested.

## Unreleased: import from external drives (2026-11-28)

Agent: Claude Code. Ticket: VYNL-21. Branch: feature/external-import. Design: docs/superpowers/specs/2026-11-28-external-import-design.md.

### Change and reason
- Andre entered his Mac's path for the WOS01 drive (`/Volumes/WOS01(5TB)/...`) in Library > Import on production and got "Path does not exist". The container only mounts `/volume1/Music`, and on cosmos the drive is `/mnt/@usb/sdg2`, an HFS+ drive the NAS mounts read-only.
- Browse button in Library > Import: lists folders the server can reach, limited to the import folder (`IMPORT_INBOX`, default `/music/import`) and read-only sources (`IMPORT_SOURCES`), with audio-file counts. New `GET /api/library/browse`; paths go through realpath and must stay inside a root.
- Batch Import from a source folder copies it into the import folder under a hidden temp name, checks every file's size against the source, renames it to a free name (`New`, `New (2)`, ...), then imports from there. The source is never written to.
- Per-file outcomes: each Beets run writes `-l <log>`. A file gone after the import was imported; one still there is Duplicate, No match or Not imported, using the Beets log. Folder rows show counts; clicking shows the files (`GET /api/library/import/batch?files=<index>`). A folder whose files are all duplicates counts as succeeded.
- The folder watcher skips folders a batch import has claimed, so two Beets runs never work on the same files.
- Single Import refuses folders on a read-only source and points to Batch Import.
- portainer-stack.yml: `/mnt/@usb:/external:ro`, `IMPORT_INBOX`, `IMPORT_SOURCES`. docker-compose.test.yml: `TEST_EXTERNAL` mounted read-only as `/external`.

### Verification
- node --test 24/24, including the path, log-parsing and outcome helpers. Typecheck clean; no new lint warnings.
- Test container (Beets 2.14.1) with a fake read-only drive: a new album was copied, size-checked and imported (2 imported); a track already in the library showed as Duplicate; importing the same folder again showed every file as Duplicate, imported nothing twice, and the copy got the name `New (2)`. Browse refused `/etc`, `/external/../music` and `/music` (403). The source files were unchanged after every run.
- Headless Chrome: Browse opened, listed the roots, drilled into `/external/WOS01/New`, "Use this folder" filled the path, Batch Import completed, and "1 duplicate" expanded to the file with its pill. No console errors.
- Found live: with no answer to its duplicate prompt, Beets logs `duplicate-keep` but leaves the file in place; that maps to Duplicate.

### Not verified
- On cosmos: the stack change is not applied, so the real drive hasn't been browsed or imported from Vynl.
- The 63,195 files already in `/volume1/Music/import` were not touched.

### Known issues
- "Cover rescan failed: fetch failed" appeared once in the post-import step (existing self-call over VYNL_HOST); the run before and after passed.
- Folder discovery goes two levels deep; deeper files are imported by Beets but not listed per file.

## 0.6.40 (2026-11-28)

Agent: Claude Code. Ticket: VYNL-8 (builds on VYNL-4 / PR #9074).

### Change and reason
- One place to find music in the library and on open platforms, play it through Vynl's own player including Sonos, and keep it in the library.
- New /search page: library (title, artist, album, genre, refined genre, style tags, with "Matched on" chips), YouTube, SoundCloud and radio. Spotify is not on this page.
- New GET /api/stream/<source>/<id>.mp3: yt-dlp piped to ffmpeg, MP3 320k, no-store, no Range. Ids are validated per source; processes are killed on disconnect.
- Search API gains youtube and soundcloud sources (one source failing does not fail the response) and LIKE wildcard escaping.
- Sonos play-uri prefixes relative stream URLs with the LAN base (resolveSonosAudioBase).
- Acquisition jobs take source + sourceId (YouTube or SoundCloud) and a new acquisition_jobs.source column (guarded ALTER). The staged file is kept when import fails (RULE #1). Metadata values are now quoted for ffmpeg; titles with spaces broke every download before.
- Download button and player Keep button guard against duplicate jobs; live progress ring.
- Player: stream duration falls back to the search result's duration (it showed "Infinity:NaN").
- tsconfig: allowImportingTsExtensions, so pure modules can import each other with .ts and node --test can load them.

### Affected areas
- Sidebar: Search and Downloads (with running-job count) added; dead /youtube link removed; "Find Music" replaced.
- /acquire: Downloads and Albums (Lidarr) tabs; track search moved to /search.
- Search API, stream route, Sonos play-uri, acquisition jobs, player, tsconfig.

### Verification
- Fixture tests: node --test 16/16 pass (fixtures recorded from real yt-dlp output). Typecheck clean; lint 0 errors.
- Live (dev server, Node 20.20.2): YouTube and SoundCloud stream routes return 200 audio/mpeg, valid 320 kbps MP3; invalid id returns 400; an aborted stream leaves no yt-dlp or ffmpeg processes; a missing video ends with an error.
- Live search "house": 12 YouTube, 12 SoundCloud, 10 radio results; a forced SoundCloud failure still returned the other sources.
- Browser (headless Chrome): Play on a YouTube row on /search advanced playback about 10 s; a double click on Download sent one request; progress ring and "Added to library" shown (job responses mocked via CDP); every sidebar link resolves; /acquire tabs render.
- Real yt-dlp + ffprobe: title "Me at the zoo" and artist "jawed's channel" tags intact.
- Download with real yt-dlp ended at the Beets step (beet not installed locally) and kept the staged file with its path in the error.

### Fixes from final review
- C1: a Beets import that exits 0 without moving the file (duplicate skip) now fails the job and keeps the staged file; a failure after a successful import says the track was imported and only the library refresh failed.
- I1: each stream runs yt-dlp in its own temp dir (removed on end, error or cancel), so HLS `--Frag` files no longer land in the app directory.
- I2: streams have a 60 s idle timeout and a cap of 4 concurrent (503 "Too many streams" above it); /search aborts the previous fetch and the server kills yt-dlp searches when the request aborts.
- I3: YouTube and SoundCloud searches start before the Spotify and radio fetches; the radio fetch times out after 8 s.
- M1: streams use `-f bestaudio/best`.
- M2: the seek slider is disabled for YouTube and SoundCloud streams.
- M3: history POST sends `trackId: null` for streams (id 0 broke the foreign key).
- M4: POST /api/acquisition/jobs returns the existing queued or running job for the same source and id.
- M5: SoundCloud thumbnails prefer the t500x500 rendition over "original".
- C1 verified live with a fake `beet` that exits 0 without moving the file: the job ended in error with "Beets did not import the file", the staged file stayed, and a repeat POST returned the same job id. I1 and I2 verified live: no `--Frag` files or stream temp dirs left, and 5 concurrent streams gave four 200 and one 503.

### Beets 2.x compatibility and local test container
- Library scan (src/lib/adapters/beets-adapter.ts) reads `genres` when `genre` is missing and resolves relative Beets paths against MUSIC_LIBRARY_PATH. Reason: the image installs Beets unpinned, and Beets 2.14.1 renamed `genre` to the multi-valued `genres` and stores paths relative to its music folder. A fresh library.db failed every scan with "no such column: items.genre", and the old code silently skipped relative paths.
- New docker-compose.test.yml plus `just test-up`, `test-logs` and `test-down`: the production image built from the checkout, run against a test music folder on port 3102. Data goes in .vynl-test/, which git and Docker ignore.
- Verified in the test container (Beets 2.14.1, yt-dlp 2026.11.23): a real Beets import of a 33-file test library went in with 34 Beets items; the scan then added 34 tracks with genres and covers, no errors. The LAN address answers (needed for Sonos).
- When both columns exist (a database that Beets has already migrated), the scan prefers `genres` and falls back to `genre`. The old column stops being updated after the migration. Checked with an in-memory SQLite case covering migrated, old-only and new-only rows.
- Build fix (src/lib/db/index.ts): during `next build` each worker uses an in-memory database. The parallel page-data workers all initialised one fresh vynl.db file, and the build failed at random with SQLITE_BUSY ("database is locked"). This failed 2 of 5 Docker builds before the fix; after it, 3 builds passed, including 2 with the build stage rebuilt without cache. The running app still uses /app/data/vynl.db (checked in the test container).
- Found: importing files without title or track tags renames them to `00.mp3`, `00.1.mp3` and so on (path format `$track $title`, fallback `--noautotag`). This was already the behaviour before this branch; not fixed here.
- Remaining Beets 2.x work (pinning, housekeeping deletes by absolute path, Beets Doctor, vynl.db backup, fixtures): VYNL-19. Explainer: KB page vynl/dependency-migrations.

### Not verified
- Sonos playback of streams (no speaker reachable); browser audio not checked by ear.
- A successful Beets import and rescan (beet not installed locally); the "complete" UI only with mocked job responses.
- Library genre and style matching on real rows (local DB empty); unit tests only.

### Known limits and next steps
- No seeking inside streams (no Range support).
- yt-dlp must be current: local Homebrew 2026.03.17 got HTTP 403 from YouTube; 2026.11.23 works. The Docker image installs the latest yt-dlp at build time (unpinned), so production depends on a recent image build.
- Failed-download staging folders accumulate; no cleanup or retry UI yet.
- Follow-ups filed as VYNL-10 to VYNL-18; VYNL-11 is fuzzy genre mapping for /search (Jev query mapping).

### References
- Ticket VYNL-8; branch agent/nautbot/chat-bf90d4fcf872377775d863a2 (VYNL-4).
- Spec: docs/superpowers/specs/2026-11-28-music-search-stream-acquire-design.md
- Plan: docs/superpowers/plans/2026-11-28-music-search-stream-acquire.md
- Mockup: Paper file "Vynl.music", page "App · Search & Acquire".
- Commits are on branch feature/music-search.
