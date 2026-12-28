# Cloudflare Worker

`index.ts` is a Cloudflare Worker version of the app's small server API. It uses KV for the live snapshot, push subscriptions, and official-news cache. `wrangler.jsonc` targets the existing Worker name `tiny-hall-6a5a` and keeps the user-reported one-minute cron (`* * * * *`).

## KV write budget

Cloudflare's free plan currently includes 100,000 KV reads per day and 1,000 writes and 1,000 deletes to different keys per day, with at most 1 write per second to the same key ([KV limits](https://developers.cloudflare.com/kv/platform/limits/), [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/), checked 2026-12-28). D1 on Workers Free includes 100,000 rows written and 5 million rows read per day ([D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), checked 2026-12-28). Subscriptions and mutable state were considered for D1, but this Worker keeps KV so no new binding or data migration is required in this stage.

- Each live or news poll fetches first and stores the result together with `lastAttemptAt` in a single `put()`. The separate attempt-marker write was removed. Unchanged payloads are detected by content hash and skip the write until the 30-minute cache heartbeat (48 live + 48 news writes per day in steady state).
- The Worker keeps a soft daily write budget in `state:write-budget`, persisted in batches of 10 counted writes so accounting does not add an extra write to every poll. Background polling backs off at 50% / 75% / 90% of the 650-write budget (intervals ×2 / ×4 / ×8) and pauses at 100%. Subscription writes are soft-capped at 900 daily writes, leaving headroom under Cloudflare's 1,000/day free limit. The counter resets at 00:00 UTC.
- KV write errors (including `429` and daily-limit errors) are caught. `/live` and `/news` then serve the last cached payload with `"stale": true` (`isStale: true` for news too) instead of throwing; `POST /push-subscriptions` returns `503` with a JSON error. The scheduled handler catches errors so a cron run cannot fail.
- A deterministic one-day simulation with 100 new subscriptions is covered by `index.test.ts`: 96 heartbeats + 100 subscription writes + 19 batched budget writes = 215 KV writes per day, below the 300-write target and the Cloudflare 1,000/day limit.

## First deploy

From this directory:

```sh
npx wrangler kv namespace create SRBIJAVOZ_KV
```

Copy the production namespace ID from Wrangler into `wrangler.jsonc`, replacing `REPLACE_WITH_KV_NAMESPACE_ID`, then deploy:

```sh
npx wrangler deploy
```

A KV namespace ID is account-specific, so it is intentionally not fabricated in this repository. The Worker URL already configured in the app is `https://tiny-hall-6a5a.nik666gt.workers.dev`.

`API_KEY` is optional. If configured with `npx wrangler secret put API_KEY`, the same value must be supplied to the Expo build as `EXPO_PUBLIC_SERVER_API_KEY` for push-subscription registration. An app-embedded key is public and is not a substitute for a private authentication service.

## Data and limitations

- Live status is derived from Srbija Voz's official WordPress `info_post` service notices, the same source used by the desktop monitor. `GET /live` returns `{ updates, feedConfigured: true, available: true, source: "official-info-post" }` when the official notices are fresh. Train numbers are extracted only from explicit phrases such as `voz br. 2760`; years, dates, times and phone numbers are excluded. Notices that state a service date (`12.12.2026`) apply only to that date, while undated notices such as `do daljnjeg` remain current.
- Status-change pushes cover only trains named in a cancellation/delay notice. Works/info notices still appear in the news feed with their train chips.
- This workspace change does not deploy the Worker. If an older deployed Worker is still running, redeploy this source from the owner's authorized environment to stop its legacy scheduled status pushes; the app client now rejects unconfigured/legacy sample responses regardless.
- `/news` merges the official `info_post` notices with the regular WordPress news API and RSS fallback. It sends `Cookie: rstr_script=lat` and the `rstr_script=lat` query parameter. If the REST response is blocked, malformed, or empty, the Worker falls back to the official RSS feed at `https://srbijavoz.rs/feed/`, with the same Latin-script preference. The parser tolerates Serbian-Cyrillic transliterations of JSON keys and dates. If KV has no successful fetch yet, the first `GET /news` attempts a fetch immediately; subsequent attempts are rate-limited to 15 minutes. If all sources fail with HTTP 401/403/406/429, the response returns `failureCode: "source-blocked"`; the app explains that hosting/datacenter IP restrictions may be involved and links directly to the official news page. Push alerts are restricted to new, critical passenger-service changes; the first successful news poll is a baseline and does not generate alerts.
- `/timetable` and `/timetable-version` serve the current bundled timetable only. There is no automatic timetable scraping or KV override.
- Push delivery uses Expo Push Service and Cloudflare KV and is best-effort; it has not been deployed or end-to-end tested from this workspace.

## API routes

`GET /health`, `GET /live`, `GET /news`, `GET /reliability?train=...&hour=...`, `GET /timetable-version`, `GET /timetable`, and `POST /push-subscriptions` are compatible with the current Expo client. The optional `API_KEY` gate applies to `POST /push-subscriptions`.
