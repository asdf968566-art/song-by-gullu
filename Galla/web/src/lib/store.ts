// The shop's data on this phone (IndexedDB) and its sync with the server.
// Every change is saved here first, so billing works without internet; changes go up and others' come down
// whenever there is internet (after each change, every 20 s, and when the phone comes back online).
import { useEffect, useState } from 'preact/hooks';
import { buildBooks, type Books } from '../../../src/shared/books';
import { newId } from '../../../src/shared/calc';
import type { AnyRecord } from '../../../src/shared/types';
import { api, ApiError } from './api';

export interface Session {
  user: { id: number; name: string; phone: string; role: 'owner' | 'staff' };
  shop: { id: number; name: string };
}

interface Meta {
  cursor: number;
  deviceId: string;
  series: string;
  session: Session | null;
  lastSync: number;
}

export interface SyncState {
  online: boolean;
  syncing: boolean;
  pending: number;
  lastSync: number;
  error: string;
  needSignIn: boolean;
}

const DB_NAME = 'galla';
let idb: IDBDatabase | null = null;
const records = new Map<string, AnyRecord>();
const outbox = new Map<string, AnyRecord>();
let meta: Meta = { cursor: 0, deviceId: '', series: '', session: null, lastSync: 0 };
let books: Books = buildBooks([]);
let sync: SyncState = { online: navigator.onLine, syncing: false, pending: 0, lastSync: 0, error: '', needSignIn: false };
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

// ---- IndexedDB ----

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, bad) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
}

function done(t: IDBTransaction): Promise<void> {
  return new Promise((ok, bad) => {
    t.oncomplete = () => ok();
    t.onerror = () => bad(t.error);
    t.onabort = () => bad(t.error ?? new Error('Saving was stopped'));
  });
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((ok, bad) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('records', { keyPath: 'id' });
      d.createObjectStore('outbox', { keyPath: 'id' });
      d.createObjectStore('meta');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
}

async function putMeta() {
  const t = idb!.transaction('meta', 'readwrite');
  t.objectStore('meta').put(meta, 'meta');
  await done(t);
}

function rebuild() {
  books = buildBooks(records.values());
  sync = { ...sync, pending: outbox.size, lastSync: meta.lastSync };
  notify();
}

/** Opens the phone's copy of the shop. Call once before showing the app. */
export async function openStore(): Promise<void> {
  idb = await openDb();
  const t = idb.transaction(['records', 'outbox', 'meta'], 'readonly');
  const [rs, os, m] = await Promise.all([
    req(t.objectStore('records').getAll() as IDBRequest<AnyRecord[]>),
    req(t.objectStore('outbox').getAll() as IDBRequest<AnyRecord[]>),
    req(t.objectStore('meta').get('meta') as IDBRequest<Meta | undefined>),
  ]);
  for (const r of rs) records.set(r.id, r);
  for (const r of os) outbox.set(r.id, r);
  if (m) meta = m;
  if (!meta.deviceId) {
    meta.deviceId = localStorage.getItem('galla-device') || newId().replace(/[^a-z0-9]/g, '') + newId().slice(-4);
    localStorage.setItem('galla-device', meta.deviceId);
    await putMeta();
  }
  rebuild();
  window.addEventListener('online', () => {
    sync = { ...sync, online: true };
    notify();
    void syncNow();
  });
  window.addEventListener('offline', () => {
    sync = { ...sync, online: false };
    notify();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncNow();
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') void syncNow();
  }, 20_000);
  // Ask the browser not to clear this shop's data when the phone is short of space.
  void navigator.storage?.persist?.().catch(() => undefined);
}

// ---- reading ----

export const getBooks = () => books;
export const session = () => meta.session;
export const series = () => meta.series;
export const deviceId = () => meta.deviceId;
export const isOwner = () => meta.session?.user.role === 'owner';
export const syncState = () => sync;

/** The shop's books, redrawn whenever a record changes. */
export function useBooks(): Books {
  const [, set] = useState(0);
  useEffect(() => {
    const l = () => set((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return books;
}

export function useSync(): SyncState {
  useBooks();
  return sync;
}

// ---- writing ----

/** Saves records on this phone (and later on the server). Returns them with their new times. */
export async function save<T extends AnyRecord>(...recs: T[]): Promise<T[]> {
  const t0 = Date.now();
  const out = recs.map((r, i) => {
    const old = records.get(r.id);
    const updatedAt = Math.max(t0 + i, (old?.updatedAt ?? 0) + 1);
    return { ...r, updatedAt, by: r.by || meta.session?.user.name || '' } as T;
  });
  const t = idb!.transaction(['records', 'outbox'], 'readwrite');
  for (const r of out) {
    t.objectStore('records').put(r);
    t.objectStore('outbox').put(r);
  }
  await done(t);
  for (const r of out) {
    records.set(r.id, r);
    outbox.set(r.id, r);
  }
  rebuild();
  scheduleSync();
  return out;
}

export async function remove(r: AnyRecord) {
  await save({ ...r, deleted: true });
}

let syncTimer = 0;
function scheduleSync(ms = 700) {
  clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => void syncNow(), ms);
}

let running: Promise<void> | null = null;

/** Sends this phone's changes and fetches everyone else's. Safe to call any time. */
export function syncNow(): Promise<void> {
  if (!meta.session) return Promise.resolve();
  if (running) return running;
  running = (async () => {
    sync = { ...sync, syncing: true };
    notify();
    try {
      let rounds = 0;
      for (;;) {
        rounds++;
        const batch = [...outbox.values()].slice(0, 300);
        const res = await api<{ cursor: number; records: AnyRecord[]; more: boolean; rejected: { id: string; reason: string }[]; role: 'owner' | 'staff'; shop: string }>(
          '/api/sync', {
            cursor: meta.cursor,
            deviceId: meta.deviceId,
            changes: batch.map((r) => ({ id: r.id, kind: r.kind, updatedAt: r.updatedAt, deleted: r.deleted, data: r })),
          });
        const t = idb!.transaction(['records', 'outbox', 'meta'], 'readwrite');
        for (const r of batch) {
          if (outbox.get(r.id)?.updatedAt === r.updatedAt) {
            outbox.delete(r.id);
            t.objectStore('outbox').delete(r.id);
          }
        }
        const sent = new Set(res.records.map((r) => r.id));
        for (const r of res.records) {
          const mine = outbox.get(r.id);
          if (mine && mine.updatedAt > r.updatedAt) continue;
          const cur = records.get(r.id);
          if (cur && cur.updatedAt > r.updatedAt && !res.rejected.some((x) => x.id === r.id)) continue;
          if (mine) {
            outbox.delete(r.id);
            t.objectStore('outbox').delete(r.id);
          }
          records.set(r.id, r);
          t.objectStore('records').put(r);
        }
        for (const x of res.rejected) {
          if (!x.id || sent.has(x.id)) continue;
          // The server has no copy: what this phone made is undone.
          records.delete(x.id);
          outbox.delete(x.id);
          t.objectStore('records').delete(x.id);
          t.objectStore('outbox').delete(x.id);
        }
        meta.cursor = res.cursor;
        meta.lastSync = Date.now();
        if (meta.session) {
          meta.session = { ...meta.session, user: { ...meta.session.user, role: res.role }, shop: { ...meta.session.shop, name: res.shop } };
        }
        t.objectStore('meta').put(meta, 'meta');
        await done(t);
        if (res.rejected.length) sync = { ...sync, error: res.rejected[0].reason };
        if ((!res.more && outbox.size === 0) || rounds >= 60) break;
        if (!res.more && batch.length === 0) break;
      }
      sync = { ...sync, error: sync.error && sync.error.startsWith('Only') ? sync.error : '', needSignIn: false, online: true };
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 401) sync = { ...sync, needSignIn: true, error: 'Please sign in again to sync' };
      else if (err.status === 0) sync = { ...sync, online: navigator.onLine, error: '' };
      else sync = { ...sync, error: err.message };
    } finally {
      sync = { ...sync, syncing: false };
      running = null;
      rebuild();
    }
  })();
  return running;
}

// ---- signing in and out ----

/** After sign-in / sign-up: remembers the login, gets this phone's bill letter and the whole shop. */
export async function startShop(s: Session): Promise<void> {
  const sameShop = meta.session?.shop.id === s.shop.id;
  if (!sameShop) await wipe(false);
  meta.session = s;
  const d = await api<{ series: string }>('/api/device', { deviceId: meta.deviceId, name: deviceName() });
  meta.series = d.series;
  await putMeta();
  sync = { ...sync, needSignIn: false, error: '' };
  await syncNow();
}

function deviceName(): string {
  const ua = navigator.userAgent;
  const m = ua.match(/Android [\d.]+; ([^;)]+)/) || ua.match(/\((iPhone|iPad|Macintosh|Windows NT [\d.]+)/);
  return (m ? m[1] : 'Browser').slice(0, 60);
}

async function wipe(keepSession: boolean) {
  records.clear();
  outbox.clear();
  // The open cart and bills on hold belong to this shop.
  for (const k of ['galla-cart', 'galla-held']) localStorage.removeItem(k);
  meta = { cursor: 0, deviceId: meta.deviceId, series: keepSession ? meta.series : '', session: keepSession ? meta.session : null, lastSync: 0 };
  const t = idb!.transaction(['records', 'outbox', 'meta'], 'readwrite');
  t.objectStore('records').clear();
  t.objectStore('outbox').clear();
  t.objectStore('meta').put(meta, 'meta');
  await done(t);
  rebuild();
}

export async function signOut(): Promise<void> {
  try {
    await api('/api/logout', {});
  } catch {
    /* signed out on this phone anyway */
  }
  await wipe(false);
}

/** Records not yet on the server (shown before signing out). */
export const pendingCount = () => outbox.size;

/** Every record, for a backup file. */
export function allRecords(): AnyRecord[] {
  return [...records.values()];
}

/** Puts a backup file's records back (only ones newer than what is here, or missing). */
export async function restore(list: AnyRecord[]): Promise<number> {
  const fresh = list.filter((r) => r && r.id && r.kind && (!records.has(r.id) || records.get(r.id)!.updatedAt < r.updatedAt));
  for (let i = 0; i < fresh.length; i += 300) await save(...fresh.slice(i, i + 300));
  return fresh.length;
}
