# Cloudflare Worker

`index.ts` is a Cloudflare Worker version of the app's small server API. It uses KV for the live snapshot, push subscriptions, and official-news cache. `wrangler.jsonc` targets the existing Worker name `tiny-hall-6a5a` and keeps the user-reported one-minute cron (`* * * * *`).

## KV write budget

Cloudflare's free plan currently includes 100,000 KV reads per day and 1,000 writes and 1,000 deletes to different keys per day, with at most 1 write per second to the same key ([KV limits](https://developers.cloudflare.com/kv/platform/limits/), [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/), checked 2026-12-28). D1 on Workers Free includes 100,000 rows written and 5 million rows read per day ([D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), checked 2026-12-28). Subscriptions and mutable state were considered for D1, but this Worker keeps KV so no new binding or data migration is required in this stage.

- Each live or news poll fetches first and stores the result together with `lastAttemptAt` in a single `put()`. The separate attempt-marker write was removed. Unchanged payloads are detected by content hash and skip the write until the 30-minute cache heartbeat (48 live + 48 news writes per day in steady state).
- The Worker keeps a soft daily write budget in `state:write-budget`, persisted in batches of 10 counted writes so accounting does not add an extra write to every poll. Background polling backs off at 50% / 75% / 90% of the 650-write budget (intervals ×2 / ×4 / ×8) and pauses at 100%. Subscription writes are soft-capped at 900 daily writes, leaving headroom under Cloudflare's 1,000/day free limit. The counter resets at 00:00 UTC.
- KV write errors (including `429` and daily-limit errors) are caught. `/live` and `/news` then serve the last cached payload with `"stale": true` (`isStale: true` for news too) instead of throwing; `POST /push-subscriptions` returns `503` with a JSON error. The scheduled handler catches errors so a cron run cannot fail.
- A deterministic one-day simulation with 100 new subscriptions is covered by `index.test.ts`: 96 heartbeats + 100 subscription writes + 19 batched budget writes = 215 KV writes per day, below the 300-write target and the Cloudflare 1,000/day limit.

## Push subscription security

- Cloudflare's Workers Rate Limiting binding is documented as approximate and scoped to each Cloudflare location, with Durable Objects recommended for a strict cross-location limit; the binding docs do not document availability on Workers Free ([Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), checked 2026-12-28). This Worker therefore uses D1, which is documented on Workers Free with 100,000 rows written, 5 million rows read per day, 5 GB total storage and 10 databases ([D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), checked 2026-12-28). `wrangler.jsonc` binds it as `DB`.
- The limiter is shared by every Worker instance through one D1 primary database. Each `POST /push-subscriptions` check is one atomic `INSERT ... ON CONFLICT ... RETURNING` row write in `rate_limits` (`migrations/0001_rate_limits.sql`), separate from the KV write budget above. Expired rows are pruned hourly by the cron. If D1 is missing, unreachable, or over quota, subscription writes fail closed with `503` instead of bypassing the limiter.
- `POST /push-subscriptions` reads Cloudflare's `CF-Connecting-IP` (falling back to `unknown` only when the header is absent locally), hashes it with SHA-256, and allows 10 requests per IP per minute, answering `429` with `Retry-After`. At most 5 subscriptions are stored per IP hash, so one client cannot fill the global `MAX_SUBSCRIPTIONS` (500); updating an existing token stays allowed. The client key (`API_KEY` / `EXPO_PUBLIC_SERVER_API_KEY`) is embedded in the app and must be treated as public, so it is not an authentication boundary.
- A subscription token must match `ExponentPushToken[...]` or `ExpoPushToken[...]` with 1–128 URL-safe characters (`A-Z`, `a-z`, `0-9`, `_`, `-`) and at most 160 total characters. Bodies are capped at 64 KiB by both `Content-Length` and a streaming byte limit; empty, malformed JSON, non-object JSON and oversized bodies return `400` or `413` before any KV write.
- When Expo returns a push ticket error with `details.error = "DeviceNotRegistered"`, that token's subscription is removed immediately. Successful tickets keep their ticket ID in the existing news-push queue entry; 15 minutes after sending (Expo recommends checking receipts after 15 minutes and clears them after 24 hours), the scheduled handler calls `POST /push/getReceipts` and removes subscriptions for receipts with `DeviceNotRegistered` ([Expo push notifications](https://docs.expo.dev/push-notifications/sending-notifications/), checked 2026-12-28). Receipt state uses the existing queue KV key, so no extra KV key is added; writes stay under the Stage 2 budget.

## First deploy

From this directory:

```sh
npx wrangler kv namespace create SRBIJAVOZ_KV
npx wrangler d1 create srbijavoz-rate-limits
```

Copy the returned KV namespace ID and D1 `database_id` into `wrangler.jsonc`, replacing `REPLACE_WITH_D1_DATABASE_ID` with the D1 ID (the existing production KV ID is already filled in), then apply the migration and deploy:

```sh
npx wrangler d1 migrations apply srbijavoz-rate-limits --remote
npx wrangler deploy
```

KV namespace and D1 database IDs are account-specific, so the D1 `database_id` placeholder is intentionally not fabricated in this repository. The Worker URL already configured in the app is `https://tiny-hall-6a5a.nik666gt.workers.dev`.

`API_KEY` is optional. If configured with `npx wrangler secret put API_KEY`, the same value must be supplied to the Expo build as `EXPO_PUBLIC_SERVER_API_KEY` for push-subscription registration. An app-embedded key is public and is not a substitute for a private authentication service.

## Data and limitations

- Live status is derived from Srbija Voz's official WordPress `info_post` service notices, the same source used by the desktop monitor. `GET /live` returns `{ updates, feedConfigured: true, available: true, source: "official-info-post" }` when the official notices are fresh. Train numbers are extracted only from explicit phrases such as `voz br. 2760`; years, dates, times and phone numbers are excluded. Notices that state a service date (`12.12.2026`) apply only to that date, while undated notices such as `do daljnjeg` remain current.
- Status-change pushes cover only trains named in a cancellation/delay notice. Works/info notices still appear in the news feed with their train chips.
- This workspace change does not deploy the Worker. If an older deployed Worker is still running, redeploy this source from the owner's authorized environment to stop its legacy scheduled status pushes; the app client now rejects unconfigured/legacy sample responses regardless.
- `/news` merges the official `info_post` notices with the regular WordPress news API and RSS fallback. It sends `Cookie: rstr_script=lat` and the `rstr_script=lat` query parameter. If the REST response is blocked, malformed, or empty, the Worker falls back to the official RSS feed at `https://srbijavoz.rs/feed/`, with the same Latin-script preference. The parser tolerates Serbian-Cyrillic transliterations of JSON keys and dates. If KV has no successful fetch yet, the first `GET /news` attempts a fetch immediately; subsequent attempts are rate-limited to 15 minutes. If all sources fail with HTTP 401/403/406/429, the response returns `failureCode: "source-blocked"`; the app explains that hosting/datacenter IP restrictions may be involved and links directly to the official news page. Push alerts are restricted to new, critical passenger-service changes; the first successful news poll is a baseline and does not generate alerts.
- `/timetable` and `/timetable-version` serve the current bundled timetable only. There is no automatic timetable scraping or KV override.
- Push delivery uses Expo Push Service and Cloudflare KV and is best-effort; invalid `DeviceNotRegistered` tokens are removed on ticket errors and after receipt checks. It has not been deployed or end-to-end tested from this workspace.

## API routes

`GET /health`, `GET /live`, `GET /news`, `GET /reliability?train=...&hour=...`, `GET /timetable-version`, `GET /timetable`, and `POST /push-subscriptions` are compatible with the current Expo client. The optional `API_KEY` gate applies to `POST /push-subscriptions`; the shared D1 per-IP limit, per-IP subscription cap and global `MAX_SUBSCRIPTIONS` cap apply regardless of `API_KEY`.
