# Україна NEWS — персональна стрічка (pilot)

The existing Telegram publishing bot accepts private /start and /settings. Users choose
topics, a Kyiv/Ukraine region and explicitly save to opt in. /stop unsubscribes; /delete
removes stored settings. The main channel never hides posts or changes its existing
publication criteria. Each message links to the exact actual channel post, with temporary
delivery markers to avoid duplicates.

**First release:** up to 30 opted-in test users; national news, Kyiv news, economy, official
currency rates, power directory, Kyiv weather, daily 11:11 summary and approved editorial
posts. Sources and timing depend on the existing publisher schedules. Region filtering
applies to known Kyiv/oblast local material. Notifications process in bounded batches on
the existing news schedule (normally every five minutes; delays possible). Personal
air-raid alerts are intentionally not enabled: continue using official alert signals.

No new credentials or cron schedules required. Production publish-news calls the new
service. It registers the Telegram webhook only when the currently configured webhook is
empty, the production health path is publicly accessible, and the existing environment's
CRON_SECRET is present. The derived webhook secret is validated; no other webhook is
overwritten. If the public route is protected, the service falls back to polling from
the existing news schedule (slower menus). Do not run concurrent Telegram polling for
this bot. An existing different webhook requires deliberate integration before enabling.

Endpoints:
- GET /api/personal-bot — liveness; ?info=1 shows public bot username and mode after cron.
- POST /api/personal-bot — authenticated Telegram updates (derived secret header).
- GET /api/personal-bot?admin=1 — manually run input/delivery using the same
  Authorization Bearer CRON_SECRET already used by cron, not in the URL.

A separate queue records successful Telegram post links; failure to record is logged but
does not fail the channel publication. Delivery is best-effort (not a safety-alert system):
ambiguous network timeouts are not retried to prevent duplicates; rate-limited sends can
retry. For public launch, implement a dedicated low-latency dispatcher, capacity
monitoring and privacy policy, and test real Telegram interaction/blocked users.

Test locally: node --test tests/personal-news.test.mjs
