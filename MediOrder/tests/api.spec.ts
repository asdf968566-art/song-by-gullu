// The whole business flow through the API, on an empty local database.
import { expect, request, test, type APIRequestContext } from '@playwright/test';
import { expiryLabel, financialYear, istToday, monthPlus } from '../src/shared/calc';

const BASE = 'http://localhost:8788';
const OWNER = { phone: '9876500001', password: 'owner-pass-1' };
const SHOP = { phone: '9876500002', password: 'shop-pass-1' };
const FY = financialYear(istToday());

let owner: APIRequestContext;
let shop: APIRequestContext;
const ids: Record<string, number> = {};

async function ok(res: Awaited<ReturnType<APIRequestContext['get']>>) {
  const text = await res.text();
  expect(res.ok(), `${res.url()} → ${res.status()} ${text}`).toBeTruthy();
  return JSON.parse(text);
}

async function err(res: Awaited<ReturnType<APIRequestContext['get']>>, status: number, part?: string) {
  const text = await res.text();
  expect(res.status(), `${res.url()} → ${text}`).toBe(status);
  if (part) expect(JSON.parse(text).error).toContain(part);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  owner = await request.newContext({ baseURL: BASE });
  shop = await request.newContext({ baseURL: BASE });
});

test('first run: only the setup code makes the owner', async () => {
  expect((await ok(await owner.get('/api/public'))).setupDone).toBe(false);
  await err(await owner.post('/api/setup', { data: { code: 'wrong', name: 'Ravi', shop: 'Shiv Medical Agencies', phone: OWNER.phone, password: OWNER.password } }), 400, 'wrong');
  await ok(await owner.post('/api/setup', { data: { code: 'test-setup-code', name: 'Ravi', shop: 'Shiv Medical Agencies', phone: OWNER.phone, password: OWNER.password, state_code: '06', city: 'Rohtak' } }));
  await err(await shop.post('/api/setup', { data: { code: 'test-setup-code', name: 'X', shop: 'Y', phone: '9876500099', password: 'abcdef' } }), 400, 'already');
  const me = await ok(await owner.get('/api/me'));
  expect(me.user.role).toBe('owner');
  expect((await ok(await owner.get('/api/public'))).setupDone).toBe(true);
});

test('owner fills in the business details', async () => {
  await err(await owner.put('/api/settings', { data: { gstin: '06ABCDE1234F1Z9' } }), 400, 'GSTIN');
  const s = await ok(await owner.put('/api/settings', {
    data: { name: 'Shiv Medical Agencies', gstin: '27AAPFU0939F1ZV', state_code: '06', address: 'Shop 12, Main Bazar', upi_id: 'shiv@upi', dl_no: '20B-123/21B-124', min_expiry_months: 3 },
  }));
  expect(s.invoice_prefix).toBe('INV');
  expect(s.state_code).toBe('06');
});

test('Excel import adds medicines with batches and stock', async () => {
  const short = expiryLabel(monthPlus(2));
  const mid = expiryLabel(monthPlus(12));
  const long = expiryLabel(monthPlus(24));
  const rows = [
    { _row: 2, name: 'Paracip 500', company: 'Cipla', salt: 'Paracetamol 500mg', pack: '10 tab', hsn: '3004', gst: '5', mrp: '30', rate: '50', scheme: '10+1', batch: 'P1', expiry: short, qty: '50' },
    { _row: 3, name: 'Paracip 500', company: 'Cipla', pack: '10 tab', batch: 'P2', expiry: mid, qty: '30', mrp: '30', rate: '50', scheme: '10+1' },
    { _row: 4, name: 'Paracip 500', company: 'Cipla', pack: '10 tab', batch: 'P3', expiry: long, qty: '100', mrp: '30', rate: '50', scheme: '10+1' },
    { _row: 5, name: 'Azee 500', company: 'Cipla', salt: 'Azithromycin 500mg', pack: '3 tab', hsn: '3004', gst: '12', mrp: '150', rate: '120.50' },
    { _row: 6, name: 'Dolo 650', company: 'Micro Labs', salt: 'Paracetamol 650mg', pack: '15 tab', gst: '5', mrp: '34', rate: '25', batch: 'D1', expiry: mid, qty: '200' },
    { _row: 7, name: 'Calpol 500', company: 'GSK', salt: 'Paracetamol 500mg', pack: '15 tab', gst: '5', mrp: '20', rate: '14', batch: 'C1', expiry: long, qty: '0' },
    { _row: 8, name: '', company: 'X' },
    { _row: 9, name: 'Bad GST', gst: '7' },
  ];
  const r = await ok(await owner.post('/api/products/import', { data: { rows } }));
  expect(r.added).toBe(4);
  expect(r.errors).toHaveLength(2);
  expect(r.errors[0]).toContain('Row 8');
  const again = await ok(await owner.post('/api/products/import', { data: { rows: rows.slice(4, 5) } }));
  expect(again.updated).toBe(1);
  const cat = await ok(await owner.get('/api/catalog'));
  expect(cat.full).toBe(true);
  const by = Object.fromEntries(cat.items.map((p: { n: string; id: number }) => [p.n, p]));
  expect(by['Paracip 500'].q).toBe(180);
  expect(by['Paracip 500'].sb).toBe(10);
  expect(by['Azee 500'].r).toBe(12050);
  expect(by['Azee 500'].lv).toBe(-1);
  expect(by['Calpol 500'].lv).toBe(0);
  ids.para = by['Paracip 500'].id;
  ids.azee = by['Azee 500'].id;
  ids.dolo = by['Dolo 650'].id;
  ids.calpol = by['Calpol 500'].id;
  // Phones ask only for what changed (with 2 s of overlap).
  await new Promise((r) => setTimeout(r, 2100));
  const t = (await ok(await owner.get('/api/catalog'))).now;
  await new Promise((r) => setTimeout(r, 2100));
  const delta = await ok(await owner.get(`/api/catalog?since=${t}&scope=${cat.scope}`));
  expect(delta.full).toBe(false);
  expect(delta.items.length).toBe(0);
  await ok(await owner.post('/api/batches', { data: { product_id: by['Dolo 650'].id, batch: 'D1', expiry: '01/29', qty: 200 } }));
  const delta2 = await ok(await owner.get(`/api/catalog?since=${t}&scope=${cat.scope}`));
  expect(delta2.items.map((p: { n: string }) => p.n)).toEqual(['Dolo 650']);
  const p = await ok(await owner.get(`/api/products/${ids.para}`));
  expect(p.batches.map((b: { batch: string }) => b.batch)).toEqual(['P1', 'P2', 'P3']);
  expect(p.substitutes).toContain(ids.calpol);
});

test('a chemist signs up, waits for approval, then sees rates', async () => {
  await err(await shop.post('/api/register', { data: { kind: 'chemist', firm: 'Gupta Medicos', contact: 'Amit', phone: '12345', password: SHOP.password, address: 'Railway Road', city: 'Rohtak' } }), 400, 'mobile');
  await err(await shop.post('/api/register', { data: { kind: 'chemist', firm: 'Gupta Medicos', contact: 'Amit', phone: SHOP.phone, password: SHOP.password, address: 'Railway Road', city: 'Rohtak' } }), 400, 'licence');
  await ok(await shop.post('/api/register', {
    data: { kind: 'chemist', firm: 'Gupta Medicos', contact: 'Amit', phone: SHOP.phone, password: SHOP.password, address: 'Railway Road', city: 'Rohtak', state_code: '06', dl_no: 'HR-RTK-2024-111', licence: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' },
  }));
  const me = await ok(await shop.get('/api/me'));
  expect(me.customer.status).toBe('pending');
  ids.shop = me.customer.id;
  const cat = await ok(await shop.get('/api/catalog'));
  expect(cat.items.every((p: { r: unknown }) => p.r === null)).toBe(true);
  expect(cat.items.every((p: { q: unknown }) => p.q === null)).toBe(true);
  await err(await shop.post('/api/orders', { data: { items: [{ product_id: ids.para, qty: 10 }] } }), 403, 'approval');
  const n = await ok(await owner.get('/api/notifications'));
  expect(n.items[0].title).toContain('New customer');
  // The licence photo is for the shop only.
  const cust = await ok(await owner.get(`/api/customers/${ids.shop}`));
  expect((await owner.get(`/api/files/${cust.license_file}`)).status()).toBe(200);
  const other = await request.newContext({ baseURL: BASE });
  expect((await other.get(`/api/files/${cust.license_file}`)).status()).toBe(403);
  await ok(await owner.post(`/api/customers/${ids.shop}/status`, { data: { status: 'approved' } }));
  const cat2 = await ok(await shop.get(`/api/catalog?since=${cat.now}&scope=${cat.scope}`));
  expect(cat2.full).toBe(true);
  expect(cat2.items.find((p: { id: number }) => p.id === ids.para).r).toBe(5000);
});

let orderId = 0;
let invoiceId = 0;

test('the chemist orders; the scheme adds free packs', async () => {
  await err(await shop.post('/api/orders', { data: { items: [] } }), 400, 'empty');
  const o = await ok(await shop.post('/api/orders', {
    data: { items: [{ product_id: ids.para, qty: 40 }, { product_id: ids.azee, qty: 3 }], note: 'Urgent please' },
  }));
  orderId = o.id;
  // 40 × ₹50 @5% + 3 × ₹120.50 @12% = 2100 + 404.88 → 2505
  expect(o.estimate).toBe(250500);
  const detail = await ok(await shop.get(`/api/orders/${orderId}`));
  expect(detail.lines.find((l: { product_id: number }) => l.product_id === ids.para).free).toBe(4);
  expect(detail.status).toBe('placed');
  const n = await ok(await owner.get('/api/notifications'));
  expect(n.items[0].title).toBe(`New order #${orderId}`);
});

test('billing picks the earliest good batch and skips short expiry', async () => {
  const plan = await ok(await owner.get(`/api/orders/${orderId}/plan`));
  const para = plan.lines.filter((l: { product_id: number }) => l.product_id === ids.para);
  expect(para.map((l: { batch: string; qty: number; free: number }) => [l.batch, l.qty, l.free])).toEqual([['P2', 30, 0], ['P3', 10, 4]]);
  const azee = plan.lines.find((l: { product_id: number }) => l.product_id === ids.azee);
  expect(azee.batch_id).toBeNull();
  const inv = await ok(await owner.post('/api/invoices', { data: { customer_id: ids.shop, order_id: orderId, lines: plan.lines } }));
  invoiceId = inv.id;
  expect(inv.no).toBe(`INV/${FY}/0001`);
  expect(inv.total).toBe(250500);
  const full = await ok(await shop.get(`/api/invoices/${invoiceId}`));
  expect(full.interstate).toBe(0);
  expect(full.cgst).toBe(5000 + 2169);
  expect(full.sgst).toBe(5000 + 2169);
  expect(full.igst).toBe(0);
  expect(full.round_off).toBe(12);
  expect(full.party.firm).toBe('Gupta Medicos');
  expect(full.business.gstin).toBe('27AAPFU0939F1ZV');
  const cat = await ok(await owner.get('/api/catalog'));
  expect(cat.items.find((p: { id: number }) => p.id === ids.para).q).toBe(180 - 44);
  const o = await ok(await shop.get(`/api/orders/${orderId}`));
  expect(o.status).toBe('packed');
  expect(o.invoice.no).toBe(inv.no);
  // A second bill for the same order is refused.
  await err(await owner.post('/api/invoices', { data: { customer_id: ids.shop, order_id: orderId, lines: plan.lines } }), 400, 'already');
  // Selling more than a batch has is refused.
  const p = await ok(await owner.get(`/api/products/${ids.para}`));
  const p2 = p.batches.find((b: { batch: string }) => b.batch === 'P2');
  expect(p2.qty).toBe(0);
  await err(await owner.post('/api/invoices', { data: { customer_id: ids.shop, lines: [{ product_id: ids.para, batch_id: p2.id, qty: 1 }] } }), 400, 'only 0');
});

test('khata, UPI payment claim and confirmation', async () => {
  let l = await ok(await shop.get('/api/ledger'));
  expect(l.balance).toBe(250500);
  expect(l.unpaid).toHaveLength(1);
  const claim = await ok(await shop.post('/api/payments/claim', { data: { amount: 100000, ref: 'UTR123456' } }));
  l = await ok(await shop.get('/api/ledger'));
  expect(l.balance).toBe(250500);
  expect(l.claimed).toBe(100000);
  await ok(await owner.post(`/api/payments/${claim.id}/confirm`, { data: {} }));
  l = await ok(await shop.get('/api/ledger'));
  expect(l.balance).toBe(150500);
  expect(l.unpaid[0].due).toBe(150500);
  await err(await owner.post(`/api/payments/${claim.id}/confirm`, { data: {} }), 400, 'already');
});

test('a Delhi customer gets IGST on a counter bill', async () => {
  const c = await ok(await owner.post('/api/customers', { data: { firm: 'City Hospital', kind: 'hospital', city: 'Delhi', gstin: '07AAACC1206D1ZI', phone: '9876500003', credit_days: 15 } }));
  ids.delhi = c.id;
  const detail = await ok(await owner.get(`/api/customers/${c.id}`));
  expect(detail.state_code).toBe('07');
  const dolo = await ok(await owner.get(`/api/products/${ids.dolo}`));
  const inv = await ok(await owner.post('/api/invoices', { data: { customer_id: c.id, lines: [{ product_id: ids.dolo, batch_id: dolo.batches[0].id, qty: 10, disc: 10 }] } }));
  expect(inv.no).toBe(`INV/${FY}/0002`);
  const full = await ok(await owner.get(`/api/invoices/${inv.id}`));
  // 10 × ₹25 = 250, 10% off = 225, IGST 5% = 11.25 → 236.25 → 236
  expect(full.interstate).toBe(1);
  expect(full.igst).toBe(1125);
  expect(full.cgst).toBe(0);
  expect(full.total).toBe(23600);
  expect(full.due_date > full.date).toBe(true);
  ids.delhiInvoice = inv.id;
});

test('returns: request, approve with credit note, stock back', async () => {
  const r = await ok(await shop.post('/api/returns', { data: { reason: 'breakage', note: 'Box crushed', items: [{ product_id: ids.dolo, batch: 'D1', expiry: '01/29', qty: 2 }] } }));
  const before = (await ok(await owner.get(`/api/products/${ids.dolo}`))).batches[0].qty;
  const detail = await ok(await owner.get(`/api/returns/${r.id}`));
  await ok(await owner.post(`/api/returns/${r.id}/approve`, { data: { items: [{ id: detail.lines[0].id, qty: 2, rate: 2500, restock: true }], reply: 'OK' } }));
  const after = (await ok(await owner.get(`/api/products/${ids.dolo}`))).batches[0].qty;
  expect(after).toBe(before + 2);
  const done = await ok(await shop.get(`/api/returns/${r.id}`));
  expect(done.status).toBe('approved');
  expect(done.credit_no).toBe(`CN/${FY}/0001`);
  expect(done.total).toBe(5300); // 2 × 25 = 50 + 5% = 52.50 → 53
  const l = await ok(await shop.get('/api/ledger'));
  expect(l.balance).toBe(150500 - 5300);
  await err(await owner.post(`/api/returns/${r.id}/approve`, { data: {} }), 400, 'already');
});

test('cancelling a bill puts the stock back', async () => {
  const before = (await ok(await owner.get(`/api/products/${ids.dolo}`))).batches[0].qty;
  await ok(await owner.post(`/api/invoices/${ids.delhiInvoice}/cancel`, { data: { reason: 'wrong party' } }));
  const after = (await ok(await owner.get(`/api/products/${ids.dolo}`))).batches[0].qty;
  expect(after).toBe(before + 10);
  await err(await owner.post(`/api/invoices/${ids.delhiInvoice}/cancel`, { data: {} }), 400, 'already');
});

test('delivery person sees their order and takes cash', async () => {
  const d = await ok(await owner.post('/api/staff', { data: { name: 'Raju', phone: '9876500004', role: 'delivery' } }));
  expect(d.password).toMatch(/^[a-z]+-\d{4}$/);
  const staffList = await ok(await owner.get('/api/staff'));
  const raju = staffList.items.find((s: { phone: string }) => s.phone === d.phone);
  await ok(await owner.post(`/api/orders/${orderId}/status`, { data: { status: 'out', delivery_user: raju.id } }));
  const boy = await request.newContext({ baseURL: BASE });
  await ok(await boy.post('/api/login', { data: { phone: d.phone, password: d.password } }));
  const mine = await ok(await boy.get('/api/orders'));
  expect(mine.items.map((o: { id: number }) => o.id)).toEqual([orderId]);
  await err(await boy.get('/api/customers'), 403);
  const bill = await ok(await boy.get(`/api/invoices/${invoiceId}`));
  expect(bill.total).toBe(250500);
  await ok(await boy.post(`/api/orders/${orderId}/status`, { data: { status: 'delivered', amount: 50000, mode: 'cash' } }));
  const l = await ok(await shop.get('/api/ledger'));
  expect(l.balance).toBe(150500 - 5300 - 50000);
  const n = await ok(await shop.get('/api/notifications'));
  expect(n.items.some((x: { title: string }) => x.title.includes('Delivered'))).toBe(true);
});

test('reports: sales, GST, stock, expiry, outstanding', async () => {
  const sales = await ok(await owner.get('/api/reports/sales'));
  expect(sales.totals.count).toBe(1);
  expect(sales.totals.total).toBe(250500);
  const gst = await ok(await owner.get('/api/reports/gst'));
  expect(gst.b2b).toHaveLength(0);
  expect(gst.b2c.map((x: { gst: number }) => x.gst)).toEqual([5, 12]);
  expect(gst.hsn[0].hsn).toBe('3004');
  expect(gst.credit).toHaveLength(1);
  const exp = await ok(await owner.get('/api/reports/expiry?months=3'));
  expect(exp.items.map((x: { batch: string }) => x.batch)).toEqual(['P1']);
  const out = await ok(await owner.get('/api/reports/outstanding'));
  expect(out.items[0].firm).toBe('Gupta Medicos');
  expect(out.items[0].balance).toBe(150500 - 5300 - 50000);
  const stock = await ok(await owner.get('/api/reports/stock'));
  expect(stock.items.length).toBe(3);
  const dash = await ok(await owner.get('/api/dashboard'));
  expect(dash.salesMonth).toBe(250500);
  expect(dash.expiring).toBe(1);
});

test('customers only see their own things', async () => {
  await err(await shop.get('/api/customers'), 403);
  await err(await shop.get('/api/reports/sales'), 403);
  await err(await shop.put('/api/settings', { data: { name: 'x' } }), 403);
  await err(await shop.get(`/api/invoices/${ids.delhiInvoice}`), 404);
  await err(await shop.post('/api/invoices', { data: { customer_id: ids.shop, lines: [] } }), 403);
  await err(await shop.post('/api/products', { data: { name: 'x' } }), 403);
  const evil = await shop.post('/api/payments/claim', { data: { amount: 100 }, headers: { Origin: 'https://evil.example' } });
  expect(evil.status()).toBe(403);
  const anon = await request.newContext({ baseURL: BASE });
  await err(await anon.get('/api/catalog'), 401);
  await err(await anon.get('/api/ledger'), 401);
});

test('too many wrong passwords wait 15 minutes', async () => {
  const x = await request.newContext({ baseURL: BASE });
  for (let i = 0; i < 8; i++) await err(await x.post('/api/login', { data: { phone: '9876500004', password: 'nope' } }), 400);
  await err(await x.post('/api/login', { data: { phone: '9876500004', password: 'nope' } }), 429);
});

test('the shop gives a customer a login and the customer changes it', async () => {
  const r = await ok(await owner.post(`/api/customers/${ids.delhi}/login`, { data: {} }));
  const h = await request.newContext({ baseURL: BASE });
  await ok(await h.post('/api/login', { data: { phone: r.phone, password: r.password } }));
  const me = await ok(await h.get('/api/me'));
  expect(me.user.must_change).toBe(1);
  await ok(await h.post('/api/me/password', { data: { old: r.password, new: 'hospital-new' } }));
  expect((await ok(await h.get('/api/me'))).user.must_change).toBe(0);
});

test('purchase adds stock; deleting it takes it out again', async () => {
  const p = await ok(await owner.post('/api/purchases', { data: { supplier: 'Cipla Ltd', bill_no: 'C-991', items: [{ product_id: ids.calpol, batch: 'c2', expiry: '12/28', qty: 20, free: 2, cost: 1100, mrp: 2000, gst: 5 }] } }));
  let cat = await ok(await owner.get('/api/catalog'));
  expect(cat.items.find((x: { id: number }) => x.id === ids.calpol).q).toBe(22);
  await ok(await owner.delete(`/api/purchases/${p.id}`));
  cat = await ok(await owner.get('/api/catalog'));
  expect(cat.items.find((x: { id: number }) => x.id === ids.calpol).q).toBe(0);
});

test('backup and restore', async () => {
  const backup = await ok(await owner.get('/api/backup'));
  expect(backup.tables.invoices).toHaveLength(2);
  expect(backup.tables.files[0].data.$b64).toBeTruthy();
  await ok(await owner.post('/api/products', { data: { name: 'Temporary', rate: 100, gst: 5 } }));
  await err(await owner.post('/api/restore', { data: { confirm: 'no', backup } }), 400, 'RESTORE');
  const r = await ok(await owner.post('/api/restore', { data: { confirm: 'RESTORE', backup } }));
  expect(r.rows).toBeGreaterThan(20);
  await err(await owner.get('/api/catalog'), 401);
  await ok(await owner.post('/api/login', { data: OWNER }));
  const cat = await ok(await owner.get('/api/catalog'));
  expect(cat.items.some((p: { n: string }) => p.n === 'Temporary')).toBe(false);
  const f = await owner.get(`/api/files/${backup.tables.files[0].id}`);
  expect(f.status()).toBe(200);
  expect((await f.body()).length).toBe(backup.tables.files[0].size);
});
