# Jev provider and genre mapping

Date: 2026-11-28. Tickets: VYNL-10 (provider), VYNL-11 (genre mapping). Approved by Andre in chat; he added: Jev must be switched on in Settings, and the API key is entered there.

## Intent

Vynl is self-hosted, so Jev (TypeSafe System One) must be optional. One shared client serves every Jev feature. The first feature is fuzzy genre search: "Film-Music" should find tracks tagged "Soundtrack".

## Approaches

1. **Plain HTTP client in Vynl.** Picked. TypeSafe's JS SDK needs Node 22; the image runs Node 20. No new dependency.
2. Official SDK. Rejected for now (Node 22).
3. Reuse a branch's client (agent/nautbot/vynl-1 or vynl-2). Rejected: each is tied to its feature, with its own env names; they move onto the shared client later.

## Design

- `src/lib/jev-core.ts` (pure): `callJev(config, state, questions, fetch)` returns typed answers or `{ ok: false, reason }` (no_key, timeout, http, transport, invalid_response). Answers are validated against their questions. Small TTL cache.
- `src/lib/jev.ts`: reads the Settings switch (`jev_enabled`, off by default) and the key (`typesafe_api_key`, env fallback `TYPESAFE_API_KEY`). Switch off returns `disabled` without a call. Default timeout 2.5 s, model `jev-latest` (`JEV_MODEL`).
- Settings: a "Jev (TypeSafe)" card with the switch, the key field (masked) and Test connection (`POST /api/settings/jev`).
- Genre mapping (`src/lib/genre-map.ts`): distinct library genres split on ", ", "; ", " / " (not "&"), up to three example artists each. One request per query: a Choice for the query kind and one Noul per genre. Genre queries add `genre LIKE` filters for genres with p >= 0.5 (top 8). Cached 24 h per query and genre list. Libraries with more than 300 genres skip Jev for now.
- `/search` shows "Jev mapped ... to your genres: ..." and "genre: X (Jev)" chips.

## Left open

- Threshold and top-N need tuning on real queries with a real key.
- Latency on a cache miss (acceptance asks for under about 0.5 s) is unmeasured without a key.
