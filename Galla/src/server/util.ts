import type { Context } from 'hono';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** JSON for /.well-known/assetlinks.json (the Android app's signing key). */
  ASSET_LINKS?: string;
}

export interface User {
  id: number;
  shop_id: number;
  role: 'owner' | 'staff';
  name: string;
  phone: string;
  shop_name: string;
}

export type Vars = { user: User | null };
export type C = Context<{ Bindings: Env; Variables: Vars }>;

export class Fail extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export const fail = (message: string, status = 400): never => {
  throw new Fail(message, status);
};

type P = string | number | null | undefined;
const clean = (ps: P[]) => ps.map((p) => (p === undefined ? null : p));

export function db(c: C | { env: Env }) {
  const d = c.env.DB;
  return {
    all: async <T = Record<string, unknown>>(sql: string, ...ps: P[]) =>
      (await d.prepare(sql).bind(...clean(ps)).all<T>()).results,
    one: async <T = Record<string, unknown>>(sql: string, ...ps: P[]) =>
      (await d.prepare(sql).bind(...clean(ps)).first<T>()) ?? null,
    run: (sql: string, ...ps: P[]) => d.prepare(sql).bind(...clean(ps)).run(),
    stmt: (sql: string, ...ps: P[]) => d.prepare(sql).bind(...clean(ps)),
    batch: (s: D1PreparedStatement[]) => d.batch(s),
  };
}

export function str(v: unknown, max = 200, field = 'text'): string {
  if (v == null) return '';
  if (typeof v !== 'string' && typeof v !== 'number') fail(`${field} is not valid`);
  const s = String(v).trim();
  if (s.length > max) fail(`${field} is too long`);
  return s;
}

export function need(v: unknown, max: number, field: string): string {
  const s = str(v, max, field);
  if (!s) fail(`${field} is needed`);
  return s;
}

export async function body<T = Record<string, unknown>>(c: C): Promise<T> {
  try {
    const b = await c.req.json();
    if (!b || typeof b !== 'object') fail('Bad request');
    return b as T;
  } catch (e) {
    if (e instanceof Fail) throw e;
    return fail('Bad request');
  }
}

export const now = () => Date.now();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const u = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
  return u;
}

export function randomToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function sha256hex(s: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Indian mobile number as 10 digits, or '' when it isn't one. */
export function cleanPhone(p: unknown): string {
  const d = String(p ?? '').replace(/\D/g, '');
  const ten = d.length > 10 ? d.slice(-10) : d;
  return /^[6-9][0-9]{9}$/.test(ten) ? ten : '';
}

/** Bill series letters: 0 → A, 25 → Z, 26 → AA. */
export function seriesName(n: number): string {
  let s = '';
  n += 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
