// Service worker (works offline, installs as an app) and phone notifications for orders, bills and payments.
import { del, post } from './api';
import { session } from './store';

export async function registerSw(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch {
    return null;
  }
}

function keyBytes(b64url: string): Uint8Array {
  const b = atob(b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4));
  return Uint8Array.from(b, (ch) => ch.charCodeAt(0));
}

export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function pushState(): 'on' | 'off' | 'blocked' | 'unsupported' {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return localStorage.getItem('mo-push') === '1' && Notification.permission === 'granted' ? 'on' : 'off';
}

/** Must be called from a tap (iPhone asks only then). */
export async function enablePush(): Promise<string> {
  if (!pushSupported()) {
    return /iPhone|iPad/.test(navigator.userAgent)
      ? 'On iPhone, first add this app to the Home Screen (Share → Add to Home Screen), then open it from there.'
      : 'This browser cannot show notifications.';
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return 'Notifications are blocked. Allow them in the phone settings for this app.';
  const reg = (await navigator.serviceWorker.getRegistration()) ?? (await registerSw());
  if (!reg) return 'Could not turn on notifications.';
  await navigator.serviceWorker.ready;
  const key = session().pub?.vapidKey;
  if (!key) return 'Could not turn on notifications.';
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) as BufferSource });
  await post('/api/push', sub.toJSON());
  localStorage.setItem('mo-push', '1');
  return '';
}

export async function disablePush(): Promise<void> {
  localStorage.removeItem('mo-push');
  const reg = await navigator.serviceWorker?.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await del('/api/push', { endpoint: sub.endpoint }).catch(() => undefined);
    await sub.unsubscribe().catch(() => undefined);
  }
}

/** After sign-in, re-sends this phone's push address (it can change) when notifications were on. */
export async function resyncPush(): Promise<void> {
  if (pushState() !== 'on') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await post('/api/push', sub.toJSON());
    else await enablePush();
  } catch {
    /* try next time */
  }
}

// "Add to Home Screen" on Android Chrome.
let installEvent: (Event & { prompt: () => Promise<void> }) | null = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e as typeof installEvent;
});

export function canInstall(): boolean {
  return !!installEvent;
}

export async function install(): Promise<void> {
  if (installEvent) {
    await installEvent.prompt();
    installEvent = null;
  }
}

export function isStandalone(): boolean {
  return matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
}
