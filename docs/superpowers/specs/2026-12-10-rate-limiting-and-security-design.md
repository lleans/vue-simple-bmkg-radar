# Rate limiting and security hardening — design

Date: 2026-12-10
Status: approved by the owner on 2026-12-10; implementation plans written, not yet executed
Branch: `feat/implement-rate-limitiing-ip`

**Hard rule from the owner: no part of this change may depend on Cloudflare dashboard
setup.** Everything ships as code and `wrangler.toml`, and works when the repo is deployed
as it is today. Dashboard features (WAF rules, alerts, hostname changes) are not used and not
assumed. Where a dashboard option would help, it is noted as an optional later extra only.

## Intent and why

The proxy is about to be public. It runs on Cloudflare's **Free** plan, where
nothing is billed: crossing a limit cuts the service off until 00:00 UTC. So the
failure to prevent is **one abuser consuming the shared daily quotas and taking the
API down for everyone**, not a surprise invoice.

Quotas that matter (Cloudflare docs, checked 2026-12-10):

| Resource | Free limit | Who spends it |
|---|---|---|
| Worker requests | 100,000 / day (then error 1027) | every request, including rejected ones |
| Durable Object requests | 100,000 / day | relay HTTP, alarms, client WebSocket messages (20:1) |
| Durable Object duration | 13,000 GB-s / day | relay (never hibernates, see below) |
| R2 class B reads | 10M / month | image downloads via the public R2 domain |

Owner's requirement: allow all origins (CORS `*`), but one IP must not be able to
spam; a spamming IP should be slowed or parked rather than get unlimited service.

## Goals

- Bound the damage a single IP or a small set of IPs can do to the **upstream (BMKG), R2, KV and Durable Object** budgets, and make each rejected request as cheap as possible. This is **mitigation, not prevention**, and it does **not** protect the 100k/day Worker request cap: every request that reaches the Worker counts, including the ones the gate rejects with 429, and only a rule in front of the Worker (a dashboard WAF rule, deliberately not used here) or Workers Paid ($5/month, no cap) changes that. If the cap is hit, requests fail with error 1027 until 00:00 UTC.
- Distributed or sustained low-rate abuse cannot make the proxy hammer BMKG or R2.
- Cheap requests (cache hits, docs, unknown paths) cost as little as possible.
- A one-time security audit with fixes for what it finds.
- Legitimate clients (a radar map polling every few seconds, one lightning socket) are never limited under normal use.

## Non-goals

- API keys, accounts or per-user quotas. The API stays anonymous.
- A CORS allowlist. `Access-Control-Allow-Origin: *` stays.
- A global exact counter. Cloudflare has no cross-location counters on Free; limits are approximate.
- Protecting the public R2 image domain with new Worker code.
- Any Cloudflare dashboard setup: WAF rate limiting rules, usage alerts, analytics checks, hostname or route changes, turning off `workers.dev`.
- Monitoring and alerting. Without the dashboard nothing warns before the daily cap is hit; the first sign would be error 1027.
- Moving off Cloudflare Free. Workers Paid ($5/month) is noted as the fallback, not built in.

## Anti-goals (failure even if it technically works)

- Limits so tight a normal map client gets 429s.
- A limiter that itself burns the quotas it protects (a Durable Object limiter, KV counters; KV allows only 1,000 writes/day on Free).
- Any step that only works after someone configures the Cloudflare dashboard.

## Constraints

- No dashboard dependency (see top of this document). The Rate Limiting binding and static assets are both declared in `wrangler.toml`, so they deploy with the existing `npx wrangler deploy`. The binding needs Wrangler 4.36 or later; the repo has no `package.json` pinning Wrangler, so `npx` fetches a current one (verify at deploy time).
- Optional later extra, not part of this change: Cloudflare's free WAF rate limiting rule (1 rule per zone, IP only, 10 s window and block) would be the only way to reject a flood before it counts against the Worker cap.
- Workers Rate Limiting binding: approximate, counted separately per Cloudflare location, still costs a Worker invocation. Supported periods are believed to be 10 s and 60 s; verify.
- `worker` 0.8.6 already exposes `env.rate_limiter("NAME").limit(key)` (`worker/src/rate_limit.rs`).
- Rust → wasm; tests run with `cargo test` on the host. CI checks `cargo fmt`, `cargo test --release`, native and wasm32 `cargo check`.
- Never commit `.mcp.json`; stage by named path.

## Approaches considered

1. **A. WAF in front, hardening behind.** The only option that rejects floods before the Worker runs. **Dropped** because it needs dashboard setup the owner does not have time for.
2. **B. Rate Limiting binding in the Worker plus request hardening, all in code.** Per-IP and per-route budgets, a ceiling on upstream work that does not depend on the number of IPs, cheaper cache keys. Small code, no new infrastructure, no dashboard.
3. **C. A Durable Object limiter.** Rejected: spends the same free DO requests it is meant to protect.

**Chosen: B only.** Owner's decision on 2026-12-10 ("go ahead" after the A-then-B recommendation), narrowed the same day by the no-dashboard rule. Residual risk accepted: the daily Worker cap is not protected against a flood.

## Design

### Layer 0 — removed

The edge WAF layer and its companions (custom-domain pinning, `workers_dev = false`, usage alerts) are **not part of this change** because they need the dashboard. The hostname, routes and `workers.dev` stay exactly as they are. If the owner later has time, the optional extra is one free WAF rule on `/api/*`, per IP, around 200 requests per 10 s (high on purpose: the frontend sends about 50 requests at page load), with the caveat that a WAF block has no CORS headers and the current frontend retries it.

### Layer 1 — Worker gate (new `src/limit.rs`, called first in `main`)

Runs after the `OPTIONS` shortcut and before routing. Key is the `CF-Connecting-IP` header; if it is missing, use a fixed `"unknown"` key.

| Route class | Routes | Per-IP budget (per 60 s) |
|---|---|---|
| cheap | `stations`, `mosaic`, `nowcast`, `lightning`, `lightning/latest` | 300 (today one tab polls about 50 per minute, or a zoomed-out load about 50 at once; after the frontend fix about 5 to 10 per minute; kept generous so a few users sharing an IP are not limited) |
| expensive | `archive`, `timeseries`, `vcut` | 30 (`vcut` re-runs while the seekbar moves, debounced) |
| socket | `lightning/live` | new connections only, 12 (the frontend reconnects at 1, 2, 4, 8, 16, 30 s, so 6 would trip during one outage) |

IPv6 clients are keyed by their /64 prefix, not the full address, so one host cannot mint unlimited keys. IPv4 is keyed as is.

Two additional keys (not per-IP):

- **Global upstream ceiling**: one fixed key per route class, checked only when a foreground request would call BMKG (a Cache API miss on that route). Background work (the `wait_until` refreshes and R2 image warming) is not counted. The ceiling is per Cloudflare location, because that is all the binding offers; this is accepted. Starting defaults are deliberately loose (about 60 upstream calls per minute per location per class) and tightened once real traffic exists. Exceeding it returns `429` (`busy`) with `Retry-After`, while cache hits keep being served. This is what protects BMKG, R2 and the Durable Object against distributed abuse.

Behavior for an IP over its budget ("parked, not queued"): `429` with `Retry-After`, JSON error in the existing envelope, no upstream work, no R2 work, no Durable Object call. This is a **decision made on the owner's behalf**: a true queue does not fit a synchronous HTTP API on Free, and a deferred request still counts as an invocation. The rejected request itself still costs one Worker invocation; nothing in this design can avoid that without the dashboard.

Binding names, limits and periods live in `wrangler.toml` (`[[ratelimits]]`), values tunable without code changes. If the binding call itself errors, **fail open** (log, allow the request) so an outage of the limiter does not take the API down.

### Layer 2 — make each request cheap

1. **Cache keys from validated values only.** Today every query param, including junk (`?_=123`) and case or whitespace variants, creates a new key and a new BMKG call on `stations`, `mosaic`, `nowcast`, `archive`. Build keys from an allowlist of known params after normalisation (`product` upper-cased, trimmed, and so on). Unknown params are ignored for the key, **except `_`**: the frontend sends `_=<floor(now/60 s)>` on every poll and tab-return refresh to bypass the 5-minute cache and see new scans within a minute. Dropping it would silently make the map up to 5 minutes staler. So `_` is honoured only when it equals the current or previous 60-second slot (checked server-side); any other value is ignored. That allows at most two extra keys per station and product per minute, shared by all users.
2. **Coordinate snapping.** `lat`/`lon` for `timeseries`, and `start_lat`/`start_lon`/`stop_lat`/`stop_lon` for `vcut`, are snapped to a 0.01° grid (about 1.1 km) before the cache key and the upstream call. A cut line can move by up to about 0.5 km at each end, and responses echo the snapped values, not the ones sent. Documented in `openapi.yaml`. 0.01° is a proposal; the builder confirms it against BMKG's radar resolution (nothing in the repo records it) and flags the contract change in the PR.
3. **Docs and unknown paths.** Serve `/docs` and `/openapi.yaml` as static assets (declared in `wrangler.toml`, no dashboard step) so they should not invoke the Worker; verify that static asset requests are not metered and that the Cloudflare Builds deploy picks the assets directory up. The catch-all stays for unknown paths and still counts as an invocation, which is a known small leak.
4. **Response headers.** Success responses already send `Cache-Control: public, max-age=…, s-maxage=…`; keep. Add `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` on all responses. Docs `Cache-Control` changes from `no-store` to a short public max-age if served by the Worker.

### Layer 3 — lightning relay

- Cap total concurrent client sockets in the Durable Object (default 100, `[vars]` tunable). Over the cap: `503`.
- Cap sockets per IP (default 3): pass the IP to the DO and tag sockets so the DO can count them.
- Redesigning the relay is **out of scope** for this change.
- Current estimate (never hibernates because of the outbound socket plus `wait_until` loop plus 30 s alarm) is about 10,800 of 13,000 GB-s/day. This is an inference from the code, not measured, and nothing here measures it (that needs the dashboard). Record it in the audit findings as an unverified risk and as a candidate follow-up (for example, closing the upstream socket when no clients are connected).

### Layer 4 — security audit

One-time pass, results written to `docs/superpowers/specs/…-audit-findings.md`:

- `BMKG_API_KEY` never reaches a response, log line or error message.
- Error messages echo user input (`InvalidStation`, `InvalidProduct`, `BadRequest`); check for reflection issues and length bounds.
- Input bounds on every param; maximum URL or query length.
- Dependency audit (`cargo audit`), add to CI.
- Optionally the Claude Security scan (plugin is off by default; needs owner's yes before enabling).

### Frontend impact (read from `vue-simple-bmkg-radar`, branch `feat/geo-seo-metdata`)

The frontend (`nuxt.config.ts`: `darmaProxyBase: 'https://darma-proxy.lleans.dev'`) is the main client and its behaviour decides whether any limit is safe. Findings from reading its code (not run; verify against real traffic):

1. **The periodic refresh ignores the viewport.** The frontend already limits first load, panning and image loading to stations in view (`updateVisible`, `loadVisible`, `warmVisible`; the code comment says "the rest are never requested"). The exception is the refresh: `RadarMap.vue` `refreshVisibleProducts()` runs every 60 s while the tab is visible and requests **every station** (about 50, 6 at a time) regardless of what is on screen: about 50 `nowcast` requests per minute per open tab, roughly 72,000 a day for a tab left open and visible. Cache TTL is 300 s and new frames arrive about every 8 minutes, so it oversamples heavily. Each of those requests also makes the Worker warm that station's frames from BMKG into R2 (from the README; not traced in the code), so off-screen stations cost upstream work too. Separately, the default view (no known location) opens at zoom 4 over Indonesia, where nearly all ~50 stations count as in view, and the opening playback pass loads each one's frame list (the code estimates about 550 images; small at that zoom because resolution follows zoom).
   - Consequence: on the 100k/day Free cap, roughly 70 half-hour sessions a day (each about 1,500 requests) use the whole quota with **no abuse at all**. This is the largest quota risk, larger than any attacker.
   - The server limits above are sized to this worst case (about 50 a minute per tab, or a zoomed-out load), so they stay safe before and after the frontend fix. Fixing it at the source is a frontend change (companion list below); no server limit can substitute for it.
2. **Retry behaviour.** `useRadarFetch.ts` retries network errors and any 5xx three times (400 and 800 ms backoff); images retry three times (`RadarMap.vue`). A 429 from the Worker is not retried by that code (status below 500), but only if the browser can read the status, which needs CORS headers on the 429. (A WAF block, if one is ever added, has no CORS headers and would be retried as a network error.)
3. **`Retry-After` is invisible to browser code by default.** It is not a CORS-safelisted header, so every 429 from the Worker must also send `Access-Control-Expose-Headers: Retry-After`, or the frontend cannot back off.
4. **Status codes for limiter outcomes: use 429 for both** "this IP is over budget" and "upstream ceiling reached" (distinct `error` codes `rate_limited` and `busy`). A 503 would be retried three times by the current frontend.
5. **Images do not pass through the Worker, and not from user IPs.** Frame URLs point at the R2 public domain; at full resolution the frontend routes them through `wsrv.nl` (third party) because the bucket's CORS allows only `localhost:3000` (stated in `radarFrameUrl.ts`; verify). So R2 requests come from wsrv.nl's IPs. **Never put a per-IP limit on the R2 host** (a future WAF rule, for example): it would count wsrv.nl's few IPs and block images for everybody. Image traffic is outside every limit in this design. `wsrv.nl` is also an unmetered third-party dependency with its own limits; if it throttles us, users see image errors we cannot fix here.
6. **`_` cache slot** is handled in Layer 2 above.

Companion frontend changes (separate repo and PR, listed here because the server design assumes them; not built under this spec):

- **Poll only the stations in view**, still every 60 s: make `refreshVisibleProducts()` use the visible set instead of all stations. Requests drop from about 50 to the number on screen (probably 3 to 8 at the located-visitor zoom of 7), and 1-minute freshness is kept for what the user sees. To keep the reason the old code polled everything (no stale frames on a station scrolled back into view), record when each station was last fetched and force-refresh any station older than about 5 minutes when it enters the view. A flat 300 s poll was considered and rejected as the main fix because it makes new frames appear up to 5 minutes late.
- **Cap what a zoomed-out view loads**: at low zoom (about 5 and below) load at most about 8 stations nearest the view centre, or skip the opening replay pass. Bounds the worst case of the zoom-4 default view.
- On a 429, read `Retry-After`, pause polling and retries for that long, and show the existing status indicator state.
- Retry network errors at most once per request, after a pause (lower priority; matters mainly if a WAF block is ever added).
- Start the lightning socket reconnect backoff at a few seconds and keep it capped, so an outage stays well below 12 new sockets per minute.
- Later option: one aggregated nowcast request for all stations (not in this change; it must respect the Free plan's 50 subrequest and 10 ms CPU limits).

### Tests

- Unit tests: coordinate snapping, normalised cache keys (junk params, case, whitespace produce the same key), route-class mapping, IP key extraction.
- Limiter logic is behind a small trait so it can be tested without the binding; the binding itself is verified manually with `wrangler dev` and a request loop.
- CI: add `cargo audit`.

## Decisions made by the owner

- **No dashboard setup of any kind** (no time for it). The design is code and `wrangler.toml` only.
- Hostname, routes and `workers.dev` stay as they are (the frontend already uses `darma-proxy.lleans.dev`).
- CORS stays `*`.
- A spamming IP should be parked, not served unlimited.
- Approach B.

## My calls (owner to check)

- No true queue; parked means 429 plus `Retry-After`.
- Starting numbers: Worker 300 and 30 per 60 s; 12 new sockets per 60 s; 100 total and 3 per IP relay sockets; global upstream ceilings to be set from real traffic. All sized to the frontend's measured request pattern, to be tuned.
- Both limiter outcomes return 429 (not 503), with `Retry-After` and `Access-Control-Expose-Headers: Retry-After`.
- `_` is honoured only for the current or previous 60 s slot.
- 0.01° snapping grid.
- Fail open if the limiter errors.
- Docs served as static assets.

## Left to the builder

- Exact binding periods and limits within what the platform supports.
- How to pass the client IP to the Durable Object and tag sockets.
- Static assets layout for `/docs` and `/openapi.yaml` (and whether `static/` needs restructuring).
- Where the global upstream ceiling check sits in each handler's cache-miss path.
- Wording of the new error codes (`rate_limited`, `busy`) and the OpenAPI additions.

## Open items needing the owner

- Whether the companion frontend changes are in scope now or follow later. This matters more than before: with no edge rule, the frontend's refresh (about 50 requests per minute per open tab today, because it ignores the viewport) is the main thing keeping the 100k/day Worker cap safe.
- Whether to run the Claude Security scan as part of the audit.
- Accepting the residual risk stated under Goals: a flood can still exhaust the daily Worker cap, and nothing will warn first.
