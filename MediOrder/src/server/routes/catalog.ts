// Products, batches (stock with expiry), Excel import and offers.
//
// Phones keep the whole product list and search it themselves: the free plan allows ~5 million row reads a day,
// and a server search over thousands of medicines for every key press would use that up. /api/catalog?since=
// sends only what changed (products.updated_at moves on any change, stock too).
import type { Hono } from 'hono';
import { istToday, monthPlus, parseExpiry, parseScheme, toPaise } from '../../shared/calc';
import { isStaff, me, staff } from '../auth';
import { notify } from '../push';
import {
  audit, body, business, db, fail, int, need, now, num, str, type C, type Env, type Vars,
} from '../util';

type App = Hono<{ Bindings: Env; Variables: Vars }>;

export function ukey(name: string, pack: string, company: string): string {
  const n = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  return `${n(name)}|${n(pack)}|${n(company)}`;
}

/** Statement that recounts a product's stock from its batches (expired ones don't count). */
export function restock(c: C | { env: Env }, productId: number, t = now()) {
  const thisMonth = istToday().slice(0, 7);
  return db(c).stmt(
    `UPDATE products SET
       stock = (SELECT IFNULL(SUM(qty), 0) FROM batches WHERE product_id = products.id AND (expiry = '' OR expiry >= ?)),
       tracked = (SELECT COUNT(*) > 0 FROM batches WHERE product_id = products.id),
       updated_at = ?
     WHERE id = ?`, thisMonth, t, productId);
}

/** Once a day: batches that expired last month stop counting as stock. */
export async function recountExpired(env: Env) {
  const c = { env };
  const thisMonth = istToday().slice(0, 7);
  const rows = await db(c).all<{ product_id: number }>(
    `SELECT DISTINCT product_id FROM batches WHERE qty > 0 AND expiry != '' AND expiry < ? AND expiry >= ?`,
    thisMonth, monthPlus(-2).slice(0, 7));
  for (let i = 0; i < rows.length; i += 50) await db(c).batch(rows.slice(i, i + 50).map((r) => restock(c, r.product_id)));
}

const GST_RATES = [0, 0.1, 0.25, 1.5, 3, 5, 6, 12, 18, 28, 40];

interface ProductIn {
  name: string; company: string; salt: string; pack: string; category: string; hsn: string; gst: number; mrp: number;
  rate: number; scheme_buy: number; scheme_free: number; min_qty: number; schedule: string; rack: string;
  reorder_level: number; image_file: number | null; active: number;
}

function productIn(b: Record<string, unknown>): ProductIn {
  const gst = num(b.gst ?? 5, 'GST %', 0, 40);
  if (!GST_RATES.includes(gst)) fail('GST % is not a GST rate');
  const schedule = str(b.schedule, 10, 'Schedule').toUpperCase();
  return {
    name: need(b.name, 150, 'Medicine name'),
    company: str(b.company, 100, 'Company'),
    salt: str(b.salt, 300, 'Salt / composition'),
    pack: str(b.pack, 40, 'Pack'),
    category: str(b.category, 40, 'Category'),
    hsn: str(b.hsn, 10, 'HSN'),
    gst,
    mrp: int(b.mrp ?? 0, 'MRP', 0, 1e9),
    rate: int(b.rate ?? 0, 'Rate', 0, 1e9),
    scheme_buy: int(b.scheme_buy ?? 0, 'Scheme', 0, 10000),
    scheme_free: int(b.scheme_free ?? 0, 'Scheme', 0, 10000),
    min_qty: int(b.min_qty ?? 1, 'Minimum quantity', 1, 100000),
    schedule: ['', 'H', 'H1', 'X', 'G', 'OTC'].includes(schedule) ? schedule : fail('Schedule is not valid'),
    rack: str(b.rack, 30, 'Rack'),
    reorder_level: int(b.reorder_level ?? 0, 'Reorder level', 0, 1e7),
    image_file: b.image_file ? int(b.image_file, 'image') : null,
    active: b.active === false || b.active === 0 ? 0 : 1,
  };
}

export default function catalogRoutes(app: App) {
  app.get('/api/catalog', async (c) => {
    const u = me(c);
    const b = await business(c);
    const staffView = isStaff(u);
    const buyer = u.role === 'customer' && u.customer_status === 'approved';
    const showQty = staffView || b.show_stock_qty;
    const scope = `${staffView ? 'staff' : buyer ? 'buyer' : u.role === 'delivery' ? 'delivery' : 'guest'}:${showQty ? 1 : 0}:v1`;
    const since = Number(c.req.query('since') || 0);
    const full = !since || c.req.query('scope') !== scope;
    const t = now();
    const rows = full
      ? await db(c).all<Record<string, unknown>>(`SELECT * FROM products ${staffView ? '' : 'WHERE active = 1'}`)
      : await db(c).all<Record<string, unknown>>('SELECT * FROM products WHERE updated_at > ?', since - 2000);
    const items = rows.map((p) => {
      const stock = Number(p.stock);
      const level = !p.tracked ? -1 : stock <= 0 ? 0 : stock <= Math.max(Number(p.reorder_level), 5) ? 1 : 2;
      return {
        id: p.id, n: p.name, c: p.company, s: p.salt, p: p.pack, k: p.category, h: p.hsn, g: p.gst, m: p.mrp,
        r: staffView || buyer ? p.rate : null,
        sb: p.scheme_buy, sf: p.scheme_free, mq: p.min_qty, sc: p.schedule, img: p.image_file, a: p.active,
        lv: level, q: showQty ? stock : null,
        ...(staffView ? { rk: p.rack, rl: p.reorder_level } : {}),
      };
    });
    return c.json({ now: t, scope, full, items });
  });

  app.get('/api/products/:id', async (c) => {
    const u = me(c);
    const id = Number(c.req.param('id'));
    const p = await db(c).one<Record<string, unknown>>('SELECT * FROM products WHERE id = ?', id);
    if (!p || (!p.active && !isStaff(u))) fail('Medicine not found', 404);
    const subs = p!.salt
      ? await db(c).all('SELECT id FROM products WHERE salt = ? AND id != ? AND active = 1 LIMIT 30', p!.salt as string, id)
      : [];
    const out: Record<string, unknown> = { id, substitutes: subs.map((s) => s.id) };
    if (isStaff(u)) {
      out.batches = await db(c).all('SELECT * FROM batches WHERE product_id = ? ORDER BY expiry = \'\', expiry, id', id);
      out.sold30 = (await db(c).one<{ q: number }>(
        `SELECT IFNULL(SUM(ii.qty + ii.free), 0) AS q FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
          WHERE ii.product_id = ? AND i.status = 'active' AND i.date >= ?`, id, monthPlus(-1) + istToday().slice(7)))?.q ?? 0;
    }
    return c.json(out);
  });

  app.post('/api/products', async (c) => {
    staff(c);
    const p = productIn(await body(c));
    const key = ukey(p.name, p.pack, p.company);
    if (await db(c).one('SELECT id FROM products WHERE ukey = ?', key)) fail('This medicine (same name, pack and company) is already there');
    const t = now();
    const r = await db(c).run(
      `INSERT INTO products (name, company, salt, pack, category, hsn, gst, mrp, rate, scheme_buy, scheme_free, min_qty,
         schedule, rack, reorder_level, image_file, active, ukey, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.name, p.company, p.salt, p.pack, p.category, p.hsn, p.gst, p.mrp, p.rate, p.scheme_buy, p.scheme_free, p.min_qty,
      p.schedule, p.rack, p.reorder_level, p.image_file, p.active, key, t, t);
    await audit(c, 'product add', p.name);
    return c.json({ id: Number(r.meta.last_row_id) });
  });

  app.put('/api/products/:id', async (c) => {
    staff(c);
    const id = Number(c.req.param('id'));
    const p = productIn(await body(c));
    const key = ukey(p.name, p.pack, p.company);
    const other = await db(c).one<{ id: number }>('SELECT id FROM products WHERE ukey = ? AND id != ?', key, id);
    if (other) fail('Another medicine has the same name, pack and company');
    const r = await db(c).run(
      `UPDATE products SET name = ?, company = ?, salt = ?, pack = ?, category = ?, hsn = ?, gst = ?, mrp = ?, rate = ?,
         scheme_buy = ?, scheme_free = ?, min_qty = ?, schedule = ?, rack = ?, reorder_level = ?, image_file = ?, active = ?,
         ukey = ?, updated_at = ? WHERE id = ?`,
      p.name, p.company, p.salt, p.pack, p.category, p.hsn, p.gst, p.mrp, p.rate, p.scheme_buy, p.scheme_free, p.min_qty,
      p.schedule, p.rack, p.reorder_level, p.image_file, p.active, key, now(), id);
    if (!r.meta.changes) fail('Medicine not found', 404);
    await audit(c, 'product edit', { id, name: p.name, rate: p.rate, mrp: p.mrp, active: p.active });
    return c.json({ ok: true });
  });

  /** Adds a batch or sets a batch's stock (stock taking). */
  app.post('/api/batches', async (c) => {
    staff(c);
    const b = await body(c);
    const productId = int(b.product_id, 'product');
    if (!(await db(c).one('SELECT id FROM products WHERE id = ?', productId))) fail('Medicine not found', 404);
    const batch = need(b.batch, 30, 'Batch number').toUpperCase();
    const expiry = parseExpiry(b.expiry);
    if (b.expiry && !expiry) fail('Expiry is not valid. Write it like 03/27.');
    const qty = int(b.qty, 'Quantity', 0, 1e7);
    await db(c).batch([
      db(c).stmt(
        `INSERT INTO batches (product_id, batch, expiry, mrp, cost, qty, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(product_id, batch) DO UPDATE SET expiry = excluded.expiry, mrp = excluded.mrp, cost = excluded.cost,
           qty = excluded.qty`,
        productId, batch, expiry, int(b.mrp ?? 0, 'MRP'), int(b.cost ?? 0, 'Cost'), qty, now()),
      restock(c, productId),
    ]);
    await audit(c, 'stock set', { productId, batch, qty });
    return c.json({ ok: true });
  });

  app.put('/api/batches/:id', async (c) => {
    staff(c);
    const id = Number(c.req.param('id'));
    const b = await body(c);
    const old = await db(c).one<{ product_id: number; qty: number; batch: string }>('SELECT product_id, qty, batch FROM batches WHERE id = ?', id);
    if (!old) fail('Batch not found', 404);
    const expiry = parseExpiry(b.expiry);
    if (b.expiry && !expiry) fail('Expiry is not valid. Write it like 03/27.');
    const qty = int(b.qty, 'Quantity', 0, 1e7);
    await db(c).batch([
      db(c).stmt('UPDATE batches SET batch = ?, expiry = ?, mrp = ?, cost = ?, qty = ? WHERE id = ?',
        need(b.batch, 30, 'Batch number').toUpperCase(), expiry, int(b.mrp ?? 0, 'MRP'), int(b.cost ?? 0, 'Cost'), qty, id),
      restock(c, old!.product_id),
    ]);
    await audit(c, 'stock edit', { batch: old!.batch, from: old!.qty, to: qty });
    return c.json({ ok: true });
  });

  /**
   * Excel import. The phone reads the sheet and sends rows in parts of up to 200.
   * Same name + pack + company updates the medicine; a batch with stock sets that batch's quantity.
   */
  app.post('/api/products/import', async (c) => {
    staff(c);
    const b = await body<{ rows?: Record<string, unknown>[] }>(c);
    const rows = Array.isArray(b.rows) ? b.rows.slice(0, 200) : [];
    if (!rows.length) fail('No rows to add');
    const t = now();
    const errors: string[] = [];
    const products: ProductIn[] = [];
    const given: Set<string>[] = [];
    const stock: { key: string; batch: string; expiry: string; qty: number; cost: number; mrp: number }[] = [];
    rows.forEach((r, i) => {
      try {
        const [sb, sf] = parseScheme(r.scheme);
        const p = productIn({
          ...r,
          mrp: toPaise(String(r.mrp ?? '')) || 0,
          rate: toPaise(String(r.rate ?? '')) || 0,
          gst: r.gst === '' || r.gst == null ? 5 : Number(String(r.gst).replace('%', '')),
          scheme_buy: sb,
          scheme_free: sf,
          min_qty: r.min_qty ? r.min_qty : 1,
          reorder_level: r.reorder_level || 0,
          schedule: String(r.schedule ?? '').toUpperCase().replace('SCHEDULE', '').trim(),
        });
        products.push(p);
        given.push(new Set(Object.keys(r).filter((k) => r[k] != null && String(r[k]).trim() !== '')));
        const qtyText = String(r.qty ?? '').trim();
        if (qtyText !== '' || r.batch) {
          stock.push({
            key: ukey(p.name, p.pack, p.company),
            batch: str(r.batch, 30, 'Batch').toUpperCase() || 'OPENING',
            expiry: parseExpiry(r.expiry),
            qty: Math.max(0, Math.round(Number(qtyText) || 0)),
            cost: toPaise(String(r.cost ?? '')) || 0,
            mrp: p.mrp,
          });
        }
      } catch (e) {
        errors.push(`Row ${Number(r._row ?? i + 2)}: ${(e as Error).message}`);
      }
    });
    const keys = [...new Set(products.map((p) => ukey(p.name, p.pack, p.company)))];
    const before = new Set<string>();
    for (let i = 0; i < keys.length; i += 90) {
      const part = keys.slice(i, i + 90);
      const have = await db(c).all<{ ukey: string }>(`SELECT ukey FROM products WHERE ukey IN (${part.map(() => '?').join(',')})`, ...part);
      have.forEach((h) => before.add(h.ukey));
    }
    const statements = products.map((p, i) => {
      const has = (k: string) => given[i].has(k) ? 1 : 0;
      return db(c).stmt(
        `INSERT INTO products (name, company, salt, pack, category, hsn, gst, mrp, rate, scheme_buy, scheme_free, min_qty,
           schedule, rack, reorder_level, active, ukey, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(ukey) DO UPDATE SET salt = CASE WHEN excluded.salt != '' THEN excluded.salt ELSE salt END,
           category = CASE WHEN excluded.category != '' THEN excluded.category ELSE category END,
           hsn = CASE WHEN excluded.hsn != '' THEN excluded.hsn ELSE hsn END,
           gst = CASE WHEN ? THEN excluded.gst ELSE gst END,
           mrp = CASE WHEN excluded.mrp > 0 THEN excluded.mrp ELSE mrp END,
           rate = CASE WHEN excluded.rate > 0 THEN excluded.rate ELSE rate END,
           scheme_buy = CASE WHEN ? THEN excluded.scheme_buy ELSE scheme_buy END,
           scheme_free = CASE WHEN ? THEN excluded.scheme_free ELSE scheme_free END,
           min_qty = CASE WHEN ? THEN excluded.min_qty ELSE min_qty END,
           schedule = CASE WHEN ? THEN excluded.schedule ELSE schedule END,
           rack = CASE WHEN excluded.rack != '' THEN excluded.rack ELSE rack END,
           reorder_level = CASE WHEN ? THEN excluded.reorder_level ELSE reorder_level END,
           active = 1, updated_at = excluded.updated_at`,
        p.name, p.company, p.salt, p.pack, p.category, p.hsn, p.gst, p.mrp, p.rate, p.scheme_buy, p.scheme_free, p.min_qty,
        p.schedule, p.rack, p.reorder_level, ukey(p.name, p.pack, p.company), t, t,
        has('gst'), has('scheme'), has('scheme'), has('min_qty'), has('schedule'), has('reorder_level'));
    });
    for (const s of stock) {
      statements.push(db(c).stmt(
        `INSERT INTO batches (product_id, batch, expiry, mrp, cost, qty, created_at)
         SELECT id, ?, ?, ?, ?, ?, ? FROM products WHERE ukey = ?
         ON CONFLICT(product_id, batch) DO UPDATE SET expiry = excluded.expiry, mrp = excluded.mrp,
           cost = CASE WHEN excluded.cost > 0 THEN excluded.cost ELSE cost END, qty = excluded.qty`,
        s.batch, s.expiry, s.mrp, s.cost, s.qty, t, s.key));
    }
    const thisMonth = istToday().slice(0, 7);
    for (const key of new Set(stock.map((s) => s.key))) {
      statements.push(db(c).stmt(
        `UPDATE products SET
           stock = (SELECT IFNULL(SUM(qty), 0) FROM batches WHERE product_id = products.id AND (expiry = '' OR expiry >= ?)),
           tracked = 1 WHERE ukey = ?`, thisMonth, key));
    }
    for (let i = 0; i < statements.length; i += 500) await db(c).batch(statements.slice(i, i + 500));
    const added = keys.filter((k) => !before.has(k)).length;
    await audit(c, 'import products', { added, updated: keys.length - added, batches: stock.length });
    return c.json({ added, updated: keys.length - added, batches: stock.length, errors });
  });

  // ---- offers shown on the customers' home page ----

  app.get('/api/offers', async (c) => {
    const u = me(c);
    const rows = await db(c).all(
      `SELECT * FROM offers ${isStaff(u) ? '' : 'WHERE active = 1'} ORDER BY id DESC LIMIT 50`);
    return c.json({ items: rows });
  });

  app.post('/api/offers', async (c) => {
    staff(c);
    const b = await body(c);
    const title = need(b.title, 120, 'Title');
    const text = str(b.body, 500, 'Details');
    const productId = b.product_id ? int(b.product_id, 'product') : null;
    const r = await db(c).run('INSERT INTO offers (title, body, product_id, active, created_at) VALUES (?, ?, ?, 1, ?)',
      title, text, productId, now());
    if (b.notify) {
      const ids = (await db(c).all<{ id: number }>(
        `SELECT u.id FROM users u JOIN customers cu ON cu.id = u.customer_id
          WHERE u.role = 'customer' AND u.status = 'active' AND cu.status = 'approved'`)).map((x) => x.id);
      await notify(c, ids, title, text, productId ? `#/product/${productId}` : '#/');
    }
    return c.json({ id: Number(r.meta.last_row_id) });
  });

  app.put('/api/offers/:id', async (c) => {
    staff(c);
    const b = await body(c);
    await db(c).run('UPDATE offers SET active = ? WHERE id = ?', b.active ? 1 : 0, Number(c.req.param('id')));
    return c.json({ ok: true });
  });

  app.delete('/api/offers/:id', async (c) => {
    staff(c);
    await db(c).run('DELETE FROM offers WHERE id = ?', Number(c.req.param('id')));
    return c.json({ ok: true });
  });

}
