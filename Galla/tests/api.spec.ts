// The server through its API, on an empty local database: accounts, phones, sync, staff rules.
import { expect, request, test, type APIRequestContext, type APIResponse } from '@playwright/test';

const BASE = 'http://localhost:8798';
const OWNER = { phone: '9876500001', password: 'owner-pass-1' };
const STAFF = { phone: '9876500002', password: 'staff-pass-1' };

let phone1: APIRequestContext; // the owner's phone
let phone2: APIRequestContext; // the owner's second phone (a tablet at the counter)
let staff: APIRequestContext;
let other: APIRequestContext; // another shop
let staffId = 0;
let cursor2 = 0;

async function ok(res: APIResponse) {
  const text = await res.text();
  expect(res.ok(), `${res.url()} → ${res.status()} ${text}`).toBeTruthy();
  return JSON.parse(text);
}

async function err(res: APIResponse, status: number, part?: string) {
  const text = await res.text();
  expect(res.status(), `${res.url()} → ${text}`).toBe(status);
  if (part) expect(JSON.parse(text).error).toContain(part);
}

const sync = (ctx: APIRequestContext, cursor: number, records: Record<string, unknown>[] = [], deviceId = 'device-one-1') =>
  ctx.post('/api/sync', { data: { cursor, deviceId, changes: records.map((r) => ({ id: r.id, kind: r.kind, updatedAt: r.updatedAt, deleted: r.deleted, data: r })) } });

const item = { id: 'item-soap', kind: 'item', updatedAt: 1000, name: 'Soap', code: '890100', category: '', unit: 'pcs', price: 4000, mrp: 0, cost: 3000, gst: 0, hsn: '', taxIncl: true, opening: 20, lowAt: 5 };
const settings = { id: 'settings', kind: 'settings', updatedAt: 1000, name: 'Sharma Store', gstMode: 'none', paper: '58' };
const bill = { id: 'bill-a1', kind: 'bill', updatedAt: 1000, no: 'A-1', series: 'A', n: 1, date: '2026-12-20', time: 1000, customerId: '', party: '', lines: [], totals: { total: 4000 }, pays: [{ mode: 'cash', amount: 4000 }], credit: 0 };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  phone1 = await request.newContext({ baseURL: BASE });
  phone2 = await request.newContext({ baseURL: BASE });
  staff = await request.newContext({ baseURL: BASE });
  other = await request.newContext({ baseURL: BASE });
});

test('a new shop signs up; the same number can’t sign up twice', async () => {
  expect((await ok(await phone1.get('/api/health'))).ok).toBe(true);
  await err(await phone1.post('/api/signup', { data: { shop: 'Sharma Store', name: 'Ramesh', phone: '12345', password: OWNER.password } }), 400, '10-digit');
  await err(await phone1.post('/api/signup', { data: { shop: 'Sharma Store', name: 'Ramesh', phone: OWNER.phone, password: '123' } }), 400, '6');
  const s = await ok(await phone1.post('/api/signup', { data: { shop: 'Sharma Store', name: 'Ramesh', phone: OWNER.phone, password: OWNER.password } }));
  expect(s.user.role).toBe('owner');
  expect(s.shop.name).toBe('Sharma Store');
  await err(await phone2.post('/api/signup', { data: { shop: 'X', name: 'Y', phone: OWNER.phone, password: 'abcdef' } }), 400, 'already');
  expect((await ok(await phone1.get('/api/me'))).user.phone).toBe(OWNER.phone);
  await err(await phone2.get('/api/me'), 401);
});

test('sign in: wrong password is turned down, then the second phone signs in', async () => {
  await err(await phone2.post('/api/login', { data: { phone: OWNER.phone, password: 'wrong-pass' } }), 400, 'Wrong');
  const s = await ok(await phone2.post('/api/login', { data: { phone: OWNER.phone, password: OWNER.password } }));
  expect(s.user.role).toBe('owner');
});

test('requests from another website are blocked', async () => {
  await err(await phone1.post('/api/shop', { data: { name: 'Hacked' }, headers: { Origin: 'https://evil.example' } }), 403);
});

test('each phone gets its own bill letter, and keeps it', async () => {
  expect((await ok(await phone1.post('/api/device', { data: { deviceId: 'device-one-1', name: 'Phone 1' } }))).series).toBe('A');
  expect((await ok(await phone2.post('/api/device', { data: { deviceId: 'device-two-2', name: 'Tablet' } }))).series).toBe('B');
  expect((await ok(await phone1.post('/api/device', { data: { deviceId: 'device-one-1' } }))).series).toBe('A');
  await err(await phone1.post('/api/device', { data: { deviceId: 'x' } }), 400);
});

test('sync: what one phone saves, the other gets; newer wins', async () => {
  const r1 = await ok(await sync(phone1, 0, [settings, item, bill]));
  expect(r1.rejected).toEqual([]);
  expect(r1.records.map((r: { id: string }) => r.id).sort()).toEqual(['bill-a1', 'item-soap', 'settings']);
  const r2 = await ok(await sync(phone2, 0, [], 'device-two-2'));
  expect(r2.records.length).toBe(3);
  expect(r2.records.find((r: { id: string }) => r.id === 'item-soap').price).toBe(4000);
  cursor2 = r2.cursor;
  expect(cursor2).toBeGreaterThan(0);
  // Nothing new: an empty answer.
  expect((await ok(await sync(phone2, cursor2, [], 'device-two-2'))).records).toEqual([]);
  // Phone 2 (offline earlier) changes the price later; phone 1 sends an older change: the newer one stays.
  await ok(await sync(phone2, cursor2, [{ ...item, price: 4500, updatedAt: 3000 }], 'device-two-2'));
  await ok(await sync(phone1, r1.cursor, [{ ...item, price: 3900, updatedAt: 2000 }]));
  const r3 = await ok(await sync(phone2, cursor2, [], 'device-two-2'));
  const soap = r3.records.find((r: { id: string }) => r.id === 'item-soap');
  expect(soap.price).toBe(4500);
  expect(soap.updatedAt).toBe(3000);
  cursor2 = r3.cursor;
});

test('bad records are turned down', async () => {
  const r = await ok(await sync(phone1, 0, [{ id: 'bad id!', kind: 'item', updatedAt: 1 }, { id: 'ok-id', kind: 'virus', updatedAt: 1 }]));
  expect(r.rejected.map((x: { reason: string }) => x.reason)).toEqual(['not valid', 'not valid']);
  const many = Array.from({ length: 401 }, (_, i) => ({ ...item, id: 'it' + i }));
  await err(await sync(phone1, 0, many), 400, 'Too many');
  const big = { ...item, id: 'big-one', updatedAt: 5000, name: 'x'.repeat(210_000) };
  expect((await ok(await sync(phone1, 0, [big]))).rejected[0].reason).toBe('too big');
});

test('owner adds a staff login; staff can bill but not change settings, delete or cancel', async () => {
  await err(await phone1.post('/api/staff', { data: { name: 'Sonu', phone: STAFF.phone, password: '12' } }), 400);
  await ok(await phone1.post('/api/staff', { data: { name: 'Sonu', phone: STAFF.phone, password: STAFF.password } }));
  const list = await ok(await phone1.get('/api/staff'));
  expect(list.staff.map((u: { name: string }) => u.name)).toEqual(['Sonu', 'Ramesh']);
  expect(list.devices.map((d: { series: string }) => d.series)).toEqual(['A', 'B']);
  staffId = list.staff.find((u: { role: string }) => u.role === 'staff').id;

  const s = await ok(await staff.post('/api/login', { data: STAFF }));
  expect(s.user.role).toBe('staff');
  expect(s.shop.name).toBe('Sharma Store');
  await err(await staff.get('/api/staff'), 403, 'owner');
  expect((await ok(await staff.post('/api/device', { data: { deviceId: 'device-staff-3' } }))).series).toBe('C');
  const first = await ok(await sync(staff, 0, [], 'device-staff-3'));
  expect(first.role).toBe('staff');
  expect(first.records.length).toBeGreaterThanOrEqual(3);

  const staffBill = { ...bill, id: 'bill-c1', no: 'C-1', series: 'C', updatedAt: 6000 };
  const r = await ok(await sync(staff, first.cursor, [
    staffBill,
    { ...item, price: 4200, updatedAt: 6000 }, // staff may change prices
    { ...settings, name: 'Staff Store', updatedAt: 6000 },
    { ...item, id: 'item-soap', deleted: true, updatedAt: 6001 },
    { ...bill, cancelled: true, updatedAt: 6000 },
  ], 'device-staff-3'));
  const reasons = Object.fromEntries(r.rejected.map((x: { id: string; reason: string }) => [x.id, x.reason]));
  expect(reasons).toEqual({ settings: 'Only the owner can change this', 'bill-a1': 'Only the owner can cancel', 'item-soap': 'Only the owner can delete' });
  // The server's copies come back so the staff phone undoes those changes.
  const back = Object.fromEntries(r.records.map((x: { id: string }) => [x.id, x]));
  expect(back.settings.name).toBe('Sharma Store');
  expect(back['bill-a1'].cancelled).toBeUndefined();
  expect(back['bill-c1'].no).toBe('C-1');

  // The owner sees the staff's bill; the owner may cancel and delete.
  const o = await ok(await sync(phone1, 0));
  expect(o.records.find((x: { id: string }) => x.id === 'bill-c1').no).toBe('C-1');
  const done = await ok(await sync(phone1, 0, [{ ...staffBill, cancelled: true, updatedAt: 7000 }, { ...item, id: 'item-old', deleted: true, updatedAt: 7000 }]));
  expect(done.rejected).toEqual([]);
});

test('the owner switches a staff login off and on', async () => {
  await ok(await phone1.post(`/api/staff/${staffId}`, { data: { active: false } }));
  await err(await sync(staff, 0), 401);
  await err(await staff.post('/api/login', { data: STAFF }), 400, 'switched off');
  await ok(await phone1.post(`/api/staff/${staffId}`, { data: { active: true, password: 'new-staff-pass' } }));
  await err(await staff.post('/api/login', { data: STAFF }), 400, 'Wrong');
  await ok(await staff.post('/api/login', { data: { phone: STAFF.phone, password: 'new-staff-pass' } }));
  await err(await phone1.post(`/api/staff/${staffId}`, { data: { name: '' } }), 400);
});

test('another shop sees none of this shop’s data', async () => {
  await ok(await other.post('/api/signup', { data: { shop: 'Gupta Kirana', name: 'Gupta', phone: '9876500003', password: 'gupta-pass' } }));
  expect((await ok(await other.post('/api/device', { data: { deviceId: 'device-gupta-1' } }))).series).toBe('A');
  const r = await ok(await sync(other, 0, [{ ...item, price: 1 }], 'device-gupta-1'));
  expect(r.records.length).toBe(1);
  expect(r.shop).toBe('Gupta Kirana');
  const mine = await ok(await sync(phone2, 0, [], 'device-two-2'));
  expect(mine.records.find((x: { id: string }) => x.id === 'item-soap').price).not.toBe(1);
  await err(await other.post(`/api/staff/${staffId}`, { data: { active: false } }), 404);
});

test('a new password signs out the owner’s other phones', async () => {
  await err(await phone1.post('/api/password', { data: { old: 'nope-nope', password: 'owner-pass-2' } }), 400, 'wrong');
  await ok(await phone1.post('/api/password', { data: { old: OWNER.password, password: 'owner-pass-2' } }));
  expect((await ok(await phone1.get('/api/me'))).user.role).toBe('owner');
  await err(await phone2.get('/api/me'), 401);
  await ok(await phone2.post('/api/login', { data: { phone: OWNER.phone, password: 'owner-pass-2' } }));
});

test('Android app link file', async () => {
  const r = await ok(await phone1.get('/.well-known/assetlinks.json'));
  expect(r[0].relation[0]).toContain('handle_all_urls');
});

test('deleting a shop needs the password and removes everything', async () => {
  await err(await other.post('/api/shop/delete', { data: { password: 'wrong' } }), 400, 'Wrong');
  await ok(await other.post('/api/shop/delete', { data: { password: 'gupta-pass' } }));
  await err(await other.get('/api/me'), 401);
  const again = await request.newContext({ baseURL: BASE });
  await err(await again.post('/api/login', { data: { phone: '9876500003', password: 'gupta-pass' } }), 400, 'Wrong');
  // The other shop is untouched.
  expect((await ok(await sync(phone1, 0))).records.length).toBeGreaterThan(3);
});

test('signing out ends the session', async () => {
  await ok(await staff.post('/api/logout', {}));
  await err(await staff.get('/api/me'), 401);
});
