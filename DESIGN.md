# Product design and technical architecture

## 1. Product intent and requirements

Electricity Price Advisor helps Swedish households choose **when** to run flexible tasks using published electricity spot prices. It answers a concrete question: “Given my price zone, the energy I expect to use and the time my task needs, which upcoming continuous window has the lowest estimated spot cost?”

The initial product is deliberately a small, independent decision-support tool, not a supplier, bill calculator, contract switching service or appliance controller. A household with a contract that follows quarter-hour prices can benefit from load shifting; a fixed-price or monthly-price contract has different economics. See [Ei's explanation of quarter-hour contracts](https://ei.se/konsument/anvand-el-smartare/elhandelsavtal-med-kvartspris) and [contract types](https://ei.se/konsument/el/elavtal/olika-avtalstyper).

A good experience should:

- Make a useful recommendation immediately (zone SE3 is the initial default; users elsewhere can change it).
- Allow an optional postcode or explicit price-zone selection, editable duration and energy estimate, and today's, tomorrow's or next available windows.
- Show a clear start/end time, cost basis, potential saving relative to the earliest feasible run, and a few alternative windows.
- Explain uncertainty, show when prices are unavailable, and never imply that the cheapest wholesale interval guarantees the lowest total bill.
- Offer opt-in reminders without asking for an account, exact home address, smart-meter access or credentials.

The product is not an exact-address contract recommender. For current supplier offers and contractual eligibility, users should visit the regulator's independent [Elpriskollen](https://elpriskollen.se/) service ([Ei overview](https://ei.se/konsument/el/elavtal/jamfor-elavtal-pa-elpriskollen)). No automatic switch or purchase is implemented.

## 2. Open data and location

| Input/reference | Current use | Constraints |
| --- | --- | --- |
| [Elpriset just nu API](https://www.elprisetjustnu.se/elpris-api) | Published today/tomorrow spot prices, in SEK/kWh, by zone and date; timestamped quarter-hour intervals from 1 October 2025. | The provider publishes tomorrow's values no earlier than 13:00 local time the previous day. The feed derives prices from ENTSO-E and exchange-rate data, so converted SEK values can differ slightly from official prices. Upstream values exclude VAT, taxes and surcharges. It is not a forecast feed. |
| [Elsvar postcode-zone table](https://elsvar.se/elomrade/) and [open data/licence](https://elsvar.se/data/) | Static postcode prefix rules incorporated in the client-side source. Elsvar publishes its derived data as CC0 and says its resolved boundary prefixes are checked against Ei's postcode lookup. | Not a geocoder or a postcode-existence database; boundary mappings can be uncertain. Review [the source JSON](https://elsvar.se/data/elomrade.json) as it changes. |
| [Energimarknadsinspektionen (Ei), Swedish price zones](https://ei.se/konsument/el/elmarknaden/elomraden) | Regulatory background for four geographically defined price zones and why their prices differ. | Physical grid location, not customer choice, determines the applicable zone. |
| [Elsvar monthly Ei-derived data](https://elsvar.se/data/) / [official offer comparison](https://elpriskollen.se/) | External context only; not a runtime source for the spot optimizer. | Monthly data are not current individually eligible offers, and the published dataset has gaps in agreement types. A separate verified adapter would be required. |

The browser strips whitespace from the postcode, rejects input not containing exactly five digits, and applies explicit three-digit boundary checks before the broader two-digit prefix rules in [src/prices.ts](src/prices.ts). Clearly mapped prefixes yield Swedish zone SE1, SE2, SE3 or SE4. Unknown and unresolved boundary prefixes return no zone; the user must select the zone recorded on the electricity-grid invoice. The user can override automatic resolution by selecting the meter's actual zone. No precise street, coordinates, personal postcode example, meter ID or supplier is required. A postcode is not sent to the backend or the external feed, including the direct-fetch fallback. This supports a generic Sweden-wide service rather than overfitting to a specific home or city.

## 3. System architecture

```mermaid
flowchart TD
  U[Household browser] --> F[HTML CSS and TypeScript UI]
  F --> L[Local postcode-zone mapping]
  L --> A[Same-origin REST API: zone only]
  A --> N[Netlify Function]
  N --> S[Shared worker: validation and cache]
  S --> P[Elpriset just nu open price API]
  F -. fallback on missing route or transport error .-> P
  S --> O[Normalized time slots]
  P -. validated fallback data .-> O
  O --> R[Deterministic window optimizer]
  R --> H[Household recommendations and planner]
  H --> M[Local reminders]
  M --> D[In-app or permitted device alerts]
  M --> C[Calendar event export]
```

| Component | Responsibility |
| --- | --- |
| [src/index.html](src/index.html), [src/style.css](src/style.css), [src/client.ts](src/client.ts) | UI, input validation, chart, recommendation cards, local storage, refresh/presentation. |
| [src/prices.ts](src/prices.ts) | Shared types, zone resolution, date handling, daily feed decoding, earliest complete and best price-window algorithms. |
| [src/reminders.ts](src/reminders.ts) | Appliance presets, attended-task scheduling constraints, reminder model, calendar serialization. |
| [src/notify-worker.ts](src/notify-worker.ts) | Handles notification clicks (opens the app); no push subscription, background scheduler or intercept/cache of requests. |
| [src/server.ts](src/server.ts) | REST validation, aggregate diagnostics, response status and worker static asset routing. |
| [src/feed.ts](src/feed.ts), [src/price-client.ts](src/price-client.ts) | Validated feed, cache/cooldown, aggregate metrics, bounded browser loader and freshness labels. |
| [netlify/functions/prices.mjs](netlify/functions/prices.mjs), [netlify.toml](netlify.toml) | Production same-origin function adapter and static hosting configuration. |
| [scripts/build.mjs](scripts/build.mjs) | Strip TypeScript types with Node 24, emit browser modules and the bundled worker under dist. |
| [scripts/dev.mjs](scripts/dev.mjs) | Local Node HTTP adapter for the same worker, loopback only. |

**Design decisions.** Static HTML/CSS and TypeScript keep this small app accessible and straightforward to maintain; TypeScript is checked separately during CI. Shared pure domain functions avoid maintaining different price algorithms in frontend and backend. A provider-neutral worker with a thin Netlify adapter and no database suits the prototype's public, bounded, mostly read-only data. Normal operation uses REST polling rather than WebSockets: the data are day-ahead published prices, not a continuous live market stream, so a connection per household is unnecessary. The client refreshes every five minutes while open and on returning to visibility. A more complex framework, database or streaming service should be justified by measurable requirements rather than added by default.

## 4. Data contract, freshness and reliability

The browser calls `GET /api/prices?zone=SE1|SE2|SE3|SE4`. The server validates the method and zone, then fetches today's and tomorrow's Stockholm calendar dates independently from:

```text
https://www.elprisetjustnu.se/api/v1/prices/<YEAR>/<MONTH>-<DAY>_<ZONE>.json
```

The upstream record contains `SEK_per_kWh`, `time_start` and `time_end`; decode these into a slot (`start`, `end`, `price`). Check finite prices, timestamps, exact 900,000 ms intervals, chronological continuity and local day boundaries. A complete day normally contains 96 intervals (92 during the spring clock change, 100 during autumn). Missing, malformed or gapped days are rejected. Negative spot prices are permitted.

Use **Europe/Stockholm** for date selection and presentation, but compare real timestamp instants and elapsed duration. The same wall-clock hour can occur twice in autumn; UTC offsets distinguish the underlying intervals. A complete continuous window may cross midnight when the horizon and appliance constraint allow it. Avoid adding 24 hours to local midnight to find tomorrow. Calendar exports use UTC.

The response contains the zone, each date's availability and normalized slots, an API response timestamp (`responseAt`) and source label. Each available day includes the actual last successful upstream retrieval timestamp (`fetchedAt`) plus `retrieval` (upstream/cache). Cache hits preserve that timestamp. Unavailable days have no fetch timestamp and report a bounded reason category. `publicationAt` remains null: the upstream API has not supplied a confirmed publication timestamp. A 200 response may contain only one available day. Both unavailable returns 503; an invalid zone returns 400, an unsupported method 405. A 404 from the upstream feed means prices were not found, not proof that tomorrow's prices have yet to be published.

Each source attempt has an eight-second timeout. Successfully validated complete daily records are cached for one hour per process/zone/date (at most 24 keys); concurrent requests for the same key share one in-flight request. Expired records are not presented as current prices if revalidation fails. There are no immediate retries: network/timeout/HTTP/schema failures cool that key for 30 seconds, then double up to five minutes; a source 404 cools it for five minutes. A 429 pauses new upstream requests across all uncached keys in that instance for five minutes by default, using valid Retry-After guidance bounded to five–15 minutes. Existing in-flight requests may complete. Cooldown records are also limited to 24 keys. These are best-effort per-instance controls, not a distributed quota or a guarantee that hosting cold starts or multiple clients cannot add requests. The API response uses `Cache-Control: no-store`.

The browser coalesces in-flight requests and reuses a partly/fully available API result for 30 seconds when local planner inputs change; unavailable and direct-fallback results have a five-minute reuse interval. The same-origin request is bounded to ten seconds. Only a transport failure or missing endpoint (HTTP 404) permits direct browser fallback; the same bounded source adapter then attempts each day at most once. HTTP 503 (including a proxy/CDN non-JSON outage body), provider error or malformed API response does not trigger a duplicate upstream request. Structured 503 responses preserve validated day-specific reasons; an unparseable 503 is classified as service unavailable, not invalid price data. A partially available response uses only the available dates, not fabricated replacements. Invalid known-day content is rejected without discarding other independently valid days. If no complete feasible window exists, report that honestly and suggest another day or shorter duration. The UI distinguishes the API response time, actual day fetch time and cache age at response; it explicitly says publication time is unknown. The latest client request ID prevents older asynchronous responses from replacing newer choices. Fetching prices does not turn them into live supplier rates.

### Aggregate operations and privacy

The backend emits one structured `price-feed-aggregate` summary on the first handled price response in a runtime instance, then at most once per minute when handling requests. Summaries contain source-attempt success/error category counts, total/max source latency, cache/cooldown counts, counts of complete/partial/unavailable API responses, and successful retrieval-age sample count/total/max (not exchange publication age). Upstream publication time is always unknown with the present source, so no redundant publication-unknown counter is emitted. Operators can use these summaries to distinguish provider failures, missing dates and caching. There is no separate analytics service, browser telemetry, stored user identifier, postcode, exact address, IP, reminder or activity schedule in these application metrics. Counters reset on emission or runtime termination; intervals without requests emit no logs, a cold start loses unflushed data, and there is no cross-instance roll-up or alert service. The sink is the host's runtime log; access and retention depend on the hosting account's settings and should be restricted to operators and kept only as long as needed for diagnosis. No user behavior is tracked or private household data retained by the application. Browser fallback diagnostics are local only and are not transmitted to the backend. Ordinary host/network request logs remain outside these controls.


## 5. Recommendation calculation

The current task horizons are upcoming published today/tomorrow, remaining today, or tomorrow. Supported durations are 15, 30, 60, 90, 120, 180, 240 and 360 minutes; energy input must be finite and between 0.1 and 200 kWh.

1. For a task lasting (D) minutes, each candidate must have (n=D/15) chronological, adjacent quarter-hour slots. Discard past-starting windows, partial intervals, gaps and intervals outside the selected horizon.
2. Apply the appliance's safety-oriented eligibility rules. Flexible attended home tasks and cooking are limited to complete intervals within 07:00–21:00 Stockholm local time; other presets are not automatically restricted to waking hours.
3. For each eligible window calculate the arithmetic average of the pre-VAT spot prices; the model assumes the same energy is consumed per slot.
4. Sort by average price ascending, earliest start as the deterministic tie-breaker. Select the first candidate and greedily choose up to two further non-overlapping alternatives. This finds the lowest-cost **single** run and convenient alternatives, not a global schedule for several appliances.
5. Find the earliest eligible complete future run as the comparison baseline.

For task energy (E) kWh and average published spot price (P) SEK/kWh, the estimator uses

```text
Estimated spot cost (SEK) = P × E × 1.25
Potential saving (SEK) = max(0, (P_earliest − P_best) × E × 1.25)
```

The factor 1.25 includes the app's 25% VAT assumption on the spot component. For an illustrative 1 kWh run at 0.50 SEK/kWh rather than 1.00 SEK/kWh before VAT, the estimate is 0.625 SEK instead of 1.25 SEK, a potential spot saving of 0.625 SEK. The UI displays rounded figures to two decimals. The estimate excludes electricity tax, grid/network fees, supplier fees and markups, fixed charges and demand charges. It is not an actual meter reading, tax calculation, all-in bill or savings guarantee; on a fixed/monthly-price plan the timing advantage may be absent, and a negative spot price does not mean the complete electricity bill is negative. Heating/drying appliances may also consume power unevenly during a cycle.

### Household presets

| Task | Default duration | Illustrative energy |
| --- | ---: | ---: |
| Flexible household use (lead recommendation and default planner) | 60 min | 1 kWh |
| Washing machine | 90 min | 1 kWh |
| Dishwasher | 120 min | 1.2 kWh |
| Tumble dryer | 90 min | 2.5 kWh |
| EV charging | 240 min | 20 kWh |
| Cooking / oven (optional planner) | 60 min | 1.5 kWh |
| Custom appliance (optional planner) | 120 min | 2 kWh |

Presets come from [src/reminders.ts](src/reminders.ts), not device telemetry. They are illustrative; allow manual editing. The live panel recommends home, washer, dishwasher, dryer and EV; the planner also supports cooking and a custom appliance. The recommendations are individual, not a simultaneous charging/cooking plan. Users must follow manufacturer and household safety guidance, stay with cooking, avoid any appliance use requiring supervision when unattended, and avoid excessive simultaneous loads where demand tariffs apply. The product never starts an appliance automatically, and the daytime rule is a convenience constraint, not a substitute for safe supervision.

## 6. Reminders, accessibility, and privacy

Reminders snapshot the selected zone, appliance, interval, estimated cost and saving, with a deterministic ID for that appliance/zone/window. They are stored in browser localStorage (up to 30) rather than a server-side user profile. The notified flag, due/started/expired state and page timers support an alert in the 15-minute interval before start; no alert is intentionally late after the run begins. Cross-tab storage synchronization helps reduce duplicated state, but simultaneous tabs/timer throttling can cause timing differences. If a browser does not support local storage, the page can still hold reminders in memory.

The app can request device notification permission, then use a service worker to show notifications or a browser Notification fallback where supported. The page needs to remain open; the service worker does not schedule future work, send background push or guarantee mobile delivery. Calendar (`.ics`) export with a 15-minute alarm is an alternative if the user imports the event and enables its alert. The event describes the zone, time and estimated price without an address; removing it in the app does not delete a previously imported calendar event. The calendar export uses UTF-8 byte-aware folding (including continuation whitespace) and escaped text as specified by [RFC 5545](https://www.rfc-editor.org/rfc/rfc5545).

The UI uses labeled inputs, status/live regions and chart accessibility text. These are implementation features, not a claim of completed WCAG conformance, multilingual coverage or accessibility certification.

There is no sign-in, user database, persistent server-side household profile, household tracking code or third-party analytics in the application. Postcodes are only used in browser memory, never saved as reminder records or added to requests. The zone/date are sufficient for price queries; during direct fallback the upstream service may receive ordinary network metadata (e.g. an IP address). Hosting/network logs and a user's personal calendar are outside the app's local-data control. Reminders can reveal household activity times if others access the same browser/device. Delete unneeded reminders or clear browser data on shared devices.

Netlify headers and the worker's static responses include restrictive content-security policy (self scripts and styles, explicit external price-feed connection), MIME sniffing protection, a no-embedding directive and a restricted base URI. Netlify additionally uses a no-referrer policy. The API validates the zone before constructing the fixed provider URL; it cannot fetch arbitrary origins supplied by the user. No application deployment secrets are required. These are limited controls, not a security audit; distributed public API abuse/rate monitoring and tighter dependency/hosting review remain important as usage grows.

## 7. Build, CI/CD and verification

```text
Feature branch → PR → GitHub Actions (Node 24) → review/merge main
      → Netlify production build + same checks → public static files + function
```

Development: `npm ci`, `npm run typecheck`, `npm test`, `npm start`; local loopback endpoint http://localhost:3000. No user address is needed for testing. [GitHub CI](.github/workflows/ci.yml) runs on pushes, pull requests and manual dispatch, with read-only repository permissions and pinned checkout/setup actions, installs locked dependencies, type-checks, tests, builds and checks the Netlify adapter. The Netlify production configuration tracks main, with the same checks before publication and preview deploys available for PRs.

The build clears its generated public-output directory to prevent stale metadata from a previous deployment being accidentally republished. Netlify serves static files from `dist/public` and uses `netlify/functions/prices.mjs` for the fixed /api/prices route. Static asset names are stable, not content-hashed: rely on Netlify deployment-aware caching rather than making them immutable for a year. No global custom no-cache header defeats normal static hosting; API no-store is deliberate.

Current automated checks:

- [tests/prices.test.ts](tests/prices.test.ts): normalized postcode/unknown/ambiguous mappings, all four zones; cheapest and earliest contiguous windows, rejection of gaps and past intervals, negative prices, local midnight and full-day slot parsing.
- [tests/reminders.test.ts](tests/reminders.test.ts): appliance presets, daytime constraints in winter and summer, default home ordering, reminder validation and deduplication state, malformed storage and UTC/Unicode calendar export.
- [tests/reliability.test.ts](tests/reliability.test.ts): deterministic source/cache/timeout/404/429/invalid responses, browser fallback coalescing, metadata and aggregate diagnostics.
- [scripts/check-netlify.mjs](scripts/check-netlify.mjs): browser artifact inventory, equivalence with worker static routes, provider host/path and adapter routing, invalid method/zone, partial-day response, `no-store`, and synthetic published-day data. No live third-party dependency is needed for these tests.
- Main [CI run](https://github.com/tukue/electricity-price-advisor/actions/runs/51379938119) passed on the general household recommendation change. As with all releases, check the actual current run and live site after deployment. A green build does not prove a future external feed response or all browsers behave identically.

Release acceptance should include a manual smoke test in each Swedish zone; empty, malformed and ambiguous postcode behavior; today/tomorrow/partial/unavailable states; shortest and longest run durations; saving/duplicate/removing reminders and importing calendar events; and a check of deployed API and static response headers. Use synthetic location examples rather than a household's real postcode. Device notification and accessibility behavior require real-device/browser testing.

## 8. Trade-offs and staged roadmap

| Priority | Candidate improvement | Reason and acceptance condition |
| --- | --- | --- |
| P0, correctness | Deterministic complete spring/autumn DST transition tests, repeated-hour labels/offsets and malformed API-response tests (implemented in issue #7). | A 23/25-hour Stockholm day must decode; scheduled time display must unambiguously identify repeated hours; malformed data should reach the unavailable path. |
| P0, reliability | Aggregate source diagnostics and bounded fallback/rate limits (implemented in issue #8, pending deployment verification). | Distinguish cached retrieval from upstream publication, diagnose unavailable prices without household data; no claim of distributed monitoring. |
| P1, relevance | Version the postcode source and check exact matches where authoritative open data safely supports it. Keep manual meter-zone confirmation for unresolved locations. | No false claim of street-address eligibility; evaluate boundary cases and avoid storing user addresses. |
| P1, cost accuracy | Support opt-in contract-specific markups, local grid pricing, taxes, load profile and run scheduling constraints separately from wholesale price. | Explain each included charge; compare against validated invoice/tariff rules and test load peaks. |
| P1, quality | Expand Swedish localization, assistive-technology/device testing, and documented safe scheduling preferences. | Measurable accessibility and understandable cost/availability labels; no unsafe encouragement. |
| P2, product direction | Evaluate a distinct supplier-offer comparison, or private opt-in persistent notifications if users need them. | Verify source licensing, tariff coverage, consent, data retention and notification reliability first; no conflation of monthly and live offers. |

Evaluate adoption using user research and voluntary feedback: whether the cost basis is understood, whether a useful future window is found, whether the recommendation fits household routines, and whether reminders are valuable. Track aggregate reliability metrics only if privacy and operational safeguards are defined. Do not equate modeled spot savings with realized bill savings, track household behavior silently, or claim a guaranteed cheapest energy contract.

Architecture baseline verified against main on 23 December 2026; the P0 design above describes the subsequent issue #7 and #8 implementation. Remaining roadmap items are proposals, not already implemented features.
