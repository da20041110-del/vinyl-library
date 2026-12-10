# VINYL LIBRARY API (Cloudflare Worker)

This folder contains the API worker used by the VINYL LIBRARY PWA.

## Endpoints

- `GET /api/health` — health check.
- `GET /api/search?query=<text>` — search MusicBrainz release groups.
- `GET /api/track-search?query=<track>&artist=<optional>` — find vinyl releases containing a matching recording.
- `GET /api/suggest?type=artist|recording&query=<prefix>` — provide artist and track-name autocomplete suggestions.

## Design

- MusicBrainz requests are made server-side with a descriptive User-Agent.
- A single named Durable Object serializes uncached upstream requests with at least 1.1 seconds between requests.
- Search responses are cached in Durable Object storage for six hours (up to 200 entries).
- Track search first finds recordings associated with vinyl, then browses their physical release editions and keeps vinyl formats. Results may be incomplete when MusicBrainz has missing data or an unusually large number of matching recordings.
- CORS is restricted to `https://da20041110-del.github.io`.
- Application query values are not written to logs. Worker logs and traces are disabled in Wrangler configuration.
- MusicBrainz requires no token. Discogs uses the runtime Secret `DISCOGS_TOKEN`; absence or authorization errors do not prevent MusicBrainz searches. Never put the token in GitHub or build logs.
- Track searches run independently in two named queues, with bounded requests, source-specific status and caches. Failed or partial searches are not cached. Discogs cache TTL is 30 minutes.
- `/api/diagnostics` reports presence of the runtime secret and the search revision without exposing its value. `npm run deploy` runs mock regression tests before deploying.

## Cloudflare Workers Builds

Connect the existing Worker `vinyl-library-api` to this GitHub repository and use:

- Branch: `main` for the production deployment
- Root directory: `cloudflare-worker`
- Build command: leave blank
- Deploy command: `npm run deploy`

The `package.json` pins Wrangler 4 for repeatable builds. The `wrangler.jsonc` file declares both the `MUSICBRAINZ_QUEUE` binding and the SQLite-backed `MusicBrainzQueue` class. The first deployment provisions the Durable Object namespace. Do not create a second binding manually in the dashboard.

The production UI and API should both deploy from `main`. When a change is merged into `main`, Cloudflare Workers Builds should deploy the updated Worker from that branch.
