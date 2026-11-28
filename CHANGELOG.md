# Changelog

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
