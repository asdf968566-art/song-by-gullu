// Web Push (RFC 8291 message encryption + RFC 8292 VAPID) with WebCrypto only.
import { b64url, db, fromB64url, getSetting, now, type C, type Env } from './util';

interface Vapid {
  publicKey: string; // raw P-256 point, base64url
  privateJwk: JsonWebKey;
}

const enc = new TextEncoder();

export async function vapid(c: C | { env: Env }): Promise<Vapid> {
  const have = await getSetting<Vapid>(c, 'vapid');
  if (have) return have;
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer;
  const v: Vapid = { publicKey: b64url(raw), privateJwk: (await crypto.subtle.exportKey('jwk', kp.privateKey)) as JsonWebKey };
  // Two first requests at once: keep whichever was saved first.
  await db(c).run("INSERT OR IGNORE INTO settings (key, value) VALUES ('vapid', ?)", JSON.stringify(v));
  return (await getSetting<Vapid>(c, 'vapid'))!;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** aes128gcm body for one push message. `salt` and `local` are only passed by tests. */
export async function encrypt(
  payload: Uint8Array,
  p256dh: string,
  auth: string,
  salt = crypto.getRandomValues(new Uint8Array(16)),
  local?: CryptoKeyPair,
): Promise<Uint8Array> {
  const uaPublic = fromB64url(p256dh);
  const authSecret = fromB64url(auth);
  const kp = local ?? ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair);
  const asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm, kp.privateKey, 256));

  const prkKey = await hmac(authSecret, shared);
  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hmac(prkKey, concat(keyInfo, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);

  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  return concat(header, asPublic, cipher);
}

async function vapidHeader(v: Vapid, endpoint: string, subject: string): Promise<string> {
  const aud = new URL(endpoint).origin;
  const head = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({ aud, exp: Math.floor(now() / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', v.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64url(sig)}, k=${v.publicKey}`;
}

interface Sub {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

async function pushTo(c: C, userIds: number[], msg: { title: string; body: string; link: string }) {
  if (!userIds.length) return;
  const subs = await db(c).all<Sub>(
    `SELECT id, endpoint, p256dh, auth FROM push_subs WHERE user_id IN (${userIds.map(() => '?').join(',')})`, ...userIds);
  if (!subs.length) return;
  const v = await vapid(c);
  const subject = new URL(c.req.url).origin.startsWith('https:') ? new URL(c.req.url).origin : 'mailto:shop@example.com';
  const payload = enc.encode(JSON.stringify(msg));
  await Promise.all(subs.map(async (s) => {
    try {
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: {
          TTL: '86400',
          Urgency: 'high',
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          Authorization: await vapidHeader(v, s.endpoint, subject),
        },
        body: await encrypt(payload, s.p256dh, s.auth),
      });
      if (res.status === 404 || res.status === 410) await db(c).run('DELETE FROM push_subs WHERE id = ?', s.id);
      else if (!res.ok) console.log('push failed', res.status, await res.text().catch(() => ''));
    } catch (e) {
      console.log('push error', String(e));
    }
  }));
}

/** Saves a notification for each user and sends it to their phones in the background. */
export async function notify(c: C, userIds: number[], title: string, body = '', link = '') {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return;
  const t = now();
  await db(c).batch(ids.map((id) => db(c).stmt(
    'INSERT INTO notifications (user_id, title, body, link, created_at) VALUES (?, ?, ?, ?, ?)', id, title, body, link, t)));
  const job = pushTo(c, ids, { title, body, link });
  try {
    c.executionCtx.waitUntil(job);
  } catch {
    await job;
  }
}

export async function staffIds(c: C): Promise<number[]> {
  return (await db(c).all<{ id: number }>("SELECT id FROM users WHERE role IN ('owner', 'staff') AND status = 'active'")).map((r) => r.id);
}

export async function customerUserIds(c: C, customerId: number): Promise<number[]> {
  return (await db(c).all<{ id: number }>("SELECT id FROM users WHERE customer_id = ? AND status = 'active'", customerId)).map((r) => r.id);
}
