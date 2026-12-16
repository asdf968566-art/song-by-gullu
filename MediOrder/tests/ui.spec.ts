// The screens on a phone: owner sets up, a chemist signs up and orders, the shop bills it, delivery takes cash, khata updates.
import { devices, expect, test, type Browser, type Page } from '@playwright/test';
import { expiryLabel, monthPlus } from '../src/shared/calc';

const BASE = 'http://localhost:8789';
const OWNER = { phone: '9876511111', password: 'owner-pass-1' };
const CHEMIST = { phone: '9876522222', password: 'chemist-pass-1', firm: 'Gupta Medical Store' };
const RIDER = { phone: '9876533333', name: 'Sonu' };
const SHOTS = 'test-results/shots';

let owner: Page;
let chemist: Page;
let rider: Page;
const errors: string[] = [];

async function phone(browser: Browser, who: string) {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], baseURL: BASE, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${who}: ${m.text()}`);
  });
  return page;
}

const shot = (p: Page, name: string) => p.screenshot({ path: `${SHOTS}/${name}.png` });
const toast = (p: Page, text: string | RegExp) => expect(p.locator('.toast').filter({ hasText: text })).toBeVisible();

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  owner = await phone(browser, 'owner');
  chemist = await phone(browser, 'chemist');
  rider = await phone(browser, 'rider');
});

test.afterAll(() => {
  expect(errors, errors.join('\n')).toEqual([]);
});

test('owner sets up the shop with the setup code', async () => {
  await owner.goto('/');
  await expect(owner.getByText('Set up your wholesale shop')).toBeVisible();
  await owner.getByLabel('Setup code').fill('test-setup-code');
  await owner.getByLabel('Business name').fill('Shiv Medical Agencies');
  await owner.getByLabel('Your name').fill('Ravi');
  await owner.getByLabel('Your mobile number').fill(OWNER.phone);
  await owner.getByLabel('Password').fill(OWNER.password);
  await owner.getByLabel('City').fill('Rohtak');
  await owner.getByLabel('State').selectOption('06');
  await shot(owner, 'setup');
  await owner.getByRole('button', { name: 'Start' }).click();
  await expect(owner.getByText('Printed on every bill')).toBeVisible();
  await owner.getByLabel('UPI ID').fill('shiv@upi');
  await owner.getByLabel('Drug licence no.').fill('20B-123/21B-124');
  await owner.getByRole('button', { name: 'Save settings' }).click();
  await toast(owner, 'Settings saved');
});

test('medicines come in from an Excel-style list', async () => {
  const res = await owner.request.post('/api/products/import', {
    data: {
      rows: [
        { _row: 2, name: 'Paracip 500', company: 'Cipla', salt: 'Paracetamol 500mg', pack: '10 tab', hsn: '3004', gst: '5', mrp: '30', rate: '20', scheme: '10+1', batch: 'P1', expiry: expiryLabel(monthPlus(18)), qty: '200' },
        { _row: 3, name: 'Azee 500', company: 'Cipla', salt: 'Azithromycin 500mg', pack: '3 tab', hsn: '3004', gst: '12', mrp: '150', rate: '100', batch: 'A1', expiry: expiryLabel(monthPlus(24)), qty: '50' },
        { _row: 4, name: 'Pan 40', company: 'Alkem', salt: 'Pantoprazole 40mg', pack: '15 tab', hsn: '3004', gst: '12', mrp: '200', rate: '120', batch: 'N1', expiry: expiryLabel(monthPlus(2)), qty: '10' },
      ],
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  await owner.goto('/#/products');
  await expect(owner.getByText('Paracip 500')).toBeVisible();
  await expect(owner.getByText('Azee 500')).toBeVisible();
  await shot(owner, 'stock');
});

test('a chemist signs up and waits for approval', async () => {
  await chemist.goto('/');
  await chemist.getByRole('button', { name: 'Create an account' }).click();
  await chemist.getByLabel('Shop / firm name').fill(CHEMIST.firm);
  await chemist.getByLabel('Your name').fill('Amit Gupta');
  await chemist.getByLabel('Mobile number').fill(CHEMIST.phone);
  await chemist.getByLabel('Password').fill(CHEMIST.password);
  await chemist.getByLabel('Address').fill('Shop 4, Railway Road');
  await chemist.getByLabel('City').fill('Rohtak');
  await chemist.getByLabel('State').selectOption('06');
  await chemist.getByLabel('Drug licence number').fill('RTK-20B-555');
  await chemist.getByRole('button', { name: 'Create account' }).click();
  await expect(chemist.getByText('Waiting for approval')).toBeVisible();
  await shot(chemist, 'waiting');
});

test('the owner approves the chemist', async () => {
  await owner.goto('/#/customers?status=pending');
  await owner.getByText(CHEMIST.firm).click();
  await expect(owner.getByText('Wants to order')).toBeVisible();
  await owner.getByRole('button', { name: 'Approve' }).click();
  await toast(owner, 'Customer approved');
  await shot(owner, 'customer');
});

test('the chemist finds medicines and places an order', async () => {
  await chemist.reload();
  await expect(chemist.getByText('Order by photo')).toBeVisible();
  await chemist.goto('/#/medicines');
  await chemist.getByPlaceholder(/Search/).first().fill('paracetamol');
  await chemist.getByRole('button', { name: 'Add Paracip 500' }).click();
  await chemist.getByPlaceholder(/Search/).first().fill('azee');
  await chemist.getByRole('button', { name: 'Add Azee 500' }).click();
  await shot(chemist, 'medicines');
  await chemist.goto('/#/cart');
  await expect(chemist.getByText('Paracip 500')).toBeVisible();
  await shot(chemist, 'cart');
  await chemist.getByRole('button', { name: 'Place order' }).click();
  await toast(chemist, 'Order sent to the shop');
  await expect(chemist.getByText(/Order #\d+/)).toBeVisible();
});

test('the shop accepts the order and makes the bill', async () => {
  await owner.goto('/#/orders');
  await owner.getByText(CHEMIST.firm).first().click();
  await owner.getByRole('button', { name: 'Accept' }).click();
  await owner.getByRole('button', { name: 'Make bill' }).click();
  await expect(owner.getByText(/Bill for order #\d+/)).toBeVisible();
  await expect(owner.getByText('Paracip 500').first()).toBeVisible();
  await shot(owner, 'bill-editor');
  await owner.getByRole('button', { name: /Save bill/ }).click();
  await toast(owner, /Bill INV/);
  await expect(owner.getByRole('button', { name: /Share PDF/ })).toBeVisible();
  const download = owner.waitForEvent('download');
  await owner.getByRole('button', { name: /Share PDF/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.pdf$/);
  await shot(owner, 'bill');
});

test('the owner adds a delivery person and sends the order out', async () => {
  await owner.goto('/#/staff');
  await owner.getByRole('button', { name: 'Add a person' }).click();
  await owner.getByLabel('Name').fill(RIDER.name);
  await owner.getByLabel('Mobile').fill(RIDER.phone);
  await owner.getByLabel('Work').selectOption('delivery');
  await owner.getByRole('button', { name: 'Add and get login' }).click();
  const pass = (await owner.locator('.sheet .kv .bold').nth(1).textContent())!.trim();
  expect(pass.length).toBeGreaterThan(5);
  await owner.keyboard.press('Escape');
  await owner.goto('/#/orders?tab=packed');
  await owner.getByText(CHEMIST.firm).first().click();
  await owner.getByRole('button', { name: 'Send out' }).click();
  await owner.locator('.sheet').getByLabel('Delivery person').selectOption({ label: RIDER.name });
  await owner.locator('.sheet').getByRole('button', { name: 'Send out' }).click();
  await expect(owner.getByText('On the way').first()).toBeVisible();

  await rider.goto('/');
  await rider.getByLabel('Mobile number').fill(RIDER.phone);
  await rider.getByLabel('Password').fill(pass);
  await rider.getByRole('button', { name: 'Sign in' }).click();
  await rider.getByLabel('Temporary password').fill(pass);
  await rider.getByLabel('New password').fill('rider-pass-1');
  await rider.getByRole('button', { name: 'Save password' }).click();
  await expect(rider.getByText('Deliveries')).toBeVisible();
});

test('delivery marks it delivered with cash, and the khata shows it', async () => {
  await rider.getByText(CHEMIST.firm).click();
  await expect(rider.getByRole('link', { name: 'Call' })).toBeVisible();
  await shot(rider, 'delivery');
  await rider.getByRole('button', { name: 'Delivered' }).click();
  await rider.getByLabel('Money taken ₹').fill('100');
  await rider.getByRole('button', { name: /Delivered, took/ }).click();
  await toast(rider, 'Marked delivered');

  await chemist.goto('/#/khata');
  await expect(chemist.getByText('Payment').or(chemist.getByText(/Cash/)).first()).toBeVisible();
  await shot(chemist, 'khata');
  const res = await chemist.request.get('/api/ledger');
  const l = await res.json();
  const bill = l.entries.find((e: { kind: string }) => e.kind === 'invoice');
  expect(l.balance).toBe(bill.debit - 10000);
});

test('reports open and download as Excel', async () => {
  await owner.goto('/#/reports/sales');
  await expect(owner.getByText('Top customers')).toBeVisible();
  await owner.goto('/#/reports/gst');
  await expect(owner.getByText('GST to pay')).toBeVisible();
  await shot(owner, 'gst');
  const download = owner.waitForEvent('download');
  await owner.getByRole('button', { name: 'Excel' }).click();
  expect((await download).suggestedFilename()).toMatch(/^gst-.*\.xlsx$/);
  await owner.goto('/#/reports/outstanding');
  await expect(owner.getByText(CHEMIST.firm)).toBeVisible();
  await owner.goto('/#/reports/expiry');
  await expect(owner.getByText('Pan 40')).toBeVisible();
  await owner.goto('/');
  await expect(owner.getByText('Sales today')).toBeVisible();
  await shot(owner, 'dashboard');
});
