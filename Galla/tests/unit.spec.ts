// Bill maths, stock / khata books, reports, receipts: no server needed.
import { expect, test } from '@playwright/test';
import { buildBooks, byItem, dayBook, gstReport, itemMoves, lowStock, nextNumber, partyLedger, summary } from '../src/shared/books';
import {
  addDays, amountInWords, billTotals, cleanPhone, financialYear, fyStart, lineCalc, money, purchaseTotals, qtyText, splitDiscount, toPaise, validGstin,
} from '../src/shared/calc';
import { billText, escpos, receiptLines } from '../src/shared/receipt';
import { seriesName } from '../src/server/util';
import type { AnyRecord, Bill, Customer, Item, Line, Payment, Purchase, Return, Settings, StockAdj, Supplier } from '../src/shared/types';
import { EMPTY_SETTINGS } from '../src/shared/books';

const line = (p: Partial<Line>): Line => ({ itemId: '', name: 'X', unit: 'pcs', qty: 1, price: 10000, taxIncl: true, gst: 0, disc: 0, hsn: '', cost: 0, ...p });

test('GST inside the price and on top, same state and other state', () => {
  const incl = lineCalc(line({ price: 11800, gst: 18 }), false, true);
  expect(incl).toMatchObject({ taxable: 10000, tax: 1800, cgst: 900, sgst: 900, igst: 0, amount: 11800 });
  const excl = lineCalc(line({ price: 10000, gst: 18, taxIncl: false }), false, true);
  expect(excl).toMatchObject({ taxable: 10000, tax: 1800, amount: 11800 });
  const inter = lineCalc(line({ price: 10500, gst: 5 }), true, true);
  expect(inter).toMatchObject({ taxable: 10000, igst: 500, cgst: 0, sgst: 0 });
  // A shop without GST never charges it, whatever the item says.
  expect(lineCalc(line({ price: 11800, gst: 18 }), false, false)).toMatchObject({ taxable: 11800, tax: 0 });
  // Odd paise: CGST + SGST always add up to the tax.
  const odd = lineCalc(line({ price: 10001, gst: 5, taxIncl: false }), false, true);
  expect(odd.cgst + odd.sgst).toBe(odd.tax);
});

test('bill discount is split over the lines and the bill rounds to the rupee', () => {
  expect(splitDiscount([line({ price: 30000 }), line({ price: 10000 })], 1000)).toEqual([750, 250]);
  expect(splitDiscount([line({ price: 333 }), line({ price: 333 }), line({ price: 334 })], 100).reduce((a, b) => a + b, 0)).toBe(100);
  const t = billTotals([line({ qty: 2, price: 2550 }), line({ qty: 0.5, price: 3999 })], 0, false, false, true);
  expect(t.gross).toBe(5100 + 2000);
  expect(t.total).toBe(7100);
  expect(t.roundOff).toBe(0);
  const r = billTotals([line({ price: 1949 })], 0, false, false, true);
  expect(r.total).toBe(1900);
  expect(r.roundOff).toBe(-49);
  const noRound = billTotals([line({ price: 1949 })], 0, false, false, false);
  expect(noRound.total).toBe(1949);
  const d = billTotals([line({ price: 11800, gst: 18 }), line({ price: 5000 })], 1680, false, true, false);
  expect(d.discount).toBe(1680);
  expect(d.total).toBe(11800 + 5000 - 1680);
  expect(d.taxable + d.tax).toBe(d.total);
});

test('money, quantities and words', () => {
  expect(money(125050)).toBe('₹1,250.50');
  expect(money(12500000)).toBe('₹1,25,000');
  expect(money(-5000)).toBe('-₹50');
  expect(toPaise('1,250.5')).toBe(125050);
  expect(toPaise('abc')).toBeNaN();
  expect(qtyText(1 / 3)).toBe('0.333');
  expect(amountInWords(12345678)).toBe('Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six and Seventy Eight Paise Only');
  expect(amountInWords(1000000000)).toBe('Rupees One Crore Only');
  expect(purchaseTotals([{ itemId: 'a', name: 'A', unit: 'pcs', qty: 10, cost: 1000, gst: 18 }], 500)).toEqual({ taxable: 10000, tax: 1800, total: 12300 });
});

test('India helpers: GSTIN check digit, mobile numbers, financial year, bill series letters', () => {
  expect(validGstin('27AAPFU0939F1ZV')).toBe(true);
  expect(validGstin('27AAPFU0939F1ZX')).toBe(false);
  expect(validGstin('06ABCDE1234F1Z9')).toBe(false);
  expect(cleanPhone('+91 98123 45678')).toBe('9812345678');
  expect(cleanPhone('12345')).toBe('');
  expect(fyStart('2027-02-10')).toBe('2026-04-01');
  expect(financialYear('2026-04-01')).toBe('26-27');
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  expect([0, 1, 25, 26, 27, 701].map(seriesName)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'ZZ']);
});

// ---- a small shop's day ----

const T0 = Date.parse('2026-12-20T10:00:00+05:30');
const settings: Settings = { ...EMPTY_SETTINGS, name: 'Sharma Store', gstMode: 'regular', state: '06', gstin: '06AAPFU0939F1Z6', upi: 'sharma@upi', updatedAt: 1 };
const soap: Item = { id: 'soap', kind: 'item', updatedAt: 1, name: 'Soap', code: '890100', category: 'Personal care', unit: 'pcs', price: 4000, mrp: 4500, cost: 3000, gst: 18, hsn: '3401', taxIncl: true, opening: 20, lowAt: 5 };
const rice: Item = { ...soap, id: 'rice', name: 'Rice', code: '', unit: 'kg', price: 6000, cost: 5000, gst: 5, hsn: '1006', opening: 10, lowAt: 12 };
const service: Item = { ...soap, id: 'svc', name: 'Home delivery', code: '', price: 2000, cost: 0, gst: 0, opening: 0, noStock: true };
const ram: Customer = { id: 'ram', kind: 'customer', updatedAt: 1, name: 'Ram', phone: '9812345678', address: '', gstin: '', state: '', opening: 50000, limit: 0, note: '' };
const firm: Customer = { ...ram, id: 'firm', name: 'Firm Pvt Ltd', gstin: '27AAPFU0939F1ZV', state: '27', opening: 0 };
const supp: Supplier = { id: 'sup', kind: 'supplier', updatedAt: 1, name: 'Wholesaler', phone: '', address: '', gstin: '', opening: 0, note: '' };

function bill(no: string, n: number, lines: Line[], extra: Partial<Bill> = {}, interstate = false): Bill {
  const t = billTotals(lines, extra.billDisc ?? 0, interstate, true, true);
  const { perLine: _p, ...totals } = t;
  return {
    id: 'b' + no, kind: 'bill', updatedAt: 1, no, series: 'A', n, date: '2026-12-20', time: T0 + n * 60_000, customerId: '', party: '', phone: '',
    gstin: '', state: '06', lines, billDisc: 0, interstate, totals, pays: [{ mode: 'cash', amount: totals.total }], credit: 0, given: 0, note: '', ...extra,
  };
}

const L = (i: Item, qty: number): Line => ({ itemId: i.id, name: i.name, unit: i.unit, qty, price: i.price, taxIncl: true, gst: i.gst, disc: 0, hsn: i.hsn, cost: i.cost });

const b1 = bill('A-1', 1, [L(soap, 3), L(rice, 2)]); // 120 + 120 = 240 cash
const b2tot = billTotals([L(soap, 5)], 0, false, true, true).total;
const b2 = bill('A-2', 2, [L(soap, 5)], { customerId: 'ram', party: 'Ram', pays: [{ mode: 'upi', amount: 5000 }], credit: b2tot - 5000 });
const b3 = bill('A-3', 3, [L(rice, 1)], { cancelled: true });
const b4 = bill('B-1', 1, [L(soap, 1), L(service, 1)], { series: 'B', time: T0 + 4 * 60_000, customerId: 'firm', party: 'Firm Pvt Ltd', gstin: '27AAPFU0939F1ZV', state: '27' }, true);
const pay: Payment = { id: 'p1', kind: 'payment', updatedAt: 1, party: 'customer', partyId: 'ram', date: '2026-12-20', time: T0 + 10 * 60_000, amount: 10000, mode: 'cash', note: '' };
const ret: Return = {
  id: 'r1', kind: 'return', updatedAt: 1, no: 'RA-1', series: 'A', n: 1, date: '2026-12-20', time: T0 + 11 * 60_000, billId: 'bA-2', billNo: 'A-2', customerId: 'ram', party: 'Ram',
  lines: [L(soap, 1)], interstate: false, totals: { ...billTotals([L(soap, 1)], 0, false, true, true), perLine: undefined } as unknown as Return['totals'],
  refund: [], toKhata: 4000, restock: true, reason: 'damaged',
};
const purchase: Purchase = {
  id: 'pu1', kind: 'purchase', updatedAt: 1, supplierId: 'sup', supplier: 'Wholesaler', billNo: 'W-9', date: '2026-12-20', time: T0 + 12 * 60_000,
  lines: [{ itemId: 'rice', name: 'Rice', unit: 'kg', qty: 25, cost: 5000, gst: 5 }], taxable: 125000, tax: 6250, other: 0, total: 131250, paid: 31250, mode: 'cash', credit: 100000, updateCost: false, note: '',
};
const adj: StockAdj = { id: 'adj', kind: 'stockadj', updatedAt: 1, itemId: 'soap', date: '2026-12-20', time: T0 + 13 * 60_000, qty: -2, reason: 'Damaged', note: '' };
const deletedItem: Item = { ...soap, id: 'gone', name: 'Gone', deleted: true };
const all: AnyRecord[] = [settings, soap, rice, service, ram, firm, supp, b1, b2, b3, b4, pay, ret, purchase, adj, deletedItem,
  { id: 'e1', kind: 'expense', updatedAt: 1, category: 'Tea / food', amount: 3000, mode: 'cash', date: '2026-12-20', time: T0 + 14 * 60_000, note: '' }];

test('stock, khata and bill numbers come out of the records', () => {
  const b = buildBooks(all);
  expect(b.items.map((i) => i.name)).toEqual(['Home delivery', 'Rice', 'Soap']);
  // Soap: 20 − 3 − 5 − 1 + 1 (returned) − 2 (damaged) = 10. Rice: 10 − 2 + 25 = 33 (the cancelled bill doesn't count).
  expect(b.stock.get('soap')).toBe(10);
  expect(b.stock.get('rice')).toBe(33);
  expect(b.stock.has('svc')).toBe(false);
  // Ram: 500 old + (200 − 50) udhaar − 100 paid − 40 returned = 510.
  expect(b.custBal.get('ram')).toBe(50000 + 15000 - 10000 - 4000);
  expect(b.suppBal.get('sup')).toBe(100000);
  expect(nextNumber(b, 'A')).toBe(4);
  expect(nextNumber(b, 'B')).toBe(2);
  expect(nextNumber(b, 'C')).toBe(1);
  expect(nextNumber(b, 'A', 'return')).toBe(2);
  expect(lowStock(b).map((i) => i.id)).toEqual([]);
  const ledger = partyLedger(b, 'customer', 'ram');
  expect(ledger[0].balance).toBe(51000);
  expect(ledger[ledger.length - 1].what).toBe('Old balance');
  expect(itemMoves(b, 'soap').map((m) => m.qty)).toEqual([-2, 1, -1, -5, -3]);
});

test('day summary, profit, day book and GST report', () => {
  const b = buildBooks(all);
  const s = summary(b, '2026-12-20', '2026-12-20');
  expect(s.bills).toBe(3);
  expect(s.sales).toBe(24000 + 20000 + 6000);
  expect(s.byMode.credit).toBe(15000);
  expect(s.byMode.upi).toBe(5000);
  expect(s.returns).toBe(4000);
  expect(s.received).toBe(10000);
  expect(s.expenses).toBe(3000);
  expect(s.purchases).toBe(131250);
  // Cash in: bill A-1 240 + B-1 60 + khata 100 = 400. Out: purchase 312.50 + tea 30.
  expect(s.cashIn).toBe(40000);
  expect(s.cashOut).toBe(31250 + 3000);
  expect(s.netProfit).toBe(s.profit - 3000);
  const items = byItem(b, '2026-12-20', '2026-12-20');
  expect(items.find((r) => r.key === 'soap')!.qty).toBe(9);
  const book = dayBook(b, '2026-12-20');
  expect(book.filter((e) => e.mode === 'cash').reduce((a, e) => a + e.inAmt - e.outAmt, 0)).toBe(40000 - 31250 - 3000);
  const g = gstReport(b, '2026-12-20', '2026-12-20');
  expect(g.b2b.length).toBe(2); // the firm's bill: an 18% and a 0% line
  expect(g.b2b.every((r) => r.igst === r.cgst + r.sgst + r.igst && r.cgst === 0)).toBe(true);
  const r18 = g.rates.find((r) => r.rate === 18)!;
  expect(r18.taxable + r18.cgst + r18.sgst + r18.igst).toBe((3 + 5 + 1 - 1) * 4000);
  expect(g.out.taxable).toBe(g.rates.reduce((a, r) => a + r.taxable, 0));
  expect(g.itc[0].tax).toBe(6250);
  expect(g.notes.length).toBe(1);
  // The summary's GST is after returns, the same as the GST report's.
  expect(s.tax).toBe(g.out.cgst + g.out.sgst + g.out.igst);
  expect(s.taxable).toBe(g.out.taxable);
});

test('printed bill fits the paper, ESC/POS bytes and WhatsApp text', () => {
  const lines = receiptLines(b2, settings, { width: 32, balance: 51000, upiLink: 'upi://pay?pa=sharma@upi' });
  for (const l of lines) expect(l.text.length, l.text).toBeLessThanOrEqual(32);
  const text = lines.map((l) => l.text).join('\n');
  expect(text).toContain('TAX INVOICE');
  expect(text).toContain('Sharma Store');
  expect(text).toContain('A-2');
  const bytes = escpos(lines, { qr: 'upi://pay?pa=sharma@upi', cut: true });
  expect([...bytes.slice(0, 2)]).toEqual([0x1b, 0x40]);
  expect([...bytes.slice(-4)]).toEqual([0x1d, 0x56, 0x42, 0x00]);
  const wa = billText(b2, settings, 51000, 'upi://pay?pa=sharma@upi');
  expect(wa).toContain('*Total: ₹200.00*');
  expect(wa).toContain('Udhaar: ₹150.00');
  expect(wa).toContain('Pay by UPI');
  const comp = receiptLines(b1, { ...settings, gstMode: 'composition' }, { width: 48 }).map((l) => l.text).join('\n');
  expect(comp).toContain('BILL OF SUPPLY');
});
