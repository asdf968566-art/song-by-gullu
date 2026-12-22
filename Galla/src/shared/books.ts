// Works out stock, khata balances and reports from the records. Nothing here is stored: it is all derived,
// so two phones that billed without internet still agree once their records meet.
import { billProfit, istToday, paid } from './calc';
import {
  DEFAULT_CATEGORIES, DEFAULT_EXPENSES,
  type AnyRecord, type Bill, type Customer, type Expense, type Item, type Payment, type PayMode, type Purchase,
  type Return, type Settings, type StockAdj, type Supplier,
} from './types';

export const EMPTY_SETTINGS: Settings = {
  id: 'settings', kind: 'settings', updatedAt: 0, name: '', address: '', phone: '', email: '', gstin: '', state: '',
  gstMode: 'none', upi: '', prefix: '', footer: 'Thank you! Visit again.', paper: '58', taxIncl: true, roundOff: true,
  showMrp: false, lowStock: 5, categories: DEFAULT_CATEGORIES, expenseCategories: DEFAULT_EXPENSES,
};

export interface Books {
  settings: Settings;
  byId: Map<string, AnyRecord>;
  items: Item[];
  customers: Customer[];
  suppliers: Supplier[];
  bills: Bill[]; // newest first, cancelled ones too
  returns: Return[];
  payments: Payment[];
  purchases: Purchase[];
  expenses: Expense[];
  adjs: StockAdj[];
  stock: Map<string, number>;
  custBal: Map<string, number>; // + = the customer owes the shop
  suppBal: Map<string, number>; // + = the shop owes the supplier
  lastN: Map<string, number>; // highest bill / return number per series
}

const live = <T extends AnyRecord>(r: T) => !r.deleted;
const counted = (r: { cancelled?: boolean; deleted?: boolean }) => !r.cancelled && !r.deleted;
const newest = (a: { time: number }, b: { time: number }) => b.time - a.time;
const add = (m: Map<string, number>, k: string, v: number) => {
  if (k) m.set(k, Math.round(((m.get(k) ?? 0) + v) * 1000) / 1000);
};

export function buildBooks(records: Iterable<AnyRecord>): Books {
  const b: Books = {
    settings: EMPTY_SETTINGS, byId: new Map(), items: [], customers: [], suppliers: [], bills: [], returns: [],
    payments: [], purchases: [], expenses: [], adjs: [], stock: new Map(), custBal: new Map(), suppBal: new Map(), lastN: new Map(),
  };
  for (const r of records) {
    b.byId.set(r.id, r);
    if (!live(r)) continue;
    switch (r.kind) {
      case 'settings': b.settings = { ...EMPTY_SETTINGS, ...r }; break;
      case 'item': b.items.push(r); break;
      case 'customer': b.customers.push(r); break;
      case 'supplier': b.suppliers.push(r); break;
      case 'bill': b.bills.push(r); break;
      case 'return': b.returns.push(r); break;
      case 'payment': b.payments.push(r); break;
      case 'purchase': b.purchases.push(r); break;
      case 'expense': b.expenses.push(r); break;
      case 'stockadj': b.adjs.push(r); break;
    }
  }
  b.items.sort((x, y) => x.name.localeCompare(y.name));
  b.customers.sort((x, y) => x.name.localeCompare(y.name));
  b.suppliers.sort((x, y) => x.name.localeCompare(y.name));
  for (const l of [b.bills, b.returns, b.payments, b.purchases, b.expenses, b.adjs] as { time: number }[][]) l.sort(newest);

  for (const i of b.items) if (!i.noStock) add(b.stock, i.id, i.opening || 0);
  for (const c of b.customers) add(b.custBal, c.id, c.opening || 0);
  for (const s of b.suppliers) add(b.suppBal, s.id, s.opening || 0);
  for (const x of b.bills) {
    b.lastN.set(x.series, Math.max(b.lastN.get(x.series) ?? 0, x.n));
    if (!counted(x)) continue;
    for (const l of x.lines) add(b.stock, l.itemId, -l.qty);
    add(b.custBal, x.customerId, x.credit);
  }
  for (const x of b.returns) {
    b.lastN.set('R' + x.series, Math.max(b.lastN.get('R' + x.series) ?? 0, x.n));
    if (!counted(x)) continue;
    if (x.restock) for (const l of x.lines) add(b.stock, l.itemId, l.qty);
    add(b.custBal, x.customerId, -x.toKhata);
  }
  for (const x of b.purchases) {
    if (!counted(x)) continue;
    for (const l of x.lines) add(b.stock, l.itemId, l.qty);
    add(b.suppBal, x.supplierId, x.credit);
  }
  for (const x of b.payments) {
    if (!counted(x)) continue;
    if (x.party === 'customer') add(b.custBal, x.partyId, -x.amount);
    else add(b.suppBal, x.partyId, -x.amount);
  }
  for (const x of b.adjs) add(b.stock, x.itemId, x.qty);
  // Items that don't count stock never show a number.
  for (const i of b.items) if (i.noStock) b.stock.delete(i.id);
  return b;
}

export function nextNumber(b: Books, series: string, kind: 'bill' | 'return' = 'bill'): number {
  return (b.lastN.get(kind === 'bill' ? series : 'R' + series) ?? 0) + 1;
}

export function billNo(prefix: string, series: string, n: number): string {
  return `${prefix || ''}${series}-${n}`;
}

export function lowStock(b: Books): Item[] {
  return b.items.filter((i) => !i.noStock && (b.stock.get(i.id) ?? 0) <= (i.lowAt || 0));
}

// ---- history of one item / one party ----

export interface Move {
  time: number;
  date: string;
  what: string;
  ref: string;
  refId: string;
  qty: number;
}

export function itemMoves(b: Books, itemId: string): Move[] {
  const out: Move[] = [];
  for (const x of b.bills) if (counted(x)) for (const l of x.lines) if (l.itemId === itemId) out.push({ time: x.time, date: x.date, what: 'Sold', ref: x.no + (x.party ? ' · ' + x.party : ''), refId: x.id, qty: -l.qty });
  for (const x of b.returns) if (counted(x) && x.restock) for (const l of x.lines) if (l.itemId === itemId) out.push({ time: x.time, date: x.date, what: 'Returned', ref: x.no, refId: x.id, qty: l.qty });
  for (const x of b.purchases) if (counted(x)) for (const l of x.lines) if (l.itemId === itemId) out.push({ time: x.time, date: x.date, what: 'Bought', ref: x.supplier || 'Purchase', refId: x.id, qty: l.qty });
  for (const x of b.adjs) if (x.itemId === itemId) out.push({ time: x.time, date: x.date, what: 'Adjusted', ref: x.reason + (x.note ? ' · ' + x.note : ''), refId: x.id, qty: x.qty });
  return out.sort(newest);
}

export interface Entry {
  time: number;
  date: string;
  what: string;
  ref: string;
  refId: string;
  kind: string;
  plus: number; // customer: they owe more (bill on credit); supplier: shop owes more (purchase on credit)
  minus: number; // money received / paid, returns
  balance: number;
}

export function partyLedger(b: Books, party: 'customer' | 'supplier', id: string): Entry[] {
  const rows: Omit<Entry, 'balance'>[] = [];
  if (party === 'customer') {
    for (const x of b.bills) {
      if (x.customerId !== id || !counted(x)) continue;
      const got = paid(x);
      rows.push({ time: x.time, date: x.date, what: `Bill ${x.no}`, ref: got ? `Total ${x.totals.total / 100}, paid ${got / 100}` : '', refId: x.id, kind: 'bill', plus: x.credit, minus: 0 });
    }
    for (const x of b.returns) if (x.customerId === id && counted(x) && x.toKhata) rows.push({ time: x.time, date: x.date, what: `Return ${x.no}`, ref: x.reason, refId: x.id, kind: 'return', plus: 0, minus: x.toKhata });
  } else {
    for (const x of b.purchases) if (x.supplierId === id && counted(x)) rows.push({ time: x.time, date: x.date, what: `Purchase${x.billNo ? ' ' + x.billNo : ''}`, ref: x.paid ? `Total ${x.total / 100}, paid ${x.paid / 100}` : '', refId: x.id, kind: 'purchase', plus: x.credit, minus: 0 });
  }
  for (const x of b.payments) {
    if (x.party !== party || x.partyId !== id || !counted(x)) continue;
    if (x.amount >= 0) rows.push({ time: x.time, date: x.date, what: party === 'customer' ? 'Payment received' : 'Payment made', ref: `${modeName(x.mode)}${x.note ? ' · ' + x.note : ''}`, refId: x.id, kind: 'payment', plus: 0, minus: x.amount });
    else rows.push({ time: x.time, date: x.date, what: party === 'customer' ? 'Money given / added' : 'Money taken back', ref: x.note, refId: x.id, kind: 'payment', plus: -x.amount, minus: 0 });
  }
  rows.sort((a, c) => a.time - c.time);
  const p = party === 'customer' ? b.byId.get(id) as Customer | undefined : b.byId.get(id) as Supplier | undefined;
  let bal = p?.opening || 0;
  const out: Entry[] = [];
  if (bal) out.push({ time: p!.updatedAt, date: '', what: 'Old balance', ref: '', refId: '', kind: 'opening', plus: bal > 0 ? bal : 0, minus: bal < 0 ? -bal : 0, balance: bal });
  for (const r of rows) {
    bal += r.plus - r.minus;
    out.push({ ...r, balance: bal });
  }
  return out.reverse();
}

export const modeName = (m: PayMode | string) => ({ cash: 'Cash', upi: 'UPI', card: 'Card', bank: 'Bank', other: 'Other', credit: 'Udhaar' } as Record<string, string>)[m] ?? m;

// ---- reports ----

const inRange = (d: string, from: string, to: string) => d >= from && d <= to;

export interface Summary {
  bills: number;
  sales: number; // bill totals
  taxable: number;
  tax: number;
  discount: number;
  byMode: Record<string, number>; // money taken per mode on bills, plus 'credit'
  returns: number;
  refunds: number;
  received: number; // khata payments from customers
  expenses: number;
  purchases: number;
  supplierPaid: number;
  profit: number; // gross profit on bills less returned goods
  netProfit: number; // less expenses
  cashIn: number;
  cashOut: number;
}

export function summary(b: Books, from: string, to: string): Summary {
  const s: Summary = { bills: 0, sales: 0, taxable: 0, tax: 0, discount: 0, byMode: {}, returns: 0, refunds: 0, received: 0, expenses: 0, purchases: 0, supplierPaid: 0, profit: 0, netProfit: 0, cashIn: 0, cashOut: 0 };
  const mode = (m: string, v: number) => (s.byMode[m] = (s.byMode[m] ?? 0) + v);
  for (const x of b.bills) {
    if (!counted(x) || !inRange(x.date, from, to)) continue;
    s.bills++;
    s.sales += x.totals.total;
    s.taxable += x.totals.taxable;
    s.tax += x.totals.tax;
    s.discount += x.totals.discount;
    s.profit += billProfit(x);
    for (const p of x.pays) {
      mode(p.mode, p.amount);
      if (p.mode === 'cash') s.cashIn += p.amount;
    }
    if (x.credit) mode('credit', x.credit);
  }
  for (const x of b.returns) {
    if (!counted(x) || !inRange(x.date, from, to)) continue;
    s.returns += x.totals.total;
    s.taxable -= x.totals.taxable;
    s.tax -= x.totals.tax;
    const cost = x.lines.reduce((t, l) => t + Math.round(l.qty * (l.cost || 0)), 0);
    s.profit -= x.totals.taxable + x.totals.roundOff - (x.restock ? cost : 0);
    for (const p of x.refund) {
      s.refunds += p.amount;
      if (p.mode === 'cash') s.cashOut += p.amount;
    }
  }
  for (const x of b.payments) {
    if (!counted(x) || !inRange(x.date, from, to)) continue;
    if (x.party === 'customer') {
      s.received += x.amount;
      if (x.mode === 'cash') x.amount >= 0 ? (s.cashIn += x.amount) : (s.cashOut -= x.amount);
    } else {
      s.supplierPaid += x.amount;
      if (x.mode === 'cash') s.cashOut += x.amount;
    }
  }
  for (const x of b.purchases) {
    if (!counted(x) || !inRange(x.date, from, to)) continue;
    s.purchases += x.total;
    s.supplierPaid += x.paid;
    if (x.mode === 'cash') s.cashOut += x.paid;
  }
  for (const x of b.expenses) {
    if (!counted(x) || !inRange(x.date, from, to)) continue;
    s.expenses += x.amount;
    if (x.mode === 'cash') s.cashOut += x.amount;
  }
  s.netProfit = s.profit - s.expenses;
  return s;
}

export interface DayRow { date: string; bills: number; sales: number; profit: number; expenses: number }

export function byDay(b: Books, from: string, to: string): DayRow[] {
  const m = new Map<string, DayRow>();
  const row = (d: string) => m.get(d) ?? (m.set(d, { date: d, bills: 0, sales: 0, profit: 0, expenses: 0 }), m.get(d)!);
  for (const x of b.bills) if (counted(x) && inRange(x.date, from, to)) {
    const r = row(x.date);
    r.bills++;
    r.sales += x.totals.total;
    r.profit += billProfit(x);
  }
  for (const x of b.returns) if (counted(x) && inRange(x.date, from, to)) {
    const r = row(x.date);
    r.sales -= x.totals.total;
    r.profit -= x.totals.taxable - (x.restock ? x.lines.reduce((t, l) => t + Math.round(l.qty * (l.cost || 0)), 0) : 0);
  }
  for (const x of b.expenses) if (counted(x) && inRange(x.date, from, to)) row(x.date).expenses += x.amount;
  return [...m.values()].sort((a, c) => c.date.localeCompare(a.date));
}

export interface ItemRow { key: string; name: string; unit: string; qty: number; amount: number; profit: number }

export function byItem(b: Books, from: string, to: string): ItemRow[] {
  const m = new Map<string, ItemRow>();
  for (const x of b.bills) {
    if (!counted(x) || !inRange(x.date, from, to)) continue;
    const shares = x.lines.map((l) => Math.round(l.qty * l.price) - (l.disc || 0));
    const sum = shares.reduce((a, c) => a + c, 0) || 1;
    x.lines.forEach((l, i) => {
      const key = l.itemId || 'loose:' + l.name.toLowerCase();
      const r = m.get(key) ?? { key, name: l.name, unit: l.unit, qty: 0, amount: 0, profit: 0 };
      const amount = Math.round((x.totals.total * shares[i]) / sum);
      const taxable = Math.round((x.totals.taxable * shares[i]) / sum);
      r.qty = Math.round((r.qty + l.qty) * 1000) / 1000;
      r.amount += amount;
      r.profit += taxable - Math.round(l.qty * (l.cost || 0));
      m.set(key, r);
    });
  }
  return [...m.values()].sort((a, c) => c.amount - a.amount);
}

export interface PartyRow { id: string; name: string; phone: string; bills: number; amount: number }

export function byCustomer(b: Books, from: string, to: string): PartyRow[] {
  const m = new Map<string, PartyRow>();
  for (const x of b.bills) {
    if (!counted(x) || !inRange(x.date, from, to)) continue;
    const key = x.customerId || 'walkin';
    const r = m.get(key) ?? { id: x.customerId, name: x.customerId ? x.party : 'Walk-in customers', phone: x.phone, bills: 0, amount: 0 };
    r.bills++;
    r.amount += x.totals.total;
    m.set(key, r);
  }
  return [...m.values()].sort((a, c) => c.amount - a.amount);
}

export function byExpense(b: Books, from: string, to: string): { category: string; amount: number; count: number }[] {
  const m = new Map<string, { category: string; amount: number; count: number }>();
  for (const x of b.expenses) {
    if (!counted(x) || !inRange(x.date, from, to)) continue;
    const r = m.get(x.category) ?? { category: x.category, amount: 0, count: 0 };
    r.amount += x.amount;
    r.count++;
    m.set(x.category, r);
  }
  return [...m.values()].sort((a, c) => c.amount - a.amount);
}

// ---- GST ----

export interface RateRow { rate: number; taxable: number; cgst: number; sgst: number; igst: number }
export interface HsnRow { hsn: string; name: string; unit: string; qty: number; rate: number; taxable: number; cgst: number; sgst: number; igst: number; total: number }
export interface B2bRow { no: string; date: string; party: string; gstin: string; state: string; total: number; rate: number; taxable: number; cgst: number; sgst: number; igst: number }
export interface B2csRow { state: string; rate: number; taxable: number; cgst: number; sgst: number; igst: number }
export interface ItcRow { date: string; supplier: string; gstin: string; billNo: string; taxable: number; tax: number; total: number }

export interface GstReport {
  rates: RateRow[];
  hsn: HsnRow[];
  b2b: B2bRow[];
  b2cs: B2csRow[];
  notes: B2bRow[]; // returns (credit notes)
  itc: ItcRow[];
  out: { taxable: number; cgst: number; sgst: number; igst: number };
  inTax: number;
}

/** Splits a bill's GST by rate using the same line maths as the bill. */
function perRate(x: Bill | Return): Map<number, RateRow> {
  const m = new Map<number, RateRow>();
  const lines = x.lines;
  const shares = lines.map((l) => Math.max(0, Math.round(l.qty * l.price) - (l.disc || 0)));
  const sum = shares.reduce((a, c) => a + c, 0) || 1;
  let leftT = x.totals.taxable, leftC = x.totals.cgst, leftS = x.totals.sgst, leftI = x.totals.igst;
  lines.forEach((l, i) => {
    const last = i === lines.length - 1;
    const f = shares[i] / sum;
    const t = last ? leftT : Math.round(x.totals.taxable * f);
    const c = last ? leftC : Math.round(x.totals.cgst * f);
    const s = last ? leftS : Math.round(x.totals.sgst * f);
    const g = last ? leftI : Math.round(x.totals.igst * f);
    leftT -= t; leftC -= c; leftS -= s; leftI -= g;
    const r = m.get(l.gst) ?? { rate: l.gst, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    r.taxable += t; r.cgst += c; r.sgst += s; r.igst += g;
    m.set(l.gst, r);
  });
  return m;
}

export function gstReport(b: Books, from: string, to: string): GstReport {
  const rates = new Map<number, RateRow>();
  const hsn = new Map<string, HsnRow>();
  const b2b: B2bRow[] = [];
  const b2cs = new Map<string, B2csRow>();
  const notes: B2bRow[] = [];
  const out = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
  const shopState = b.settings.state;
  for (const x of b.bills) {
    if (!counted(x) || !inRange(x.date, from, to)) continue;
    const pr = perRate(x);
    for (const r of pr.values()) {
      const t = rates.get(r.rate) ?? { rate: r.rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
      t.taxable += r.taxable; t.cgst += r.cgst; t.sgst += r.sgst; t.igst += r.igst;
      rates.set(r.rate, t);
      out.taxable += r.taxable; out.cgst += r.cgst; out.sgst += r.sgst; out.igst += r.igst;
      if (x.gstin) b2b.push({ no: x.no, date: x.date, party: x.party, gstin: x.gstin, state: x.state || shopState, total: x.totals.total, ...r });
      else {
        const st = x.state || shopState;
        const k = st + '|' + r.rate;
        const c = b2cs.get(k) ?? { state: st, rate: r.rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
        c.taxable += r.taxable; c.cgst += r.cgst; c.sgst += r.sgst; c.igst += r.igst;
        b2cs.set(k, c);
      }
    }
    const shares = x.lines.map((l) => Math.max(0, Math.round(l.qty * l.price) - (l.disc || 0)));
    const sum = shares.reduce((a, c) => a + c, 0) || 1;
    x.lines.forEach((l, i) => {
      const key = (l.hsn || '-') + '|' + l.gst;
      const h = hsn.get(key) ?? { hsn: l.hsn || '', name: l.name, unit: l.unit, qty: 0, rate: l.gst, taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 };
      const f = shares[i] / sum;
      h.qty = Math.round((h.qty + l.qty) * 1000) / 1000;
      h.taxable += Math.round(x.totals.taxable * f);
      h.cgst += Math.round(x.totals.cgst * f);
      h.sgst += Math.round(x.totals.sgst * f);
      h.igst += Math.round(x.totals.igst * f);
      h.total += Math.round(x.totals.total * f);
      hsn.set(key, h);
    });
  }
  for (const x of b.returns) {
    if (!counted(x) || !inRange(x.date, from, to)) continue;
    const bill = b.byId.get(x.billId) as Bill | undefined;
    for (const r of perRate(x).values()) {
      notes.push({ no: x.no, date: x.date, party: x.party, gstin: bill?.gstin ?? '', state: bill?.state || shopState, total: x.totals.total, ...r });
      const t = rates.get(r.rate) ?? { rate: r.rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
      t.taxable -= r.taxable; t.cgst -= r.cgst; t.sgst -= r.sgst; t.igst -= r.igst;
      rates.set(r.rate, t);
      out.taxable -= r.taxable; out.cgst -= r.cgst; out.sgst -= r.sgst; out.igst -= r.igst;
    }
  }
  const itc: ItcRow[] = [];
  let inTax = 0;
  for (const x of b.purchases) {
    if (!counted(x) || !inRange(x.date, from, to) || !x.tax) continue;
    const s = b.byId.get(x.supplierId) as Supplier | undefined;
    itc.push({ date: x.date, supplier: x.supplier, gstin: s?.gstin ?? '', billNo: x.billNo, taxable: x.taxable, tax: x.tax, total: x.total });
    inTax += x.tax;
  }
  return {
    rates: [...rates.values()].sort((a, c) => a.rate - c.rate),
    hsn: [...hsn.values()].sort((a, c) => c.taxable - a.taxable),
    b2b, b2cs: [...b2cs.values()], notes, itc, out, inTax,
  };
}

// ---- day book: every rupee in and out on a day ----

export interface DayEntry { time: number; what: string; ref: string; refId: string; mode: string; inAmt: number; outAmt: number }

export function dayBook(b: Books, date: string): DayEntry[] {
  const out: DayEntry[] = [];
  for (const x of b.bills) if (counted(x) && x.date === date) {
    for (const p of x.pays) out.push({ time: x.time, what: `Bill ${x.no}`, ref: x.party, refId: x.id, mode: p.mode, inAmt: p.amount, outAmt: 0 });
    if (x.credit) out.push({ time: x.time, what: `Bill ${x.no}`, ref: x.party, refId: x.id, mode: 'credit', inAmt: x.credit, outAmt: 0 });
  }
  for (const x of b.returns) if (counted(x) && x.date === date) for (const p of x.refund) out.push({ time: x.time, what: `Return ${x.no}`, ref: x.party, refId: x.id, mode: p.mode, inAmt: 0, outAmt: p.amount });
  for (const x of b.payments) if (counted(x) && x.date === date) {
    const name = (b.byId.get(x.partyId) as Customer | undefined)?.name ?? '';
    if (x.party === 'customer') out.push({ time: x.time, what: x.amount >= 0 ? 'Payment received' : 'Money given', ref: name, refId: x.id, mode: x.mode, inAmt: Math.max(0, x.amount), outAmt: Math.max(0, -x.amount) });
    else out.push({ time: x.time, what: 'Paid supplier', ref: name, refId: x.id, mode: x.mode, inAmt: 0, outAmt: x.amount });
  }
  for (const x of b.purchases) if (counted(x) && x.date === date && x.paid) out.push({ time: x.time, what: 'Purchase', ref: x.supplier, refId: x.id, mode: x.mode, inAmt: 0, outAmt: x.paid });
  for (const x of b.expenses) if (counted(x) && x.date === date) out.push({ time: x.time, what: x.category, ref: x.note, refId: x.id, mode: x.mode, inAmt: 0, outAmt: x.amount });
  return out.sort(newest);
}

export function stockValue(b: Books) {
  let cost = 0, sale = 0, count = 0;
  for (const i of b.items) {
    if (i.noStock) continue;
    const q = b.stock.get(i.id) ?? 0;
    if (q <= 0) continue;
    count++;
    cost += Math.round(q * (i.cost || 0));
    sale += Math.round(q * (i.price || 0));
  }
  return { cost, sale, count };
}

export function totalDue(m: Map<string, number>): number {
  let s = 0;
  for (const v of m.values()) if (v > 0) s += v;
  return s;
}

export const today = () => istToday();
