// Pure checks: bill maths, GSTIN, words, expiry parsing, and push message encryption (decrypted by http_ece).
import { createECDH, randomBytes, webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { amountInWords, financialYear, line, parseExpiry, parseScheme, schemeFree, totals, validGstin } from '../src/shared/calc';
import { encrypt } from '../src/server/push';
import { b64url } from '../src/server/util';

const ece = createRequire(import.meta.url)('http_ece');

test('GST line and bill totals', () => {
  expect(line({ qty: 10, free: 1, rate: 5000, disc: 0, gst: 12 }, false)).toEqual({
    gross: 50000, discount: 0, taxable: 50000, cgst: 3000, sgst: 3000, igst: 0, tax: 6000, amount: 56000,
  });
  expect(line({ qty: 3, free: 0, rate: 3333, disc: 5, gst: 5 }, true).igst).toBe(475);
  const t = totals([{ qty: 1, free: 0, rate: 1049, disc: 0, gst: 5 }], false);
  expect([t.amount, t.total, t.roundOff]).toEqual([1101, 1100, -1]);
});

test('scheme, financial year, GSTIN, words, expiry', () => {
  expect(schemeFree(25, 10, 1)).toBe(2);
  expect(schemeFree(9, 10, 1)).toBe(0);
  expect(parseScheme('10 + 2')).toEqual([10, 2]);
  expect(financialYear('2027-03-31')).toBe('26-27');
  expect(financialYear('2027-04-01')).toBe('27-28');
  expect(validGstin('27AAPFU0939F1ZV')).toBe(true);
  expect(validGstin('27AAPFU0939F1ZX')).toBe(false);
  expect(amountInWords(12345678950)).toBe('Rupees Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine and Fifty Paise Only');
  for (const e of ['03/27', '3/2027', 'Mar-27', 'MARCH 2027', '2027-03', '31/03/2027']) expect(parseExpiry(e), e).toBe('2027-03');
  expect(parseExpiry('13/27')).toBe('');
});

test('push messages decrypt with the reference implementation', async () => {
  if (!globalThis.crypto) (globalThis as unknown as { crypto: unknown }).crypto = webcrypto;
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = randomBytes(16);
  const text = JSON.stringify({ title: 'New order #12', body: 'Gupta Medicos: 4 items', link: '#/orders/12' });
  const body = await encrypt(new TextEncoder().encode(text), b64url(ua.getPublicKey()), b64url(auth));
  const out = ece.decrypt(Buffer.from(body), { version: 'aes128gcm', privateKey: ua, authSecret: auth });
  expect(out.toString()).toBe(text);
});
