// The medicine list, kept on the phone (IndexedDB) and topped up with only what changed.
// Searching on the phone is instant and costs the free server nothing.
import { useEffect, useState } from 'preact/hooks';
import { api } from './api';

export interface Med {
  id: number;
  n: string;        // name
  c: string;        // company
  s: string;        // salt / composition
  p: string;        // pack
  k: string;        // category
  h: string;        // HSN
  g: number;        // GST %
  m: number;        // MRP (paise)
  r: number | null; // rate without GST (paise); null when the person can't see rates
  sb: number;       // scheme: buy
  sf: number;       //         get free
  mq: number;       // minimum quantity
  sc: string;       // schedule
  img: number | null;
  a: number;        // active
  lv: number;       // stock level: -1 not kept, 0 out, 1 low, 2 in stock
  q: number | null; // stock quantity (shop, or when the shop shows it)
  rk?: string;      // rack (shop)
  rl?: number;      // reorder level (shop)
  _h?: string;      // search text
}

interface Cache {
  scope: string;
  now: number;
  items: Med[];
}

// ---- tiny IndexedDB key-value store ----

function idb(): Promise<IDBDatabase> {
  return new Promise((ok, bad) => {
    const r = indexedDB.open('mediorder', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
}

export async function kvGet<T>(key: string): Promise<T | null> {
  try {
    const d = await idb();
    return await new Promise((ok) => {
      const r = d.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => ok((r.result as T) ?? null);
      r.onerror = () => ok(null);
    });
  } catch {
    return null;
  }
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  try {
    const d = await idb();
    await new Promise<void>((ok) => {
      const t = d.transaction('kv', 'readwrite');
      t.objectStore('kv').put(value, key);
      t.oncomplete = () => ok();
      t.onerror = () => ok();
    });
  } catch {
    /* private mode */
  }
}

// ---- the shared list ----

let items: Med[] = [];
let byId = new Map<number, Med>();
let ready = false;
let loading: Promise<void> | null = null;
let lastFetch = 0;
let cacheKey = 'catalog';
const listeners = new Set<() => void>();

function prep(m: Med): Med {
  m._h = `${m.n} ${m.s} ${m.c} ${m.p} ${m.k}`.toLowerCase();
  return m;
}

function publish(list: Med[]) {
  items = list.sort((a, b) => a.n.localeCompare(b.n));
  byId = new Map(items.map((m) => [m.id, m]));
  ready = true;
  listeners.forEach((l) => l());
}

/** Loads the list (cache first, then the server). force = ask the server even if asked a moment ago. */
export function loadCatalog(force = false): Promise<void> {
  if (loading) return loading;
  if (!force && ready && Date.now() - lastFetch < 60_000) return Promise.resolve();
  loading = (async () => {
    let cache = await kvGet<Cache>(cacheKey);
    if (cache && !ready) publish(cache.items.map(prep));
    try {
      const q = cache ? `?since=${cache.now}&scope=${encodeURIComponent(cache.scope)}` : '';
      const res = await api<{ now: number; scope: string; full: boolean; items: Med[] }>('/api/catalog' + q);
      const staffScope = res.scope.startsWith('staff');
      let list: Med[];
      if (res.full || !cache) list = res.items;
      else {
        const map = new Map(cache.items.map((m) => [m.id, m]));
        for (const m of res.items) map.set(m.id, m);
        list = [...map.values()];
      }
      if (!staffScope) list = list.filter((m) => m.a);
      cache = { scope: res.scope, now: res.now, items: list.map((m) => ({ ...m, _h: undefined })) };
      lastFetch = Date.now();
      publish(list.map(prep));
      void kvSet(cacheKey, cache);
    } catch (e) {
      if (!ready) {
        ready = true;
        listeners.forEach((l) => l());
      }
      throw e;
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** Forget the cached list (sign out, another person signs in). */
export async function resetCatalog(userId: number | null) {
  cacheKey = 'catalog:' + (userId ?? 'none');
  items = [];
  byId = new Map();
  ready = false;
  lastFetch = 0;
  listeners.forEach((l) => l());
}

export function useCatalog() {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    loadCatalog().catch(() => undefined);
    return () => void listeners.delete(l);
  }, []);
  return { items, byId, ready, reload: () => loadCatalog(true) };
}

export function medById(id: number): Med | undefined {
  return byId.get(id);
}

/** Name first, then salt, then company. All typed words must match. */
export function searchMeds(list: Med[], query: string, limit = 80): Med[] {
  const q = query.toLowerCase().trim();
  if (!q) return list.slice(0, limit);
  const words = q.split(/\s+/);
  const out: { m: Med; score: number }[] = [];
  for (const m of list) {
    const h = m._h ?? '';
    if (!words.every((w) => h.includes(w))) continue;
    const n = m.n.toLowerCase();
    const score = n.startsWith(q) ? 0 : n.startsWith(words[0]) ? 1 : n.includes(words[0]) ? 2 : m.s.toLowerCase().includes(q) ? 3 : 4;
    out.push({ m, score });
  }
  out.sort((a, b) => a.score - b.score || a.m.n.localeCompare(b.m.n));
  return out.slice(0, limit).map((x) => x.m);
}

export function stockLabel(m: Med): [string, string] {
  if (m.lv === -1) return ['', ''];
  if (m.lv === 0) return ['Out of stock', 'danger'];
  if (m.q != null) return [`${m.q} in stock`, m.lv === 1 ? 'warn' : 'ok'];
  return m.lv === 1 ? ['Few left', 'warn'] : ['In stock', 'ok'];
}

export function schemeLabel(m: Med): string {
  return m.sb && m.sf ? `${m.sb}+${m.sf}` : '';
}
