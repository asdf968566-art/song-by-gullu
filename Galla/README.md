# Galla — billing, stock and udhaar khata for any shop

For a kirana, general store, medical, hardware, mobile or clothes shop. **Works without internet**: every bill is
saved on the phone first and goes online by itself. Every phone of the shop (owner, a counter tablet, staff phones)
stays in sync.

Live: **https://galla.vivekyadav200405.workers.dev** (Android app: release `galla` →
https://github.com/asdf968566-art/song-by-gullu/releases/download/galla/Galla.apk; iPhone and computer: open the site,
Safari → Share → Add to Home Screen). Anyone can open a new shop with their mobile number and a password.

| Who | What they do |
|---|---|
| **Owner** | Everything: bills, items, khata, purchases, expenses, reports with profit, shop settings, staff logins, cancel / delete, backup, delete the shop |
| **Staff** | Bills, items and stock, khata payments, purchases, expenses, reports (no profit). No settings, no deleting or cancelling (the server refuses it, the phone undoes it) |

## Features

- **New bill (counter screen)**: top-selling items as big buttons, search by name or barcode, a USB / Bluetooth
  scanner gun (types the code + Enter), the phone camera (Chrome's barcode reader, else a bundled zxing reader for
  iPhone), loose items ("Sugar ₹20" works out the kg), quantity in decimals, line and bill discount (₹ or %),
  hold a bill and serve the next customer, bill again with the same items. Payment: cash (change to give back), UPI
  (QR code with the amount), card, split, udhaar (part paid, the rest on the customer's khata; credit limit warning).
- **GST**: no GST / regular (CGST + SGST, or IGST for another state; prices with or without GST; 0.25–40 %) /
  composition ("Bill of Supply"). HSN per item. Round off to the rupee.
- **Printing and sharing**: 58 mm / 80 mm thermal printers over Bluetooth (Chrome, BLE printers) or through the RawBT
  app (any Bluetooth / USB / Wi-Fi receipt printer), or the phone's own print (A4, "Save as PDF"). Prints as a
  picture so Hindi names and ₹ come out right (or plain ESC/POS text). UPI QR on the bill when money is due.
  WhatsApp bill text, bill picture (PNG), A4 PDF tax invoice, credit notes.
- **Bill numbers without internet**: each phone gets its own letter from the server (A, B, C … Z, AA): phone A
  makes A-1, A-2…, phone B makes B-1… so two phones billing offline never clash. Returns are RA-1, RB-1….
- **Items and stock**: barcode, category, unit, sale / purchase price, MRP, GST, HSN, stock, low-stock warning,
  "Running low" list, stock history per item, stock correction (count, damaged, expired…), services without stock,
  Excel / CSV import (sample sheet) and export.
- **Khata**: customers (udhaar) and suppliers (what the shop owes), old balance, credit limit, ledger with running
  balance, payment received / given, WhatsApp reminder with a UPI link for the exact amount, statement PDF, import
  customers from Excel.
- **Purchases** (stock in, supplier khata, updates purchase prices), **expenses** by category, **returns** (stock back,
  refund or off the khata), edit / cancel bills (owner; staff can edit today's bills).
- **Reports** (Excel for each): summary with gross / net profit, sales by payment, cash in hand; day book (every rupee
  in and out); items sold; customers; GST (by rate, B2B, B2CS, HSN, credit notes, purchase ITC = GSTR-1 / 3B figures);
  stock value; udhaar list; expenses.
- **Backup**: everything is online once synced (a new phone gets the whole shop on sign-in); a JSON backup file and
  restore. Password change signs out the other phones.

## How it is built

- **Offline first**: every shop record (`settings`, `item`, `customer`, `supplier`, `bill`, `return`, `payment`,
  `purchase`, `expense`, `stockadj`) is JSON with an id, `updatedAt` and `deleted`. The phone keeps all of them in
  IndexedDB (`web/src/lib/store.ts`) plus an outbox; `POST /api/sync` takes the outbox (≤ 400) and returns everything
  changed after the phone's cursor (≤ 1000 a page). Newer `updatedAt` wins. **Stock, khata balances and reports are
  never stored**: `src/shared/books.ts` works them out from the records, so phones agree as soon as their records meet.
  Sync runs after each change, every 20 s, when the phone comes online and when the app is opened.
- `src/server/` — Cloudflare Worker (Hono) + D1: accounts (PBKDF2, httpOnly cookie, 180-day sessions, same-origin
  check, sign-in / sign-up limits), shop, staff, devices (series letters), sync with the staff rules.
  `migrations/0001_init.sql`: shops, users, sessions, devices, records (seq = sync cursor), limits.
- `src/shared/` — `types.ts` (records), `calc.ts` (GST, totals, discount split, money, words, GSTIN check, dates),
  `books.ts` (stock, khata, ledgers, reports, GST report, day book), `receipt.ts` (printed lines, ESC/POS text, QR,
  raster, WhatsApp text).
- `web/` — Preact + Vite PWA: `pages/` (auth, home, pos, bills, items, khata, purchases, reports, more), `lib/`
  (store, print, pdf (jsPDF), excel, scan, ui). The service worker keeps every app file (precache.json) so the app
  opens and bills offline.
- `android/` — Trusted Web Activity, package `com.gallabilling.app`, signed with `android/app/galla.jks` (kept in the
  repo on purpose; its SHA-256 is in `wrangler.jsonc` ASSET_LINKS, CI checks they match).
- `tests/` — `unit.spec.ts` (bill maths, books, reports, receipts), `api.spec.ts` (accounts, devices, sync, newer
  wins, staff rules, another shop, password change, delete shop), `ui.spec.ts` (Pixel 7: sign-up → settings → items →
  cash bill with a scanner gun → WhatsApp / PNG / PDF → offline udhaar bill → back online → a second phone (B-1) →
  payment + reminder → return → purchase → expense → reports + Excel → staff phone (C-1) → owner edits and cancels →
  backup, and no page errors).

## Run it

```bash
npm ci
npm run typecheck
npm test          # builds, starts two local Workers with empty databases, runs unit + API + phone tests
npm run dev       # http://localhost:5173 (web) — or: npm run build && npx wrangler dev
```

## Deploy

`.github/workflows/galla.yml`: tests + Android build on every push; on `main` it publishes the APK and, when the repo
secret `CLOUDFLARE_API_TOKEN` exists, applies migrations and deploys. Without that secret a Claude session with the
Cloudflare connector deploys (`npx wrangler d1 migrations apply DB --remote`, `npx wrangler deploy`). Cloudflare
account `bad5ae43be6455b736a8e15c6932ea78`, D1 `galla`.
