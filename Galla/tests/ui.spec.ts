// The app on a Pixel 7: a shop owner sets up, bills (also without internet), a second phone and a staff phone
// sync, udhaar, payment, return, purchase, expense, reports and downloads.
import { devices, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { validGstin } from '../src/shared/calc';

const BASE = 'http://localhost:8799';
const OWNER = { phone: '9876511111', password: 'owner-pass-1' };
const STAFF = { phone: '9812300000', password: 'sonu-pass-1' };
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN = [...CHARS].map((c) => '06AAPFU0939F1Z' + c).find(validGstin)!;

test.describe.configure({ mode: 'serial' });

let ctx1: BrowserContext;
let page: Page;
const errors: string[] = [];

async function phone(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], baseURL: BASE });
  // WhatsApp links open wa.me: answer locally.
  await ctx.route('https://wa.me/**', (r) => r.fulfill({ body: 'whatsapp', contentType: 'text/plain' }));
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  p.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|ERR_INTERNET_DISCONNECTED|net::ERR/.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  return { ctx, page: p };
}

const tab = (p: Page, name: string) => p.locator('nav.tabbar').getByRole('button', { name, exact: true });
const dialog = (p: Page, name: string) => p.getByRole('dialog', { name });
const toastText = (p: Page) => p.locator('#toast');
/** Screens for a person to look at (CI keeps test-results/). */
const shot = (p: Page, name: string) => p.screenshot({ path: `test-results/screens/${name}.png` });

async function signIn(p: Page, who: { phone: string; password: string }) {
  await p.goto('/');
  await p.getByRole('tab', { name: 'Sign in' }).click();
  await p.getByLabel('Mobile number').fill(who.phone);
  await p.getByLabel('Password').fill(who.password);
  await p.getByRole('button', { name: 'Sign in', exact: true }).click();
}

async function synced(p: Page) {
  await tab(p, 'Home').click();
  await expect(p.locator('.topbar .sub')).toContainText('All saved online', { timeout: 30_000 });
}

test.beforeAll(async ({ browser }) => {
  ({ ctx: ctx1, page } = await phone(browser));
});

test('owner creates the shop and fills in its details', async () => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Galla' })).toBeVisible();
  await shot(page, '01-signup');
  await page.getByLabel('Shop name').fill('Sharma General Store');
  await page.getByLabel('Your name').fill('Ramesh Sharma');
  await page.getByLabel('Mobile number').fill('12345');
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Create my shop' }).click();
  await expect(page.locator('.error')).toContainText('10-digit');
  await page.getByLabel('Mobile number').fill(OWNER.phone);
  await page.getByRole('button', { name: 'Create my shop' }).click();

  await expect(page.getByRole('heading', { name: 'Your shop' })).toBeVisible();
  await shot(page, '02-settings');
  await expect(page.getByLabel('Shop name')).toHaveValue('Sharma General Store');
  await page.getByLabel('Address').fill('Shop 4, Main Bazaar, Rohtak');
  await page.getByLabel('UPI ID').fill('sharma@okaxis');
  await page.getByRole('tab', { name: 'Regular' }).click();
  await page.getByRole('textbox', { name: 'GSTIN' }).fill('06ABCDE1234F1Z9');
  await page.getByRole('button', { name: 'Save and add items' }).click();
  await expect(toastText(page)).toContainText('GSTIN is not valid');
  await page.getByRole('textbox', { name: 'GSTIN' }).fill(GSTIN);
  await page.getByRole('button', { name: 'Save and add items' }).click();
  await expect(page.getByRole('heading', { name: 'New item' })).toBeVisible();
});

test('owner adds two items with stock and GST', async () => {
  await page.getByLabel('Item name').fill('Soap 100g');
  await page.getByLabel('Barcode / code').fill('8901000000017');
  await page.getByLabel('Sale price ₹').fill('40');
  await page.getByLabel('Purchase price ₹').fill('30');
  await page.getByLabel('GST %').selectOption('18');
  await page.getByLabel('HSN / SAC').fill('3401');
  await page.getByLabel('Stock now').fill('20');
  await page.getByRole('button', { name: 'Add item' }).click();
  await expect(page.getByRole('heading', { name: 'Items' })).toBeVisible();

  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Item name').fill('Rice');
  await page.getByLabel('Sale price ₹').fill('60');
  await page.getByLabel('Unit').selectOption('kg');
  await page.getByLabel('Purchase price ₹').fill('50');
  await page.getByLabel('GST %').selectOption('5');
  await page.getByLabel('Stock now').fill('10');
  await page.getByLabel('Warn when stock is at').fill('8');
  await page.getByRole('button', { name: 'Add item' }).click();
  await expect(page.locator('.item').filter({ hasText: 'Rice' })).toContainText('10 kg');
  await expect(page.locator('.item').filter({ hasText: 'Soap 100g' })).toContainText('20 pcs');
  await shot(page, '03-items');
});

test('a cash bill: tiles, a scanner gun typing the barcode, change to give back', async () => {
  await tab(page, 'Bill').click();
  await expect(page.getByRole('heading', { name: 'New bill' })).toBeVisible();
  const soap = page.locator('.tile').filter({ hasText: 'Soap 100g' });
  for (let i = 0; i < 3; i++) await soap.click();
  await expect(soap.locator('.tile-n')).toHaveText('3');
  // A barcode scanner gun types the code and presses Enter.
  const search = page.getByRole('searchbox', { name: 'Item name or barcode' });
  await search.fill('8901000000017');
  await search.press('Enter');
  await expect(search).toHaveValue('');
  await page.locator('.tile').filter({ hasText: 'Rice' }).click();
  await expect(page.locator('.cartline')).toHaveCount(2);
  await expect(page.locator('.cartline').filter({ hasText: 'Soap 100g' }).locator('.qtybox span')).toHaveText('4');
  await page.locator('.chargebar').click();
  const pay = dialog(page, 'Charge ₹220');
  await expect(pay).toBeVisible();
  await expect(pay.locator('.kv')).toContainText('CGST + SGST');
  await shot(page, '04-cart');
  await pay.getByLabel('Cash received').fill('500');
  await expect(pay).toContainText('Give back ₹280');
  await shot(page, '05-charge');
  await pay.getByRole('button', { name: 'Save bill · ₹220' }).click();
  await expect(page.getByRole('heading', { name: 'Bill A-1' })).toBeVisible();
  await expect(page.locator('.note.ok')).toContainText('Bill saved');
  await expect(page.locator('.card .kv')).toContainText('₹220');
  await shot(page, '06-bill');
});

test('bill: WhatsApp, picture and PDF', async () => {
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'WhatsApp' }).click()]);
  const text = decodeURIComponent(new URL(popup.url()).searchParams.get('text') ?? '');
  expect(text).toContain('Sharma General Store');
  expect(text).toContain('*Total: ₹220.00*');
  await popup.close();
  const [png] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Picture' }).click()]);
  expect(png.suggestedFilename()).toBe('Bill-A-1.png');
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PDF' }).click()]);
  expect(pdf.suggestedFilename()).toBe('Bill-A-1.pdf');
  const head = (await (await import('node:fs/promises')).readFile(await pdf.path())).subarray(0, 5).toString();
  expect(head).toBe('%PDF-');
});

test('no internet: an udhaar bill for a new customer is saved on the phone', async () => {
  await ctx1.setOffline(true);
  await tab(page, 'Bill').click();
  await expect(page.locator('.banner')).toContainText('Offline');
  const rice = page.locator('.tile').filter({ hasText: 'Rice' });
  await rice.click();
  await rice.click();
  await page.locator('.chargebar').click();
  const pay = dialog(page, 'Charge ₹120');
  await pay.getByRole('button', { name: 'Udhaar' }).click();
  await pay.getByRole('button', { name: /Save bill/ }).click();
  await expect(toastText(page)).toContainText('Choose the customer for udhaar');
  const pick = dialog(page, 'Customer');
  await pick.getByText('New customer').click();
  await pick.getByLabel('Name').fill('Ram Kumar');
  await pick.getByLabel(/Mobile/).fill('9812345678');
  await pick.getByRole('button', { name: 'Save customer' }).click();
  await expect(pay).toContainText('Ram Kumar');
  await pay.getByLabel('Paid now (cash)').fill('20');
  await expect(pay).toContainText('Udhaar ₹100');
  await pay.getByRole('button', { name: /Save bill/ }).click();
  await expect(page.getByRole('heading', { name: 'Bill A-2' })).toBeVisible();
  await expect(page.locator('.card .kv')).toContainText('Udhaar');

  await tab(page, 'Khata').click();
  await expect(page.locator('.hero .big')).toHaveText('₹100');
  await expect(page.locator('.item').filter({ hasText: 'Ram Kumar' })).toContainText('₹100');
  await tab(page, 'Home').click();
  await expect(page.locator('.topbar .sub')).toContainText('Offline');
  await expect(page.locator('.banner')).toContainText('changes saved on this phone');
  await shot(page, '07-home-offline');
});

test('back online: the phone syncs by itself', async () => {
  await ctx1.setOffline(false);
  await synced(page);
  await expect(page.locator('.banner')).toHaveCount(0);
});

test('a second phone signs in, sees everything and bills with its own number', async ({ browser }) => {
  const two = await phone(browser);
  const p2 = two.page;
  await signIn(p2, OWNER);
  await expect(p2.locator('.topbar h1')).toHaveText('Sharma General Store');
  await synced(p2);
  await p2.getByRole('button', { name: 'Bills', exact: true }).click();
  await expect(p2.locator('.item').filter({ hasText: 'A-1' })).toBeVisible();
  await expect(p2.locator('.item').filter({ hasText: 'A-2' })).toContainText('Udhaar ₹100');
  await tab(p2, 'Items').click();
  await expect(p2.locator('.item').filter({ hasText: 'Soap 100g' })).toContainText('16 pcs');
  await expect(p2.locator('.item').filter({ hasText: 'Rice' })).toContainText('7 kg');
  await expect(p2.getByRole('button', { name: /Running low/ })).toBeVisible();

  await tab(p2, 'Bill').click();
  await p2.locator('.tile').filter({ hasText: 'Soap 100g' }).click();
  await p2.locator('.chargebar').click();
  const pay = dialog(p2, 'Charge ₹40');
  await pay.getByRole('button', { name: 'UPI', exact: true }).click();
  await expect(pay.locator('.qr svg')).toBeVisible();
  await expect(pay).toContainText('sharma@okaxis');
  await pay.getByRole('button', { name: /Save bill/ }).click();
  await expect(p2.getByRole('heading', { name: 'Bill B-1' })).toBeVisible();
  await synced(p2);
  await two.ctx.close();

  // The first phone gets it on its next sync.
  await page.reload();
  await synced(page);
  await page.getByRole('button', { name: 'Bills', exact: true }).click();
  await expect(page.locator('.item').filter({ hasText: 'B-1' })).toBeVisible();
});

test('khata: payment received brings the udhaar down, reminder on WhatsApp', async () => {
  await tab(page, 'Khata').click();
  await page.locator('.item').filter({ hasText: 'Ram Kumar' }).click();
  await expect(page.locator('.hero .big')).toHaveText('₹100');
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Remind' }).click()]);
  expect(popup.url()).toContain('wa.me/919812345678');
  const msg = new URL(popup.url()).searchParams.get('text') ?? '';
  expect(msg).toContain('Your balance at *Sharma General Store* is *₹100*');
  expect(msg).toContain('upi://pay?pa=sharma%40okaxis');
  expect(msg).toContain('am=100.00');
  await popup.close();
  await page.getByRole('button', { name: 'Got payment' }).click();
  const sheet = dialog(page, 'Payment received');
  await expect(sheet.getByLabel('Amount ₹')).toHaveValue('100');
  await sheet.getByLabel('Amount ₹').fill('60');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.hero .big')).toHaveText('₹40');
  await expect(page.locator('.item').filter({ hasText: 'Payment received' })).toContainText('−₹60');
  await shot(page, '08-khata');
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Statement' }).click()]);
  expect(pdf.suggestedFilename()).toContain('Khata-Ram_Kumar');
});

test('a return puts the item back in stock', async () => {
  await page.goto('/#/bills');
  await page.locator('.item').filter({ hasText: 'A-1' }).click();
  await page.locator('.topbar').getByRole('button', { name: 'More', exact: true }).click();
  await page.getByText('Return items').click();
  await page.getByLabel('Return quantity Soap 100g').fill('1');
  await page.getByLabel('Reason').fill('damaged');
  await expect(page.locator('.note')).toContainText('Return value ₹40');
  await page.getByRole('button', { name: 'Save return' }).click();
  await expect(page.getByRole('heading', { name: 'Return RA-1' })).toBeVisible();
  await page.goto('/#/items');
  await expect(page.locator('.item').filter({ hasText: 'Soap 100g' })).toContainText('16 pcs');
});

test('purchase from a supplier: stock goes up, the rest goes on their khata', async () => {
  await page.goto('/#/purchases/new');
  await page.getByLabel('Supplier name').fill('Gupta Traders');
  await page.getByRole('button', { name: 'Add item' }).first().click();
  const pick = dialog(page, 'Add item');
  await pick.getByRole('searchbox').fill('rice');
  await pick.locator('.item').filter({ hasText: 'Rice' }).click();
  await pick.getByRole('button', { name: 'Done' }).click();
  await page.getByLabel('Quantity Rice').fill('25');
  await page.getByLabel('Cost Rice').fill('50');
  await page.getByLabel('Paid now ₹').fill('1000');
  await expect(page.locator('.note.warn')).toContainText('₹312.50 goes on the supplier');
  await page.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByRole('heading', { name: 'Purchases' })).toBeVisible();
  await page.goto('/#/items');
  await expect(page.locator('.item').filter({ hasText: 'Rice' })).toContainText('32 kg');
  await page.goto('/#/khata?tab=suppliers');
  await expect(page.locator('.item').filter({ hasText: 'Gupta Traders' })).toContainText('₹312.50');
});

test('an expense, then reports and Excel', async () => {
  await page.goto('/#/expenses');
  await page.getByRole('button', { name: 'Add expense' }).click();
  const sheet = dialog(page, 'Add expense');
  await sheet.getByRole('button', { name: 'Electricity' }).click();
  await sheet.getByLabel('Amount ₹').fill('500');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.item').filter({ hasText: 'Electricity' })).toContainText('₹500');

  await page.goto('/#/reports');
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  const sales = page.locator('.stat').filter({ hasText: 'Sales' }).first();
  await expect(sales.locator('.value')).toHaveText('₹340'); // 220 + 120 + 40 − 40 returned
  const stat = (label: string) => page.locator('.stat').filter({ has: page.locator('.label').getByText(label, { exact: true }) }).locator('.value');
  await expect(stat('Expenses')).toHaveText('₹500');
  await shot(page, '09-reports');
  const [xlsx] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).last().click()]);
  expect(xlsx.suggestedFilename()).toMatch(/^Galla-summary-.*\.xlsx$/);
  await page.getByRole('button', { name: 'GST', exact: true }).click();
  await expect(page.locator('.stat').filter({ hasText: 'GST on sales' })).toBeVisible();
  await shot(page, '10-gst');
  const [gst] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Excel' }).last().click()]);
  expect(gst.suggestedFilename()).toMatch(/^Galla-gst-.*\.xlsx$/);
  await page.getByRole('button', { name: 'Day book', exact: true }).click();
  await expect(page.locator('.list .item').first()).toBeVisible();
  await page.getByRole('button', { name: 'Udhaar', exact: true }).click();
  await expect(stat('Customers owe you')).toHaveText('₹40');
});

test('staff login: bills from their phone, can’t open shop settings', async ({ browser }) => {
  await page.goto('/#/staff');
  await page.getByRole('button', { name: 'Add staff' }).click();
  const sheet = dialog(page, 'New staff login');
  await sheet.getByLabel('Name').fill('Sonu');
  await sheet.getByLabel('Mobile (their login)').fill(STAFF.phone);
  await sheet.getByLabel('Password').fill(STAFF.password);
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.item').filter({ hasText: 'Sonu' })).toBeVisible();
  await expect(page.locator('.item').filter({ hasText: 'Bills B-1' })).toBeVisible();

  const s = await phone(browser);
  await signIn(s.page, STAFF);
  await synced(s.page);
  await expect(s.page.locator('.topbar .sub')).toContainText('staff');
  await tab(s.page, 'More').click();
  await expect(s.page.getByText('Shop settings')).toHaveCount(0);
  await expect(s.page.getByText('Staff logins')).toHaveCount(0);
  await s.page.goto('/#/settings');
  await expect(s.page.getByText('Only the owner can change settings')).toBeVisible();
  await tab(s.page, 'Bill').click();
  await s.page.locator('.tile').filter({ hasText: 'Rice' }).click();
  await s.page.locator('.chargebar').click();
  await dialog(s.page, 'Charge ₹60').getByRole('button', { name: /Save bill/ }).click();
  await expect(s.page.getByRole('heading', { name: 'Bill C-1' })).toBeVisible();
  await expect(s.page.getByText('Cancel bill')).toHaveCount(0);
  await synced(s.page);
  await s.ctx.close();
});

test('owner edits and cancels a bill; the stock follows', async () => {
  await page.reload();
  await synced(page);
  await page.goto('/#/bills');
  await page.locator('.item').filter({ hasText: 'C-1' }).click();
  await expect(page.getByRole('heading', { name: 'Bill C-1' })).toBeVisible();
  await expect(page.locator('.topbar .sub')).toContainText('by Sonu');
  await page.locator('.topbar').getByRole('button', { name: 'More', exact: true }).click();
  await page.getByText('Edit bill').click();
  await expect(page.getByRole('heading', { name: 'Edit bill C-1' })).toBeVisible();
  await page.getByRole('button', { name: 'More Rice' }).click();
  await page.locator('.chargebar').click();
  await dialog(page, 'Charge ₹120').getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Bill C-1' })).toBeVisible();
  await expect(page.locator('.card .kv')).toContainText('₹120');
  await page.goto('/#/items');
  await expect(page.locator('.item').filter({ hasText: 'Rice' })).toContainText('30 kg');

  await page.goto('/#/bills');
  await page.locator('.item').filter({ hasText: 'C-1' }).click();
  await page.locator('.topbar').getByRole('button', { name: 'More', exact: true }).click();
  await page.getByText('Cancel bill').click();
  await dialog(page, 'Cancel bill C-1?').getByRole('button', { name: 'Cancel bill' }).click();
  await expect(page.locator('.error')).toContainText('cancelled');
  await page.goto('/#/items');
  await expect(page.locator('.item').filter({ hasText: 'Rice' })).toContainText('32 kg');
});

test('backup file, and no errors on any page', async () => {
  await page.goto('/#/backup');
  await expect(page.getByText('Everything is saved online')).toBeVisible({ timeout: 30_000 });
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download backup' }).click()]);
  const data = JSON.parse(await (await import('node:fs/promises')).readFile(await file.path(), 'utf8'));
  expect(data.app).toBe('galla');
  expect(data.records.filter((r: { kind: string }) => r.kind === 'bill').length).toBe(4);
  await page.goto('/');
  await synced(page);
  await expect(page.locator('.hero .bars .bar')).toHaveCount(7);
  await expect(page.locator('.hero .bars .fill:not(.zero)')).toHaveCount(1);
  await shot(page, '11-home');
  await tab(page, 'Bill').click();
  await shot(page, '12-new-bill');
  for (const path of ['/', '/#/printer', '/#/account', '/#/more', '/#/khata', '/#/items/import', '/#/customers/import', '/#/reports?tab=stock']) {
    await page.goto(path);
    await expect(page.locator('.topbar').first()).toBeVisible();
  }
  expect(errors).toEqual([]);
});
