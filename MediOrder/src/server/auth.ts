import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { MiddlewareHandler } from 'hono';
import { b64url, db, fail, fromB64url, now, randomToken, sha256hex, type C, type Env, type User, type Vars } from './util';

// PBKDF2 keeps passwords safe; the count stays low enough for the Workers free plan's CPU time.
const ITERATIONS = 20_000;
const COOKIE = 'mo_session';
const SESSION_DAYS = 90;

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const h = await derive(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${b64url(salt)}$${b64url(h)}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [kind, it, salt, hash] = stored.split('$');
  if (kind !== 'pbkdf2') return false;
  const h = await derive(password, fromB64url(salt), Number(it));
  const want = fromB64url(hash);
  if (h.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < h.length; i++) diff |= h[i] ^ want[i];
  return diff === 0;
}

export function checkNewPassword(p: unknown): string {
  if (typeof p !== 'string' || p.length < 6) fail('Password needs at least 6 characters');
  if ((p as string).length > 100) fail('Password is too long');
  return p as string;
}

/** A password that is easy to read out on the phone, e.g. "mango-4821". */
export function tempPassword(): string {
  const words = ['mango', 'neem', 'tulsi', 'lotus', 'river', 'tiger', 'cloud', 'amber', 'pearl', 'cedar', 'maple', 'coral'];
  const r = crypto.getRandomValues(new Uint32Array(2));
  return `${words[r[0] % words.length]}-${String(1000 + (r[1] % 9000))}`;
}

export async function startSession(c: C, userId: number) {
  const token = randomToken();
  const t = now();
  await db(c).run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    await sha256hex(token), userId, t, t + SESSION_DAYS * 86400_000);
  await db(c).run('UPDATE users SET last_login = ? WHERE id = ?', t, userId);
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 86400,
  });
}

export async function endSession(c: C) {
  const token = getCookie(c, COOKIE);
  if (token) await db(c).run('DELETE FROM sessions WHERE token_hash = ?', await sha256hex(token));
  deleteCookie(c, COOKIE, { path: '/' });
}

export const loadUser: MiddlewareHandler<{ Bindings: Env; Variables: Vars }> = async (c, next) => {
  c.set('user', null);
  const token = getCookie(c, COOKIE);
  if (token) {
    const u = await db(c).one<User & { expires_at: number }>(
      `SELECT u.id, u.role, u.name, u.phone, u.must_change, u.status, u.customer_id, s.expires_at,
              cu.status AS customer_status
         FROM sessions s JOIN users u ON u.id = s.user_id
         LEFT JOIN customers cu ON cu.id = u.customer_id
        WHERE s.token_hash = ?`, await sha256hex(token));
    if (u && u.expires_at > now() && u.status === 'active') {
      const { expires_at: _, ...user } = u;
      c.set('user', user);
    }
  }
  await next();
};

/** Blocks a cross-site form or script from acting as the signed-in user. */
export const sameOrigin: MiddlewareHandler = async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    const origin = c.req.header('origin');
    const host = new URL(c.req.url).host;
    if (origin && new URL(origin).host !== host) return c.json({ error: 'Request from another site' }, 403);
  }
  await next();
};

export function me(c: C): User {
  const u = c.get('user');
  if (!u) fail('Please sign in again', 401);
  return u!;
}

export function staff(c: C): User {
  const u = me(c);
  if (u.role !== 'owner' && u.role !== 'staff') fail('Only the shop can do this', 403);
  return u;
}

export function owner(c: C): User {
  const u = me(c);
  if (u.role !== 'owner') fail('Only the owner can do this', 403);
  return u;
}

/** A customer whose shop is approved (they can see rates and order). */
export function buyer(c: C): User {
  const u = me(c);
  if (u.role !== 'customer' || !u.customer_id) fail('Only customers can do this', 403);
  if (u.customer_status !== 'approved') fail('Your account is waiting for approval', 403);
  return u;
}

export function isStaff(u: User | null): boolean {
  return !!u && (u.role === 'owner' || u.role === 'staff');
}

// Too many wrong passwords: 8 per phone and 40 per address in 15 minutes.
const WINDOW = 15 * 60_000;

export async function loginAllowed(c: C, phone: string): Promise<boolean> {
  const ip = c.req.header('cf-connecting-ip') || 'local';
  const rows = await db(c).all<{ key: string; count: number; since: number }>(
    'SELECT key, count, since FROM login_attempts WHERE key IN (?, ?)', 'p:' + phone, 'ip:' + ip);
  const t = now();
  for (const r of rows) {
    if (t - r.since > WINDOW) continue;
    if (r.key.startsWith('p:') && r.count >= 8) return false;
    if (r.key.startsWith('ip:') && r.count >= 40) return false;
  }
  return true;
}

export async function loginFailed(c: C, phone: string) {
  const ip = c.req.header('cf-connecting-ip') || 'local';
  const t = now();
  for (const key of ['p:' + phone, 'ip:' + ip]) {
    await db(c).run(
      `INSERT INTO login_attempts (key, count, since) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN ? - since > ? THEN 1 ELSE count + 1 END,
         since = CASE WHEN ? - since > ? THEN ? ELSE since END`,
      key, t, t, WINDOW, t, WINDOW, t);
  }
}

export async function loginOk(c: C, phone: string) {
  await db(c).run('DELETE FROM login_attempts WHERE key = ?', 'p:' + phone);
}
