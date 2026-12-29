# t3-usage-venice

HTTP usage limit source for [T3 Code](https://github.com/pingdotgg/t3code) backed by the [Venice AI](https://venice.ai) API.

Built on the [ratstack.sh](https://ratstack.sh) TypeScript stack: Effect 4.2, XState 6 (`@xstate/effect`), pnpm workspaces, Turborepo, `@effect/vitest`, and `oxlint`.

## What it does

T3 Code supports generic HTTP quota sources (`Settings → Providers → Usage providers → Add HTTP source`). This service queries Venice AI's `GET /api/v1/api_keys/rate_limits` endpoint (works with a standard Inference key; optionally reads `/api/v1/billing/balance` when an Admin key is also set), caches readings inside an XState 6 actor with stale-while-error fallback, and serves the exact T3 HTTP Quota Source v1 JSON schema:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "venice",
      "label": "Venice AI",
      "providerInstanceId": "opencode",
      "windows": [
        {
          "id": "bundled-credits",
          "kind": "monthly",
          "label": "Bundled credits ($191.15 / $225.00)",
          "usedPercent": 15.05,
          "resetsAt": "2026-02-15T00:00:00.000Z",
          "windowDurationMins": 44640
        }
      ]
    }
  ]
}
```

## Quick start (Docker)

The published image runs as non-root `65532:65532`, works with `--read-only --cap-drop=ALL`, and supports Docker secret files (`*_FILE`).

```sh
docker run --rm \
  --read-only \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  -p 127.0.0.1:8787:8787 \
  -e VENICE_API_KEY="$VENICE_API_KEY" \
  -e VENICE_BUNDLED_CREDITS_CAP=225 \
  -e QUOTA_AUTH_TOKEN="$QUOTA_AUTH_TOKEN" \
  -e T3_PROVIDER_INSTANCE_ID=opencode \
  ghcr.io/justcarlson/t3-usage-venice:latest
```

Then in T3 Code, open **Settings → Providers → Usage providers → Add HTTP source**:

- **URL:** `http://127.0.0.1:8787/usage/venice` (or your HTTPS reverse-proxy URL)
- **Token:** your `QUOTA_AUTH_TOKEN` (optional if unset)

## Metered credit snapshot

Use `GET /usage/venice/snapshot` for the default quota path or `GET /snapshot` when a proxy strips the prefix. A custom `QUOTA_PATH` also serves `<QUOTA_PATH>/snapshot`. Both routes use the quota route's Bearer token and send `Cache-Control: no-store`.

Set `VENICE_BUNDLED_CREDITS_CAP` and `VENICE_BUNDLED_RESET_ANCHOR` to your plan's allocation and monthly reset time. An incomplete policy returns HTTP 503. A failed refresh returns HTTP 502 even when the display route can serve stale data.

```json
{
  "schema": "jstack.metered-snapshot/1",
  "source": "venice",
  "observed_at": "2026-12-29T03:14:27.123Z",
  "access_permitted": true,
  "cycle_start": "2026-12-14T01:15:00.000Z",
  "cycle_reset": "2027-01-14T01:15:00.000Z",
  "cycle_allocation_usd": "225.00",
  "remaining_usd": "114.02",
  "pending_debits_usd": "0.00"
}
```

`observed_at` records when the Venice fetch completed. Cached reads keep that time and its billing cycle until the configured TTL or 30 seconds, whichever comes first. USD amounts are decimal strings. Venice reports settled bundled credits, so pending debits are always `"0.00"`.

## Configuration

Every environment variable is declared in [.env.schema](.env.schema).

| Variable | Default | Purpose |
| --- | --- | --- |
| `VENICE_API_KEY` / `VENICE_API_KEY_FILE` | required | Venice AI Inference API key (or file path) |
| `VENICE_ADMIN_API_KEY` / `VENICE_ADMIN_API_KEY_FILE` | unset | Optional Venice Admin key for `/billing/balance` (`diemEpochAllocation`) |
| `VENICE_BASE_URL` | `https://api.venice.ai/api/v1` | Venice API base URL |
| `QUOTA_AUTH_TOKEN` / `QUOTA_AUTH_TOKEN_FILE` | unset | Optional Bearer token required on quota requests |
| `HOST` | `127.0.0.1` | HTTP bind host |
| `PORT` | `8787` | HTTP bind port |
| `QUOTA_PATH` | `/usage/venice` | Quota route path (`GET /healthz` is always unauthenticated) |
| `CACHE_TTL_SECONDS` | `60` | Cache TTL before refreshing from Venice |
| `STALE_MAX_AGE_SECONDS` | `600` | Max age for stale fallback on transient upstream errors (display quota only) |
| `VENICE_ACCOUNT_ID` | `venice` | Account `id` in T3 response |
| `VENICE_ACCOUNT_LABEL` | `Venice AI` | Account `label` in T3 response |
| `T3_PROVIDER_INSTANCE_ID` | unset | Optional T3 `providerInstanceId` to also attach windows in chat |
| `VENICE_BUNDLED_CREDITS_CAP` | unset | Plan bundled credit cap in USD (e.g. `225` for Max, `75` for Pro Plus). Only the display quota can use a session high-water mark when unset. |
| `VENICE_BUNDLED_RESET_ANCHOR` | unset | Optional ISO-8601 timestamp anchoring the monthly billing reset cycle (emits `resetsAt` and exact `windowDurationMins` for countdowns and pace markers) |
| `VENICE_DIEM_CAP` | unset | Optional DIEM epoch cap when no Admin key is provided |
| `VENICE_USD_CAP` | unset | Optional USD prepaid budget cap |

## Development

```sh
pnpm install
pnpm check
pnpm test
pnpm build
node apps/cli/dist/main.js check --json
```

## License

MIT
