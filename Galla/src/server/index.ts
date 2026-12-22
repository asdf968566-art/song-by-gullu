// Galla server: sign-up / sign-in, staff, devices (bill series) and record sync. All shop logic runs on the phone.
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { allowed, checkNewPassword, checkPassword, count, endSession, hashPassword, ip, loadUser, me, owner, sameOrigin, startSession } from './auth';
import { body, cleanPhone, db, Fail, fail, need, now, seriesName, sha256hex, str, type C, type Env, type User, type Vars } from './util';
import { CANCELLABLE, KINDS, OWNER_KINDS, type Kind } from '../shared/types';

const app = new Hono<{ Bindings: Env; Variables: Vars }>();

app.use('/api/*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
});
app.use('/api/*', sameOrigin);
app.use('/api/*', loadUser);

const HOUR = 3600_000;

function meJson(u: User) {
  return { user: { id: u.id, name: u.name, phone: u.phone, role: u.role }, shop: { id: u.shop_id, name: u.shop_name } };
}

async function userByPhone(c: C, phone: string) {
  return db(c).one<User & { pass_hash: string; active: number }>(
    `SELECT u.id, u.shop_id, u.role, u.name, u.phone, u.pass_hash, u.active, s.name AS shop_name
       FROM users u JOIN shops s ON s.id = u.shop_id WHERE u.phone = ?`, phone);
}

app.get('/api/health', (c) => c.json({ ok: true, time: now() }));

// ---- account ----

app.post('/api/signup', async (c) => {
  const b = await body<{ shop: string; name: string; phone: string; password: string }>(c);
  const shop = need(b.shop, 80, 'Shop name');
  const name = need(b.name, 60, 'Your name');
  const phone = cleanPhone(b.phone);
  if (!phone) fail('Enter a 10-digit mobile number');
  const password = checkNewPassword(b.password);
  if (!(await allowed(c, 'signup:' + ip(c), 6, 24 * HOUR))) fail('Too many new shops from this internet today. Try tomorrow.', 429);
  if (await db(c).one('SELECT id FROM users WHERE phone = ?', phone)) fail('This mobile number already has an account. Sign in instead.');
  await count(c, 'signup:' + ip(c), 24 * HOUR);
  const t = now();
  const hash = await hashPassword(password);
  const s = await db(c).one<{ id: number }>('INSERT INTO shops (name, created_at) VALUES (?, ?) RETURNING id', shop, t);
  const u = await db(c).one<{ id: number }>(
    `INSERT INTO users (shop_id, role, name, phone, pass_hash, created_at) VALUES (?, 'owner', ?, ?, ?, ?) RETURNING id`,
    s!.id, name, phone, hash, t);
  await startSession(c, u!.id);
  return c.json(meJson({ id: u!.id, shop_id: s!.id, role: 'owner', name, phone, shop_name: shop }));
});

app.post('/api/login', async (c) => {
  const b = await body<{ phone: string; password: string }>(c);
  const phone = cleanPhone(b.phone);
  if (!phone) fail('Enter your 10-digit mobile number');
  const password = str(b.password, 100, 'Password');
  if (!(await allowed(c, 'login:' + phone, 8, HOUR / 4)) || !(await allowed(c, 'loginip:' + ip(c), 40, HOUR / 4))) {
    fail('Too many wrong passwords. Wait 15 minutes and try again.', 429);
  }
  const u = await userByPhone(c, phone);
  if (!u || !(await checkPassword(password, u.pass_hash))) {
    await count(c, 'login:' + phone, HOUR / 4);
    await count(c, 'loginip:' + ip(c), HOUR / 4);
    fail('Wrong mobile number or password');
  }
  if (!u!.active) fail('The owner has switched off this login');
  await db(c).run('DELETE FROM limits WHERE key = ?', 'login:' + phone);
  await startSession(c, u!.id);
  return c.json(meJson(u!));
});

app.post('/api/logout', async (c) => {
  await endSession(c);
  return c.json({ ok: true });
});

app.get('/api/me', (c) => c.json(meJson(me(c))));

app.post('/api/password', async (c) => {
  const u = me(c);
  const b = await body<{ old: string; password: string }>(c);
  const row = await db(c).one<{ pass_hash: string }>('SELECT pass_hash FROM users WHERE id = ?', u.id);
  if (!row || !(await checkPassword(str(b.old, 100), row.pass_hash))) fail('Your current password is wrong');
  const d = db(c);
  // Other phones signed in with this login must sign in again; this phone stays signed in.
  const mine = await sha256hex(getCookie(c, 'galla_session') ?? '');
  await d.batch([
    d.stmt('UPDATE users SET pass_hash = ? WHERE id = ?', await hashPassword(checkNewPassword(b.password)), u.id),
    d.stmt('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', u.id, mine),
  ]);
  return c.json({ ok: true });
});

app.post('/api/shop', async (c) => {
  const u = owner(c);
  const b = await body<{ name: string }>(c);
  await db(c).run('UPDATE shops SET name = ? WHERE id = ?', need(b.name, 80, 'Shop name'), u.shop_id);
  return c.json({ ok: true });
});

/** Deletes the shop and everything in it, after the owner types their password. */
app.post('/api/shop/delete', async (c) => {
  const u = owner(c);
  const b = await body<{ password: string }>(c);
  const row = await db(c).one<{ pass_hash: string }>('SELECT pass_hash FROM users WHERE id = ?', u.id);
  if (!row || !(await checkPassword(str(b.password, 100), row.pass_hash))) fail('Wrong password');
  const d = db(c);
  await d.batch([
    d.stmt('DELETE FROM records WHERE shop_id = ?', u.shop_id),
    d.stmt('DELETE FROM devices WHERE shop_id = ?', u.shop_id),
    d.stmt('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE shop_id = ?)', u.shop_id),
    d.stmt('DELETE FROM users WHERE shop_id = ?', u.shop_id),
    d.stmt('DELETE FROM shops WHERE id = ?', u.shop_id),
  ]);
  await endSession(c);
  return c.json({ ok: true });
});

// ---- staff ----

app.get('/api/staff', async (c) => {
  const u = owner(c);
  const rows = await db(c).all(
    'SELECT id, role, name, phone, active, created_at, last_login FROM users WHERE shop_id = ? ORDER BY role DESC, name', u.shop_id);
  const devices = await db(c).all(
    'SELECT device_id, series, name, last_seen FROM devices WHERE shop_id = ? ORDER BY series', u.shop_id);
  return c.json({ staff: rows, devices });
});

app.post('/api/staff', async (c) => {
  const u = owner(c);
  const b = await body<{ name: string; phone: string; password: string }>(c);
  const name = need(b.name, 60, 'Name');
  const phone = cleanPhone(b.phone);
  if (!phone) fail('Enter a 10-digit mobile number');
  const password = checkNewPassword(b.password);
  if (await db(c).one('SELECT id FROM users WHERE phone = ?', phone)) fail('This mobile number already has a login');
  const n = await db(c).one<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE shop_id = ?', u.shop_id);
  if ((n?.n ?? 0) >= 25) fail('A shop can have 25 logins');
  await db(c).run(`INSERT INTO users (shop_id, role, name, phone, pass_hash, created_at) VALUES (?, 'staff', ?, ?, ?, ?)`,
    u.shop_id, name, phone, await hashPassword(password), now());
  return c.json({ ok: true });
});

app.post('/api/staff/:id', async (c) => {
  const u = owner(c);
  const id = Number(c.req.param('id'));
  const b = await body<{ active?: boolean; password?: string; name?: string }>(c);
  const s = await db(c).one<{ role: string }>('SELECT role FROM users WHERE id = ? AND shop_id = ?', id, u.shop_id);
  if (!s) fail('Not found', 404);
  if (s!.role === 'owner') fail('Change your own login in Account');
  const d = db(c);
  const ops: D1PreparedStatement[] = [];
  if (b.name !== undefined) ops.push(d.stmt('UPDATE users SET name = ? WHERE id = ?', need(b.name, 60, 'Name'), id));
  if (b.password !== undefined) {
    ops.push(d.stmt('UPDATE users SET pass_hash = ? WHERE id = ?', await hashPassword(checkNewPassword(b.password)), id));
    ops.push(d.stmt('DELETE FROM sessions WHERE user_id = ?', id));
  }
  if (b.active !== undefined) {
    ops.push(d.stmt('UPDATE users SET active = ? WHERE id = ?', b.active ? 1 : 0, id));
    if (!b.active) ops.push(d.stmt('DELETE FROM sessions WHERE user_id = ?', id));
  }
  if (ops.length) await d.batch(ops);
  return c.json({ ok: true });
});

app.post('/api/staff/:id/delete', async (c) => {
  const u = owner(c);
  const id = Number(c.req.param('id'));
  const s = await db(c).one<{ role: string }>('SELECT role FROM users WHERE id = ? AND shop_id = ?', id, u.shop_id);
  if (!s) fail('Not found', 404);
  if (s!.role === 'owner') fail('The owner login cannot be removed');
  const d = db(c);
  await d.batch([d.stmt('DELETE FROM sessions WHERE user_id = ?', id), d.stmt('DELETE FROM users WHERE id = ?', id)]);
  return c.json({ ok: true });
});

// ---- devices and sync ----

/** A phone's bill series letter. The same phone keeps its letter; a new phone gets the next one. */
app.post('/api/device', async (c) => {
  const u = me(c);
  const b = await body<{ deviceId: string; name?: string }>(c);
  const deviceId = need(b.deviceId, 64, 'Device');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) fail('Device is not valid');
  const name = str(b.name, 80);
  const t = now();
  const got = await db(c).one<{ series: string }>('SELECT series FROM devices WHERE shop_id = ? AND device_id = ?', u.shop_id, deviceId);
  if (got) {
    await db(c).run('UPDATE devices SET last_seen = ?, user_id = ?, name = COALESCE(NULLIF(?, \'\'), name) WHERE shop_id = ? AND device_id = ?',
      t, u.id, name, u.shop_id, deviceId);
    return c.json({ series: got.series });
  }
  const s = await db(c).one<{ next_series: number }>('UPDATE shops SET next_series = next_series + 1 WHERE id = ? RETURNING next_series', u.shop_id);
  const series = seriesName(s!.next_series - 1);
  await db(c).run('INSERT INTO devices (shop_id, device_id, series, name, user_id, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)',
    u.shop_id, deviceId, series, name, u.id, t, t);
  return c.json({ series });
});

interface Change {
  id: string;
  kind: Kind;
  updatedAt: number;
  deleted?: boolean;
  data: Record<string, unknown>;
}

const PULL_LIMIT = 1000;
const PUSH_LIMIT = 400;

/** Takes the phone's changes (newer wins) and gives back everything changed after its cursor. */
app.post('/api/sync', async (c) => {
  const u = me(c);
  const b = await body<{ cursor?: number; changes?: Change[]; deviceId?: string }>(c);
  const cursor = Math.max(0, Math.floor(Number(b.cursor) || 0));
  const changes = Array.isArray(b.changes) ? b.changes : [];
  if (changes.length > PUSH_LIMIT) fail('Too many changes at once');
  const d = db(c);
  const rejected: { id: string; reason: string }[] = [];
  const ok: Change[] = [];
  for (const ch of changes) {
    const id = String(ch?.id ?? '');
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || !KINDS.includes(ch.kind) || !Number.isFinite(ch.updatedAt) || typeof ch.data !== 'object' || !ch.data) {
      rejected.push({ id, reason: 'not valid' });
      continue;
    }
    ok.push(ch);
  }
  // What the server has now for these ids (D1 takes at most 100 values a statement).
  const have = new Map<string, { kind: string; data: string; updated_at: number; deleted: number }>();
  for (let i = 0; i < ok.length; i += 90) {
    const part = ok.slice(i, i + 90);
    const rows = await d.all<{ id: string; kind: string; data: string; updated_at: number; deleted: number }>(
      `SELECT id, kind, data, updated_at, deleted FROM records WHERE shop_id = ? AND id IN (${part.map(() => '?').join(',')})`,
      u.shop_id, ...part.map((x) => x.id));
    for (const r of rows) have.set(r.id, r);
  }
  const writes: D1PreparedStatement[] = [];
  for (const ch of ok) {
    const old = have.get(ch.id);
    if (old && old.updated_at >= ch.updatedAt) continue; // the server already has this or a newer copy
    if (old && old.kind !== ch.kind) {
      rejected.push({ id: ch.id, reason: 'kind changed' });
      continue;
    }
    const json = JSON.stringify(ch.data);
    if (json.length > 200_000) {
      rejected.push({ id: ch.id, reason: 'too big' });
      continue;
    }
    if (u.role !== 'owner') {
      const wasCancelled = old ? !!(JSON.parse(old.data) as { cancelled?: boolean }).cancelled : false;
      if (OWNER_KINDS.includes(ch.kind)) {
        rejected.push({ id: ch.id, reason: 'Only the owner can change this' });
        continue;
      }
      if (ch.deleted && !old?.deleted) {
        rejected.push({ id: ch.id, reason: 'Only the owner can delete' });
        continue;
      }
      if (CANCELLABLE.includes(ch.kind) && (ch.data as { cancelled?: boolean }).cancelled && !wasCancelled) {
        rejected.push({ id: ch.id, reason: 'Only the owner can cancel' });
        continue;
      }
    }
    writes.push(d.stmt(
      `INSERT OR REPLACE INTO records (shop_id, id, kind, data, updated_at, deleted)
       SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM records WHERE shop_id = ? AND id = ? AND updated_at >= ?)`,
      u.shop_id, ch.id, ch.kind, json, ch.updatedAt, ch.deleted ? 1 : 0, u.shop_id, ch.id, ch.updatedAt));
  }
  for (let i = 0; i < writes.length; i += 100) await d.batch(writes.slice(i, i + 100));
  if (b.deviceId) await d.run('UPDATE devices SET last_seen = ? WHERE shop_id = ? AND device_id = ?', now(), u.shop_id, String(b.deviceId).slice(0, 64));

  const rows = await d.all<{ seq: number; id: string; kind: string; data: string; updated_at: number; deleted: number }>(
    'SELECT seq, id, kind, data, updated_at, deleted FROM records WHERE shop_id = ? AND seq > ? ORDER BY seq LIMIT ?',
    u.shop_id, cursor, PULL_LIMIT);
  const out = rows.map(toRecord);
  // Turned-down changes: send the server's copy back so the phone undoes them.
  const sentIds = new Set(rows.map((r) => r.id));
  const revert = rejected.filter((r) => r.id && have.has(r.id) && !sentIds.has(r.id)).map((r) => {
    const h = have.get(r.id)!;
    return toRecord({ id: r.id, kind: h.kind, data: h.data, updated_at: h.updated_at, deleted: h.deleted });
  });
  return c.json({
    cursor: rows.length ? rows[rows.length - 1].seq : cursor,
    records: [...out, ...revert],
    more: rows.length === PULL_LIMIT,
    rejected,
    role: u.role,
    shop: u.shop_name,
    time: now(),
  });
});

function toRecord(r: { id: string; kind: string; data: string; updated_at: number; deleted: number }) {
  const data = JSON.parse(r.data) as Record<string, unknown>;
  return { ...data, id: r.id, kind: r.kind, updatedAt: r.updated_at, deleted: r.deleted ? true : undefined };
}

// Lets the Android app open without a browser address bar (Trusted Web Activity).
app.get('/.well-known/assetlinks.json', (c) => c.body(c.env.ASSET_LINKS || '[]', 200, { 'Content-Type': 'application/json' }));

app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

app.onError((e, c) => {
  if (e instanceof Fail) return c.json({ error: e.message }, e.status as 400);
  console.log('error', c.req.method, c.req.path, String(e), (e as Error).stack);
  return c.json({ error: 'Something went wrong. Try again.' }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    const t = now();
    ctx.waitUntil(env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t),
      env.DB.prepare('DELETE FROM limits WHERE since < ?').bind(t - 2 * 86400_000),
    ]));
  },
} satisfies ExportedHandler<Env>;
