// Picks the app for whoever is signed in: customer (buyer), shop (owner / staff) or delivery.
import { render } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { BuyerApp } from './buyer';
import { DeliveryApp } from './delivery';
import { resetCatalog } from './lib/catalog';
import { registerSw, resyncPush } from './lib/push';
import { go, useRoute } from './lib/router';
import { isShop, refreshSession, useSession } from './lib/store';
import { Spinner } from './lib/ui';
import { AuthPages, ChangePassword, Waiting } from './pages/auth';
import { ShopApp } from './shop';
import './styles.css';

function App() {
  const s = useSession();
  const route = useRoute();
  const lastUser = useRef<number | null | undefined>(undefined);
  const uid = s.user?.id ?? null;
  useEffect(() => {
    if (s.loading || lastUser.current === uid) return;
    lastUser.current = uid;
    void resetCatalog(uid);
    if (uid) void resyncPush();
  }, [uid, s.loading]);
  if (s.loading) return <div class="auth"><Spinner /></div>;
  const u = s.user;
  if (!u) return <AuthPages route={route} pub={s.pub} />;
  if (u.must_change) return <ChangePassword forced />;
  if (u.role === 'customer') {
    if (!s.customer || s.customer.status !== 'approved') return <Waiting />;
    return <BuyerApp route={route} />;
  }
  if (isShop(u)) return <ShopApp route={route} />;
  return <DeliveryApp route={route} />;
}

void refreshSession();
void registerSw();

// A tapped notification opens its page in the app that is already open.
navigator.serviceWorker?.addEventListener('message', (e: MessageEvent) => {
  const link = (e.data as { type?: string; link?: string } | null)?.link;
  if ((e.data as { type?: string })?.type === 'open' && typeof link === 'string' && link.startsWith('#/')) go(link.slice(1));
});

// Coming back to the app: fresh counts and session.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > 60_000) void refreshSession();
});

render(<App />, document.getElementById('app')!);
