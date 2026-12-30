# Atd Telemetry Ingest Gateway

`atd-telemetry-ingest` is the first-party Cloudflare Worker that receives strictly allowlisted, opt-in usage and crash telemetry from `agent-service` at `https://telemetry.atd.best/v1/events` and writes validated records to Cloudflare Workers Analytics Engine (`atd_telemetry_v1`).

## Privacy & Security Guarantees

- **Zero IP retention (memory-level stripping):** `CF-Connecting-IP` is read transiently solely to compute non-reversible, per-isolate salted SHA-256 rate-limit bucket keys with a random boot salt: a primary per-IP aggregate bucket (`salt + "ip:" + ip`, checked before body parsing/version allocation at `2x` the per-version limit) and a post-validation per-version bucket (`salt + "ver:" + ip + ":" + appVersion`, checked at `RATE_LIMIT_PER_MINUTE`). Raw IP addresses are never stored in memory maps, never logged to Worker Logs, never written to Analytics Engine, and never forwarded upstream.
- **Coarse geolocation only:** Only `request.cf.country` is extracted as a strict 2-letter uppercase ISO code (`/^[A-Z]{2}$/`); any other value is normalized to `'XX'`.
- **Browser & CORS blocking:** `OPTIONS` preflights, any non-empty `Origin` header, and `Sec-Fetch-Site: cross-site` requests are rejected with `403 Forbidden`. Native `agent-service` requests carry no `Origin`.
- **Closed wire contract:** Only `POST /v1/events` (`application/json`, `<= 32,768` bytes, `1..50` events) and `GET /healthz` are served. Every batch and event is validated against a closed allowlist of 9 `(kind, event)` pairs and closed property schemas (`additionalProperties: false`).
- **Defense-in-depth sensitive string rejection:** Any payload string containing home-directory prefixes, Windows drive paths, URLs (`file://`, `http://`, `https://`), bearer tokens, common API key token patterns (OpenAI/Anthropic/Stripe `sk-`/`sk_live_`/`sk_test_`, GitHub `gh*_`, Google `AIza*`), or `@` is rejected with `400`.
- **Optional PostHog EU mirror:** When both `POSTHOG_EU_HOST` and secret `POSTHOG_PROJECT_API_KEY` are configured, validated events are mirrored asynchronously via `ctx.waitUntil` to `${POSTHOG_EU_HOST}/batch/` with `$ip: null`, `$process_person_profile: false`, and `person_profiles: 'never'`, forwarding no client headers.

## Deployment

`wrangler.jsonc` intentionally omits `account_id` and production custom domain routes so local type checks and `--dry-run` builds work without account credentials. Keep account-specific settings in the Git-ignored `wrangler.local.jsonc`.

Run from the repository root:

```bash
# 1. Copy the shared config to a local, Git-ignored deployment file (do not overwrite existing).
cp -n ops/telemetry-ingest/wrangler.jsonc ops/telemetry-ingest/wrangler.local.jsonc
chmod 600 ops/telemetry-ingest/wrangler.local.jsonc
```

Edit `ops/telemetry-ingest/wrangler.local.jsonc` to add your Cloudflare `account_id` and custom domain route:

```jsonc
{
  "account_id": "YOUR_CLOUDFLARE_ACCOUNT_ID",
  "routes": [{ "pattern": "telemetry.atd.best", "custom_domain": true }],
}
```

Validate types and bundle locally before deploying:

```bash
# Generate Worker env types and run strict checkJs typecheck.
mkdir -p tmp
pnpm --filter @atd/website exec wrangler types ../../tmp/atd-telemetry-ingest-types.d.ts --config ../../ops/telemetry-ingest/wrangler.jsonc
pnpm exec tsc --strict --noEmit --allowJs --checkJs --skipLibCheck --module esnext --target es2024 --moduleResolution bundler --lib ES2024 ops/telemetry-ingest/*.mjs tmp/atd-telemetry-ingest-types.d.ts

# Dry-run bundle against the shared or local config.
pnpm --filter @atd/website exec wrangler deploy --dry-run --outdir ../../tmp/atd-telemetry-ingest-dist --config ../../ops/telemetry-ingest/wrangler.jsonc
```

Deploy using the dedicated Wrangler deploy profile (`atd-deploy`):

```bash
# Optional: only if enabling the PostHog EU mirror (also set vars.POSTHOG_EU_HOST in wrangler.local.jsonc).
pnpm --filter @atd/website exec wrangler secret put POSTHOG_PROJECT_API_KEY --config ../../ops/telemetry-ingest/wrangler.local.jsonc --profile atd-deploy

# Deploy and verify health endpoint.
pnpm --filter @atd/website exec wrangler deploy --config ../../ops/telemetry-ingest/wrangler.local.jsonc --profile atd-deploy
curl -fsS https://telemetry.atd.best/healthz
```

`workers_dev` and `preview_urls` remain disabled so traffic is served only through `telemetry.atd.best`.

## Analytics Engine Column Mapping (`atd_telemetry_v1`)

Every validated event writes one data point to `TELEMETRY_DATASET` (`atd_telemetry_v1`):

| Column    | Meaning                      | Notes                                                                                                                                                       |
| --------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index1`  | `dailyToken ?? kind`         | Analytics Engine sampling key (`dailyToken` on usage events, `kind` on crash events)                                                                        |
| `blob1`   | `kind`                       | `'usage'` or `'crash'`                                                                                                                                      |
| `blob2`   | `event`                      | One of the 9 allowlisted event names                                                                                                                        |
| `blob3`   | `appVersion`                 | Semantic app version (e.g. `0.14.0`)                                                                                                                        |
| `blob4`   | `buildVersion`               | Build version string                                                                                                                                        |
| `blob5`   | `osVersion`                  | Sanitized OS version (e.g. `macOS-15.4.0`)                                                                                                                  |
| `blob6`   | `arch`                       | `'arm64'` or `'x64'`                                                                                                                                        |
| `blob7`   | `language`                   | `'en'` or `'zh-CN'`                                                                                                                                         |
| `blob8`   | `country`                    | 2-letter uppercase ISO country code or `'XX'`                                                                                                               |
| `blob9`   | `dailyToken`                 | 32-char lowercase hex rotating daily token (empty on `crash` events)                                                                                        |
| `blob10`  | `timestamp`                  | Client ISO-8601 UTC event timestamp                                                                                                                         |
| `blob11`  | `id`                         | Event ID                                                                                                                                                    |
| `blob12`  | Event primary dimension      | `triggerKind` (`task.finished`), `entry` (`panel.opened`), `source` (`plugin.installed`), `surface` (`error.captured`), `processName` (`crash.ips_summary`) |
| `blob13`  | Event secondary dimension    | `status` (`task.finished`), `exceptionType` (`crash.ips_summary`)                                                                                           |
| `blob14`  | Error / signal dimension     | `errorCategory` (`task.finished`, `error.captured`), `signal` (`crash.ips_summary`)                                                                         |
| `blob15`  | Bucket / namespace dimension | `durationBucket` (`task.finished`), `terminationNamespace` (`crash.ips_summary`)                                                                            |
| `blob16`  | `reportId`                   | Deterministic SHA-256 crash report ID (`crash.ips_summary` only)                                                                                            |
| `blob17`  | Top `imageName`              | First allowlisted frame `imageName` (`crash.ips_summary` only)                                                                                              |
| `blob18`  | Top `imageUuid`              | First allowlisted frame `imageUuid` (`crash.ips_summary` only)                                                                                              |
| `blob19`  | Packed crash frames          | `;`-delimited `frameIndex:imageName:imageUuid:imageOffset` entries (`crash.ips_summary` only)                                                               |
| `blob20`  | `sentAt`                     | Batch ISO-8601 UTC send timestamp                                                                                                                           |
| `double1` | `schemaVersion`              | Always `1`                                                                                                                                                  |
| `double2` | Event count                  | Always `1`                                                                                                                                                  |
| `double3` | Top `imageOffset`            | First allowlisted frame `imageOffset` (`crash.ips_summary`, `0` otherwise)                                                                                  |
| `double4` | Frame count                  | Number of allowlisted frames (`crash.ips_summary`, `0` otherwise)                                                                                           |
| `double5` | `terminationCode`            | Crash `terminationCode` (`-1` when absent on `crash.ips_summary`, `0` otherwise)                                                                            |
| `double6` | Top `frameIndex`             | First allowlisted frame `frameIndex` (`-1` when no frames)                                                                                                  |

## Analytics Engine SQL Queries

Query against Cloudflare Analytics Engine SQL API (`/accounts/<ACCOUNT_ID>/analytics_engine/sql`):

### 1. Daily Active Users (DAU) by `dailyToken`

```sql
SELECT
  toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day,
  COUNT(DISTINCT blob9) AS dau,
  SUM(_sample_interval) AS usage_events
FROM atd_telemetry_v1
WHERE blob1 = 'usage'
  AND blob9 != ''
  AND timestamp >= NOW() - INTERVAL '30' DAY
GROUP BY day
ORDER BY day DESC
```

### 2. Version & Architecture Adoption (Last 7 Days)

```sql
SELECT
  blob3 AS app_version,
  blob6 AS arch,
  COUNT(DISTINCT blob9) AS active_tokens,
  SUM(_sample_interval) AS events
FROM atd_telemetry_v1
WHERE blob1 = 'usage'
  AND blob9 != ''
  AND timestamp >= NOW() - INTERVAL '7' DAY
GROUP BY app_version, arch
ORDER BY active_tokens DESC
```

### 3. Onboarding Funnel (Last 14 Days)

```sql
SELECT
  blob2 AS event_name,
  COUNT(DISTINCT blob9) AS unique_daily_tokens,
  SUM(_sample_interval) AS total_events
FROM atd_telemetry_v1
WHERE blob1 = 'usage'
  AND blob2 IN ('app.session_started', 'onboarding.completed', 'panel.opened', 'task.finished')
  AND blob9 != ''
  AND timestamp >= NOW() - INTERVAL '14' DAY
GROUP BY event_name
ORDER BY unique_daily_tokens DESC
```

### 4. Task Failure Rate by `errorCategory` (Last 7 Days)

```sql
SELECT
  blob14 AS error_category,
  blob13 AS status,
  SUM(_sample_interval) AS tasks
FROM atd_telemetry_v1
WHERE blob1 = 'usage'
  AND blob2 = 'task.finished'
  AND timestamp >= NOW() - INTERVAL '7' DAY
GROUP BY error_category, status
ORDER BY tasks DESC
```

### 5. Top Native Crashes by `imageName` + `imageOffset` (Last 14 Days)

```sql
SELECT
  blob3 AS app_version,
  blob6 AS arch,
  blob12 AS process_name,
  blob17 AS image_name,
  blob18 AS image_uuid,
  double3 AS image_offset,
  blob13 AS exception_type,
  COUNT(DISTINCT blob16) AS unique_reports,
  SUM(_sample_interval) AS total_events
FROM atd_telemetry_v1
WHERE blob1 = 'crash'
  AND blob2 = 'crash.ips_summary'
  AND blob17 != ''
  AND timestamp >= NOW() - INTERVAL '14' DAY
GROUP BY
  app_version,
  arch,
  process_name,
  image_name,
  image_uuid,
  image_offset,
  exception_type
ORDER BY unique_reports DESC
LIMIT 50
```
