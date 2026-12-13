# eSIM Product & Order Management System

Backend service for managing our 570-product eSIM catalogue across **Website**, **Lazada MY**, and **Shopee MY**, handling order fulfillment with the upstream provider, unit-level refunds, and per-order profit tracking.

Built with **NestJS (TypeScript)**, **PostgreSQL 16**, **Prisma**, and **Docker Compose**.

---

## Getting Started

Make sure you have **Node.js (v20/22+)** and **Docker Desktop** running.

```bash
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
```

If you'd rather run both Postgres and the NestJS app inside Docker:
```bash
docker compose --profile full up --build
```

---

## Why I Built It This Way

* **PostgreSQL over MongoDB:** Since this system deals with money (USD→MYR conversions, refunds, profit math) and strict idempotency, a relational database made much more sense. Postgres gives us exact `Decimal` columns, multi-table ACID transactions, and unique constraints at the DB level so duplicate orders or double refunds are blocked even under race conditions.
* **NestJS Modular Monolith:** Matches the backend stack and keeps each domain (`catalogue`, `pricing`, `orders`, `refunds`, `finance`) isolated without the overhead of microservices for v1.
* **Webhook-first ingestion:** Faster than polling and much cleaner to test deterministically. The Shopee and Lazada clients are separated in `src/integrations/` so polling or live API calls can be plugged in later without touching core order logic.
* **1-to-1 `EsimUnit` expansion:** Instead of just storing `quantity: 3` on an order item, we immediately create 3 separate `EsimUnit` rows. Each eSIM gets its own `idempotencyKey`, QR/LPA code, and status—which makes partial refunds (e.g., refunding 1 out of 3 eSIMs) straightforward.
* **FX rate snapshots:** Every `Order` locks in the `usdToMyrRate` and `unitCostUsd` at purchase time. Updating the global FX rate later won't rewrite historical profit numbers.

---

## How the 570 Products Are Grouped

At the default pricing formula (`netPrice * 1.5 * 4.00 MYR`), all **570 products** (`CN`, `SG`, `TH`, `VN` = 102 each; `HK & MO` = 162) are grouped with **0 dropped SKUs** and **0 platform violations**:

* **Website — 10 listings (570 SKUs):** 1 Daily Pass listing and 1 Data Plan listing per destination. No platform limits, so keeping it simple gives buyers the cleanest experience.
* **Lazada MY — 11 listings (570 SKUs):** Lazada caps listings at 60 SKUs (2 tiers, no price-ratio limit). Everything fits into 1 listing per country/pack type except `HK & MO` Daily (120 SKUs covering days 1–30), which is split evenly into `1–15 Days` (60 SKUs) and `16–30 Days` (60 SKUs).
* **Shopee MY — 41 listings (570 SKUs):** Shopee caps listings at 50 SKUs and enforces a strict `maxPrice / minPrice <= 7.0x` rule. To stay well under that ceiling, we separate Unlimited passes from 1–3GB daily passes, split `DATA_PACK` by data size (`1–5GB` and `10–50GB`), and split `DAILY_PACK` by trip length (`1–3`, `4–10`, `12–30` days; `11–20` & `21–30` for HK&MO).
  * Every Shopee listing lands at **<= 5.87x**, leaving headroom below 7.0x so admins can tweak individual prices without immediately hitting a rejection. Any override that would cross 7.0x is blocked with `422 PRICE_RATIO_EXCEEDED`.

One data quirk handled in the parser: `HK & MO` unlimited daily passes come with `highSpeed: "100GB"` and `-Unlimited` in `productCode` (unlike the other countries where `highSpeed` is omitted). Both patterns are normalized to `isUnlimited = true`.

---

## Order Flow, Idempotency & Refunds

* **No duplicate orders:** `Order` has a unique constraint on `(channel, externalOrderId)`. Duplicate checkout calls or marketplace webhooks return the existing order without re-purchasing from the supplier.
* **Provider webhooks (`POST /api/webhooks/provider`):** Verifies the MD5 signature per `docs/provider-api.md` (§7.5, flattening nested keys and dot-indexed arrays like `data.data.0.iccid`), logs events in `WebhookEvent(source, eventId)` to ignore duplicates, handles `eventType` `1` (QR ready), `4` (profile state), and `5` (order status), and always replies `HTTP 200 {"code":"0000","msg":"success"}`.
* **Refunds & revocation:** Buyer refunds (MYR) and supplier credits (USD, recorded manually by an admin later) are tracked separately. Refunding specific units links them via `RefundUnit` (`esimUnitId @unique` prevents double-refunds), marks them `REVOKED`, blocks delivery, and redacts `lpaString`/`qrCodeUrl` to `null` on `GET /api/orders/:id/esims`.
* **Profit formula:** `netChannelPayoutMyr - totalProviderCostMyr - totalBuyerRefundMyr + totalProviderCreditMyr`.

---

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

---

## Assumptions & What I'd Do Next for Production

* **Stubbed integrations:** Shopee/Lazada price pushes, payouts, buyer delivery, and `PROVIDER_API_MODE=stub` are mocked behind injectable NestJS clients so real credentials can be wired in without rewriting service logic.
* **Message queue for fulfillment:** In production, I'd push `EsimUnit` creation jobs to **BullMQ or Kafka** with retries and a Dead Letter Queue so supplier downtime never slows down order intake.
* **Admin UI & deployment:** Next steps would be a **Next.js** back-office portal on top of the admin endpoints (price overrides, credit reconciliation, profit dashboard) and deploying the Docker image via **Kubernetes** + GitHub Actions CI.
