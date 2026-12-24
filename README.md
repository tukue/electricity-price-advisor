# Electricity Price Advisor
TypeScript frontend and server-backed TypeScript web app for Sweden. The first milestone answers when to use electricity, using quarter-hour published day-ahead spot prices, rather than claiming to rank live supplier contracts.
- Any zone SE1–SE4 may be selected manually. Automatic prefix mapping across Sweden uses Elsvar's CC0 table (https://elsvar.se/elomrade/ and https://elsvar.se/data/). Unresolved boundary codes require explicit manual zone selection; confirm the meter zone from the grid invoice. No full street address or postal-code existence validation.
- Enter duration and appliance kWh; rank up to 3 non-overlapping cheapest continuous upcoming windows with uniform consumption; compare with the earliest remaining complete window and include spot-price VAT, not grid charges, energy tax, supplier fees, or demand charges.
- API: GET /api/prices?zone=SE1|SE2|SE3|SE4 (source adapter with hourly in-process caching, bounded cooldowns, partial-day status and per-day fetch timestamps). No personal address is sent upstream, no database, no stored user profiles. Upstream publication time is unknown; per-day fetch time and cache age are disclosed separately.
- Data source: https://www.elprisetjustnu.se/elpris-api. 15-minute slots since October 2025, no VAT in upstream; attribution included.
- Monthly retail comparisons: https://elsvar.se/data/ (Ei-derived CC0 monthly data, not live postcode-specific eligibility); https://elpriskollen.se/ for official current offers; planned adapter separately, not silently conflated with spot price.

## Home recommendations

The live panel leads with a general flexible household-use recommendation (a one-hour, 1 kWh example), alongside washer, dishwasher, tumble dryer and EV charging. Flexible attended tasks such as cooking, ironing or vacuuming look for complete windows from 07:00 to 21:00 Stockholm time. The editable planner keeps cooking as an optional preset and supports a custom appliance; adjust the duration and energy to match the actual task. Save an in-app/device reminder or calendar event. The page refreshes every five minutes; device alerts require the page to remain open. No sign-in or stored address.

## Deployment to Netlify

Import this repository into Netlify once and select `main` as production branch. The root `netlify.toml` runs TypeScript checks, tests, build and an adapter smoke test before deployment. Netlify publishes only `dist/public` and serves `/api/prices` via the function in `netlify/functions`. Future pushes to main automatically run the same checks and deploy. Pull requests can have deploy previews. No account API token, database or environment secret is needed. The spot feed remains the same, and the worker/localhost route still works.

## Development
Node 24. Run `npm ci`, `npm run typecheck`, `npm test`, and `npm start` then open http://localhost:3000. No credentials or database are required. The same worker can be deployed on a compatible hosting provider. If the external price feed is unavailable, the UI reports that without inventing prices. A valid 503 response never triggers a duplicate direct upstream request. Server logs contain only bounded, non-identifying aggregates of source latency, failures, cache/retrieval age and availability; see DESIGN.md for operational limits.

## Architecture

See the [product design and architecture guide](DESIGN.md) for the open-data sources, postcode-to-zone approximation, cost model, recommendation and reminder flow, deployment, privacy safeguards, limitations, and roadmap.

- `src/client.ts`: input validation, chart, and recommendation display.
- `src/prices.ts`: postcode-zone mapping, input validation, and cost optimization.
- `src/server.ts`: REST endpoint and aggregate operational diagnostics.
- `src/feed.ts`: validated source adapter, bounded in-memory cache, rate limit/cooldown and source metrics.
- `src/price-client.ts`: coalesced browser loads, bounded direct fallback and freshness labels.
- `scripts/dev.mjs`: local Node HTTP adapter.
- `tests/`: automated verification.

Worker entry: dist/server/index.js. Build strips types using Node 24, with separate TypeScript typechecking. No third-party runtime dependency.
