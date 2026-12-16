// Reports for the shop: sales, GST (GSTR-1 style), stock, expiry, outstanding, payments.
import type { Hono } from 'hono';
import { istToday, monthPlus } from '../../shared/calc';
import { staff } from '../auth';
import { date, db, int, type C, type Env, type Vars } from '../util';
import { allLedgers } from './money';

type App = Hono<{ Bindings: Env; Variables: Vars }>;

function range(c: C): [string, string] {
  const today = istToday();
  const from = c.req.query('from') ? date(c.req.query('from'), 'From') : today.slice(0, 8) + '01';
  const to = c.req.query('to') ? date(c.req.query('to'), 'To') : today;
  return [from, to];
}

export default function reportRoutes(app: App) {
  app.get('/api/reports/sales', async (c) => {
    staff(c);
    const [from, to] = range(c);
    const [totals, days, customers, products, companies] = await Promise.all([
      db(c).one(`SELECT COUNT(*) AS count, IFNULL(SUM(gross), 0) AS gross, IFNULL(SUM(discount), 0) AS discount,
                   IFNULL(SUM(taxable), 0) AS taxable, IFNULL(SUM(cgst), 0) AS cgst, IFNULL(SUM(sgst), 0) AS sgst,
                   IFNULL(SUM(igst), 0) AS igst, IFNULL(SUM(total), 0) AS total
                   FROM invoices WHERE status = 'active' AND date BETWEEN ? AND ?`, from, to),
      db(c).all(`SELECT date, COUNT(*) AS count, SUM(total) AS total FROM invoices
                  WHERE status = 'active' AND date BETWEEN ? AND ? GROUP BY date ORDER BY date`, from, to),
      db(c).all(`SELECT i.customer_id AS id, cu.firm, cu.city, COUNT(*) AS count, SUM(i.total) AS total
                   FROM invoices i JOIN customers cu ON cu.id = i.customer_id
                  WHERE i.status = 'active' AND i.date BETWEEN ? AND ? GROUP BY i.customer_id ORDER BY total DESC LIMIT 100`, from, to),
      db(c).all(`SELECT ii.product_id, ii.name, ii.pack, ii.company, SUM(ii.qty) AS qty, SUM(ii.free) AS free,
                        SUM(ii.taxable) AS taxable, SUM(ii.amount) AS amount
                   FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
                  WHERE i.status = 'active' AND i.date BETWEEN ? AND ? GROUP BY ii.product_id ORDER BY amount DESC LIMIT 200`, from, to),
      db(c).all(`SELECT ii.company, SUM(ii.taxable) AS taxable, SUM(ii.amount) AS amount
                   FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
                  WHERE i.status = 'active' AND i.date BETWEEN ? AND ? GROUP BY ii.company ORDER BY amount DESC LIMIT 100`, from, to),
    ]);
    return c.json({ from, to, totals, days, customers, products, companies });
  });

  /** GSTR-1 style: B2B bills by GSTIN, B2C totals by rate, HSN summary and credit notes. */
  app.get('/api/reports/gst', async (c) => {
    staff(c);
    const [from, to] = range(c);
    const [rows, credits] = await Promise.all([
      db(c).all<{ id: number; no: string; date: string; total: number; interstate: number; party: string; gst: number; hsn: string;
        qty: number; taxable: number; tax: number }>(
        `SELECT i.id, i.no, i.date, i.total, i.interstate, i.party, ii.gst, ii.hsn, SUM(ii.qty + ii.free) AS qty,
                SUM(ii.taxable) AS taxable, SUM(ii.tax) AS tax
           FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
          WHERE i.status = 'active' AND i.date BETWEEN ? AND ?
          GROUP BY i.id, ii.gst, ii.hsn ORDER BY i.date, i.id`, from, to),
      db(c).all<{ credit_no: string; credit_date: string; firm: string; gstin: string; interstate: number; taxable: number; tax: number; total: number }>(
        `SELECT r.credit_no, r.credit_date, cu.firm, cu.gstin, r.interstate, r.taxable, r.tax, r.total
           FROM returns r JOIN customers cu ON cu.id = r.customer_id
          WHERE r.status = 'approved' AND r.credit_date BETWEEN ? AND ? ORDER BY r.credit_date`, from, to),
    ]);
    const split = (taxable: number, tax: number, gst: number, inter: number) => {
      if (inter) return { igst: tax, cgst: 0, sgst: 0 };
      const cgst = Math.round((taxable * gst) / 200);
      return { igst: 0, cgst, sgst: tax - cgst };
    };
    const b2b = new Map<string, Record<string, unknown>>();
    const b2c = new Map<string, { gst: number; interstate: number; taxable: number; igst: number; cgst: number; sgst: number }>();
    const hsn = new Map<string, { hsn: string; gst: number; qty: number; taxable: number; igst: number; cgst: number; sgst: number }>();
    for (const r of rows) {
      const party = JSON.parse(r.party) as { gstin: string; firm: string; state_code: string };
      const t = split(r.taxable, r.tax, r.gst, r.interstate);
      if (party.gstin) {
        const key = `${r.id}|${r.gst}`;
        const have = b2b.get(key) as { taxable: number; igst: number; cgst: number; sgst: number } | undefined;
        if (have) {
          have.taxable += r.taxable; have.igst += t.igst; have.cgst += t.cgst; have.sgst += t.sgst;
        } else {
          b2b.set(key, { gstin: party.gstin, firm: party.firm, no: r.no, date: r.date, value: r.total, place: party.state_code,
            gst: r.gst, taxable: r.taxable, ...t });
        }
      } else {
        const key = `${r.gst}|${r.interstate}`;
        const h = b2c.get(key) ?? { gst: r.gst, interstate: r.interstate, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
        h.taxable += r.taxable; h.igst += t.igst; h.cgst += t.cgst; h.sgst += t.sgst;
        b2c.set(key, h);
      }
      const hk = `${r.hsn}|${r.gst}`;
      const hh = hsn.get(hk) ?? { hsn: r.hsn, gst: r.gst, qty: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
      hh.qty += r.qty; hh.taxable += r.taxable; hh.igst += t.igst; hh.cgst += t.cgst; hh.sgst += t.sgst;
      hsn.set(hk, hh);
    }
    const credit = credits.map((r) => {
      const igst = r.interstate ? r.tax : 0;
      const cgst = r.interstate ? 0 : Math.floor(r.tax / 2);
      return { ...r, igst, cgst, sgst: r.interstate ? 0 : r.tax - cgst };
    });
    const sum = (list: { taxable: number; igst: number; cgst: number; sgst: number }[]) =>
      list.reduce((a, x) => ({ taxable: a.taxable + x.taxable, igst: a.igst + x.igst, cgst: a.cgst + x.cgst, sgst: a.sgst + x.sgst }),
        { taxable: 0, igst: 0, cgst: 0, sgst: 0 });
    const all = [...hsn.values()];
    return c.json({
      from, to,
      b2b: [...b2b.values()],
      b2c: [...b2c.values()].sort((a, b) => a.gst - b.gst),
      hsn: all.sort((a, b) => a.hsn.localeCompare(b.hsn) || a.gst - b.gst),
      credit,
      totals: { sales: sum(all), credit: sum(credit) },
    });
  });

  app.get('/api/reports/stock', async (c) => {
    staff(c);
    const rows = await db(c).all(
      `SELECT p.id, p.name, p.pack, p.company, p.rate, p.mrp, p.stock, p.reorder_level, p.rack,
              IFNULL(SUM(CASE WHEN b.expiry = '' OR b.expiry >= ? THEN b.qty * b.cost ELSE 0 END), 0) AS cost_value
         FROM products p LEFT JOIN batches b ON b.product_id = p.id
        WHERE p.active = 1 AND p.tracked = 1 GROUP BY p.id ORDER BY p.name`, istToday().slice(0, 7));
    return c.json({ items: rows });
  });

  app.get('/api/reports/expiry', async (c) => {
    staff(c);
    const months = int(c.req.query('months') ?? 3, 'months', 0, 24);
    const rows = await db(c).all(
      `SELECT b.id, b.product_id, p.name, p.pack, p.company, b.batch, b.expiry, b.qty, b.cost, b.mrp, p.rate
         FROM batches b JOIN products p ON p.id = b.product_id
        WHERE b.qty > 0 AND b.expiry != '' AND b.expiry <= ? ORDER BY b.expiry, p.name`, monthPlus(months));
    return c.json({ months, today: istToday().slice(0, 7), items: rows });
  });

  app.get('/api/reports/outstanding', async (c) => {
    staff(c);
    const rows = (await allLedgers(c)).filter((r) => r.balance !== 0 || r.claimed).sort((a, b) => b.balance - a.balance);
    return c.json({ items: rows });
  });

  app.get('/api/reports/payments', async (c) => {
    staff(c);
    const [from, to] = range(c);
    const [items, modes] = await Promise.all([
      db(c).all(`SELECT p.*, cu.firm, u.name AS by_name FROM payments p JOIN customers cu ON cu.id = p.customer_id
                   LEFT JOIN users u ON u.id = p.user_id
                  WHERE p.status = 'confirmed' AND p.date BETWEEN ? AND ? ORDER BY p.date, p.id`, from, to),
      db(c).all(`SELECT mode, COUNT(*) AS count, SUM(amount) AS total FROM payments
                  WHERE status = 'confirmed' AND date BETWEEN ? AND ? GROUP BY mode`, from, to),
    ]);
    return c.json({ from, to, items, modes });
  });
}
