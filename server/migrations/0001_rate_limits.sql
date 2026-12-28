-- Shared strict rate limiter for POST /push-subscriptions.
-- D1 Free plan: 100,000 rows written and 5 million rows read per day.
-- https://developers.cloudflare.com/d1/platform/pricing/
-- WITHOUT ROWID avoids a secondary index write, so each rate-limit check writes one row.
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
) WITHOUT ROWID;
