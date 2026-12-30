# Atd telemetry gateway

The first-party Worker accepts opt-in desktop measurements at `https://telemetry.atd.best/v1/events`. The route is stable. The JSON schema version determines how data is validated. Use the [shared metric catalog](../../packages/agent-contracts/src/telemetry-metrics.ts) for every allowed category, metric, bucket, timing gate and limit. Both the exporter and the Worker run its validator.

## Collection and transport

- Basic usage, performance, advanced features and crashes have separate, default-off switches. Upgrading from the old settings resets all four. Old enabling requests without the v3 disclosure version are rejected. The client removes the legacy token and event spool. Opting out cancels affected uploads and clears local state for that grant, including timings requiring both grants.
- One row per UTC day and metric, with up to 64 observations **in total** across the buckets. The bounded local file `telemetry-aggregates.json` holds current grant start times, first-use flags and pending counts. Pending rows, including retry codes, expire seven UTC days after the aggregation day starts. Expiry runs on load and while active. The shell keeps a separate local crash deduplication cursor. Grant dates, the aggregation day and the cursor stay on the device.
- The service chooses a random closed-day row per tick (15–45 seconds apart). It never flushes the current day, sends one histogram per request, and removes a row after HTTP 202. No forced network flush at quit. Transient failures, aborted requests and incompatible gateways leave the row eligible until expiry. Development builds cannot export and the optional local-debug file cannot be replayed by a production build.
- The JSON body has exactly five fields. The server rejects unknown keys, invalid categories, metric/bucket mismatches, zero/negative/fractional counts and totals over the cap. The cap limits honest client contributions per uninterrupted grant. Deliberately resetting local state or spoofing many clients cannot be detected without additional identity. The Worker also limits requests by a transient, salted IP bucket per isolate. It rejects browser-originated requests and bodies over 32 KiB.
- No telemetry SDK, user profiles, country enrichment or third-party mirror. Raw connecting IPs are used by the Worker for rate limiting only. Disable request logging and log exports in deployment-specific configuration too. Only older formats go to Analytics Engine, which timestamps receipt. The transport still sees the connection and receipt time. This is data minimization, not a formal anonymity guarantee.

One v3 report looks like this. Never send examples to production.

```json
{
  "schemaVersion": 3,
  "reportId": "819bf535-17c1-4f0a-b620-21625f7e62fa",
  "kind": "performance",
  "metric": "first_text",
  "counts": { "250ms_to_1s": 4, "1s_to_5s": 2 }
}
```

## Counting and retention

- The client generates one random UUID v4 for a closed histogram and saves it atomically before the first attempt. A retry after timeout, failed local deletion or restart uses the same code and counts. The code contains no account, install or session identifier. The sample view masks it. A different histogram gets a fresh code, including on the same day.
- The gateway sends validated v3 summaries to one of 64 SQLite Durable Objects. Routing uses the first byte of the code modulo 64. Keep both this rule and the object names stable. Each transaction records the receipt and increments every bucket once. HTTP 202 acknowledges the durable commit or a recognized retry. Errors return 503 for retry. The receipt table holds only the code and its UTC expiry day. Codes expire at the start of the eighth UTC day after receipt, covering the client's seven-day lifetime. Replays never renew the window. A code cannot authenticate a client or prevent deliberate fabrication.
- An alarm publishes changed absolute totals to D1 after about 30 seconds. A batch applies monotone updates for the shard's counters and health totals. An interrupted write can replay without adding the counts again. A new alarm covers commits arriving during publication. Publish failures keep pending deltas eligible for retry within retention. D1 can temporarily lag the durable receipts. Each shard removes projected days older than yesterday and prunes expired receipts in bounded batches.
- D1 contains [daily counters](schema.sql) only. A daily 00:02 UTC trigger keeps the latest 180 UTC receipt days. A prolonged outage cannot keep unprojected counters in a shard indefinitely. These are active storage limits. Platform backup retention is separate.
- Read the sum across shards for a given day, metric and bucket. The health view counts first submissions, retry requests and v2 requests separately. Only unique, accepted v3 reports contribute to the new charts. Counts are exact within that boundary. Consent, per-metric limits, unsent or expired summaries, offline time and resets affect representativeness. A missing day gives no evidence of inactivity. Avoid attributing a sparse count to a person.

## Private dashboards

Product overview (`/overview`) · Activation and return activity (`/activation`) · AI experience (`/ai`) · Feature usage (`/features`) · Performance and stability (`/stability`) · Feedback (`/feedback`)

The console requires the authorized Cloudflare account email and a one-time PIN. The Access application covers the entire hostname. The Worker independently validates the host, signed assertion, issuer, audience, expiry and owner email for every page, asset and API request. No dashboard data is publicly cached. Keep previews and workers.dev disabled for both Workers. Never put the owner email, keys or account-specific configuration in source control.

[The catalog builder](console/catalog.mjs) evaluates the [original panel definitions](dashboards.json) against isolated legal buckets using Node SQLite. It combines split panels and verifies complete bucket coverage before bundling the UI. The browser gets a fixed local D3 bundle and aggregated UTC rows from the same host. The only data route accepts a 1–90 day range in the last 180 days, including comparison data when available. Weekly panels compare the two seven-day periods immediately before the end date. Duration percentiles report the containing bucket. CSV export includes the current board's observed daily counts only.

## Building and deploying

Use Node 24 and the pinned workspace pnpm. The operations package has a standalone lockfile. Run these checks from the repository root without account credentials.

```bash
(cd ops/telemetry-ingest && pnpm --ignore-workspace install --frozen-lockfile --ignore-scripts && pnpm --ignore-workspace run build)
mkdir -p tmp
pnpm --filter @atd/website exec wrangler types ../../tmp/atd-telemetry-ingest-types.d.ts --config ../../ops/telemetry-ingest/wrangler.jsonc
pnpm exec tsc --strict --noEmit --allowImportingTsExtensions --allowJs --checkJs --skipLibCheck --module esnext --target es2024 --moduleResolution bundler --lib ES2024 ops/telemetry-ingest/{index,counter,projection,rate-limit,validation,contract}.mjs tmp/atd-telemetry-ingest-types.d.ts
pnpm --filter @atd/website exec wrangler deploy --dry-run --outdir ../../tmp/atd-telemetry-ingest-dist --config ../../ops/telemetry-ingest/wrangler.jsonc
pnpm --filter @atd/website exec wrangler deploy --dry-run --cwd ../../ops/telemetry-ingest/console --outdir ../../../tmp/atd-telemetry-console-dist
```

1. Rehearse with a fresh secret-gated test Worker, its own Durable Object namespace and a separate D1 database. Apply [schema.sql](schema.sql). Stub the legacy write or use an isolated dataset. Compare concurrent unique submissions and retries with all projected bucket totals. Keep the gateway, storage, dashboard fixtures and credentials isolated from production. Remove rehearsal resources afterward.
2. For live deployments, use private wrangler.local.jsonc profiles next to [the ingest config](wrangler.jsonc) and [the console config](console/wrangler.jsonc) or equivalent sealed deployment settings. Explicitly bind both DB resources to the same existing atd-telemetry-daily database ID and apply the schema before use. Keep the existing ingest namespace, migration history, daily cron, analytics dataset and route. Do not recreate a namespace on upgrade.
3. Configure a self-hosted Access application for the private console hostname with a single email allow rule, email PIN identity provider and eight-hour sessions. Set CONSOLE_HOST to that hostname in the private profile, ACCESS_ORIGIN to the HTTPS team origin, ACCESS_AUD to the application's audience and OWNER_EMAIL as a Worker secret. Verify the allow rule before attaching the hostname. Keep request logging, Logpush and previews off. Check anonymous access to pages, assets and the API, then verify signed access with an authorized identity.
4. Deploy the compatible gateway before shipping a client. Check the live bindings, trigger and [health route](https://telemetry.atd.best/healthz) and read the totals without writing probes. Publish the updated privacy disclosure before distributing the service, renderer and native shell together. Upgrades require fresh consent.
5. v2 lacks a retry key. Its original counters stay in Analytics Engine and its request volume appears separately in the new health view. The frozen v1 validator returns its original acknowledgement, collapsing newly received events to counts by one allowed dimension and dropping tokens, versions, IDs, times and frames. Existing data remains unchanged. Never backfill sampled estimates into exact totals.

## Legacy v2 Cloudflare dashboards

The [dashboard definitions](dashboards.json) list the six saved views in display order. Each section records the native panel type, title and unified SQL query. The dashboard time picker supplies the receipt-time window. Use a 30-day view for comparisons. A weekly change needs two complete seven-day UTC windows before today, with positive counts in both.

- Percentage cards receive a single fraction for the selected period. They divide all matching outcomes by all eligible outcomes, including cancellations. Empty denominators produce no result. The companion cards show the latest five UTC dates with observations in that window, in percent. Narrow the date range to examine earlier days. A time-series legend would add up the daily percentages.
- Each ranked panel shows at most five labels at a time. When extending the catalog, split groups by meaning before they exceed that size. The native card can hide additional rows even if the SQL returns them. Adjacent duration panels split at five seconds and cover all six buckets.
- Rehearse on a separate Worker and dataset. Compare the original receiver output, including sample weights, with the submitted histograms. Exercise historical windows with an isolated fixture date column. Use the production queries in `dashboards.json` for saved views. Never send synthetic requests to the production ingest route.

## Legacy v2 Analytics Engine queries

Each nonempty bucket writes one data point in `atd_telemetry_v1`. Filter by `double1 = 2` to exclude legacy traffic. `blob1`, `blob2`, `blob3` are category, metric and bucket. `double2` is the bucket count. The v2 equivalent of the example above contributes two data points and six observations before sampling.

### Sampling and query compatibility

The v2 [sampling index](https://developers.cloudflare.com/analytics/analytics-engine/sampling/) is `metric/bucket/count`. The example produces `first_text/250ms_to_1s/4` and `first_text/1s_to_5s/2`. Each histogram bucket has its own sampling group, and every point in a group contributes the same number of observations. Only catalog values and an integer from 1 to 64 enter the index. The longest current key is 39 bytes, within [Cloudflare's 96-byte limit](https://developers.cloudflare.com/analytics/analytics-engine/limits/). No random value or client identifier is needed.

High-volume groups can still be sampled on write or read. Treat totals as estimates. Group and filter by the blob columns so queries also include older v2 points indexed by metric alone. The v1 compatibility path still indexes by event.

Use the same weighting rule for the numerator and denominator of a rate. Choose the expression for the interface running the query.

| Interface                                                                                                                                                                                                                                                                        | Dataset in `FROM`                         | Observation count                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------- |
| [Workers Analytics Engine SQL API](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/) (`/analytics_engine/sql`), used in the examples below                                                                                                                  | `atd_telemetry_v1`                        | `SUM(double2 * _sample_interval)` applies the sample weight for each point.               |
| [Unified SQL API](https://developers.cloudflare.com/analytics/sql-api/datasets/#workers-analytics-engine-datasets) (`/analytics/sql`) and [Workers Metrics SQL panels](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/#customize-the-metrics-tab) | `events.analyticsEngine.atd_telemetry_v1` | `SUM(double2)` already applies sample weights. Applying them again inflates the estimate. |

### Volume and outcomes

```sql
SELECT blob1 AS category, blob2 AS metric, blob3 AS outcome,
       SUM(double2 * _sample_interval) AS observations
FROM atd_telemetry_v1
WHERE double1 = 2 AND timestamp >= NOW() - INTERVAL '7' DAY
GROUP BY category, metric, outcome
ORDER BY metric, observations DESC
```

For a completion fraction, divide the completed count by all outcomes **of the same metric** over the same interval. For example, use `task_result` for completed, failed and cancelled runs. Do not divide errors by task starts or combine denominators across independent options. A subagent launch measures creation. A view open or answer action measures an interaction. Neither proves task success or satisfaction.

### What one observation means

| Metrics                                                                         | Counting boundary                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `service_started`, `service_stopped`, `shell_started`, `onboarding_completed`   | A service lifecycle transition, a native launch, or the first explicit completion of the guide. Enabling sharing during the guide does not count that launch. Shutdown requires a graceful exit.                         |
| `task_accepted`, `task_result`, `task_trigger`, `task_duration`                 | One accepted run or one terminal run. The trigger is classified at settlement. Duration runs from the first running state to settlement and includes intervening waits. Stopped and interrupted runs count as cancelled. |
| `inference_result`, `retry_result`, `provider_login`                            | One model turn, one finished automatic retry sequence, or one sign-in attempt including human wait and fallback. A task can have many model turns.                                                                       |
| `tool_family`, `tool_result`, `tool_duration`                                   | One tool execution end. Blocked calls can lack a duration. MCP, plugins, apps and views are families. Their frequencies and overall outcomes are separate distributions, so they cannot yield failure rates by family.   |
| `command_launch`, `command_result`, `automation_result`                         | A run request from the app can dispatch directly or create a task. Only command-backed runs have a task outcome. Automation outcomes include newly recorded skips. Reusing an existing skip adds nothing.                |
| `capability_result`, `computer_operation`, `computer_target`, `computer_result` | Broker calls, computer operations, known browser or native targets and operation outcomes are counted separately. Multiple calls can belong to one tool execution.                                                       |
| `capture_session`, `recording`, `capture_ocr`                                   | A new capture session excludes reopening an edit. Handing off to recording and finishing a recording are different observations. OCR counts recognition outcomes only.                                                   |
| `native_crash`, `webcontent_recovered`, `webcontent_exhausted`                  | Newly recognized, eligible local reports, automatic reload attempts and exhausted recovery budgets. A reload attempt cannot establish recovery. Crash counts land on the local day of detection.                         |
| `settings_navigation`, `answer_action`, `update_action`, `update_download`      | Interface actions include opening the issue reporter and acting on a response. No report text or submission status is collected. Download completion means ready to install. Installation success is unknown.            |

### Response-time distributions

```sql
SELECT blob2 AS metric, blob3 AS duration_range,
       SUM(double2 * _sample_interval) AS observations
FROM atd_telemetry_v1
WHERE double1 = 2 AND timestamp >= NOW() - INTERVAL '14' DAY
  AND blob2 IN ('queue_wait', 'run_preparation', 'first_output', 'first_text', 'inference_duration')
GROUP BY metric, duration_range
```

Time buckets are half-open at 250 ms, 1 s, 5 s, 30 s and 120 s. Sum them in that order to locate a percentile range. A precise mean or percentile is not available. Queue wait begins at run creation. Preparation ends at the first turn. First output includes tool or reasoning output. First text requires nonblank answer text from the service, before display. Only observed outputs contribute. Service CPU uses process CPU divided by wall time in one-core units. Resident memory is bucketed in MiB. Both are sampled every 15 minutes. Feature-specific timings require simultaneous performance and advanced consent.

### Activation and returns

```sql
SELECT toStartOfInterval(timestamp, INTERVAL '1' DAY) AS received_day,
       blob2 AS metric, blob3 AS milestone, SUM(double2 * _sample_interval) AS contributions
FROM atd_telemetry_v1
WHERE double1 = 2 AND timestamp >= NOW() - INTERVAL '30' DAY
  AND blob2 IN ('activation', 'active_day')
GROUP BY received_day, metric, milestone
ORDER BY received_day DESC
```

Activation flags count once per local grant. Active days count once on a panel open or accepted task, including unattended runs. Day 0, 1, 7 and 30 refer to UTC calendar days since consent. Multi-day groups count active days, not people. These are opt-in trends by receipt date. No installation identifier, DAU, cohort retention rate, ordered funnel or cross-metric join is available. Caps, expiry, consent changes, manual resets, late or lost acknowledgements, restarts and sampling can bias estimates. Avoid segmenting sparse counts or treating them as exact totals.
