// Setup, sign up, sign in, the signed-in person, notifications, push and files.
import type { Hono } from 'hono';
import { cleanPhone, STATES, validGstin } from '../../shared/calc';
import {
  checkNewPassword, checkPassword, endSession, hashPassword, isStaff, loginAllowed, loginFailed, loginOk, me, staff,
  startSession,
} from '../auth';
import { notify, staffIds, vapid } from '../push';
import {
  body, business, db, DEFAULT_BUSINESS, fail, FILE_KINDS, need, now, oneOf, putSetting, saveFile, str,
  type Env, type Vars,
} from '../util';

type App = Hono<{ Bindings: Env; Variables: Vars }>;

export const KIND_LIST = ['chemist', 'hospital', 'clinic', 'doctor'] as const;

export function phoneOf(v: unknown): string {
  const p = cleanPhone(String(v ?? ''));
  if (!p) fail('Enter a 10-digit mobile number');
  return p;
}

export function gstinOf(v: unknown): string {
  const g = str(v, 15, 'GSTIN').toUpperCase();
  if (g && !validGstin(g)) fail('GSTIN is not valid. Check it once.');
  return g;
}

export function stateOf(v: unknown, gstin = ''): string {
  const s = str(v, 2, 'State');
  if (s && !STATES[s]) fail('State is not valid');
  return s || (gstin ? gstin.slice(0, 2) : '');
}

export default function accountRoutes(app: App) {
  app.get('/api/health', (c) => c.json({ ok: true }));

  /** What the app needs before sign-in: is the shop set up, its name and contact. */
  app.get('/api/public', async (c) => {
    const owner = await db(c).one("SELECT id FROM users WHERE role = 'owner' LIMIT 1");
    const b = await business(c);
    const v = await vapid(c);
    return c.json({
      setupDone: !!owner,
      setupPossible: !!c.env.SETUP_CODE,
      business: { name: b.name, phone: b.phone, whatsapp: b.whatsapp, city: b.city, logo_file: b.logo_file, delivery_note: b.delivery_note },
      vapidKey: v.publicKey,
    });
  });

  /** First run: makes the owner account. Needs the setup code only the owner has. */
  app.post('/api/setup', async (c) => {
    const b = await body(c);
    if (!c.env.SETUP_CODE) fail('Setup code is not set on the server');
    if (await db(c).one("SELECT id FROM users WHERE role = 'owner' LIMIT 1")) fail('The shop is already set up. Sign in.');
    if (!(await loginAllowed(c, 'setup'))) fail('Too many tries. Wait 15 minutes.', 429);
    if (str(b.code, 200).replace(/\s/g, '') !== c.env.SETUP_CODE!.trim()) {
      await loginFailed(c, 'setup');
      fail('Setup code is wrong');
    }
    const phone = phoneOf(b.phone);
    const name = need(b.name, 80, 'Your name');
    const shop = need(b.shop, 120, 'Business name');
    const password = checkNewPassword(b.password);
    const stateCode = stateOf(b.state_code);
    await putSetting(c, 'business', { ...DEFAULT_BUSINESS, name: shop, phone, whatsapp: phone, state_code: stateCode, city: str(b.city, 60) });
    const r = await db(c).run('INSERT INTO users (role, name, phone, pass_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      'owner', name, phone, await hashPassword(password), now());
    await startSession(c, Number(r.meta.last_row_id));
    return c.json({ ok: true });
  });

  /** A chemist, hospital, clinic or doctor asks for an account. The shop approves it. */
  app.post('/api/register', async (c) => {
    const b = await body(c);
    const phone = phoneOf(b.phone);
    const password = checkNewPassword(b.password);
    if (await db(c).one('SELECT id FROM users WHERE phone = ?', phone)) fail('This mobile number already has an account. Sign in.');
    const kind = oneOf(b.kind, KIND_LIST, 'Type');
    const firm = need(b.firm, 120, kind === 'doctor' ? 'Clinic or doctor name' : 'Shop / firm name');
    const contact = need(b.contact, 80, 'Your name');
    const gstin = gstinOf(b.gstin);
    const dl = str(b.dl_no, 120, 'Drug licence number');
    const reg = str(b.reg_no, 60, 'Registration number');
    if (kind === 'chemist' && !dl) fail('Drug licence number is needed for a medical store');
    if (kind !== 'chemist' && !dl && !reg) fail('Enter the drug licence or registration number');
    const t = now();
    const licence = b.licence ? await saveFile(c, b.licence, 'licence', null) : null;
    const cu = await db(c).run(
      `INSERT INTO customers (firm, kind, contact, phone, email, address, city, state_code, pincode, gstin, dl_no, dl_expiry,
                              reg_no, license_file, status, credit_days, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      firm, kind, contact, phone, str(b.email, 120, 'Email'), need(b.address, 300, 'Address'), need(b.city, 60, 'City'),
      stateOf(b.state_code, gstin), str(b.pincode, 6, 'PIN code'), gstin, dl, str(b.dl_expiry, 10, 'Licence expiry'), reg, licence,
      (await business(c)).default_credit_days, t);
    const customerId = Number(cu.meta.last_row_id);
    const u = await db(c).run('INSERT INTO users (role, name, phone, pass_hash, customer_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      'customer', contact, phone, await hashPassword(password), customerId, t);
    if (licence) await db(c).run('UPDATE files SET user_id = ? WHERE id = ?', Number(u.meta.last_row_id), licence);
    await startSession(c, Number(u.meta.last_row_id));
    await notify(c, await staffIds(c), 'New customer wants to order', `${firm}, ${str(b.city, 60)}`, `#/customers/${customerId}`);
    return c.json({ ok: true });
  });

  app.post('/api/login', async (c) => {
    const b = await body(c);
    const phone = phoneOf(b.phone);
    if (!(await loginAllowed(c, phone))) fail('Too many wrong tries. Wait 15 minutes and try again.', 429);
    const u = await db(c).one<{ id: number; pass_hash: string; status: string }>(
      'SELECT id, pass_hash, status FROM users WHERE phone = ?', phone);
    if (!u || !(await checkPassword(String(b.password ?? ''), u.pass_hash))) {
      await loginFailed(c, phone);
      fail('Mobile number or password is wrong');
    }
    if (u!.status !== 'active') fail('This account is blocked. Call the shop.');
    await loginOk(c, phone);
    await startSession(c, u!.id);
    return c.json({ ok: true });
  });

  app.post('/api/logout', async (c) => {
    await endSession(c);
    return c.json({ ok: true });
  });

  app.get('/api/me', async (c) => {
    const u = c.get('user');
    if (!u) return c.json({ user: null });
    const customer = u.customer_id ? await db(c).one('SELECT * FROM customers WHERE id = ?', u.customer_id) : null;
    const unread = await db(c).one<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read = 0', u.id);
    const b = await business(c);
    return c.json({ user: u, customer, unread: unread?.n ?? 0, business: b });
  });

  app.post('/api/me/password', async (c) => {
    const u = me(c);
    const b = await body(c);
    const row = await db(c).one<{ pass_hash: string }>('SELECT pass_hash FROM users WHERE id = ?', u.id);
    if (!row || !(await checkPassword(String(b.old ?? ''), row.pass_hash))) fail('Old password is wrong');
    const hash = await hashPassword(checkNewPassword(b.new));
    await db(c).run('UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?', hash, u.id);
    return c.json({ ok: true });
  });

  /** A customer keeps their own contact details up to date. Firm, GSTIN and licence numbers are changed by the shop. */
  app.put('/api/me/profile', async (c) => {
    const u = me(c);
    const b = await body(c);
    if (u.customer_id) {
      const licence = b.licence ? await saveFile(c, b.licence, 'licence', u.id) : null;
      await db(c).run(
        `UPDATE customers SET contact = ?, email = ?, address = ?, city = ?, pincode = ?,
                license_file = COALESCE(?, license_file) WHERE id = ?`,
        need(b.contact, 80, 'Your name'), str(b.email, 120, 'Email'), need(b.address, 300, 'Address'), need(b.city, 60, 'City'),
        str(b.pincode, 6, 'PIN code'), licence, u.customer_id);
      if (licence) await notify(c, await staffIds(c), 'Customer sent a new licence photo', '', `#/customers/${u.customer_id}`);
    }
    await db(c).run('UPDATE users SET name = ? WHERE id = ?', need(b.contact ?? b.name, 80, 'Your name'), u.id);
    return c.json({ ok: true });
  });

  app.get('/api/notifications', async (c) => {
    const u = me(c);
    const rows = await db(c).all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100', u.id);
    return c.json({ items: rows });
  });

  app.post('/api/notifications/read', async (c) => {
    const u = me(c);
    await db(c).run('UPDATE notifications SET read = 1 WHERE user_id = ? AND read = 0', u.id);
    return c.json({ ok: true });
  });

  app.post('/api/push', async (c) => {
    const u = me(c);
    const b = await body<{ endpoint?: string; keys?: { p256dh?: string; auth?: string } }>(c);
    const endpoint = str(b.endpoint, 1000, 'endpoint');
    if (!endpoint.startsWith('https://')) fail('Bad push address');
    await db(c).run(
      `INSERT INTO push_subs (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
      u.id, endpoint, str(b.keys?.p256dh, 200, 'key'), str(b.keys?.auth, 100, 'key'), now());
    return c.json({ ok: true });
  });

  app.delete('/api/push', async (c) => {
    const b = await body<{ endpoint?: string }>(c);
    await db(c).run('DELETE FROM push_subs WHERE endpoint = ?', str(b.endpoint, 1000));
    return c.json({ ok: true });
  });

  app.post('/api/files', async (c) => {
    const u = me(c);
    const b = await body(c);
    const kind = oneOf(b.kind, FILE_KINDS, 'kind');
    if ((kind === 'product' || kind === 'logo') && !isStaff(u)) fail('Only the shop can do this', 403);
    const id = await saveFile(c, b.data, kind, u.id);
    return c.json({ id });
  });

  /** Product pictures and the logo are for everyone signed in; other files only for their sender and the shop. */
  app.get('/api/files/:id', async (c) => {
    const u = c.get('user');
    const f = await db(c).one<{ kind: string; mime: string; data: ArrayBuffer; user_id: number | null }>(
      'SELECT kind, mime, data, user_id FROM files WHERE id = ?', Number(c.req.param('id')));
    if (!f) return c.json({ error: 'Not found' }, 404);
    const open = f.kind === 'logo' || (f.kind === 'product' && u);
    if (!open && !(u && (isStaff(u) || f.user_id === u.id))) return c.json({ error: 'Not allowed' }, 403);
    // D1 gives BLOBs back as an array of numbers.
    const bytes = f.data instanceof ArrayBuffer ? new Uint8Array(f.data) : new Uint8Array(f.data as unknown as number[]);
    return new Response(bytes, {
      headers: {
        'Content-Type': f.mime,
        'Cache-Control': open ? 'public, max-age=86400' : 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'inline',
      },
    });
  });

  app.get('/api/audit', async (c) => {
    staff(c);
    const rows = await db(c).all(
      `SELECT a.*, u.name FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300`);
    return c.json({ items: rows });
  });

}
