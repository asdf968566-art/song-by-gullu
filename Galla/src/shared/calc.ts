// Bill maths and small helpers shared by the app and the tests. Money is in paise (integers).
import type { Bill, Line, PurchaseLine, Totals } from './types';

export interface LineOut {
  gross: number;
  discount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  tax: number;
  amount: number;
}

/** One bill line. `extraDisc` is this line's part of the bill discount; `gstOn` is false for shops without GST. */
export function lineCalc(l: Line, interstate: boolean, gstOn: boolean, extraDisc = 0): LineOut {
  const gross = Math.round(l.qty * l.price);
  const discount = Math.min(gross, Math.max(0, Math.round(l.disc || 0)) + extraDisc);
  const net = gross - discount;
  const rate = gstOn ? l.gst || 0 : 0;
  let taxable: number;
  let tax: number;
  if (l.taxIncl) {
    taxable = Math.round((net * 100) / (100 + rate));
    tax = net - taxable;
  } else {
    taxable = net;
    tax = Math.round((net * rate) / 100);
  }
  let cgst = 0, sgst = 0, igst = 0;
  if (interstate) igst = tax;
  else {
    cgst = Math.round(tax / 2);
    sgst = tax - cgst;
  }
  return { gross, discount, taxable, cgst, sgst, igst, tax, amount: taxable + tax };
}

/** Splits a bill discount over the lines by their value (the last line takes what rounding leaves). */
export function splitDiscount(lines: Line[], billDisc: number): number[] {
  const base = lines.map((l) => Math.max(0, Math.round(l.qty * l.price) - Math.round(l.disc || 0)));
  const sum = base.reduce((a, b) => a + b, 0);
  const d = Math.min(Math.max(0, Math.round(billDisc || 0)), sum);
  if (!d || !sum) return lines.map(() => 0);
  let left = d;
  return base.map((b, i) => {
    if (i === base.length - 1) return left;
    const part = Math.floor((d * b) / sum);
    left -= part;
    return part;
  });
}

export function billTotals(lines: Line[], billDisc: number, interstate: boolean, gstOn: boolean, roundOff: boolean): Totals & { perLine: LineOut[] } {
  const shares = splitDiscount(lines, billDisc);
  const t: Totals = { items: lines.length, qty: 0, gross: 0, discount: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0, roundOff: 0, total: 0 };
  const perLine: LineOut[] = [];
  lines.forEach((l, i) => {
    const o = lineCalc(l, interstate, gstOn, shares[i]);
    perLine.push(o);
    t.qty += l.qty;
    t.gross += o.gross;
    t.discount += o.discount;
    t.taxable += o.taxable;
    t.cgst += o.cgst;
    t.sgst += o.sgst;
    t.igst += o.igst;
    t.tax += o.tax;
  });
  t.qty = Math.round(t.qty * 1000) / 1000;
  const amount = t.taxable + t.tax;
  t.total = roundOff ? Math.round(amount / 100) * 100 : amount;
  t.roundOff = t.total - amount;
  return { ...t, perLine };
}

export function purchaseTotals(lines: PurchaseLine[], other: number) {
  let taxable = 0, tax = 0;
  for (const l of lines) {
    const v = Math.round(l.qty * l.cost);
    taxable += v;
    tax += Math.round((v * (l.gst || 0)) / 100);
  }
  return { taxable, tax, total: taxable + tax + Math.round(other || 0) };
}

/** Profit of a bill: what it brought in without GST, less what the goods cost. */
export function billProfit(b: Bill): number {
  const cost = b.lines.reduce((s, l) => s + Math.round(l.qty * (l.cost || 0)), 0);
  return b.totals.taxable + b.totals.roundOff - cost;
}

export function paid(b: { pays: { amount: number }[] }): number {
  return b.pays.reduce((s, p) => s + p.amount, 0);
}

// ---- money and numbers ----

export function rupees(paise: number, symbol = true): string {
  const neg = paise < 0;
  const v = Math.abs(paise) / 100;
  const s = v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (neg ? '-' : '') + (symbol ? '₹' : '') + s;
}

/** "₹1,250" when there are no paise, else "₹1,250.50". */
export function money(paise: number): string {
  const r = rupees(paise);
  return r.endsWith('.00') ? r.slice(0, -3) : r;
}

/** Rupees typed by a person ("1,250.5") to paise. NaN when it isn't a number. */
export function toPaise(text: string | number): number {
  if (typeof text === 'number') return Math.round(text * 100);
  const t = String(text).replace(/[₹,\s]/g, '');
  if (t === '') return 0;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

/** Paise to the text people type in a rupee box ("1250.5"). */
export function rupeeInput(paise: number): string {
  if (!paise) return '';
  const v = paise / 100;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

/** 1.5 → "1.5", 2 → "2", 0.333333 → "0.333". */
export function qtyText(q: number): string {
  return String(Math.round(q * 1000) / 1000);
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function upTo99(n: number): string {
  if (n < 20) return ONES[n];
  return (TENS[Math.floor(n / 10)] + ' ' + ONES[n % 10]).trim();
}

function upTo999(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? ONES[h] + ' Hundred' : '', r ? upTo99(r) : ''].filter(Boolean).join(' ');
}

/** Indian numbering: 1,23,45,678 = One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight. */
export function numberInWords(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (crore) parts.push(numberInWords(crore) + ' Crore');
  if (lakh) parts.push(upTo99(lakh) + ' Lakh');
  if (thousand) parts.push(upTo99(thousand) + ' Thousand');
  if (n) parts.push(upTo999(n));
  return parts.join(' ');
}

export function amountInWords(paise: number): string {
  const r = Math.floor(Math.abs(paise) / 100);
  const p = Math.abs(paise) % 100;
  return 'Rupees ' + numberInWords(r) + (p ? ' and ' + upTo99(p) + ' Paise' : '') + ' Only';
}

// ---- India ----

export const STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Format and check digit of a GSTIN. */
export function validGstin(g: string): boolean {
  g = g.toUpperCase();
  if (!GSTIN_RE.test(g)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(g[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36] === g[14];
}

/** Indian mobile number as 10 digits, or '' when it isn't one. */
export function cleanPhone(p: string): string {
  const d = String(p || '').replace(/\D/g, '');
  const ten = d.length > 10 ? d.slice(-10) : d;
  return /^[6-9][0-9]{9}$/.test(ten) ? ten : '';
}

// ---- dates (India time) ----

export function istToday(now = Date.now()): string {
  return new Date(now + 5.5 * 3600_000).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400_000);
}

export function monthStart(date: string): string {
  return date.slice(0, 8) + '01';
}

/** First day of the financial year (1 April) for a date. */
export function fyStart(date: string): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  return `${m >= 4 ? y : y - 1}-04-01`;
}

/** "26-27" for any date from 1 Apr 2026 to 31 Mar 2027. */
export function financialYear(date: string): string {
  const start = Number(fyStart(date).slice(0, 4));
  const two = (n: number) => String(n % 100).padStart(2, '0');
  return `${two(start)}-${two(start + 1)}`;
}

// ---- ids ----

const ID_CHARS = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Time-ordered random id, e.g. "mbx3k2a9-7f3kq0p1". */
export function newId(t = Date.now()): string {
  const r = crypto.getRandomValues(new Uint8Array(8));
  let s = '';
  for (const b of r) s += ID_CHARS[b % 36];
  return t.toString(36) + '-' + s;
}

/** Search helper: every typed word must be in the text (case and spaces ignored). */
export function matches(text: string, query: string): boolean {
  const t = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => t.includes(w));
}
