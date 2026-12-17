# MediOrder — app for a medicine wholesaler and their customers

One app, four kinds of users:

| Who | What they do |
|---|---|
| **Owner** (the wholesaler) | Everything below, plus settings, staff logins, backup, activity log |
| **Staff** | Orders, bills (GST), stock and purchases, customers, payments, returns, reports |
| **Delivery** | Sees only the orders given to them: call / WhatsApp / map, bill PDF, "Delivered" with cash or UPI taken |
| **Customer** (chemist, hospital, clinic, doctor) | Signs up with drug licence, waits for approval, then: medicine list with rates / schemes / stock, cart, order by photo of a list, orders and their status, bills (PDF), khata (balance, ageing, UPI pay + "I have paid" with screenshot), returns |

Live: **https://mediorder.vivekyadav200405.workers.dev** (Android app: release `mediorder` →
https://github.com/asdf968566-art/song-by-gullu/releases/download/mediorder/MediOrder.apk; iPhone: open the site in
Safari → Share → Add to Home Screen).

## Features

- **Billing**: GST bills (CGST+SGST or IGST by state), batch + expiry on every line, earliest good batch first
  (skips batches expiring within the "don't sell within N months" setting), schemes (10+1) add free packs, rate,
  discount, round-off, amount in words, bank / UPI / terms on the A4 PDF. Bill number `INV/26-27/0001` per
  financial year. Cancelling a bill puts the stock back.
- **Stock**: medicines with salt, company, pack, HSN, GST, MRP, rate, scheme, rack, reorder level; batches with
  expiry and quantity; purchases (stock in from companies); Excel import of the whole medicine list with stock;
  "Running low", "Out of stock", expiry report. Expired batches stop counting every night (cron 01:00 IST).
- **Customers & money**: approve sign-ups (licence photo), give an app login and send it on WhatsApp, credit limit /
  days / extra discount, old balance, khata with ageing (0–30 / 31–60 / 61–90 / 90+), payment reminders on
  WhatsApp, statement in Excel, UPI claims to check (with screenshot), money in (cash / UPI / cheque / bank).
- **Returns**: customer asks (expiry / breakage / wrong item), shop approves → credit note (PDF), stock back if
  chosen.
- **Reports** (all download as Excel): sales (by day, customer, medicine, company), GST (GSTR-1 sheets b2b, b2cs,
  hsn, cdnr), money to collect, payments, stock value, expiry.
- **Phone features**: works as an installed app (PWA / Android TWA), notifications for new orders, order status,
  payments and offers (web push), offline reading of the last session, offers on the customers' home page.
- **Safety**: passwords hashed (PBKDF2), httpOnly session cookie, same-origin check on every change, 5 wrong
  passwords → 15 min wait, every money / stock change in the activity log, backup + restore (owner types RESTORE).

## How it is built

- `src/server/` — Cloudflare Worker (Hono): `routes/account.ts` (setup, sign-in, sign-up, files, notifications),
  `catalog.ts` (medicines, batches, import, offers), `orders.ts` (orders, bills), `money.ts` (khata, payments,
  returns), `admin.ts` (customers, staff, settings, purchases, dashboard, backup), `reports.ts`. `push.ts` = web
  push (VAPID keys made by the server on first use). Money is in paise, dates `YYYY-MM-DD`, expiry `YYYY-MM`.
- `migrations/` — D1 (SQLite) schema. The free plan allows 50 database calls a request, so lists are read in one go
  and writes are batched.
- `src/shared/calc.ts` — GST, totals, schemes, words, states, expiry: used by the server and the app.
- `web/` — the app (Preact + Vite, no framework router): `buyer/`, `shop/`, `delivery/`, `pages/` (sign-in, bill,
  khata, returns, account), `lib/` (api, session store, catalog cache in IndexedDB, cart, PDF, Excel, push, UI).
- `android/` — Trusted Web Activity (the site full screen with its own icon), package `com.mediorder.app`, signed
  with `android/app/mediorder.jks` (kept in the repo on purpose; its SHA-256 is in `wrangler.jsonc` ASSET_LINKS).
- `tests/` — `api.spec.ts` (the whole business flow through the API), `api.unit.spec.ts`, `ui.spec.ts` (Pixel 7:
  owner setup → chemist sign-up → approve → order → bill + PDF → delivery with cash → khata → reports + Excel).

## Run it

```bash
npm ci
npm run typecheck
npm test          # builds, starts two local Workers with empty databases, runs API + phone tests
npm run dev       # http://localhost:8787 (setup code: put SETUP_CODE=... in .dev.vars)
```

## First run on the live site

The first person to open the site sees "Set up your wholesale shop" and needs the **setup code** (a Worker secret,
`SETUP_CODE`, given to the owner privately). After the owner account exists, setup is closed for good.

## Deploy

`.github/workflows/mediorder.yml`: tests + Android build on every push; on `main` it publishes the APK and, when the
repo secret `CLOUDFLARE_API_TOKEN` exists (Workers Scripts + D1 edit), applies migrations and deploys. Without that
secret a Claude session with the Cloudflare connector deploys (`npx wrangler d1 migrations apply DB --remote`,
`npx wrangler deploy`). Cloudflare account `bad5ae43be6455b736a8e15c6932ea78`, D1 `mediorder`
(`3fd66ad8-53cd-4ba3-b8d8-ba9853989db9`).
