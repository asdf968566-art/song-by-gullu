import type { Context } from 'hono';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** First-run code: the owner types it to create the owner account. A Worker secret, never in the repo. */
  SETUP_CODE?: string;
  /** JSON for /.well-known/assetlinks.json (the Android app's signing key). */
  ASSET_LINKS?: string;
}

export interface User {
  id: number;
  role: 'owner' | 'staff' | 'delivery' | 'customer';
  name: string;
  phone: string;
  must_change: number;
  status: string;
  customer_id: number | null;
  customer_status: string | null;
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

type P = string | number | null | undefined | ArrayBuffer | Uint8Array;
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

// ---- input checks ----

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

export function int(v: unknown, field = 'number', min = 0, max = 1e12): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) fail(`${field} is not a number`);
  const r = Math.round(n as number);
  if (r < min || r > max) fail(`${field} is out of range`);
  return r;
}

export function num(v: unknown, field = 'number', min = 0, max = 1e9): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) fail(`${field} is not valid`);
  return n as number;
}

export function oneOf<T extends string>(v: unknown, list: readonly T[], field: string): T {
  if (!list.includes(v as T)) fail(`${field} is not valid`);
  return v as T;
}

export function date(v: unknown, field = 'date'): string {
  const s = str(v, 10, field);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s))) fail(`${field} is not valid`);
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

// ---- bytes ----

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

export function b64(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function sha256hex(text: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

// ---- files (licence photos, product pictures, written order lists, payment screenshots) ----

const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
export const FILE_KINDS = ['licence', 'product', 'list', 'logo', 'payment'] as const;
const MAX_FILE = 1_500_000;

/** Saves a data: URL; returns the file id. */
export async function saveFile(c: C, dataUrl: unknown, kind: (typeof FILE_KINDS)[number], userId: number | null): Promise<number> {
  if (typeof dataUrl !== 'string') fail('File is not valid');
  const m = (dataUrl as string).match(/^data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!m || !FILE_TYPES.includes(m[1])) fail('Only photos (JPG, PNG, WebP) or PDF files can be added');
  const bin = atob(m![2]);
  if (bin.length > MAX_FILE) fail('File is too big (1.5 MB at most)');
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  const r = await db(c).run(
    'INSERT INTO files (kind, mime, size, data, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    kind, m![1], data.length, data, userId, now(),
  );
  return Number(r.meta.last_row_id);
}

export async function audit(c: C, action: string, detail: unknown = '') {
  const u = c.get('user');
  await db(c).run('INSERT INTO audit (user_id, action, detail, created_at) VALUES (?, ?, ?, ?)',
    u?.id ?? null, action, typeof detail === 'string' ? detail : JSON.stringify(detail), now());
}

// ---- settings ----

export interface Business {
  name: string;
  address: string;
  city: string;
  state_code: string;
  pincode: string;
  phone: string;
  whatsapp: string;
  email: string;
  gstin: string;
  dl_no: string;
  fssai: string;
  upi_id: string;
  upi_name: string;
  bank_name: string;
  bank_account: string;
  bank_ifsc: string;
  bank_branch: string;
  invoice_prefix: string;
  credit_prefix: string;
  terms: string;
  min_order: number;
  min_expiry_months: number;
  show_stock_qty: boolean;
  delivery_note: string;
  default_credit_days: number;
  logo_file: number | null;
}

export const DEFAULT_BUSINESS: Business = {
  name: 'MediOrder',
  address: '',
  city: '',
  state_code: '',
  pincode: '',
  phone: '',
  whatsapp: '',
  email: '',
  gstin: '',
  dl_no: '',
  fssai: '',
  upi_id: '',
  upi_name: '',
  bank_name: '',
  bank_account: '',
  bank_ifsc: '',
  bank_branch: '',
  invoice_prefix: 'INV',
  credit_prefix: 'CN',
  terms: 'Goods once sold will be taken back only as per company policy.\nSubject to local jurisdiction.',
  min_order: 0,
  min_expiry_months: 3,
  show_stock_qty: false,
  delivery_note: '',
  default_credit_days: 30,
  logo_file: null,
};

export async function business(c: C | { env: Env }): Promise<Business> {
  const r = await db(c).one<{ value: string }>("SELECT value FROM settings WHERE key = 'business'");
  return { ...DEFAULT_BUSINESS, ...(r ? JSON.parse(r.value) : {}) };
}

export async function getSetting<T>(c: C | { env: Env }, key: string): Promise<T | null> {
  const r = await db(c).one<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
  return r ? (JSON.parse(r.value) as T) : null;
}

export async function putSetting(c: C | { env: Env }, key: string, value: unknown) {
  await db(c).run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key, JSON.stringify(value));
}
