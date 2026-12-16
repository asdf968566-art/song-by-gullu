// The shop's side: customers, staff, settings, purchases (stock in), dashboard, backup.
import type { Hono } from 'hono';
import { istToday, monthPlus, parseExpiry, toPaise } from '../../shared/calc';
import { hashPassword, owner, staff, tempPassword } from '../auth';
import { customerUserIds, notify } from '../push';
import {
  audit, b64, body, business, date, db, fail, int, need, now, num, oneOf, putSetting, randomToken, str,
  type Business, type Env, type Vars,
} from '../util';
import { KIND_LIST, gstinOf, phoneOf, stateOf } from './account';
import { restock } from './catalog';
import { balances, ledger } from './money';

type App = Hono<{ Bindings: Env; Variables: Vars }>;

function customerIn(b: Record<string, unknown>) {
  const gstin = gstinOf(b.gstin);
  const phone = b.phone ? phoneOf(b.phone) : '';
  return {
    firm: need(b.firm, 120, 'Firm name'),
    kind: oneOf(b.kind ?? 'chemist', KIND_LIST, 'Type'),
    contact: str(b.contact, 80, 'Contact name'),
    phone,
    email: str(b.email, 120, 'Email'),
    address: str(b.address, 300, 'Address'),
    city: str(b.city, 60, 'City'),
    state_code: stateOf(b.state_code, gstin),
    pincode: str(b.pincode, 6, 'PIN code'),
    gstin,
    dl_no: str(b.dl_no, 120, 'Drug licence number'),
    dl_expiry: str(b.dl_expiry, 10, 'Licence expiry'),
    reg_no: str(b.reg_no, 60, 'Registration number'),
    credit_limit: int(b.credit_limit ?? 0, 'Credit limit', 0, 1e12),
    credit_days: int(b.credit_days ?? 30, 'Credit days', 0, 365),
    discount: num(b.discount ?? 0, 'Discount %', 0, 100),
    opening_balance: int(b.opening_balance ?? 0, 'Opening balance', -1e12, 1e12),
    notes: str(b.notes, 1000, 'Notes'),
  };
}

const BIZ_TEXT: (keyof Business)[] = ['name', 'address', 'city', 'pincode', 'phone', 'whatsapp', 'email', 'dl_no', 'fssai',
  'upi_id', 'upi_name', 'bank_name', 'bank_account', 'bank_ifsc', 'bank_branch', 'invoice_prefix', 'credit_prefix', 'terms',
  'delivery_note'];

const TABLES = ['settings', 'customers', 'users', 'files', 'products', 'batches', 'orders', 'order_items', 'invoices',
  'invoice_items', 'payments', 'returns', 'return_items', 'purchases', 'purchase_items', 'notifications', 'offers', 'counters', 'audit'];

export default function adminRoutes(app: App) {
  // ---- customers ----

  app.get('/api/customers', async (c) => {
    staff(c);
    const where: string[] = [];
    const ps: string[] = [];
    if (c.req.query('status')) {
      where.push('status = ?');
      ps.push(c.req.query('status')!);
    }
    const q = c.req.query('q');
    if (q) {
      where.push('(firm LIKE ? OR phone LIKE ? OR city LIKE ? OR gstin LIKE ?)');
      ps.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
    const rows = await db(c).all<Record<string, unknown> & { id: number }>(
      `SELECT id, firm, kind, contact, phone, city, status, credit_limit, gstin, created_at FROM customers
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY status = 'pending' DESC, firm LIMIT 500`, ...ps);
    const bal = await balances(c);
    return c.json({ items: rows.map((r) => ({ ...r, balance: bal.get(r.id) ?? 0 })) });
  });

  app.get('/api/customers/:id', async (c) => {
    staff(c);
    const id = Number(c.req.param('id'));
    const cu = await db(c).one('SELECT * FROM customers WHERE id = ?', id);
    if (!cu) fail('Customer not found', 404);
    const logins = await db(c).all('SELECT id, name, phone, status, last_login FROM users WHERE customer_id = ?', id);
    const l = await ledger(c, id);
    return c.json({ ...cu, logins, balance: l.balance, overdue: l.overdue, claimed: l.claimed });
  });

  app.post('/api/customers', async (c) => {
    staff(c);
    const v = customerIn(await body(c));
    const r = await db(c).run(
      `INSERT INTO customers (firm, kind, contact, phone, email, address, city, state_code, pincode, gstin, dl_no, dl_expiry, reg_no,
         status, credit_limit, credit_days, discount, opening_balance, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?)`,
      v.firm, v.kind, v.contact, v.phone, v.email, v.address, v.city, v.state_code, v.pincode, v.gstin, v.dl_no, v.dl_expiry,
      v.reg_no, v.credit_limit, v.credit_days, v.discount, v.opening_balance, v.notes, now());
    await audit(c, 'customer add', v.firm);
    return c.json({ id: Number(r.meta.last_row_id) });
  });

  app.put('/api/customers/:id', async (c) => {
    staff(c);
    const id = Number(c.req.param('id'));
    const v = customerIn(await body(c));
    const r = await db(c).run(
      `UPDATE customers SET firm = ?, kind = ?, contact = ?, phone = ?, email = ?, address = ?, city = ?, state_code = ?, pincode = ?,
         gstin = ?, dl_no = ?, dl_expiry = ?, reg_no = ?, credit_limit = ?, credit_days = ?, discount = ?, opening_balance = ?,
         notes = ? WHERE id = ?`,
      v.firm, v.kind, v.contact, v.phone, v.email, v.address, v.city, v.state_code, v.pincode, v.gstin, v.dl_no, v.dl_expiry,
      v.reg_no, v.credit_limit, v.credit_days, v.discount, v.opening_balance, v.notes, id);
    if (!r.meta.changes) fail('Customer not found', 404);
    await audit(c, 'customer edit', { id, credit_limit: v.credit_limit, discount: v.discount, opening: v.opening_balance });
    return c.json({ ok: true });
  });

  app.post('/api/customers/:id/status', async (c) => {
    staff(c);
    const id = Number(c.req.param('id'));
    const b = await body(c);
    const status = oneOf(b.status, ['approved', 'blocked', 'rejected', 'pending'] as const, 'status');
    const r = await db(c).run('UPDATE customers SET status = ? WHERE id = ?', status, id);
    if (!r.meta.changes) fail('Customer not found', 404);
    await audit(c, 'customer ' + status, { id });
    const text: Record<string, [string, string]> = {
      approved: ['Account approved', 'You can now see rates and order.'],
      blocked: ['Account on hold', 'Please call the shop.'],
      rejected: ['Account not approved', str(b.reason, 200) || 'Please call the shop.'],
      pending: ['Account under review', ''],
    };
    await notify(c, await customerUserIds(c, id), text[status][0], text[status][1], '#/');
    return c.json({ ok: true });
  });

  /** Gives a customer an app login (or a new password). The shop shares it on WhatsApp. */
  app.post('/api/customers/:id/login', async (c) => {
    staff(c);
    const id = Number(c.req.param('id'));
    const b = await body(c);
    const cu = await db(c).one<{ firm: string; contact: string; phone: string; status: string }>(
      'SELECT firm, contact, phone, status FROM customers WHERE id = ?', id);
    if (!cu) fail('Customer not found', 404);
    const phone = phoneOf(b.phone || cu!.phone);
    const password = tempPassword();
    const hash = await hashPassword(password);
    const user = await db(c).one<{ id: number; customer_id: number | null; role: string }>(
      'SELECT id, customer_id, role FROM users WHERE phone = ?', phone);
    if (user && (user.role !== 'customer' || (user.customer_id && user.customer_id !== id))) {
      fail('This mobile number is used by another account');
    }
    if (user) await db(c).run("UPDATE users SET pass_hash = ?, must_change = 1, customer_id = ?, status = 'active' WHERE id = ?", hash, id, user.id);
    else {
      await db(c).run("INSERT INTO users (role, name, phone, pass_hash, must_change, customer_id, created_at) VALUES ('customer', ?, ?, ?, 1, ?, ?)",
        cu!.contact || cu!.firm, phone, hash, id, now());
    }
    if (!cu!.phone) await db(c).run('UPDATE customers SET phone = ? WHERE id = ?', phone, id);
    if (cu!.status === 'pending') await db(c).run("UPDATE customers SET status = 'approved' WHERE id = ?", id);
    await audit(c, 'customer login', { id, phone });
    return c.json({ phone, password });
  });

  app.post('/api/customers/import', async (c) => {
    staff(c);
    const b = await body<{ rows?: Record<string, unknown>[] }>(c);
    const rows = Array.isArray(b.rows) ? b.rows.slice(0, 200) : [];
    if (!rows.length) fail('No rows to add');
    const errors: string[] = [];
    let added = 0, updated = 0;
    const statements: D1PreparedStatement[] = [];
    const t = now();
    // One read of all customers: the free plan allows only 50 database calls per request.
    const known = await db(c).all<{ id: number; phone: string; firm: string; city: string }>('SELECT id, phone, firm, city FROM customers');
    const byPhone = new Map(known.filter((k) => k.phone).map((k) => [k.phone, k.id]));
    const byName = new Map(known.map((k) => [`${k.firm.toLowerCase()}|${k.city.toLowerCase()}`, k.id]));
    for (const [i, r] of rows.entries()) {
      try {
        const v = customerIn({
          ...r,
          opening_balance: toPaise(String(r.opening_balance ?? '')) || 0,
          credit_limit: toPaise(String(r.credit_limit ?? '')) || 0,
          credit_days: r.credit_days || 30,
          kind: String(r.kind || 'chemist').toLowerCase(),
          phone: r.phone && phoneOf(r.phone),
        });
        const id = v.phone ? byPhone.get(v.phone) : byName.get(`${v.firm.toLowerCase()}|${v.city.toLowerCase()}`);
        const same = id ? { id } : null;
        if (same) {
          updated++;
          statements.push(db(c).stmt(
            `UPDATE customers SET firm = ?, contact = CASE WHEN ? != '' THEN ? ELSE contact END,
               address = CASE WHEN ? != '' THEN ? ELSE address END, city = CASE WHEN ? != '' THEN ? ELSE city END,
               gstin = CASE WHEN ? != '' THEN ? ELSE gstin END, dl_no = CASE WHEN ? != '' THEN ? ELSE dl_no END,
               state_code = CASE WHEN ? != '' THEN ? ELSE state_code END, opening_balance = ?, credit_limit = ?, credit_days = ?
             WHERE id = ?`,
            v.firm, v.contact, v.contact, v.address, v.address, v.city, v.city, v.gstin, v.gstin, v.dl_no, v.dl_no,
            v.state_code, v.state_code, v.opening_balance, v.credit_limit, v.credit_days, same.id));
        } else {
          added++;
          statements.push(db(c).stmt(
            `INSERT INTO customers (firm, kind, contact, phone, address, city, state_code, pincode, gstin, dl_no, status, credit_limit,
               credit_days, opening_balance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?)`,
            v.firm, v.kind, v.contact, v.phone, v.address, v.city, v.state_code, v.pincode, v.gstin, v.dl_no, v.credit_limit,
            v.credit_days, v.opening_balance, t));
        }
      } catch (e) {
        errors.push(`Row ${Number(r._row ?? i + 2)}: ${(e as Error).message}`);
      }
    }
    if (statements.length) await db(c).batch(statements);
    await audit(c, 'import customers', { added, updated });
    return c.json({ added, updated, errors });
  });

  // ---- staff and delivery people ----

  app.get('/api/staff', async (c) => {
    staff(c);
    const rows = await db(c).all(
      "SELECT id, role, name, phone, status, last_login, created_at FROM users WHERE role != 'customer' ORDER BY role, name");
    return c.json({ items: rows });
  });

  app.post('/api/staff', async (c) => {
    owner(c);
    const b = await body(c);
    const phone = phoneOf(b.phone);
    if (await db(c).one('SELECT id FROM users WHERE phone = ?', phone)) fail('This mobile number already has an account');
    const password = tempPassword();
    await db(c).run('INSERT INTO users (role, name, phone, pass_hash, must_change, created_at) VALUES (?, ?, ?, ?, 1, ?)',
      oneOf(b.role, ['staff', 'delivery'] as const, 'Role'), need(b.name, 80, 'Name'), phone, await hashPassword(password), now());
    await audit(c, 'staff add', { phone, role: b.role });
    return c.json({ phone, password });
  });

  app.put('/api/staff/:id', async (c) => {
    const u = owner(c);
    const id = Number(c.req.param('id'));
    if (id === u.id) fail('You cannot change your own account here');
    const b = await body(c);
    const r = await db(c).run("UPDATE users SET name = ?, role = ?, status = ? WHERE id = ? AND role IN ('staff', 'delivery')",
      need(b.name, 80, 'Name'), oneOf(b.role, ['staff', 'delivery'] as const, 'Role'),
      oneOf(b.status, ['active', 'blocked'] as const, 'Status'), id);
    if (!r.meta.changes) fail('Not found', 404);
    if (b.status === 'blocked') await db(c).run('DELETE FROM sessions WHERE user_id = ?', id);
    await audit(c, 'staff edit', { id, status: b.status });
    return c.json({ ok: true });
  });

  app.post('/api/staff/:id/reset', async (c) => {
    const u = owner(c);
    const id = Number(c.req.param('id'));
    if (id === u.id) fail('Change your own password in Account');
    const password = tempPassword();
    const r = await db(c).run("UPDATE users SET pass_hash = ?, must_change = 1 WHERE id = ? AND role IN ('staff', 'delivery')",
      await hashPassword(password), id);
    if (!r.meta.changes) fail('Not found', 404);
    await db(c).run('DELETE FROM sessions WHERE user_id = ?', id);
    const row = await db(c).one<{ phone: string }>('SELECT phone FROM users WHERE id = ?', id);
    return c.json({ phone: row!.phone, password });
  });

  // ---- settings ----

  app.get('/api/settings', async (c) => {
    staff(c);
    return c.json(await business(c));
  });

  app.put('/api/settings', async (c) => {
    owner(c);
    const b = await body(c);
    const cur = await business(c);
    const next: Business = { ...cur };
    for (const k of BIZ_TEXT) {
      if (b[k] !== undefined) (next as unknown as Record<string, unknown>)[k] = str(b[k], k === 'terms' ? 1000 : 200, String(k));
    }
    if (!next.name) fail('Business name is needed');
    if (b.gstin !== undefined) next.gstin = gstinOf(b.gstin);
    if (b.state_code !== undefined) next.state_code = stateOf(b.state_code, next.gstin);
    if (b.min_order !== undefined) next.min_order = int(b.min_order, 'Minimum order', 0, 1e10);
    if (b.min_expiry_months !== undefined) next.min_expiry_months = int(b.min_expiry_months, 'Months', 0, 36);
    if (b.default_credit_days !== undefined) next.default_credit_days = int(b.default_credit_days, 'Credit days', 0, 365);
    if (b.show_stock_qty !== undefined) next.show_stock_qty = !!b.show_stock_qty;
    if (b.logo_file !== undefined) next.logo_file = b.logo_file ? int(b.logo_file, 'logo') : null;
    next.invoice_prefix = (next.invoice_prefix || 'INV').replace(/[^A-Za-z0-9-]/g, '').slice(0, 6) || 'INV';
    next.credit_prefix = (next.credit_prefix || 'CN').replace(/[^A-Za-z0-9-]/g, '').slice(0, 6) || 'CN';
    await putSetting(c, 'business', next);
    if (next.show_stock_qty !== cur.show_stock_qty) await db(c).run('UPDATE products SET updated_at = ?', now());
    await audit(c, 'settings');
    return c.json(next);
  });

  // ---- purchases (stock coming in from companies / stockists) ----

  app.post('/api/purchases', async (c) => {
    const u = staff(c);
    const b = await body<{ supplier?: string; bill_no?: string; date?: string; note?: string; items?: Record<string, unknown>[] }>(c);
    const items = Array.isArray(b.items) ? b.items.slice(0, 300) : [];
    if (!items.length) fail('Add at least one medicine');
    const ids = [...new Set(items.map((i) => int(i.product_id, 'product')))];
    const products = new Map((await db(c).all<{ id: number; name: string; pack: string }>(
      `SELECT id, name, pack FROM products WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)).map((p) => [p.id, p]));
    const uid = randomToken(12);
    const t = now();
    let total = 0;
    const lines = items.map((i) => {
      const p = products.get(Number(i.product_id));
      if (!p) fail('Medicine not found');
      const qty = int(i.qty, 'Quantity', 0, 1e7);
      const free = int(i.free ?? 0, 'Free', 0, 1e7);
      if (qty + free <= 0) fail(`${p!.name}: quantity is 0`);
      const expiry = parseExpiry(i.expiry);
      if (i.expiry && !expiry) fail(`${p!.name}: expiry is not valid`);
      const cost = int(i.cost ?? 0, 'Rate', 0, 1e9);
      const gst = num(i.gst ?? 0, 'GST', 0, 40);
      total += Math.round(qty * cost * (1 + gst / 100));
      return { p: p!, batch: need(i.batch, 30, 'Batch number').toUpperCase(), expiry, qty, free, cost, mrp: int(i.mrp ?? 0, 'MRP'), gst };
    });
    const statements: D1PreparedStatement[] = [db(c).stmt(
      'INSERT INTO purchases (uid, supplier, bill_no, date, total, note, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      uid, need(b.supplier, 120, 'Supplier'), str(b.bill_no, 40, 'Bill number'), b.date ? date(b.date) : istToday(),
      total, str(b.note, 300, 'Note'), u.id, t)];
    for (const l of lines) {
      statements.push(db(c).stmt(
        `INSERT INTO purchase_items (purchase_id, product_id, name, batch, expiry, qty, free, cost, mrp, gst)
         VALUES ((SELECT id FROM purchases WHERE uid = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uid, l.p.id, `${l.p.name}${l.p.pack ? ' ' + l.p.pack : ''}`, l.batch, l.expiry, l.qty, l.free, l.cost, l.mrp, l.gst));
      statements.push(db(c).stmt(
        `INSERT INTO batches (product_id, batch, expiry, mrp, cost, qty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(product_id, batch) DO UPDATE SET qty = qty + excluded.qty,
           expiry = CASE WHEN excluded.expiry != '' THEN excluded.expiry ELSE expiry END,
           mrp = CASE WHEN excluded.mrp > 0 THEN excluded.mrp ELSE mrp END,
           cost = CASE WHEN excluded.cost > 0 THEN excluded.cost ELSE cost END`,
        l.p.id, l.batch, l.expiry, l.mrp, l.cost, l.qty + l.free, t));
      if (l.mrp) statements.push(db(c).stmt('UPDATE products SET mrp = ? WHERE id = ?', l.mrp, l.p.id));
    }
    for (const id of ids) statements.push(restock(c, id, t));
    await db(c).batch(statements);
    const row = await db(c).one<{ id: number }>('SELECT id FROM purchases WHERE uid = ?', uid);
    await audit(c, 'purchase', { supplier: b.supplier, total });
    return c.json({ id: row!.id, total });
  });

  app.get('/api/purchases', async (c) => {
    staff(c);
    const rows = await db(c).all(
      `SELECT p.*, (SELECT COUNT(*) FROM purchase_items WHERE purchase_id = p.id) AS items FROM purchases p
        ${c.req.query('before') ? 'WHERE p.id < ?' : ''} ORDER BY p.id DESC LIMIT 50`,
      ...(c.req.query('before') ? [Number(c.req.query('before'))] : []));
    const suppliers = await db(c).all<{ supplier: string }>('SELECT DISTINCT supplier FROM purchases ORDER BY supplier LIMIT 200');
    return c.json({ items: rows, suppliers: suppliers.map((s) => s.supplier) });
  });

  app.get('/api/purchases/:id', async (c) => {
    staff(c);
    const p = await db(c).one('SELECT * FROM purchases WHERE id = ?', Number(c.req.param('id')));
    if (!p) fail('Not found', 404);
    const items = await db(c).all('SELECT * FROM purchase_items WHERE purchase_id = ? ORDER BY id', Number(c.req.param('id')));
    return c.json({ ...p, lines: items });
  });

  /** Deleting a purchase takes its stock out again (only while that stock is still there). */
  app.delete('/api/purchases/:id', async (c) => {
    owner(c);
    const id = Number(c.req.param('id'));
    const items = await db(c).all<{ product_id: number; batch: string; qty: number; free: number }>(
      'SELECT product_id, batch, qty, free FROM purchase_items WHERE purchase_id = ?', id);
    const t = now();
    const statements = items.map((i) => db(c).stmt('UPDATE batches SET qty = qty - ? WHERE product_id = ? AND batch = ?', i.qty + i.free, i.product_id, i.batch));
    statements.push(db(c).stmt('DELETE FROM purchase_items WHERE purchase_id = ?', id), db(c).stmt('DELETE FROM purchases WHERE id = ?', id));
    for (const pid of new Set(items.map((i) => i.product_id))) statements.push(restock(c, pid, t));
    try {
      await db(c).batch(statements);
    } catch (e) {
      if (String(e).includes('CHECK')) fail('Some of this stock is already sold. Change the batch stock instead.');
      throw e;
    }
    await audit(c, 'purchase delete', { id });
    return c.json({ ok: true });
  });

  // ---- dashboard ----

  app.get('/api/dashboard', async (c) => {
    staff(c);
    const today = istToday();
    const monthStart = today.slice(0, 8) + '01';
    const from14 = new Date(Date.parse(today) - 13 * 86400_000).toISOString().slice(0, 10);
    const one = async (sql: string, ...ps: (string | number)[]) => (await db(c).one<{ n: number }>(sql, ...ps))?.n ?? 0;
    const [salesToday, billsToday, salesMonth, placed, toBill, toDeliver, claimed, pending, returns, low, expiring, days] = await Promise.all([
      one("SELECT IFNULL(SUM(total), 0) AS n FROM invoices WHERE status = 'active' AND date = ?", today),
      one("SELECT COUNT(*) AS n FROM invoices WHERE status = 'active' AND date = ?", today),
      one("SELECT IFNULL(SUM(total), 0) AS n FROM invoices WHERE status = 'active' AND date >= ?", monthStart),
      one("SELECT COUNT(*) AS n FROM orders WHERE status = 'placed'"),
      one("SELECT COUNT(*) AS n FROM orders WHERE status = 'confirmed'"),
      one("SELECT COUNT(*) AS n FROM orders WHERE status IN ('packed', 'out')"),
      one("SELECT COUNT(*) AS n FROM payments WHERE status = 'claimed'"),
      one("SELECT COUNT(*) AS n FROM customers WHERE status = 'pending'"),
      one("SELECT COUNT(*) AS n FROM returns WHERE status = 'requested'"),
      one('SELECT COUNT(*) AS n FROM products WHERE active = 1 AND tracked = 1 AND stock <= reorder_level AND reorder_level > 0'),
      one("SELECT COUNT(*) AS n FROM batches WHERE qty > 0 AND expiry != '' AND expiry <= ?", monthPlus(3)),
      db(c).all<{ date: string; total: number }>(
        "SELECT date, SUM(total) AS total FROM invoices WHERE status = 'active' AND date >= ? GROUP BY date ORDER BY date", from14),
    ]);
    const bal = await balances(c);
    let outstanding = 0;
    for (const v of bal.values()) if (v > 0) outstanding += v;
    return c.json({ salesToday, billsToday, salesMonth, placed, toBill, toDeliver, claimed, pending, returns, low, expiring, days, outstanding });
  });

  // ---- backup ----

  /** Everything in one file (sessions and phone push addresses left out). */
  app.get('/api/backup', async (c) => {
    owner(c);
    const tables: Record<string, unknown[]> = {};
    for (const t of TABLES) {
      const rows = await db(c).all<Record<string, unknown>>(`SELECT * FROM ${t}`);
      tables[t] = rows.map((r) => {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(r)) out[k] = v instanceof ArrayBuffer ? { $b64: b64(v) } : Array.isArray(v) ? { $b64: b64(new Uint8Array(v as number[])) } : v;
        return out;
      });
    }
    await audit(c, 'backup download');
    return c.json({ app: 'mediorder', version: 1, at: new Date().toISOString(), tables });
  });

  /** Puts a backup file back, replacing everything. Owner only, and they must type RESTORE. */
  app.post('/api/restore', async (c) => {
    const u = owner(c);
    const b = await body<{ confirm?: string; backup?: { app?: string; tables?: Record<string, Record<string, unknown>[]> } }>(c);
    if (b.confirm !== 'RESTORE') fail('Type RESTORE to confirm');
    const data = b.backup;
    if (!data || data.app !== 'mediorder' || !data.tables) fail('This is not a MediOrder backup file');
    const users = data!.tables!.users ?? [];
    if (!users.some((x) => x.role === 'owner')) fail('The backup has no owner account');
    // Sessions point at users, so they go first (D1 checks foreign keys).
    const statements: D1PreparedStatement[] = [db(c).stmt('DELETE FROM sessions'), db(c).stmt('DELETE FROM push_subs')];
    for (const t of [...TABLES].reverse()) statements.push(db(c).stmt(`DELETE FROM ${t}`));
    await db(c).batch(statements);
    let rows = 0;
    for (const t of TABLES) {
      const list = data!.tables![t] ?? [];
      const out: D1PreparedStatement[] = [];
      for (const r of list) {
        const cols = Object.keys(r).filter((k) => /^[a-z_0-9]+$/.test(k));
        const vals = cols.map((k) => {
          const v = r[k] as unknown;
          if (v && typeof v === 'object' && '$b64' in (v as object)) {
            const bin = atob((v as { $b64: string }).$b64);
            const u8 = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
            return u8;
          }
          return v as string | number | null;
        });
        out.push(db(c).stmt(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...vals));
        rows++;
      }
      for (let i = 0; i < out.length; i += 1000) await db(c).batch(out.slice(i, i + 1000));
    }
    await audit(c, 'restore', { rows, by: u.phone });
    return c.json({ ok: true, rows });
  });

}
