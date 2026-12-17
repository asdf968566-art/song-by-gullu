// Orders from customers, and GST bills (with batch-wise stock).
import type { Hono } from 'hono';
import {
  addDays, financialYear, istToday, line, monthPlus, ORDER_STATUS, parseExpiry, rupees, schemeFree, totals, type LineIn,
} from '../../shared/calc';
import { buyer, isStaff, me, staff } from '../auth';
import { customerUserIds, notify, staffIds } from '../push';
import {
  audit, body, business, date, db, fail, int, now, num, oneOf, randomToken, str, type C, type Env, type Vars,
} from '../util';
import { restock } from './catalog';
import { ledger } from './money';

type App = Hono<{ Bindings: Env; Variables: Vars }>;

interface Product {
  id: number; name: string; pack: string; company: string; hsn: string; gst: number; mrp: number; rate: number;
  scheme_buy: number; scheme_free: number; min_qty: number; schedule: string; active: number; stock: number; tracked: number;
}

interface Customer {
  id: number; firm: string; kind: string; contact: string; phone: string; address: string; city: string; state_code: string;
  pincode: string; gstin: string; dl_no: string; reg_no: string; status: string; discount: number; credit_days: number;
  credit_limit: number;
}

async function productsById(c: C, ids: number[]): Promise<Map<number, Product>> {
  const out = new Map<number, Product>();
  const uniq = [...new Set(ids)];
  for (let i = 0; i < uniq.length; i += 90) {
    const part = uniq.slice(i, i + 90);
    const rows = await db(c).all<Product>(`SELECT * FROM products WHERE id IN (${part.map(() => '?').join(',')})`, ...part);
    rows.forEach((r) => out.set(r.id, r));
  }
  return out;
}

async function customerOf(c: C, id: number): Promise<Customer> {
  const cu = await db(c).one<Customer>('SELECT * FROM customers WHERE id = ?', id);
  if (!cu) fail('Customer not found', 404);
  return cu!;
}

async function isInterstate(c: C, cu: Customer): Promise<boolean> {
  const b = await business(c);
  return !!(b.state_code && cu.state_code && b.state_code !== cu.state_code);
}

interface ItemIn { product_id: number; qty: number; free?: number }

/** Order lines with the scheme's free packs and today's rate. */
function orderLines(items: ItemIn[], products: Map<number, Product>, forShop: boolean) {
  return items.map((i) => {
    const p = products.get(i.product_id);
    if (!p || !p.active) fail('A medicine in the cart is no longer sold. Remove it and try again.');
    if (!forShop && p!.schedule === 'X') fail(`${p!.name} (Schedule X) can only be bought at the counter`);
    if (!forShop && !p!.rate) fail(`${p!.name} has no rate yet. Call the shop.`);
    if (i.qty < p!.min_qty) fail(`${p!.name}: order at least ${p!.min_qty}`);
    const free = i.free != null && forShop ? i.free : schemeFree(i.qty, p!.scheme_buy, p!.scheme_free);
    return { product_id: p!.id, name: p!.name, pack: p!.pack, qty: i.qty, free, rate: p!.rate, gst: p!.gst };
  });
}

function itemsIn(raw: unknown): ItemIn[] {
  const list = Array.isArray(raw) ? raw.slice(0, 300) : [];
  const merged = new Map<number, ItemIn>();
  for (const r of list as Record<string, unknown>[]) {
    const id = int(r.product_id, 'product');
    const qty = int(r.qty, 'Quantity', 1, 100000);
    const free = r.free != null ? int(r.free, 'Free', 0, 100000) : undefined;
    const have = merged.get(id);
    if (have) have.qty += qty;
    else merged.set(id, { product_id: id, qty, free });
  }
  return [...merged.values()];
}

async function orderAccess(c: C, id: number) {
  const u = me(c);
  const o = await db(c).one<Record<string, unknown> & { customer_id: number; status: string; invoice_id: number | null; delivery_user: number | null }>(
    'SELECT * FROM orders WHERE id = ?', id);
  if (!o) fail('Order not found', 404);
  if (u.role === 'customer' && o!.customer_id !== u.customer_id) fail('Order not found', 404);
  if (u.role === 'delivery' && o!.delivery_user !== u.id) fail('Order not found', 404);
  return o!;
}

/** Picks batches for each order line: earliest expiry first, skipping ones too close to expiry. */
async function plan(c: C, orderId: number) {
  const items = await db(c).all<{ product_id: number; name: string; pack: string; qty: number; free: number; rate: number }>(
    'SELECT * FROM order_items WHERE order_id = ? ORDER BY id', orderId);
  const products = await productsById(c, items.map((i) => i.product_id));
  const b = await business(c);
  const cutoff = monthPlus(b.min_expiry_months);
  const thisMonth = istToday().slice(0, 7);
  const lines: Record<string, unknown>[] = [];
  const short: { product_id: number; name: string; want: number; got: number }[] = [];
  // One query for all batches: the free plan allows 50 database calls per request.
  const byProduct = new Map<number, { id: number; product_id: number; batch: string; expiry: string; mrp: number; qty: number }[]>();
  const ids = [...new Set(items.map((i) => i.product_id))];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const rows = await db(c).all<{ id: number; product_id: number; batch: string; expiry: string; mrp: number; qty: number }>(
      `SELECT id, product_id, batch, expiry, mrp, qty FROM batches
        WHERE product_id IN (${part.map(() => '?').join(',')}) AND qty > 0 AND (expiry = '' OR expiry >= ?)
        ORDER BY expiry = '', expiry, id`, ...part, thisMonth);
    for (const r of rows) byProduct.set(r.product_id, [...(byProduct.get(r.product_id) ?? []), r]);
  }
  const left = new Map<number, number>();
  for (const it of items) {
    const p = products.get(it.product_id);
    const batches = (byProduct.get(it.product_id) ?? []).map((x) => ({ ...x, qty: left.get(x.id) ?? x.qty }));
    let wantPaid = it.qty;
    let wantFree = it.free;
    for (const bt of batches.filter((x) => !x.expiry || x.expiry >= cutoff)) {
      if (wantPaid + wantFree <= 0) break;
      let room = bt.qty;
      const paid = Math.min(room, wantPaid);
      room -= paid;
      const free = Math.min(room, wantFree);
      wantPaid -= paid;
      wantFree -= free;
      left.set(bt.id, bt.qty - paid - free);
      if (paid + free > 0) {
        lines.push({ product_id: it.product_id, name: it.name, pack: it.pack, batch_id: bt.id, batch: bt.batch, expiry: bt.expiry,
          mrp: bt.mrp || p?.mrp || 0, qty: paid, free, rate: it.rate, gst: p?.gst ?? 5, available: bt.qty });
      }
    }
    if (wantPaid + wantFree > 0) {
      short.push({ product_id: it.product_id, name: it.name, want: it.qty + it.free, got: it.qty + it.free - wantPaid - wantFree });
      // Untracked medicines (no batches at all) are billed without a batch.
      if (p && !p.tracked) {
        lines.push({ product_id: it.product_id, name: it.name, pack: it.pack, batch_id: null, batch: '', expiry: '',
          mrp: p.mrp, qty: wantPaid, free: wantFree, rate: it.rate, gst: p.gst, available: null });
      }
    }
  }
  return { lines, short };
}

export default function orderRoutes(app: App) {
  /** A customer orders (or the shop takes a phone order for them). A photo / text list alone is fine too. */
  app.post('/api/orders', async (c) => {
    const u = me(c);
    const b = await body(c);
    const forShop = isStaff(u);
    const customerId = forShop ? int(b.customer_id, 'customer') : buyer(c).customer_id!;
    const cu = await customerOf(c, customerId);
    if (cu.status === 'blocked') fail('This account is blocked');
    const items = itemsIn(b.items);
    const listFile = b.list_file ? int(b.list_file, 'list') : null;
    const note = str(b.note, 1000, 'Note');
    if (!items.length && !listFile && !note) fail('The cart is empty');
    const products = await productsById(c, items.map((i) => i.product_id));
    const lines = orderLines(items, products, forShop);
    const interstate = await isInterstate(c, cu);
    const est = totals(lines.map((l) => ({ ...l, disc: cu.discount })), interstate).total;
    const biz = await business(c);
    if (!forShop && items.length && biz.min_order && est < biz.min_order) fail(`Minimum order is ${rupees(biz.min_order)}`);
    let over = 0;
    if (cu.credit_limit > 0) {
      const l = await ledger(c, customerId);
      if (l.balance + est > cu.credit_limit) over = 1;
    }
    const uid = randomToken(12);
    const t = now();
    await db(c).batch([
      db(c).stmt(
        `INSERT INTO orders (uid, customer_id, user_id, status, note, list_file, pickup, estimate, over_limit, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uid, customerId, u.id, forShop ? 'confirmed' : 'placed', note, listFile, b.pickup ? 1 : 0, est, over, t, t),
      ...lines.map((l) => db(c).stmt(
        'INSERT INTO order_items (order_id, product_id, name, pack, qty, free, rate) VALUES ((SELECT id FROM orders WHERE uid = ?), ?, ?, ?, ?, ?, ?)',
        uid, l.product_id, l.name, l.pack, l.qty, l.free, l.rate)),
    ]);
    const o = await db(c).one<{ id: number }>('SELECT id FROM orders WHERE uid = ?', uid);
    if (!forShop) {
      await notify(c, await staffIds(c), `New order #${o!.id}`,
        `${cu.firm}: ${items.length ? `${items.length} item(s), about ${rupees(est)}` : 'a written list'}${over ? ' (over credit limit)' : ''}`,
        `#/orders/${o!.id}`);
    }
    return c.json({ id: o!.id, estimate: est, over_limit: !!over });
  });

  app.get('/api/orders', async (c) => {
    const u = me(c);
    const where: string[] = [];
    const ps: (string | number)[] = [];
    if (u.role === 'customer') {
      where.push('o.customer_id = ?');
      ps.push(u.customer_id!);
    } else if (u.role === 'delivery') {
      where.push("o.delivery_user = ? AND (o.status IN ('packed', 'out') OR (o.status = 'delivered' AND o.updated_at > ?))");
      ps.push(u.id, now() - 2 * 86400_000);
    } else if (c.req.query('customer_id')) {
      where.push('o.customer_id = ?');
      ps.push(Number(c.req.query('customer_id')));
    }
    const status = c.req.query('status');
    if (status === 'open') where.push("o.status IN ('placed', 'confirmed', 'packed', 'out')");
    else if (status) {
      where.push('o.status = ?');
      ps.push(oneOf(status, Object.keys(ORDER_STATUS), 'status'));
    }
    if (c.req.query('before')) {
      where.push('o.id < ?');
      ps.push(Number(c.req.query('before')));
    }
    const rows = await db(c).all(
      `SELECT o.id, o.customer_id, o.status, o.note, o.list_file, o.pickup, o.estimate, o.over_limit, o.invoice_id,
              o.delivery_user, o.created_at, o.updated_at, cu.firm, cu.city, cu.phone, cu.address,
              (SELECT COUNT(*) FROM order_items WHERE order_id = o.id) AS items,
              i.no AS invoice_no, i.total AS invoice_total, du.name AS delivery_name
         FROM orders o JOIN customers cu ON cu.id = o.customer_id
         LEFT JOIN invoices i ON i.id = o.invoice_id
         LEFT JOIN users du ON du.id = o.delivery_user
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.id DESC LIMIT 40`, ...ps);
    return c.json({ items: rows });
  });

  app.get('/api/orders/:id', async (c) => {
    const u = me(c);
    const o = await orderAccess(c, Number(c.req.param('id')));
    const items = await db(c).all<Record<string, unknown> & { product_id: number }>(
      'SELECT * FROM order_items WHERE order_id = ? ORDER BY id', o.id as number);
    const products = await productsById(c, items.map((i) => i.product_id));
    const cu = await db(c).one('SELECT * FROM customers WHERE id = ?', o.customer_id);
    const invoice = o.invoice_id ? await db(c).one('SELECT id, no, date, total, status FROM invoices WHERE id = ?', o.invoice_id) : null;
    const delivery = o.delivery_user ? await db(c).one('SELECT id, name, phone FROM users WHERE id = ?', o.delivery_user) : null;
    const out: Record<string, unknown> = {
      ...o,
      lines: items.map((i) => {
        const p = products.get(i.product_id);
        return { ...i, gst: p?.gst ?? 5, stock: isStaff(u) ? p?.stock ?? 0 : undefined, tracked: p?.tracked ?? 0 };
      }),
      customer: cu, invoice, delivery,
    };
    if (u.role !== 'customer') out.balance = (await ledger(c, o.customer_id)).balance;
    return c.json(out);
  });

  /** The customer can cancel until the shop accepts; the shop can cancel any order without a bill. */
  app.post('/api/orders/:id/cancel', async (c) => {
    const u = me(c);
    const o = await orderAccess(c, Number(c.req.param('id')));
    const b = await body(c).catch(() => ({} as Record<string, unknown>));
    if (u.role === 'delivery') fail('Not allowed', 403);
    if (u.role === 'customer' && o.status !== 'placed') fail('The shop has already accepted this order. Call them to change it.');
    if (o.status === 'cancelled' || o.status === 'delivered') fail('This order is already closed');
    if (o.invoice_id) {
      const inv = await db(c).one<{ status: string }>('SELECT status FROM invoices WHERE id = ?', o.invoice_id);
      if (inv?.status === 'active') fail('This order has a bill. Cancel the bill first.');
    }
    await db(c).run("UPDATE orders SET status = 'cancelled', reason = ?, updated_at = ? WHERE id = ?",
      str(b.reason, 200, 'Reason'), now(), o.id as number);
    if (u.role === 'customer') await notify(c, await staffIds(c), `Order #${o.id} cancelled by the customer`, '', `#/orders/${o.id}`);
    else await notify(c, await customerUserIds(c, o.customer_id), `Order #${o.id} cancelled`, str(b.reason, 200), `#/orders/${o.id}`);
    return c.json({ ok: true });
  });

  /** The shop changes the order's medicines before billing (also used to type in a photo list). */
  app.put('/api/orders/:id/items', async (c) => {
    staff(c);
    const o = await orderAccess(c, Number(c.req.param('id')));
    if (o.invoice_id || ['cancelled', 'delivered'].includes(o.status)) fail('This order can no longer be changed');
    const b = await body(c);
    const items = itemsIn(b.items);
    const products = await productsById(c, items.map((i) => i.product_id));
    const lines = orderLines(items, products, true);
    const cu = await customerOf(c, o.customer_id);
    const est = totals(lines.map((l) => ({ ...l, disc: cu.discount })), await isInterstate(c, cu)).total;
    await db(c).batch([
      db(c).stmt('DELETE FROM order_items WHERE order_id = ?', o.id as number),
      ...lines.map((l) => db(c).stmt(
        'INSERT INTO order_items (order_id, product_id, name, pack, qty, free, rate) VALUES (?, ?, ?, ?, ?, ?, ?)',
        o.id as number, l.product_id, l.name, l.pack, l.qty, l.free, l.rate)),
      db(c).stmt('UPDATE orders SET estimate = ?, updated_at = ? WHERE id = ?', est, now(), o.id as number),
    ]);
    return c.json({ ok: true, estimate: est });
  });

  app.post('/api/orders/:id/status', async (c) => {
    const u = me(c);
    const o = await orderAccess(c, Number(c.req.param('id')));
    const b = await body(c);
    const status = oneOf(b.status, ['confirmed', 'packed', 'out', 'delivered'] as const, 'status');
    if (u.role === 'customer') fail('Not allowed', 403);
    if (u.role === 'delivery' && !['out', 'delivered'].includes(status)) fail('Not allowed', 403);
    if (['cancelled'].includes(o.status)) fail('This order is cancelled');
    let deliveryUser = o.delivery_user;
    if (b.delivery_user !== undefined && isStaff(u)) {
      deliveryUser = b.delivery_user ? int(b.delivery_user, 'delivery') : null;
      if (deliveryUser && !(await db(c).one("SELECT id FROM users WHERE id = ? AND role IN ('delivery', 'staff', 'owner') AND status = 'active'", deliveryUser))) {
        fail('Delivery person not found');
      }
    }
    await db(c).run('UPDATE orders SET status = ?, delivery_user = ?, updated_at = ? WHERE id = ?', status, deliveryUser, now(), o.id as number);
    const text: Record<string, string> = {
      confirmed: 'The shop accepted your order.',
      packed: 'Your order is packed.',
      out: 'Your order is on the way.',
      delivered: 'Your order was delivered.',
    };
    if (status !== o.status) {
      await notify(c, await customerUserIds(c, o.customer_id), `Order #${o.id}: ${ORDER_STATUS[status]}`, text[status], `#/orders/${o.id}`);
    }
    if (deliveryUser && deliveryUser !== o.delivery_user && deliveryUser !== u.id) {
      await notify(c, [deliveryUser], `Deliver order #${o.id}`, '', `#/orders/${o.id}`);
    }
    // Cash or UPI taken at the door.
    if (status === 'delivered' && b.amount) {
      const amount = int(b.amount, 'Amount', 1, 1e11);
      await db(c).run(
        `INSERT INTO payments (customer_id, amount, mode, ref, date, status, note, user_id, created_at)
         VALUES (?, ?, ?, ?, ?, 'confirmed', ?, ?, ?)`,
        o.customer_id, amount, oneOf(b.mode ?? 'cash', ['cash', 'upi', 'cheque', 'bank', 'other'] as const, 'Mode'),
        str(b.ref, 60, 'Reference'), istToday(), `Collected on delivery of order #${o.id}`, u.id, now());
      await audit(c, 'payment on delivery', { order: o.id, amount });
    }
    return c.json({ ok: true });
  });

  app.get('/api/orders/:id/plan', async (c) => {
    staff(c);
    const o = await orderAccess(c, Number(c.req.param('id')));
    return c.json(await plan(c, o.id as number));
  });

  // ---- bills ----

  /** Makes a GST bill. Lines carry a batch (stock goes down) or, for medicines without stock kept, none. */
  app.post('/api/invoices', async (c) => {
    const u = staff(c);
    const b = await body<{ customer_id?: number; order_id?: number; date?: string; lines?: Record<string, unknown>[] }>(c);
    const cu = await customerOf(c, int(b.customer_id, 'customer'));
    if (cu.status === 'blocked') fail('This customer is blocked');
    const orderId = b.order_id ? int(b.order_id, 'order') : null;
    if (orderId) {
      const o = await db(c).one<{ customer_id: number; status: string; invoice_id: number | null }>(
        'SELECT customer_id, status, invoice_id FROM orders WHERE id = ?', orderId);
      if (!o || o.customer_id !== cu.id) fail('Order not found');
      if (o!.status === 'cancelled') fail('This order is cancelled');
      if (o!.invoice_id && (await db(c).one<{ status: string }>('SELECT status FROM invoices WHERE id = ?', o!.invoice_id))?.status === 'active') {
        fail('This order already has a bill');
      }
    }
    const raw = Array.isArray(b.lines) ? b.lines.slice(0, 300) : [];
    if (!raw.length) fail('Add at least one medicine to the bill');
    const products = await productsById(c, raw.map((l) => int(l.product_id, 'product')));
    const batchIds = raw.filter((l) => l.batch_id).map((l) => int(l.batch_id, 'batch'));
    const batches = new Map<number, { id: number; product_id: number; batch: string; expiry: string; mrp: number; qty: number }>();
    for (let i = 0; i < batchIds.length; i += 90) {
      const part = batchIds.slice(i, i + 90);
      (await db(c).all<{ id: number; product_id: number; batch: string; expiry: string; mrp: number; qty: number }>(
        `SELECT id, product_id, batch, expiry, mrp, qty FROM batches WHERE id IN (${part.map(() => '?').join(',')})`, ...part))
        .forEach((x) => batches.set(x.id, x));
    }
    const thisMonth = istToday().slice(0, 7);
    const need = new Map<number, number>();
    const interstate = await isInterstate(c, cu);
    const lines = raw.map((l) => {
      const p = products.get(Number(l.product_id));
      if (!p) fail('Medicine not found');
      const qty = int(l.qty ?? 0, 'Quantity', 0, 100000);
      const free = int(l.free ?? 0, 'Free', 0, 100000);
      if (qty + free <= 0) fail(`${p!.name}: quantity is 0`);
      let batch = str(l.batch, 30, 'Batch').toUpperCase();
      let expiry = parseExpiry(l.expiry);
      let mrp = l.mrp != null ? int(l.mrp, 'MRP') : p!.mrp;
      let batchId: number | null = null;
      if (l.batch_id) {
        const bt = batches.get(Number(l.batch_id));
        if (!bt || bt.product_id !== p!.id) fail(`${p!.name}: batch not found`);
        if (bt!.expiry && bt!.expiry < thisMonth) fail(`${p!.name}: batch ${bt!.batch} has expired`);
        batchId = bt!.id;
        batch = bt!.batch;
        expiry = bt!.expiry;
        mrp = bt!.mrp || p!.mrp;
        need.set(batchId, (need.get(batchId) ?? 0) + qty + free);
        if (need.get(batchId)! > bt!.qty) fail(`${p!.name}: batch ${bt!.batch} has only ${bt!.qty} left`);
      }
      const li: LineIn = {
        qty, free,
        rate: l.rate != null ? int(l.rate, 'Rate', 0, 1e9) : p!.rate,
        disc: l.disc != null ? num(l.disc, 'Discount %', 0, 100) : cu.discount,
        gst: l.gst != null ? num(l.gst, 'GST %', 0, 40) : p!.gst,
      };
      return { p: p!, batchId, batch, expiry, mrp, li, out: line(li, interstate) };
    });
    const t = totals(lines.map((l) => l.li), interstate);
    const day = b.date ? date(b.date) : istToday();
    const biz = await business(c);
    const fy = financialYear(day);
    const counter = `inv:${fy}`;
    const uid = randomToken(12);
    const party = {
      firm: cu.firm, kind: cu.kind, contact: cu.contact, phone: cu.phone, address: cu.address, city: cu.city,
      state_code: cu.state_code, pincode: cu.pincode, gstin: cu.gstin, dl_no: cu.dl_no, reg_no: cu.reg_no,
    };
    const created = now();
    const statements: D1PreparedStatement[] = [
      db(c).stmt('INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1', counter),
      db(c).stmt(
        `INSERT INTO invoices (uid, no, customer_id, order_id, date, due_date, interstate, gross, discount, taxable, cgst, sgst, igst,
           round_off, total, party, user_id, created_at)
         VALUES (?, ? || printf('%04d', (SELECT value FROM counters WHERE name = ?)), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uid, `${biz.invoice_prefix || 'INV'}/${fy}/`, counter, cu.id, orderId, day, addDays(day, cu.credit_days || 0),
        interstate ? 1 : 0, t.gross, t.discount, t.taxable, t.cgst, t.sgst, t.igst, t.roundOff, t.total, JSON.stringify(party), u.id, created),
    ];
    for (const l of lines) {
      statements.push(db(c).stmt(
        `INSERT INTO invoice_items (invoice_id, product_id, batch_id, name, pack, company, hsn, batch, expiry, mrp, qty, free, rate,
           disc, taxable, gst, tax, amount)
         VALUES ((SELECT id FROM invoices WHERE uid = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uid, l.p.id, l.batchId, l.p.name, l.p.pack, l.p.company, l.p.hsn, l.batch, l.expiry, l.mrp, l.li.qty, l.li.free, l.li.rate,
        l.li.disc, l.out.taxable, l.li.gst, l.out.tax, l.out.amount));
    }
    for (const [batchId, qty] of need) statements.push(db(c).stmt('UPDATE batches SET qty = qty - ? WHERE id = ?', qty, batchId));
    for (const pid of new Set(lines.filter((l) => l.batchId).map((l) => l.p.id))) statements.push(restock(c, pid, created));
    if (orderId) {
      statements.push(db(c).stmt(
        `UPDATE orders SET invoice_id = (SELECT id FROM invoices WHERE uid = ?),
           status = CASE WHEN status IN ('placed', 'confirmed') THEN 'packed' ELSE status END, updated_at = ? WHERE id = ?`,
        uid, created, orderId));
    }
    try {
      await db(c).batch(statements);
    } catch (e) {
      if (String(e).includes('CHECK')) fail('Stock changed while billing. Open the bill again.');
      throw e;
    }
    const inv = await db(c).one<{ id: number; no: string }>('SELECT id, no FROM invoices WHERE uid = ?', uid);
    await audit(c, 'bill', { no: inv!.no, total: t.total });
    await notify(c, await customerUserIds(c, cu.id), `Bill ${inv!.no}`, `${rupees(t.total)}${orderId ? ` for order #${orderId}` : ''}`, `#/bills/${inv!.id}`);
    return c.json({ id: inv!.id, no: inv!.no, total: t.total });
  });

  app.get('/api/invoices', async (c) => {
    const u = me(c);
    const where: string[] = [];
    const ps: (string | number)[] = [];
    if (u.role === 'customer') {
      where.push("i.customer_id = ? AND i.status = 'active'");
      ps.push(u.customer_id!);
    } else {
      staff(c);
      if (c.req.query('customer_id')) {
        where.push('i.customer_id = ?');
        ps.push(Number(c.req.query('customer_id')));
      }
    }
    if (c.req.query('from')) {
      where.push('i.date >= ?');
      ps.push(date(c.req.query('from')));
    }
    if (c.req.query('to')) {
      where.push('i.date <= ?');
      ps.push(date(c.req.query('to')));
    }
    if (c.req.query('before')) {
      where.push('i.id < ?');
      ps.push(Number(c.req.query('before')));
    }
    const q = c.req.query('q');
    if (q) {
      where.push('(i.no LIKE ? OR cu.firm LIKE ?)');
      ps.push(`%${q}%`, `%${q}%`);
    }
    const rows = await db(c).all(
      `SELECT i.id, i.no, i.date, i.due_date, i.total, i.status, i.order_id, i.customer_id, cu.firm, cu.city
         FROM invoices i JOIN customers cu ON cu.id = i.customer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.id DESC LIMIT 50`, ...ps);
    return c.json({ items: rows });
  });

  app.get('/api/invoices/:id', async (c) => {
    const u = me(c);
    const inv = await db(c).one<Record<string, unknown> & { customer_id: number; party: string; order_id: number | null }>(
      'SELECT * FROM invoices WHERE id = ?', Number(c.req.param('id')));
    if (!inv) fail('Bill not found', 404);
    if (u.role === 'customer' && inv!.customer_id !== u.customer_id) fail('Bill not found', 404);
    if (u.role === 'delivery' && !(inv!.order_id && (await db(c).one('SELECT id FROM orders WHERE id = ? AND delivery_user = ?', inv!.order_id, u.id)))) {
      fail('Bill not found', 404);
    }
    const items = await db(c).all('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id', inv!.id as number);
    return c.json({ ...inv, party: JSON.parse(inv!.party), lines: items, business: await business(c) });
  });

  /** Cancelling a bill puts its stock back. */
  app.post('/api/invoices/:id/cancel', async (c) => {
    staff(c);
    const id = Number(c.req.param('id'));
    const b = await body(c).catch(() => ({} as Record<string, unknown>));
    const inv = await db(c).one<{ status: string; no: string; order_id: number | null; customer_id: number }>(
      'SELECT status, no, order_id, customer_id FROM invoices WHERE id = ?', id);
    if (!inv) fail('Bill not found', 404);
    if (inv!.status !== 'active') fail('This bill is already cancelled');
    const items = await db(c).all<{ product_id: number; batch_id: number | null; qty: number; free: number }>(
      'SELECT product_id, batch_id, qty, free FROM invoice_items WHERE invoice_id = ?', id);
    const t = now();
    const statements: D1PreparedStatement[] = [db(c).stmt("UPDATE invoices SET status = 'cancelled' WHERE id = ?", id)];
    for (const it of items.filter((x) => x.batch_id)) {
      statements.push(db(c).stmt('UPDATE batches SET qty = qty + ? WHERE id = ?', it.qty + it.free, it.batch_id));
    }
    for (const pid of new Set(items.filter((x) => x.batch_id).map((x) => x.product_id))) statements.push(restock(c, pid, t));
    if (inv!.order_id) {
      statements.push(db(c).stmt(
        `UPDATE orders SET invoice_id = NULL, status = CASE WHEN status = 'packed' THEN 'confirmed' ELSE status END, updated_at = ?
          WHERE id = ? AND invoice_id = ?`, t, inv!.order_id, id));
    }
    await db(c).batch(statements);
    await audit(c, 'bill cancel', { no: inv!.no, reason: str(b.reason, 200) });
    return c.json({ ok: true });
  });
}
