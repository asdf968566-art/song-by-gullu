// Khata (ledger), payments, returns / credit notes.
import type { Hono } from 'hono';
import { financialYear, istToday, line, daysBetween, parseExpiry, rupees } from '../../shared/calc';
import { buyer, isStaff, me, owner, staff } from '../auth';
import { customerUserIds, notify, staffIds } from '../push';
import {
  audit, body, business, date, db, fail, int, need, now, num, oneOf, randomToken, saveFile, str, type C, type Env, type Vars,
} from '../util';
import { restock } from './catalog';

type App = Hono<{ Bindings: Env; Variables: Vars }>;

export interface Entry {
  date: string;
  kind: 'opening' | 'invoice' | 'payment' | 'credit';
  id: number;
  ref: string;
  debit: number;
  credit: number;
  balance: number;
  due_date?: string;
  note?: string;
}

interface LedgerData {
  opening: number;
  creditLimit: number;
  invoices: { id: number; no: string; date: string; due_date: string; total: number }[];
  payments: { id: number; date: string; amount: number; mode: string; ref: string }[];
  credits: { id: number; credit_no: string; credit_date: string; total: number }[];
  claimed: number;
}

/** Khata from a customer's bills, payments and credit notes (oldest bills are paid first). */
export function computeLedger(d: LedgerData) {
  const entries: Entry[] = [];
  if (d.opening) {
    entries.push({ date: '', kind: 'opening', id: 0, ref: 'Opening balance', debit: Math.max(d.opening, 0), credit: Math.max(-d.opening, 0), balance: 0 });
  }
  for (const i of d.invoices) entries.push({ date: i.date, kind: 'invoice', id: i.id, ref: i.no, debit: i.total, credit: 0, balance: 0, due_date: i.due_date });
  for (const p of d.payments) entries.push({ date: p.date, kind: 'payment', id: p.id, ref: `Payment (${p.mode.toUpperCase()})${p.ref ? ' ' + p.ref : ''}`, debit: 0, credit: p.amount, balance: 0 });
  for (const r of d.credits) entries.push({ date: r.credit_date, kind: 'credit', id: r.id, ref: `Credit note ${r.credit_no}`, debit: 0, credit: r.total, balance: 0 });
  const order = { opening: 0, invoice: 1, credit: 2, payment: 3 };
  entries.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind] || a.id - b.id);
  let bal = 0;
  for (const e of entries) {
    bal += e.debit - e.credit;
    e.balance = bal;
  }
  let paid = entries.reduce((s, e) => s + e.credit, 0);
  const today = istToday();
  const unpaid: { id: number; no: string; date: string; due_date: string; total: number; due: number; days: number }[] = [];
  const aging = { d30: 0, d60: 0, d90: 0, older: 0 };
  let overdue = 0;
  for (const e of entries.filter((x) => x.debit > 0)) {
    const use = Math.min(paid, e.debit);
    paid -= use;
    const due = e.debit - use;
    if (!due) continue;
    const days = e.date ? daysBetween(e.date, today) : 999;
    if (e.kind === 'invoice') unpaid.push({ id: e.id, no: e.ref, date: e.date, due_date: e.due_date!, total: e.debit, due, days });
    if (days <= 30) aging.d30 += due;
    else if (days <= 60) aging.d60 += due;
    else if (days <= 90) aging.d90 += due;
    else aging.older += due;
    if (e.kind === 'opening' || (e.due_date && e.due_date < today)) overdue += due;
  }
  return { balance: bal, overdue, aging, unpaid, entries, claimed: d.claimed, credit_limit: d.creditLimit };
}

export async function ledger(c: C | { env: Env }, customerId: number) {
  const cu = await db(c).one<{ opening_balance: number; credit_limit: number }>(
    'SELECT opening_balance, credit_limit FROM customers WHERE id = ?', customerId);
  if (!cu) fail('Customer not found', 404);
  const [invoices, payments, credits, claimed] = await Promise.all([
    db(c).all<LedgerData['invoices'][number]>(
      "SELECT id, no, date, due_date, total FROM invoices WHERE customer_id = ? AND status = 'active' ORDER BY date, id", customerId),
    db(c).all<LedgerData['payments'][number]>(
      "SELECT id, date, amount, mode, ref FROM payments WHERE customer_id = ? AND status = 'confirmed' ORDER BY date, id", customerId),
    db(c).all<LedgerData['credits'][number]>(
      "SELECT id, credit_no, credit_date, total FROM returns WHERE customer_id = ? AND status = 'approved' ORDER BY credit_date, id", customerId),
    db(c).one<{ s: number }>("SELECT IFNULL(SUM(amount), 0) AS s FROM payments WHERE customer_id = ? AND status = 'claimed'", customerId),
  ]);
  return computeLedger({ opening: cu!.opening_balance, creditLimit: cu!.credit_limit, invoices, payments, credits, claimed: claimed?.s ?? 0 });
}

/** Every customer's khata from five queries (outstanding report). */
export async function allLedgers(c: C) {
  const [customers, invoices, payments, credits, claimed] = await Promise.all([
    db(c).all<{ id: number; firm: string; city: string; phone: string; opening_balance: number; credit_limit: number; status: string }>(
      'SELECT id, firm, city, phone, opening_balance, credit_limit, status FROM customers'),
    db(c).all<LedgerData['invoices'][number] & { customer_id: number }>(
      "SELECT id, customer_id, no, date, due_date, total FROM invoices WHERE status = 'active'"),
    db(c).all<LedgerData['payments'][number] & { customer_id: number }>(
      "SELECT id, customer_id, date, amount, mode, ref FROM payments WHERE status = 'confirmed'"),
    db(c).all<LedgerData['credits'][number] & { customer_id: number }>(
      "SELECT id, customer_id, credit_no, credit_date, total FROM returns WHERE status = 'approved'"),
    db(c).all<{ customer_id: number; s: number }>("SELECT customer_id, SUM(amount) AS s FROM payments WHERE status = 'claimed' GROUP BY customer_id"),
  ]);
  const group = <T extends { customer_id: number }>(rows: T[]) => {
    const m = new Map<number, T[]>();
    for (const r of rows) m.set(r.customer_id, [...(m.get(r.customer_id) ?? []), r]);
    return m;
  };
  const gi = group(invoices), gp = group(payments), gc = group(credits);
  const gcl = new Map(claimed.map((x) => [x.customer_id, x.s]));
  return customers.map((cu) => {
    const l = computeLedger({
      opening: cu.opening_balance, creditLimit: cu.credit_limit, invoices: gi.get(cu.id) ?? [], payments: gp.get(cu.id) ?? [],
      credits: gc.get(cu.id) ?? [], claimed: gcl.get(cu.id) ?? 0,
    });
    const lastPay = (gp.get(cu.id) ?? []).reduce((m, p) => (p.date > m ? p.date : m), '');
    return { ...cu, balance: l.balance, overdue: l.overdue, aging: l.aging, claimed: l.claimed, last_payment: lastPay,
      oldest_due: l.unpaid[0]?.date ?? '' };
  });
}

/** Balance of every customer in one query (customers list, outstanding report). */
export async function balances(c: C): Promise<Map<number, number>> {
  const rows = await db(c).all<{ id: number; balance: number }>(
    `SELECT cu.id, cu.opening_balance
       + IFNULL((SELECT SUM(total) FROM invoices WHERE customer_id = cu.id AND status = 'active'), 0)
       - IFNULL((SELECT SUM(amount) FROM payments WHERE customer_id = cu.id AND status = 'confirmed'), 0)
       - IFNULL((SELECT SUM(total) FROM returns WHERE customer_id = cu.id AND status = 'approved'), 0) AS balance
     FROM customers cu`);
  return new Map(rows.map((r) => [r.id, r.balance]));
}

const MODES = ['cash', 'upi', 'cheque', 'bank', 'other'] as const;
const REASONS = ['expiry', 'breakage', 'wrong', 'other'] as const;

export default function moneyRoutes(app: App) {
  app.get('/api/ledger', async (c) => {
    const u = buyer(c);
    return c.json(await ledger(c, u.customer_id!));
  });

  app.get('/api/customers/:id/ledger', async (c) => {
    const u = me(c);
    if (u.role === 'customer' || (u.role === 'delivery' && !(await db(c).one(
      "SELECT id FROM orders WHERE customer_id = ? AND delivery_user = ? AND status IN ('packed', 'out', 'delivered') LIMIT 1",
      Number(c.req.param('id')), u.id)))) fail('Not allowed', 403);
    return c.json(await ledger(c, Number(c.req.param('id'))));
  });

  /** The customer says "I paid ₹X by UPI": the shop checks and confirms it. */
  app.post('/api/payments/claim', async (c) => {
    const u = buyer(c);
    const b = await body(c);
    const amount = int(b.amount, 'Amount', 100, 1e11);
    const proof = b.proof ? await saveFile(c, b.proof, 'payment', u.id) : null;
    const r = await db(c).run(
      `INSERT INTO payments (customer_id, amount, mode, ref, date, status, note, proof_file, user_id, created_at)
       VALUES (?, ?, ?, ?, ?, 'claimed', ?, ?, ?, ?)`,
      u.customer_id, amount, oneOf(b.mode ?? 'upi', MODES, 'Mode'), str(b.ref, 60, 'UTR / reference'), istToday(),
      str(b.note, 200, 'Note'), proof, u.id, now());
    const firm = await db(c).one<{ firm: string }>('SELECT firm FROM customers WHERE id = ?', u.customer_id);
    await notify(c, await staffIds(c), 'Payment to check', `${firm?.firm}: ${rupees(amount)}`, '#/payments');
    return c.json({ id: Number(r.meta.last_row_id) });
  });

  /** The shop records money received (cash at the counter, cheque, bank transfer…). */
  app.post('/api/payments', async (c) => {
    const u = me(c);
    if (!isStaff(u) && u.role !== 'delivery') fail('Not allowed', 403);
    const b = await body(c);
    const customerId = int(b.customer_id, 'customer');
    if (u.role === 'delivery' && !(await db(c).one(
      "SELECT id FROM orders WHERE customer_id = ? AND delivery_user = ? AND status IN ('packed', 'out', 'delivered') LIMIT 1",
      customerId, u.id))) fail('Not allowed', 403);
    const amount = int(b.amount, 'Amount', 1, 1e11);
    const r = await db(c).run(
      `INSERT INTO payments (customer_id, amount, mode, ref, date, status, note, user_id, created_at)
       VALUES (?, ?, ?, ?, ?, 'confirmed', ?, ?, ?)`,
      customerId, amount, oneOf(b.mode, MODES, 'Mode'), str(b.ref, 60, 'Reference'), b.date ? date(b.date) : istToday(),
      str(b.note, 200, 'Note'), u.id, now());
    await audit(c, 'payment add', { customerId, amount, mode: b.mode });
    await notify(c, await customerUserIds(c, customerId), 'Payment received', `${rupees(amount)} received. Thank you!`, '#/khata');
    return c.json({ id: Number(r.meta.last_row_id) });
  });

  app.get('/api/payments', async (c) => {
    const u = me(c);
    const where: string[] = [];
    const ps: (string | number)[] = [];
    if (u.role === 'customer') {
      where.push('p.customer_id = ?');
      ps.push(u.customer_id!);
    } else if (u.role === 'delivery') {
      where.push('p.user_id = ?');
      ps.push(u.id);
    } else {
      if (c.req.query('customer_id')) {
        where.push('p.customer_id = ?');
        ps.push(Number(c.req.query('customer_id')));
      }
      if (c.req.query('status')) {
        where.push('p.status = ?');
        ps.push(c.req.query('status')!);
      }
    }
    if (c.req.query('from')) {
      where.push('p.date >= ?');
      ps.push(date(c.req.query('from')));
    }
    if (c.req.query('to')) {
      where.push('p.date <= ?');
      ps.push(date(c.req.query('to')));
    }
    const rows = await db(c).all(
      `SELECT p.*, cu.firm, u.name AS by_name FROM payments p JOIN customers cu ON cu.id = p.customer_id
         LEFT JOIN users u ON u.id = p.user_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.id DESC LIMIT 300`, ...ps);
    return c.json({ items: rows });
  });

  app.post('/api/payments/:id/:action{confirm|reject}', async (c) => {
    staff(c);
    const id = Number(c.req.param('id'));
    const action = c.req.param('action');
    const p = await db(c).one<{ customer_id: number; amount: number; status: string }>(
      'SELECT customer_id, amount, status FROM payments WHERE id = ?', id);
    if (!p) fail('Payment not found', 404);
    if (action === 'confirm' && p!.status !== 'claimed') fail('This payment is already checked');
    if (action === 'reject' && p!.status === 'rejected') fail('Already removed');
    if (action === 'reject' && p!.status === 'confirmed') owner(c);
    const b = await body(c).catch(() => ({} as Record<string, unknown>));
    await db(c).run('UPDATE payments SET status = ?, note = CASE WHEN ? != \'\' THEN ? ELSE note END WHERE id = ?',
      action === 'confirm' ? 'confirmed' : 'rejected', str(b.note, 200), str(b.note, 200), id);
    await audit(c, 'payment ' + action, { id, amount: p!.amount });
    await notify(c, await customerUserIds(c, p!.customer_id),
      action === 'confirm' ? 'Payment received' : 'Payment not found',
      action === 'confirm' ? `${rupees(p!.amount)} received. Thank you!`
        : `We could not find your payment of ${rupees(p!.amount)}. Please call the shop.`, '#/khata');
    return c.json({ ok: true });
  });

  // ---- returns (expiry / breakage / wrong item) → credit note ----

  app.post('/api/returns', async (c) => {
    const u = me(c);
    const b = await body<{ customer_id?: number; reason?: string; note?: string; items?: Record<string, unknown>[] }>(c);
    let customerId: number;
    if (isStaff(u)) customerId = int(b.customer_id, 'customer');
    else customerId = buyer(c).customer_id!;
    const items = Array.isArray(b.items) ? b.items.slice(0, 100) : [];
    if (!items.length) fail('Add at least one medicine to return');
    const ids = [...new Set(items.map((i) => int(i.product_id, 'product')))];
    const products = new Map((await db(c).all<{ id: number; name: string; pack: string; rate: number; gst: number }>(
      `SELECT id, name, pack, rate, gst FROM products WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)).map((p) => [p.id, p]));
    const uid = randomToken(12);
    const t = now();
    const statements = [db(c).stmt(
      'INSERT INTO returns (uid, customer_id, reason, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      uid, customerId, oneOf(b.reason, REASONS, 'Reason'), str(b.note, 500, 'Note'), t, t)];
    for (const i of items) {
      const p = products.get(Number(i.product_id));
      if (!p) fail('Medicine not found');
      const expiry = parseExpiry(i.expiry);
      statements.push(db(c).stmt(
        `INSERT INTO return_items (return_id, product_id, name, batch, expiry, qty, rate, gst)
         VALUES ((SELECT id FROM returns WHERE uid = ?), ?, ?, ?, ?, ?, ?, ?)`,
        uid, p!.id, `${p!.name}${p!.pack ? ' ' + p!.pack : ''}`, str(i.batch, 30, 'Batch').toUpperCase(), expiry,
        int(i.qty, 'Quantity', 1, 100000), p!.rate, p!.gst));
    }
    await db(c).batch(statements);
    const r = await db(c).one<{ id: number }>('SELECT id FROM returns WHERE uid = ?', uid);
    if (!isStaff(u)) {
      const firm = await db(c).one<{ firm: string }>('SELECT firm FROM customers WHERE id = ?', customerId);
      await notify(c, await staffIds(c), 'Return request', `${firm?.firm}: ${items.length} item(s)`, `#/returns/${r!.id}`);
    }
    return c.json({ id: r!.id });
  });

  app.get('/api/returns', async (c) => {
    const u = me(c);
    const where: string[] = [];
    const ps: (string | number)[] = [];
    if (u.role === 'customer') {
      where.push('r.customer_id = ?');
      ps.push(u.customer_id!);
    } else {
      staff(c);
      if (c.req.query('status')) {
        where.push('r.status = ?');
        ps.push(c.req.query('status')!);
      }
      if (c.req.query('customer_id')) {
        where.push('r.customer_id = ?');
        ps.push(Number(c.req.query('customer_id')));
      }
    }
    const rows = await db(c).all(
      `SELECT r.*, cu.firm, (SELECT COUNT(*) FROM return_items WHERE return_id = r.id) AS items
         FROM returns r JOIN customers cu ON cu.id = r.customer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.id DESC LIMIT 200`, ...ps);
    return c.json({ items: rows });
  });

  app.get('/api/returns/:id', async (c) => {
    const u = me(c);
    const r = await db(c).one<Record<string, unknown>>(
      'SELECT r.*, cu.firm, cu.gstin, cu.address, cu.city, cu.state_code, cu.dl_no FROM returns r JOIN customers cu ON cu.id = r.customer_id WHERE r.id = ?',
      Number(c.req.param('id')));
    if (!r || (u.role === 'customer' && r.customer_id !== u.customer_id) || u.role === 'delivery') fail('Not found', 404);
    const items = await db(c).all('SELECT * FROM return_items WHERE return_id = ? ORDER BY id', Number(c.req.param('id')));
    return c.json({ ...r, lines: items, business: await business(c) });
  });

  /** Approve: the shop sets each line's quantity and rate; a credit note is made and good stock goes back. */
  app.post('/api/returns/:id/approve', async (c) => {
    staff(c);
    const id = Number(c.req.param('id'));
    const b = await body<{ items?: Record<string, unknown>[]; reply?: string }>(c);
    const r = await db(c).one<{ customer_id: number; status: string }>('SELECT customer_id, status FROM returns WHERE id = ?', id);
    if (!r) fail('Return not found', 404);
    if (r!.status !== 'requested') fail('This return is already done');
    const have = await db(c).all<{ id: number; product_id: number; batch: string; expiry: string; qty: number; rate: number; gst: number }>(
      'SELECT * FROM return_items WHERE return_id = ?', id);
    const set = new Map((b.items ?? []).map((i) => [Number(i.id), i]));
    const biz = await business(c);
    const cu = await db(c).one<{ state_code: string; gstin: string }>('SELECT state_code, gstin FROM customers WHERE id = ?', r!.customer_id);
    const interstate = !!(biz.state_code && cu?.state_code && biz.state_code !== cu.state_code);
    let taxable = 0, tax = 0;
    const statements: D1PreparedStatement[] = [];
    const touched = new Set<number>();
    const t = now();
    for (const h of have) {
      const s = set.get(h.id) ?? {};
      const qty = s.qty != null ? int(s.qty, 'Quantity', 0, 100000) : h.qty;
      const rate = s.rate != null ? int(s.rate, 'Rate', 0, 1e9) : h.rate;
      const gst = s.gst != null ? num(s.gst, 'GST', 0, 40) : h.gst;
      const l = line({ qty, free: 0, rate, disc: 0, gst }, interstate);
      taxable += l.taxable;
      tax += l.tax;
      const back = !!s.restock && qty > 0;
      statements.push(db(c).stmt('UPDATE return_items SET qty = ?, rate = ?, gst = ?, restock = ? WHERE id = ?', qty, rate, gst, back ? 1 : 0, h.id));
      if (back) {
        statements.push(db(c).stmt(
          `INSERT INTO batches (product_id, batch, expiry, qty, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(product_id, batch) DO UPDATE SET qty = qty + excluded.qty`,
          h.product_id, h.batch || 'RETURN', h.expiry, qty, t));
        touched.add(h.product_id);
      }
    }
    const total = Math.round((taxable + tax) / 100) * 100;
    const today = istToday();
    const fy = financialYear(today);
    const counter = `cn:${fy}`;
    statements.push(db(c).stmt(
      'INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1', counter));
    statements.push(db(c).stmt(
      `UPDATE returns SET status = 'approved', credit_no = ? || printf('%04d', (SELECT value FROM counters WHERE name = ?)),
         credit_date = ?, interstate = ?, taxable = ?, tax = ?, total = ?, reply = ?, updated_at = ? WHERE id = ?`,
      `${biz.credit_prefix || 'CN'}/${fy}/`, counter, today, interstate ? 1 : 0, taxable, tax, total, str(b.reply, 300, 'Reply'), t, id));
    for (const pid of touched) statements.push(restock(c, pid, t));
    await db(c).batch(statements);
    await audit(c, 'return approve', { id, total });
    await notify(c, await customerUserIds(c, r!.customer_id), 'Return approved', `Credit of ${rupees(total)} added to your account.`, `#/returns/${id}`);
    return c.json({ ok: true, total });
  });

  app.post('/api/returns/:id/reject', async (c) => {
    staff(c);
    const id = Number(c.req.param('id'));
    const b = await body(c);
    const r = await db(c).one<{ customer_id: number; status: string }>('SELECT customer_id, status FROM returns WHERE id = ?', id);
    if (!r) fail('Return not found', 404);
    if (r!.status !== 'requested') fail('This return is already done');
    await db(c).run("UPDATE returns SET status = 'rejected', reply = ?, updated_at = ? WHERE id = ?", need(b.reply, 300, 'Reason'), now(), id);
    await notify(c, await customerUserIds(c, r!.customer_id), 'Return not accepted', str(b.reply, 300), `#/returns/${id}`);
    return c.json({ ok: true });
  });
}
