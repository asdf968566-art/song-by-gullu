// Bill maths shared by the server (which decides) and the web app (which shows estimates).
// All money is in paise (integers).

export interface LineIn {
  qty: number;   // billed packs
  free: number;  // free packs (scheme)
  rate: number;  // paise per pack, without GST
  disc: number;  // % discount on the rate
  gst: number;   // GST %
}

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

export function line(l: LineIn, interstate: boolean): LineOut {
  const gross = Math.round(l.qty * l.rate);
  const discount = Math.round((gross * (l.disc || 0)) / 100);
  const taxable = gross - discount;
  let cgst = 0, sgst = 0, igst = 0;
  if (interstate) igst = Math.round((taxable * l.gst) / 100);
  else {
    cgst = Math.round((taxable * l.gst) / 200);
    sgst = cgst;
  }
  const tax = cgst + sgst + igst;
  return { gross, discount, taxable, cgst, sgst, igst, tax, amount: taxable + tax };
}

export interface Totals extends LineOut {
  roundOff: number;
  total: number;
}

export function totals(lines: LineIn[], interstate: boolean): Totals {
  const t: LineOut = { gross: 0, discount: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0, amount: 0 };
  for (const l of lines) {
    const o = line(l, interstate);
    for (const k of Object.keys(t) as (keyof LineOut)[]) t[k] += o[k];
  }
  const total = Math.round(t.amount / 100) * 100;
  return { ...t, roundOff: total - t.amount, total };
}

/** Free packs for a scheme like 10 + 1. */
export function schemeFree(qty: number, buy: number, free: number): number {
  if (!buy || !free || qty < buy) return 0;
  return Math.floor(qty / buy) * free;
}

/** "26-27" for any date from 1 Apr 2026 to 31 Mar 2027. */
export function financialYear(date: string): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  const two = (n: number) => String(n % 100).padStart(2, '0');
  return `${two(start)}-${two(start + 1)}`;
}

export function rupees(paise: number, symbol = true): string {
  const neg = paise < 0;
  const v = Math.abs(paise) / 100;
  const s = v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (neg ? '-' : '') + (symbol ? '₹' : '') + s;
}

/** Rupees typed by a person ("1,250.5") to paise. NaN when it isn't a number. */
export function toPaise(text: string | number): number {
  if (typeof text === 'number') return Math.round(text * 100);
  const t = String(text).replace(/[₹,\s]/g, '');
  if (t === '') return 0;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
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

/** 'YYYY-MM' of today + months (IST). */
export function monthPlus(months: number, from = istToday()): string {
  const y = Number(from.slice(0, 4));
  const m = Number(from.slice(5, 7)) - 1 + months;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12 + 1;
  return `${yy}-${String(mm).padStart(2, '0')}`;
}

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

/** "2027-03" → "03/27", the way strips print it. */
export function expiryLabel(e: string): string {
  if (!e) return '';
  return `${e.slice(5, 7)}/${e.slice(2, 4)}`;
}

/** Expiry typed as 03/27, 3/2027, 2027-03, Mar-27 or an Excel date → 'YYYY-MM' ('' when unknown). */
export function parseExpiry(v: unknown): string {
  if (v == null || v === '') return '';
  if (v instanceof Date && !isNaN(v.getTime())) {
    return `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}`;
  m = s.match(/^(?:\d{1,2}[-/.])?(\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    const y = m[2].length === 2 ? '20' + m[2] : m[2];
    const mon = Number(m[1]);
    if (mon >= 1 && mon <= 12) return `${y}-${String(mon).padStart(2, '0')}`;
  }
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  m = s.toLowerCase().match(/^([a-z]{3})[a-z]*[-/ .']*(\d{2}|\d{4})$/);
  if (m && months.includes(m[1])) {
    const y = m[2].length === 2 ? '20' + m[2] : m[2];
    return `${y}-${String(months.indexOf(m[1]) + 1).padStart(2, '0')}`;
  }
  // Excel serial date number
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400_000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  return '';
}

/** "10+1", "10 + 1", "10:1" → [10, 1]. */
export function parseScheme(v: unknown): [number, number] {
  const m = String(v ?? '').match(/(\d+)\s*[+:/]\s*(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : [0, 0];
}

export const ORDER_STATUS: Record<string, string> = {
  placed: 'Placed',
  confirmed: 'Confirmed',
  packed: 'Packed',
  out: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

export const KINDS: Record<string, string> = {
  chemist: 'Chemist / Medical store',
  hospital: 'Hospital',
  clinic: 'Clinic',
  doctor: 'Doctor',
};
