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
