# eSIM Product & Order Management System

Backend service for managing our 570-product eSIM catalogue across **Website**, **Lazada MY**, and **Shopee MY**, handling order fulfillment with the upstream provider, unit-level refunds, and per-order profit tracking.

Built with **NestJS (TypeScript)**, **PostgreSQL 16**, **Prisma**, and **Docker Compose**.



## Getting Started

Prerequisite:  **Node.js (v20/22+)** and **Docker Desktop**.


# 1. Set up env and start Postgres
cp .env.example .env
docker compose up -d

# 2. Install packages, run migrations, and seed the 570 products
npm install
npx prisma migrate dev --name init
npx prisma db seed

# 3. Print/verify the channel groupings and run tests
npx tsx scripts/print-groupings.ts
npm test && npm run test:e2e


If run both Postgres and the NestJS app inside Docker:

docker compose --profile full up --build




## Why I Built It This Way

* **PostgreSQL over MongoDB:** Since this system deals with money (USD→MYR conversions, refunds, profit math) and strict idempotency, a relational database made much more sense. Postgres gives us exact `Decimal` columns, multi-table ACID transactions, and unique constraints at the DB level so duplicate orders or double refunds are blocked even under race conditions.
* **NestJS Modular Monolith:** Matches the backend stack and keeps each domain (`catalogue`, `pricing`, `orders`, `refunds`, `finance`) isolated without the overhead of microservices for v1.
* **Webhook-first ingestion:** Faster than polling and much cleaner to test deterministically. The Shopee and Lazada clients are separated in `src/integrations/` so polling or live API calls can be plugged in later without touching core order logic.
* **1-to-1 `EsimUnit` expansion:** Instead of just storing `quantity: 3` on an order item, i create 3 separate `EsimUnit` rows. Each eSIM gets its own `idempotencyKey`, QR/LPA code, and status—which makes partial refunds (e.g., refunding 1 out of 3 eSIMs) straightforward.
* **FX rate snapshots:** Every `Order` locks in the `usdToMyrRate` and `unitCostUsd` at purchase time. Updating the global FX rate later won't rewrite historical profit numbers.



## How the 570 Products Are Grouped

At the default pricing formula (`netPrice * 1.5 * 4.00 MYR`), all **570 products** (`CN`, `SG`, `TH`, `VN` = 102 each; `HK & MO` = 162) are grouped with **0 dropped SKUs** and **0 platform violations**:

* **Website — 10 listings (570 SKUs):** 1 Daily Pass listing and 1 Data Plan listing per destination. No platform limits, so keeping it simple gives buyers the cleanest experience.
* **Lazada MY — 11 listings (570 SKUs):** Lazada caps listings at 60 SKUs (2 tiers, no price-ratio limit). Everything fits into 1 listing per country/pack type except `HK & MO` Daily (120 SKUs covering days 1–30), which is split evenly into `1–15 Days` (60 SKUs) and `16–30 Days` (60 SKUs).
* **Shopee MY — 41 listings (570 SKUs):** Shopee caps listings at 50 SKUs and enforces a strict `maxPrice / minPrice <= 7.0x` rule. To stay under that ceiling, i separate Unlimited passes from 1–3GB daily passes, split `DATA_PACK` by data size (`1–5GB` and `10–50GB`), and split `DAILY_PACK` by trip length (`1–3`, `4–10`, `12–30` days; `11–20` & `21–30` for HK&MO).
  * Every Shopee listing lands at **<= 5.87x**, leaving headroom below 7.0x so admins can tweak individual prices without immediately hitting a rejection. Any override that would cross 7.0x is blocked with `422 PRICE_RATIO_EXCEEDED`.

One data quirk handled in the parser: `HK & MO` unlimited daily passes come with `highSpeed: "100GB"` and `-Unlimited` in `productCode` (unlike the other countries where `highSpeed` is omitted). Both patterns are normalized to `isUnlimited = true`.



## Order Flow, Idempotency & Refunds

* **No duplicate orders:** `Order` has a unique constraint on `(channel, externalOrderId)`. Duplicate checkout calls or marketplace webhooks return the existing order without re-purchasing from the supplier.
* **Provider webhooks (`POST /api/webhooks/provider`):** Verifies the MD5 signature per `docs/provider-api.md` (§7.5, flattening nested keys and dot-indexed arrays like `data.data.0.iccid`), logs events in `WebhookEvent(source, eventId)` to ignore duplicates, handles `eventType` `1` (QR ready), `4` (profile state), and `5` (order status), and always replies `HTTP 200 {"code":"0000","msg":"success"}`.
* **Refunds & revocation:** Buyer refunds (MYR) and supplier credits (USD, recorded manually by an admin later) are tracked separately. Refunding specific units links them via `RefundUnit` (`esimUnitId @unique` prevents double-refunds), marks them `REVOKED`, blocks delivery, and redacts `lpaString`/`qrCodeUrl` to `null` on `GET /api/orders/:id/esims`.
* **Profit formula:** `netChannelPayoutMyr - totalProviderCostMyr - totalBuyerRefundMyr + totalProviderCreditMyr`.



## Main Endpoints

* `GET /health` — Health & DB check
* `GET /api/listings` — List grouped listings (`?channel=&country=&packType=`)
* `POST /api/catalogue/regroup` *(Admin `x-api-key`)* — Re-run grouping
* `PATCH /api/config/pricing` *(Admin)* — Update global FX / markup & push changes
* `PUT /api/variations/:id/price` *(Admin)* — Set/clear price override (checks Shopee 7x rule)
* `POST /api/orders/website` — Create Website order
* `GET /api/orders/:id/esims` — View eSIM units (revoked QR/LPA redacted)
* `POST /api/webhooks/{shopee,lazada,provider}` — Marketplace & provider webhooks
* `POST /api/orders/:id/refunds` — Create full/partial refund & revoke units
* `PATCH /api/refunds/:id/provider-credit` *(Admin)* — Record supplier USD credit
* `GET /api/orders/:id/profit` *(Admin)* — Per-order profit breakdown
* `GET /api/reports/summary` *(Admin)* — Profit, volume & refund rate by channel/country












# eSIM Product & Order Management System

Backend service for managing our 570-product eSIM catalogue across **Website**, **Lazada MY**, and **Shopee MY**, handling async order fulfillment with the upstream provider, unit-level refunds, and per-order profit tracking.


## 1. Tech Stack & Why I Chose It

* **NestJS (TypeScript, strict mode):** Matches the backend stack and gives a clean modular structure (`catalogue`, `pricing`, `orders`, `refunds`, `finance`) without over-engineering into microservices for v1. Dependency injection also makes swapping stubbed external clients for live APIs straightforward.
* **PostgreSQL 16 (via Docker Compose):** This system is essentially a financial ledger (USD→MYR conversions, refunds, profit math) with strict idempotency requirements. Postgres gives the native `Decimal` precision, multi-table ACID transactions, and DB-level unique constraints so duplicate orders or double-refunds are blocked even under race conditions. Docker Compose ensures anyone can spin up the exact same DB in one command.
* **Prisma ORM:** Keeps the schema readable in one file (`prisma/schema.prisma`), generates versioned SQL migrations, and gives end-to-end TypeScript types across queries and transactions.
* **`decimal.js`:** Avoids JavaScript floating-point drift when calculating FX conversions, Shopee's 7× price-ratio checks, and profit/refund accounting (using `ROUND_HALF_UP`).
* **`class-validator` + `zod`:** `class-validator` handles idiomatic NestJS request DTO validation via a global `ValidationPipe`, while `zod` validates environment variables on startup so missing config fails fast.
* **Jest + Supertest (`@nestjs/testing`):** Works natively with NestJS decorators and DI, letting us run both fast unit tests and full HTTP-to-Postgres E2E tests.



## 2. Database Structure (`prisma/schema.prisma`)

SystemConfig (global USD->MYR rate & markup)

ProviderProduct (570 upstream SKUs)
       │
       ├──< ListingVariation >── ChannelListing (Website / Lazada / Shopee)
       │          │
       └──< OrderItem >── Order (unique: [channel, externalOrderId], locks fxRateSnapshot)
                  │          │
                  │          └──< Refund (buyerRefundMyr + admin providerCreditUsd)
                  │                  │
                  └──< EsimUnit ─────┴── RefundUnit (unique: esimUnitId)
                       (1 row per eSIM; unique: idempotencyKey)

WebhookEvent (unique: [source, eventId] — inbound idempotency & audit log)


### Why It's Shaped This Way
* **Catalogue vs. Channel Listings (`ProviderProduct` → `ChannelListing` → `ListingVariation`):** Keeps the 570 upstream USD SKUs clean and separate from how each channel groups and prices them. Per-variation overrides (`overridePriceMyr`) live on `ListingVariation` without mutating the supplier product. (`tier2Value` defaults to `""` instead of `NULL` so Postgres enforces uniqueness cleanly on 1-tier listings.)
* **1-to-1 Unit Expansion (`OrderItem` → `EsimUnit`):** Instead of only storing `quantity: 3` on an order line, i immediately create 3 `EsimUnit` rows. Each eSIM gets its own provider `idempotencyKey`, `providerOrderNo`, `iccid`, QR/LPA string, and status (`PENDING_ORDER` → `ORDERED` → `DELIVERED` / `FAILED` / `REVOKED`). This makes partial refunds (e.g. 1 of 3 units) and QR revocation clean and unambiguous.
* **Locked Snapshots on `Order` & `OrderItem`:** `fxRateSnapshot`, `unitPriceMyr`, and `unitCostUsd` are frozen at purchase time so changing the global FX rate or markup later never rewrites historical profit.
* **Separate Buyer Refund & Supplier Credit (`Refund` + `RefundUnit`):** Buyer refunds happen immediately in MYR, while supplier credits are recorded manually later in USD (and may be `$0` for post-activation refunds). `RefundUnit.esimUnitId @unique` makes double-refunding the same eSIM impossible.
* **Webhook Deduplication (`WebhookEvent`):** `@@unique([source, eventId])` guarantees duplicate webhooks from Shopee, Lazada, or the eSIM provider are safely ignored.



## 3. Listing Grouping Strategy (All 570 Products)

Run `npx tsx scripts/print-groupings.ts` at any time to print the full table of generated listings, variation counts, min/max MYR prices, and Shopee price ratios directly from `data/provider-products.json`.

At default pricing (`netPrice * 1.5 * 4.00 MYR`), all **570 products** (`CN`, `SG`, `TH`, `VN` = 102 each; `HK & MO` = 162) are covered with **0 dropped SKUs** and **0 platform violations**:

| Channel | Platform Limits | Listings | Variations (Tiers) | How Limits Are Satisfied |
|---|---|---|---|---|
| **Website** | None | **10** | `Tier 1: Data` × `Tier 2: Days` (1 Daily + 1 Data listing per destination) | No limits; 2 clean pages per country for the best buyer UX. |
| **Lazada MY** | ≤ 2 tiers, ≤ 60 SKUs | **11** | `Tier 1: Data` × `Tier 2: Days` | All `DATA_PACK`s (42 SKUs) and `CN`/`SG`/`TH`/`VN` `DAILY_PACK`s (60 SKUs) fit in 1 listing each. `HK & MO` Daily (120 SKUs, days 1–30) splits evenly into **1–15 Days (60 SKUs)** and **16–30 Days (60 SKUs)**. |
| **Shopee MY** | ≤ 2 tiers, ≤ 50 SKUs, **≤ 7.0× price ratio** | **41** | `DATA_PACK`: `1–5GB` (18 SKUs) & `10–50GB` (24 SKUs) × Days.<br>`DAILY_PACK` Finite (`1–3GB`): split by Days (`1–3`, `4–10`, `12–30`; `11–20` & `21–30` for HK&MO).<br>`DAILY_PACK` Unlimited: separate 1-tier listings by Days (`1–3`, `4–15`, `16–30`). | Separating Unlimited from 1–3GB and bucketing along the main price driver keeps every listing **≤ 30 SKUs** and **≤ 5.87× ratio**—leaving headroom below 7.0× for admin price overrides. Any override breaching 7.0× is rejected with `422 PRICE_RATIO_EXCEEDED`. |

*Note on a catalogue edge case:* `HK & MO` unlimited daily passes have `highSpeed: "100GB"` with `-Unlimited` in `productCode` (whereas other countries omit `highSpeed`). The parser normalizes both to `isUnlimited = true`.



## 4. Starting From a Clean Machine

**Prerequisites:** Node.js (v20/22+) and Docker Desktop running.

### Environment Variables
Copy `.env.example` to `.env`. Key variables:
* `DATABASE_URL` — PostgreSQL connection string (defaults to `localhost:5432/esim_oms`)
* `PORT` — API port (default `3000`)
* `ADMIN_API_KEY` — Required in `x-api-key` header for admin routes
* `PROVIDER_API_MODE` — `stub` (default for local/tests) or `live`
* `PROVIDER_WEBHOOK_SECRET`, `SHOPEE_WEBHOOK_SECRET`, `LAZADA_WEBHOOK_SECRET` — Signature verification secrets
* `DEFAULT_USD_TO_MYR` (`4.0000`), `DEFAULT_MARKUP` (`1.5000`)

### Setup, Migrations & Seed

# 1. Configure env and boot PostgreSQL 16
cp .env.example .env
docker compose up -d

# 2. Install dependencies, apply migrations, and seed 570 products + listings
npm install
npx prisma migrate dev --name init
npx prisma db seed

# 3. Print & validate all channel groupings
npx tsx scripts/print-groupings.ts

# 4. Start the API server (GET http://localhost:3000/health)
npm run start:dev


*(Optional)* Run both PostgreSQL and the compiled NestJS app inside Docker:

docker compose --profile full up --build




## 5. Running Tests & What They Cover

npm test            # Unit tests
npm run test:e2e    # End-to-end HTTP + PostgreSQL integration tests

* **`test/unit/grouping.engine.spec.ts`:** Runs against all 570 real products in `data/provider-products.json`; verifies 10 Website / 11 Lazada / 41 Shopee listings, 0 dropped SKUs, HK&MO `100GB` unlimited normalization, and every Shopee listing ≤ 50 SKUs and ≤ 7.0× ratio.
* **`test/unit/pricing.service.spec.ts`:** Verifies FX/markup calculation (`ROUND_HALF_UP`), admin overrides, reverting to default (`null`), outbound Shopee/Lazada push triggers, and `422 PRICE_RATIO_EXCEEDED` blocking on Shopee.
* **`test/unit/profit.service.spec.ts`:** Verifies per-order profit math across channels, partial refunds before vs. after admin provider-credit recording, and confirms global FX changes don't affect historical order profit.
* **`test/e2e/order-idempotency.e2e-spec.ts`:** Verifies `quantity = 3` expands into 3 distinct `EsimUnit`s with unique `idempotencyKey`s, duplicate `externalOrderId`s don't double-buy eSIMs, signed `eventType = 1` provider webhooks (MD5 §7.5) mark units `DELIVERED` idempotently (always returning `200 {"code":"0000","msg":"success"}`), and failed provider webhooks mark units `FAILED`.
* **`test/e2e/refunds.e2e-spec.ts`:** Verifies pre-activation full refunds, post-activation refunds, and partial (`1 of 3`) refunds; confirms revoked units are redacted (`lpaString: null`, `qrCodeUrl: null`) in `GET /api/orders/:id/esims`, untouched units remain active, admin credit updates mark refunds `COMPLETED`, and double-refunding the same unit returns `409 UNIT_ALREADY_REFUNDED`.



## 6. Assumptions & What I'd Do Next

### Assumptions Made
* **Stubbed external calls:** Shopee/Lazada price pushes, payout lookups, buyer delivery, and `PROVIDER_API_MODE=stub` are mocked behind injectable clients in `src/integrations/` so live credentials can be wired in without changing service logic.
* **Webhook-first ingestion:** Chose webhook/push over polling for lower fulfillment latency and deterministic testing; marketplace adapters can support fallback polling later.
* **Provider webhook array signing (§7.5):** Nested objects and arrays are flattened with dot-indexed paths (e.g. `data.data.0.iccid`), sorted ASCII ascending by `key+value`, wrapped with `secret`, and MD5-hashed.
* **Auth:** Admin endpoints use a lightweight `x-api-key` guard; webhooks use MD5 (provider) and HMAC-SHA256 (Shopee/Lazada) signature guards.

### Next Steps With More Time
* **Queue-backed fulfillment (BullMQ / Kafka):** Decouple `providerClient.createOrder()` onto a message queue with exponential backoff retries and a Dead Letter Queue so supplier downtime never slows down order intake.
* **Back-office UI (Next.js):** Build an internal ops dashboard on top of the admin endpoints for price overrides, manual provider-credit reconciliation, and channel/country profitability charts.
* **Production Ops:** Add live Shopee/Lazada OAuth token refresh, scheduled reconciliation polling for missed webhooks, GitHub Actions CI, and Kubernetes/Helm deployment manifests.

