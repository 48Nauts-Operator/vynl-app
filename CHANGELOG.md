# Changelog

## v0.6.41 release (2026-11-29): split-album fix, background track analysis

Agent: Claude Code. Released on Andre's request ("look at VYNL-27 lets put that also in and then we run a release"). Ships the two sections below.

### CVE and advisory check (2026-11-29, this tree and image)
- No dependency changed since v0.6.40 (package.json only bumps the version; lockfile and `docker/requirements-tools.txt` unchanged).
- `npm audit --omit=dev`: 0 vulnerabilities.
- Trivy (aquasec/trivy latest) on `vynl:test` built from this tree, HIGH and CRITICAL with a fix: 0.

### Deploy and rollback
- NAS: Portainer, stack `vynl`, Update with "Re-pull image". No stack change needed.
- On first start Vynl backs up `vynl.db` to `vynl.db.pre-0.6.41.bak` and adds the `track_audio_features.model` column.
- To use VYNL-27 on the NAS: LLM Provider = LM Studio, the model host's address, then switch on "Analyse in the background" in Library Analysis. Production's OpenRouter key currently fails with 401.
- Rollback: Portainer image `ghcr.io/48nauts-operator/vynl-app:v0.6.40`. The extra column is harmless to v0.6.40.

## Background track analysis with any LLM provider (VYNL-27)

Agent: Claude Code. Andre: "we need a worker that runs in the background, daily / weekly to ingest details using a local AI"; "for the App (Server) we of course have to leave the choice (local LLM, OpenRouter) or API Key".

### Change and reason
- Settings already had the provider choice (Anthropic, OpenRouter, Ollama, LM Studio), the model list from `<address>/models` and a connection test. Kept; a failed fetch now says why ("localhost" inside the container, or LM Studio's "Serve on Local Network") in the model list, the connection test and the analysis error.
- Thinking off for local models: analysis requests to LM Studio and Ollama send `reasoning_effort: "none"` and `chat_template_kwargs.enable_thinking: false` (new `thinking: false` option in `generateText`). Other callers and providers are unchanged.
- The analysis now asks for a mood from the Jev vocabulary (`MOODS` in `src/lib/jev-vocab.ts`) and compact JSON. Jev stays the source of truth: the LLM never overwrites a Jev row, and Jev keeps an LLM mood only where it has none.
- New column `track_audio_features.model` (guarded `ALTER`): the model that wrote an LLM row.
- Background schedule (`src/lib/analysis-schedule.ts`, started from `src/instrumentation.ts`): off by default, so nobody's paid API key gets a 14k-song bill unasked. Switched on in Settings > Library Analysis, it checks every 10 minutes; from 03:00 server time it runs new songs once a day, and weekly also redoes LLM rows from another model. Stamps live in app settings, so a restart keeps the schedule; a run in progress blocks the next one.
- A run stops after 3 failed batches in a row (wrong key, server down) instead of sending every batch. Production's OpenRouter 401 would otherwise fail 700 batches.
- Settings shows the switch, provider and model, and the last run (time, kind, model, analysed, errors, error text), saved in app settings.

### Verification
- 114/114 tests (new: schedule decision), `tsc --noEmit` clean.
- LM Studio on the Mac Studio (`google/gemma-4-12b-qat`): the same request used 261 reasoning tokens without the flags and 0 with them.
- Test container (vynl:test from this tree, 34-song test library, LLM set to LM Studio on the Mac Studio, test DB backed up first):
  - Wrong port: every batch failed fast with "Can't reach ... Serve on Local Network"; the model list for `localhost:1234` explains that localhost is the container. The run reported "complete" with 0 analysed, now "error".
  - Real run: 34/34 analysed, 0 errors, 175 s for two batches of 20 and 14. The 28 new LLM rows all carry a mood from `MOODS` and the model name; the 6 Jev-only rows got BPM and key and kept their mood. Values plausible (Usher "DJ Got Us Fallin' In Love" 128 BPM, Electropop, Euphoric); untagged "Unknown Artist - 00" files get generic guesses.
- Schedule: switched on, container restarted; the first check (60 s) ran the weekly pass and saved it (0 to do). With the model of 3 LLM rows cleared and the weekly stamp removed, the next restart's weekly pass redid exactly those 3 (3/3, 0 errors). `PUT {schedule:"yes"}` returns 400.
- Settings > Library Analysis (headless Chromium): switch, provider and model, and "Last run (weekly, google/gemma-4-12b-qat) ... complete, 3/3 analysed" shown.
- The test DB was restored from its backup afterwards (Anthropic settings, 6 Jev rows, no analysis settings).
- Not tested: Ollama, OpenRouter and Anthropic with the new options (they ignore or never receive the thinking flags; the code path is unchanged); the 30-song spot check and the full production pass from the ticket.

## Split Albums merged different artists' albums

Agent: Claude Code. Reported by Andre on the NAS (v0.6.40): Settings > Library Health > Split Albums showed "Coming Home" by Lionel Richie (24) and Usher (22) as one split album and offered to merge it. Andre: "there should be merging only if it is indeed the same album"; Jev validates it.

### Change and reason
- Detection (`api/library/housekeeping/split-albums`): grouped by album title alone since the Tunify code (1700814). Credits are now grouped by main artist (`splitArtistClusters` in `src/lib/library-checks.ts`); only a group with more than one credit ("Falco" and "Falco, Mixer") is a split. Two albums that share a title no longer show up.
- Merge (`mergeSplitAlbum` in `api/library/housekeeping/route.ts`): moved and retagged every track with that title (`WHERE album = ?`), and in Beets kept one album row with that title and deleted the rest. Clicking Merge on "Coming Home" would have moved Usher's files into Lionel Richie's folder. It now takes the card's artist credits and touches only tracks and Beets album rows with those credits. `merge-split-album` returns 400 without `artists` (or Library checks `parts`) that include `primaryArtist`.
- Jev: each Settings split is asked whether its credits are one release (`creditSplitQuestions`, at most 40 per load, cached 24 h). The card shows Jev's percentage; Merge is disabled below 50%, and "Merge all" skips those. Library checks (VYNL-22) now also disables Merge when Jev doubts a candidate; before it only dimmed the card. With Jev off, the main-artist rule is the only gate.
- Cards are keyed by album and main artist, since one title can now produce two cards.

### Verification
- 113/113 tests (new: `splitArtistClusters` keeps Richie and Richie feat. Usher, drops Usher), `tsc --noEmit` clean.
- Local test container (vynl:test from this tree, Jev active), scratch library with "Coming Home" by Lionel Richie, "Lionel Richie feat. Usher" and Usher, plus "Falco 3" by Falco and "Falco, Mixer":
  - Detection: two cards, Coming Home (Richie + Richie feat. Usher, Jev 71%) and Falco 3 (Jev 49%). Usher's album is not listed.
  - `merge-split-album` without `artists`: 400.
  - Merge Coming Home: 2 tracks updated, 1 file moved; Usher's file, Vynl row and Beets album row unchanged.
  - Settings page (headless Chromium screenshot): Jev percentage shown, Merge enabled at 71%, disabled at 49% ("not merged").
  - Test rows, Beets rows and scratch files removed afterwards; container stopped.
- Known limit: Jev judged the two-track Falco test case 49%. On thin evidence it blocks a real split; that is the intended side to err on. Not yet checked against production data.
- Not checked: Library checks (VYNL-22) disabled Merge in the browser; covered by tsc only.

## v0.6.40 release (2026-11-29): security upgrades, Node 24, all of the below

Agent: Claude Code. Released on Andre's request ("commit and push all, then run a release to the NAS", "then we also need to upgrade").

### Change and reason
- v0.6.40 ships every section below down to "0.6.40 (2026-11-28)": music search, external import, the Jev switch and features, the Beets 2.x hardening, the Sonos "&" fix and api/stats/insights. v0.6.40 was never tagged, so the version stays.
- The pre-deploy CVE check found a critical RCE and many high advisories in Next.js 15.3.2, plus high advisories in drizzle-orm, sharp, music-metadata, postcss, nanoid and source-map-js. Production v0.6.39 runs the same Next.js. Upgrades:
  - next and eslint-config-next 15.3.2 to 15.5.29, the maintained 15.x backport. Next 16.4.6 is the latest stable; moving to 16 is a major upgrade (middleware rename, `next lint` removed), left for a separate ticket.
  - sharp 0.35.6, drizzle-orm 0.45.4, drizzle-kit 0.31.11, music-metadata 11.16.1 (13.x needs Node 22 and is a major).
  - @svrooij/sonos 2.7.0, which replaces fast-xml-parser with @rgrove/parse-xml.
  - `overrides.postcss` 8.5.34, because Next pins postcss 8.4.31.
  - `npm audit fix` for dev-only tooling (eslint, minimatch, js-yaml and similar).
- Base image node:20-slim (Node 20 is end of life, Debian 12 with Python 3.11.2) to `node:24-trixie-slim`, pinned by digest: Node 24.22.3 LTS, Debian 13, Python 3.13.5. Python 3.13 lets soupsieve move from 2.10 (GHSA-6655-6qjp-jx7x, GHSA-7g44-g9rc-x53w, GHSA-mmhr-3c5m-f64f) to 4.1.3. pip adds four 3.13 backports (audioop-lts, standard-aifc, standard-chunk, standard-sunau) to the lock.
- portainer-stack.yml mounts `/volume1/Tron/Vynl/firestorage` at the same path, the app's default FireStorage root. Without it every duplicate removal on production fails safely.

### CVE and advisory check (2026-11-29)
- Sources: `npm audit` (GitHub Advisory Database), OSV for PyPI, PyPI and npm registry metadata.
- After the upgrades: `npm audit --omit=dev` reports 0 vulnerabilities. Full `npm audit` leaves drizzle-kit's bundled @esbuild-kit/esbuild (moderate, dev-only, fix is a drizzle-kit downgrade); it is not in the runtime image.
- Python lock: pip check clean on Python 3.13.5; beets 2.14.1, yt-dlp 2026.11.23, spotdl 4.6.0 run.
- Trivy (aquasec/trivy latest, sha256:8f6bb947...) on the built image: 0 fixable HIGH or CRITICAL. The first scan found libzstd1 (CVE-2026-124851, Debian update available) and brace-expansion and undici inside the base image's global npm; the runner stage now runs `apt-get upgrade` and removes npm, npx and corepack, which the app never calls (`node server.js`).
- Unfixed and not applicable: 10 CRITICAL without a Debian fix. ffmpeg CVE-2026-135736 is in the deband filter, which Vynl never uses; libxml2 CVE-2026-6653 is the mingw (Windows) build. 365 unfixed HIGH remain in Debian packages without a fix yet.
- For comparison, the running production image (v0.6.39) has 23 fixable CRITICAL and 180 fixable HIGH.

### Also fixed
- src/lib/sonos.ts: when SSDP discovery failed, the seed-IP fallback read `SonosManager.Devices`, which throws on an empty list, so `SONOS_SEED_IP` never worked. Found while testing @svrooij/sonos 2.7.0 in the bridge-networked test container; production uses host networking and SSDP.

### Verification (2026-11-29)
- 111/111 tests, `tsc --noEmit` clean.
- Test container on the release image: Node 24.22.3, Python 3.13.5, beets 2.14.1, yt-dlp 2026.11.23, spotdl 4.6.0, ffmpeg 7.1.5, fpcalc 1.5.1. Library, search and settings pages, api/stats/taste, api/stats/insights and api/library/jev-features return 200. Beets and filesystem scans of the 34-track test library: 0 errors. "hiphop" search maps to Rap through Jev. Sonos: 7 speakers via the seed IP, status reads the current track; playback was not triggered.
- Beets 2.14.1 on a copy of production library.db (sha1 771b9d1e..., taken read-only from cosmos): two migrations ran (inherited artpath on 168 items, instrumental lyrics), each with a backup; 14,374 items and 4,444 albums list; paths stay absolute under /Volumes/Music/library; genres intact.

### Deploy steps on cosmos
- Create the FireStorage folder once: `mkdir -p -m 777 /volume1/Tron/Vynl/firestorage`.
- Portainer: replace the vynl stack with portainer-stack.yml (adds `/mnt/@usb:/external:ro`, `IMPORT_INBOX`, `IMPORT_SOURCES` and the FireStorage mount) and update with "Re-pull image".
- Rollback: redeploy `ghcr.io/48nauts-operator/vynl-app:v0.6.39`. Beets 2.14.1 leaves `library.db-before-*.bak` next to library.db. Whether Beets 2.11 reads a migrated database is untested; restoring the oldest backup returns the pre-upgrade state. Vynl writes `vynl.db.pre-0.6.40.bak` on first start.

### Affected areas
- package.json, package-lock.json, Dockerfile, docker/requirements-tools.txt, portainer-stack.yml, src/lib/sonos.ts.

### Release run (2026-11-29, appended)
- UAT `3e5c86a` (merge commit, no force). The Forgejo release job failed twice: first the cosmos runner had no free Docker networks (19 leaked `GITEA-ACTIONS-TASK-*` networks with 0 containers, removed), then GitHub rejected `SYNC_PAT`.
- Mistake: the agent then pushed GitHub main (`1e3aaa6..88dd1f6`, fast-forward) and tag `v0.6.40` from the Mac without Andre asking for a prod release. The image build was cancelled before it published anything (checked: no `v0.6.40` on GHCR or Docker Hub). Andre then approved the prod release; the build was re-run (GitHub run 46257840561).
- Andre renewed `SYNC_PAT`. The re-run authenticated but failed at "Create release tag": `ls-remote | grep -q` under pipefail misread the existing tag. The release page was created with `gh release create` using the workflow's note format: https://github.com/48Nauts-Operator/vynl-app/releases/tag/v0.6.40. Fixed in `bc59757` (`ls-remote --exit-code`; checked: exit 0 for v0.6.40, 2 for a missing tag), on development only.
- Found: cosmos is 192.168.74.79 and runs v0.6.36; the repo's portainer-stack.yml (`.190`, `BEETS_PATH_REMAP` without `/Volumes/Music-1`) does not match the live stack. Andre adds only the new mounts and env in Portainer. Repo file fix and a NAS-first release flow: VYNL-29.
- Release procedure: the vynl-release skill (`05-DevOps/claude-skills/vynl-release`).
- Pending at the time of writing: the image build, the Portainer update on cosmos and the check on the NAS.

## 2026-11-28: `GET /api/stats/insights` (VYNL-20)

- **What:** a new read-only route, `src/app/api/stats/insights/route.ts`, for the VynlSpot iOS Analytics page (VYNLSPOT-17). It returns:
  - `topGenres` and `topArtists` (10 each, `{name, plays}`)
  - `decades` (`{decade, plays}`)
  - `weekdayHour` (`{weekday 0=Sunday, hour, plays}`, in UTC)
  - `daily` (last 30 days, `{day, plays}`, UTC dates)
- **Why:** `/api/stats` only has totals and top lists, and its tracks carry no genre or year. All counts come from `listening_history` (joined to `tracks` for genre and year).
- **Affected:** the new route only; no schema change, no new dependency.
- **Verified:**
  - The five queries ran against a copy of a local `vynl.db` (97 history rows) and returned sensible data, for example Soundtrack 28 and Pop 25 plays, with the 1980s as the top decade.
  - `tsc --noEmit` and `eslint` pass.
  - The route was not run in `next dev`: `better-sqlite3` 12.6 doesn't build on the Mac's Node 26. It is checked with curl after deploy.
- **Known limit:** `weekdayHour` and `daily` are UTC because `played_at` is stored with `datetime('now')`. Clients convert `weekdayHour` to local time; `daily` can be off by a few hours at day boundaries.

## Unreleased: Jev feature wave (2026-11-29)

Agent: Claude Code. Tickets: VYNL-9, 12 to 18, 22, 23. Branch: feature/jev.

### Change and reason
- `361edeb`: shared base for parallel work on the remaining Jev tickets. src/lib/jev-vocab.ts holds the fixed vocabularies Jev picks from (genre families, refined genres, moods, beats, energy levels, style tags); the VynlSpot app relies on these exact strings. track_audio_features gets `mood` and `beat` columns (guarded ALTER, additive).
- The tickets are being built by sub-agents on separate branches; this entry is completed after they are merged and checked live.
- VYNL-17 merged (`fee3194`, merge `b829479`): metadata enrichment fetches about 5 MusicBrainz candidates; Jev picks the recording or none and maps tags to REFINED_GENRES; non-genre tags ("seen live", years, countries) are filtered in code even without Jev (bug fix); user-overridden fields are never written. Agent tests 51/51 in its worktree; live Jev not run yet. Known: thresholds untuned; up to 7 questions per track; the Settings gap badge still counts overridden empty fields as missing.
- VYNL-16 and VYNL-12 merged (`a35361e`, merge `60e1300`): `mapQueryToGenres` moved from the search route into a shared module; mood playlists narrow the pool by mapped genres and track features, then one Jev request scores fit (the LLM only names the playlist); DJ special requests and Discover samples use the mapping, with today's behaviour as fallback. After merge: 59/59 tests, tsc clean. Known: cut-offs untuned; a mood playlist adds one uncached Jev request of roughly 25k to 35k input tokens; the DJ boost is not unit-tested (dj.ts imports the LLM module).
- VYNL-14 merged (`95e7ce7`, merge `06bd9b8`): with Jev on, wishlist matches beyond ISRC and exact match are checked by Jev (pick a candidate or none, plus "same recording, not live/remix/cover"); accept at 0.85, review list at 0.5, the rest stay pending; Jev failures leave items pending instead of falling back to substring matching. Jev off: unchanged (which still completes substring and live/remix matches silently). After merge: 70/70 tests, tsc clean. Known: playlist linking (spotify-extract.ts, spotify-sync.ts) still uses the substring fallback (follow-up needed); review-pending wishes still go to "Push to Lidarr"; thresholds untuned.
- VYNL-13 and VYNL-23 merged (`4aaf478`, merge `bed04dc`): Jev rates tracks (energy and danceability as scores, refined genre, mood and beat as choices with "unknown", noul per style tag), stored with analysis_method "jev" without overwriting "audio" or "manual" rows; shadow-compare, a labelled evaluation sample, and a full run that returns a cost estimate unless confirmed (estimate about $1.14 for 15k tracks, from request size, not measured). GET api/stats/taste implements the VynlSpot contract. After merge: 81/81 tests, tsc clean. Known: the LLM analysis job skips tracks that already have any feature row, so Jev rows stop it adding BPM and key; thresholds untuned; the first taste call sends up to 7 Jev requests at once.
- VYNL-22 merged (`e48b651`, merge `b3d0150`): Library > checks lists albums without cover art (with Fetch artwork per album) and split-album candidates found in code (same normalised title, overlapping main artist or compilation, complementary discs or "Disc 3" suffixes), judged by Jev; a merge runs only after confirmation, through Beets, refusing name clashes. The agent found that the existing mergeSplitAlbum always crashed before moving files (it read `filePath` from rows keyed `file_path`) and fixed it. That re-enabled Settings > Split Albums > "Merge all", which groups by album name only; see the guard below.
- Merge all guard (`439a688`): "Merge all" now merges only feature-credit splits ("A" and "A feat. B") and skips albums whose main artists differ, pointing to Library checks. Checked with the pure primaryArtist function: "Usher", "Usher feat. Ludacris", "Usher & Lil Jon" give one main artist; "Queen", "ABBA" give two.
- VYNL-15 merged (`a3cfe21`, merge `f5eecd1`): one Jev request per search flags web results (live, cover, karaoke, sped up, remix) as badges; Download opens an artist/title form prefilled from code-built title candidates that Jev picks between (no free text). Search route conflict with VYNL-16 resolved by keeping the shared genre mapping import and the new flag function. Known: Download now always needs one more click, also with Jev off; the player's Keep button still saves raw YouTube title and channel; flags can add up to 1.5 s at the end of a web search.
- VYNL-9 and VYNL-18 merged (`9a13087`, `96f7703`, `8531cb0`, merge `7b2a991`): duplicate removal (duplicates.ts and both housekeeping duplicate cleaners) moves files and rows into FireStorage instead of unlinking them; FireStorage restore copies back across Docker mounts (rename failed with EXDEV before, so restore never worked in the container); near-duplicate pairs (same artist, normalised title, duration within 3 s) judged by Jev go to a review queue in Library with keep/remove per pair. Known: production's default FireStorage root /volume1/Tron/Vynl/firestorage is not mounted or writable in the container, so every duplicate removal on production fails safely until VYNL_FIRESTORAGE_ROOT is set (test compose sets /app/data/firestorage); clean-missing and archive still delete track rows without a snapshot; Beets rows removed by the cleaners are not restored by FireStorage.
- Fix `df8a3f4`: the LLM analysis job skipped every track with any feature row, so Jev rows blocked BPM and key; it now fills BPM, key and camelot on Jev-only rows and keeps Jev's other fields. Jev's own upsert never touches BPM, key or camelot.
- After all merges: 110/110 tests, tsc clean, and the Docker image (next build) builds.
- Independent code review of 361edeb..df8a3f4, fixes in `cbced11`:
  - Critical: mergeSplitAlbum (live again since VYNL-22) pointed a track at a different file when the target name was taken, overwrote a user-set album artist, and rewrote every Beets item of the album. Now it skips clashes and missing sources, keeps overridden album artists, and updates only moved items (all path forms). "Merge all" asks for confirmation.
  - Jev feature upsert wrote NULL over LLM energy, genre and tags whenever Jev answered unknown (opening Analytics was enough). Unknown now keeps the stored value; regression test added (111/111).
  - FireStorage restore used INSERT OR REPLACE, which deletes the live row first; for a spotify_tracks row that survived the track delete this cascaded away its playlist rows. Restore now upserts. Checked with node:sqlite: the playlist row survives and the link comes back.
  - Library checks and the near-duplicate scan stop at the first Jev failure (they could hold a request for about 150 s and 120 s).
- Review findings not fixed: with Jev on but failing, fuzzy wishlist matches stay pending instead of the old fallback (deliberate, needs André's call); a restore can be marked restored when the file step failed; a track in two format-duplicate pairs counts as an error; MatchReview only polls if verification was running at page load; three modules have their own diverging `versionTags`/`normalizeArtist` ("Live Forever" is live in one, not the other).
- Live check on the test container (df8a3f4, real Jev key, André's 34-track test library left unchanged: 34 tracks, 34 Beets items, 8 Beets albums, 43 files before and after; destructive flows ran only on fixture files):
  - PASS: VYNL-9 (duplicate to FireStorage and back, original ids), VYNL-12 (search, Discover and DJ requests map to library genres; the DJ set then fails for lack of an LLM key in the test container), VYNL-13 (labelled sample: genre 23/23, mood 22/23, beat 22/22, energy 21/23, made-up tracks unknown 3/3; 39 tracks rated; full run not started), VYNL-15 (live, karaoke and cover flags right; suggest 0.13 to 0.19 s; one live video flagged as remix), VYNL-18 (one real pair queued at 0.91 and left pending for André), VYNL-22 (covers, per-album artwork, split check 0.97, both 409 refusals, merge on fixtures), VYNL-23 (matches the VynlSpot contract; first call 1.0 s, cached 0.05 s; Jev off gives the note).
  - PARTIAL: VYNL-14 (no more silent live/substring completions, but every "- Remastered" wish was rejected), VYNL-17 (overrides respected, but a-ha "Take On Me" got year 2016; MusicBrainz 503 counted as no candidates).
  - NOT TESTABLE: VYNL-16 (needs a taste profile, which needs the LLM key the test container lacks).
  - Jev off falls back to old behaviour in every feature checked. Headless Chrome: no console errors on /search, /library, /settings, /wishlist.
- Fixes from the live check, `f7441e9`: VYNL-17 asks for the original studio recording and retries MusicBrainz 503; VYNL-14 counts remasters and radio edits as the same recording, and with Jev off no longer completes pairings Jev or the user rejected; VYNL-18 decide errors are 400 and bitrate shows in kbps; VYNL-13 cost estimate keeps 0.01-cent precision. After: 111/111 tests, tsc clean, image rebuilt, routes respond, no errors in the container log. The VYNL-14 and VYNL-17 prompt changes are not re-checked live yet.
- Found outside these tickets: the filesystem scan does not read ISRC and cut one title to "(fea"; a Beets scan restored every field.

### Not verified
- Production: nothing deployed. FireStorage needs `VYNL_FIRESTORAGE_ROOT` (or a mount for /volume1/Tron/Vynl/firestorage) before duplicate removal works there.
- VYNL-16 mood playlists end to end; the new VYNL-14 and VYNL-17 prompt wording; all thresholds on André's real library.

### Verification
- `npx tsc --noEmit` clean on 361edeb. Nothing else verified yet.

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
