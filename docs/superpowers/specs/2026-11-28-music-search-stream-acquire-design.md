# Music search, stream and acquire

Date: 2026-11-28. Ticket: VYNL-4 (PR #9074 is the starting point).

## Intent

Andre wants a Spotify-like search inside Vynl. He types a genre or mood
("House", "Film-Music") or a name, sees matching music from his own library
and from open platforms (YouTube, SoundCloud), and for each external result
chooses to **stream** it now or **download** it into the library.

Streaming must use Vynl's own player, so a result plays wherever Vynl plays:
the browser on the PC, a Sonos speaker, any device running Vynl. This is the
reason to build it into Vynl rather than reuse Vidarr's YouTube embed.

Downloads must end up in the real library (Beets import plus rescan), not in
a loose folder.

## Goals

- One search box with library, YouTube and SoundCloud results, grouped by source.
- Genre and mood queries find library tracks by `genre`, `genreRefined` and
  `styleTags`, as well as by title, artist and album.
- Stream any external result through the Vynl player: queue, next/previous,
  browser output and Sonos output.
- Download any external result as a background job with persistent status;
  the track appears in the library when the job completes.
- Mixes and DJ sets are valid results (Vidarr's search already treats them so).

## Non-goals

- Jev-based query understanding. A later step: one Jev call maps a fuzzy query
  ("Film-Music") to genres the library actually has, then SQL does the rest.
  No per-track Jev calls.
- Splitting mixes into separate tracks. A downloaded mix is one library item.
- Lidarr album requests from this screen (already in PR #9074 as a separate
  route; leave it as is, don't extend it).
- Spotify as a source. Vynl vision: Spotify is migration-only.
- Seeking inside a stream (see Constraints).

## Anti-goals

- A download that lands outside the library, or is silently lost on error.
- Staging files deleted before the Beets import has succeeded (RULE #1).
- Any change that breaks playback of existing library tracks.

## Constraints

- `yt-dlp` and `ffmpeg` are already in the Docker image. No new dependency.
  SoundCloud search uses `yt-dlp scsearchN:<query>`.
- Sonos needs a URL reachable on the LAN host (`VYNL_HOST` /
  `NEXT_PUBLIC_VYNL_HOST`, see `resolveSonosAudioBase` in
  `src/app/api/sonos/control/route.ts:16`) and a format it can play (MP3).
- YouTube and SoundCloud direct media URLs expire and can be tied to the IP
  that resolved them. The player must never hold a raw platform URL.
- Sonos cannot send an `Authorization` header. The new stream route must be
  reachable by Sonos under the same rules as `/api/audio` today. Checked
  2026-11-28: production answers `/api/*` from Tailscale without a token, so
  `VYNL_API_KEY` is unset and no exemption is needed now. If the key is ever
  set, `/api/audio` and `/api/stream` both need a LAN or signed-URL exemption;
  that is out of scope here.
- The uncommitted change to `src/app/api/audio/[...path]/route.ts` in the
  working tree is not part of this work (and as written would reject the
  production `BEETS_PATH_REMAP` target). Don't build on it.
- Metadata-edit work (v0.6.39) marks user-overridden fields; imports must not
  conflict with it.

## Approaches considered

1. **Build on PR #9074, port Vidarr's search UI, stream via a Vynl proxy
   route.** Picked. PR #9074 already has yt-dlp search, persisted jobs, Beets
   import and rescan. Vidarr (`06-Frontrow/MediaCenter`,
   `components/music/music-search.tsx`) has the result-card UI.
2. **Port Vidarr as is.** Rejected: downloads go to a folder with in-memory
   jobs and never reach the library; playback is a YouTube iframe, which can't
   reach Sonos.
3. **Fresh build.** Rejected: discards tested work in PR #9074 for no gain.

Streaming options considered: YouTube iframe (no Sonos, not the Vynl player;
rejected by Andre) versus a Vynl proxy route (picked).

## Design

### Search

Extend `GET /api/library/search` (`src/app/api/library/search/route.ts`):

- Sources for the new page: `local`, `youtube`, `soundcloud`, `radio`.
  Spotify is dropped from this page (Andre's decision); the `spotify` source
  code in the route can stay for other callers.
- `local`: also match `genre`, `genreRefined`, `styleTags` with `LIKE`.
- New sources `youtube` and `soundcloud`, run in parallel, each with a
  timeout; one failing source doesn't fail the response. YouTube reuses
  `searchExternalTracks` from PR #9074; SoundCloud is the same call with the
  `scsearch` prefix.
- Each external result carries `source`, `sourceId` (platform id or URL),
  title, artist/uploader, duration, thumbnail.

### Stream

New route `GET /api/stream/<source>/<id>.mp3`:

- Validates `source` (`youtube` | `soundcloud`) and `id` against a strict
  pattern. Never passes user input to a shell.
- Runs `yt-dlp -f bestaudio -o - <url>` piped into
  `ffmpeg -i pipe:0 -f mp3 -b:a 320k pipe:1`, and streams the output with
  `Content-Type: audio/mpeg`.
- Kills both processes when the client disconnects.
- The `.mp3` suffix is for Sonos protocolInfo, same trick as `/api/audio`.

The player gets `streamUrl = /api/stream/<source>/<id>.mp3` and
`source = "youtube" | "soundcloud"`. Browser output uses it as is. Sonos
output needs the absolute LAN URL: extend the existing `play-uri` path in
`useAudioPlayer.ts` / `/api/sonos/control` so a relative `/api/stream/...`
URL is prefixed with `resolveSonosAudioBase`.

### Download

Reuse PR #9074's `startTrackAcquisition` and `acquisition_jobs` table, with
these changes:

- Accept SoundCloud as a source (job stores `source` + `sourceId`).
- Staging is removed only after a successful import; on failure the staged
  file stays and the job's error says where it is.
- From a result card, "Download" starts a job; the card shows job progress
  (poll `GET /api/acquisition/jobs/<id>`). On completion the card shows a
  check and "Added to library" (as in the mockup; no deep link to the new
  library track in this version).

### UI

New `/search` page with a sidebar link (Andre's decision).
`src/components/library/UnifiedSearch.tsx` is not rendered anywhere today;
reuse it as the page's base. Results grouped as Library, YouTube, SoundCloud,
Radio. External cards (ported from Vidarr's result card) have **Play**,
**Add to queue** and **Download**. Library and radio cards behave as today.

Player bar: when the current track is a stream, it shows "Streaming from
<source> · not in library" and a **Keep** button that starts the same
download job for the playing item.

Sidebar: add **Search** (`/search`) and **Downloads** (`/acquire`, with a
count of running jobs). Remove the existing **YouTube** item (`/youtube`,
gated on the `youtube` feature flag): its page doesn't exist, and Search
replaces it.

Mockup (approved 2026-11-28): Paper file "Vynl.music", page
"App · Search & Acquire",
https://app.paper.design/file/01KSYRD3VSRK9QRXE3M67FH69H

`/acquire` from PR #9074 keeps two tabs: **Downloads** (jobs list, recent
downloads and status) and **Albums** (the existing Lidarr album search and
request, unchanged).

### Branch

Work goes on a new branch stacked on PR #9074's branch
(`agent/nautbot/chat-bf90d4fcf872377775d863a2`), not on `development`
directly. PR #9074 merges first; this one follows. (Builder's call.)

## Left to the builder

- Exact result counts per source and timeouts.
- Whether YouTube and SoundCloud are shown by default or behind a toggle.
- Card layout details, within Vynl's existing components.
- Test shape: at minimum, the id validation for the stream route and the
  SoundCloud search parsing.

## Verification

- Search "House" returns library tracks tagged House plus YouTube and
  SoundCloud results.
- Play a YouTube and a SoundCloud result in the browser.
- Play the same results on a Sonos speaker via the LAN host.
- Download one of each; both appear in the library after the job completes;
  a forced failure leaves the staged file in place.
- An existing FLAC library track still plays in the browser and on Sonos.
