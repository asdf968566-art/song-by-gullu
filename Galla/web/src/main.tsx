// Galla: the app frame. Opens the shop saved on this phone (works without internet), then picks the page.
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { useRoute, type Route } from './lib/router';
import { openStore, session, syncNow, useSync } from './lib/store';
import { Icon, Spinner, TabBar, type Tab } from './lib/ui';
import { Auth } from './pages/auth';
import { BillList, BillView, ReturnForm, ReturnView } from './pages/bills';
import { Home } from './pages/home';
import { ItemForm, ItemImport, ItemList, ItemView } from './pages/items';
import { CustomerImport, Khata, PartyForm, PartyView, PaymentView } from './pages/khata';
import { AccountPage, BackupPage, More, PrinterPage, SettingsPage, StaffPage } from './pages/more';
import { Pos } from './pages/pos';
import { Expenses, PurchaseForm, PurchaseList, PurchaseView } from './pages/purchases';
import { Reports } from './pages/reports';
import './styles.css';

const TABS: Tab[] = [
  { path: '/', label: 'Home', icon: 'home' },
  { path: '/sell', label: 'Bill', icon: 'receipt' },
  { path: '/items', label: 'Items', icon: 'box' },
  { path: '/khata', label: 'Khata', icon: 'book', match: (p) => p === '/khata' || p.startsWith('/customers') || p.startsWith('/suppliers') },
  { path: '/more', label: 'More', icon: 'more', match: (p) => !['/', '/sell'].includes(p) && !p.startsWith('/items') && !p.startsWith('/khata') && !p.startsWith('/customers') && !p.startsWith('/suppliers') },
];

function page(r: Route) {
  const [a, b, c] = r.parts;
  const q = (k: string) => r.query.get(k) ?? undefined;
  switch (a) {
    case undefined: return <Home />;
    case 'sell': return <Pos key={q('edit') ?? 'new'} editId={q('edit')} customerId={q('customer')} />;
    case 'bills':
      if (!b) return <BillList />;
      if (c === 'return') return <ReturnForm billId={b} />;
      return <BillView id={b} fresh={q('new') === '1'} />;
    case 'returns': return <ReturnView id={b} />;
    case 'items':
      if (!b) return <ItemList filter={q('filter')} />;
      if (b === 'new') return <ItemForm code={q('code')} />;
      if (b === 'import') return <ItemImport />;
      if (c === 'edit') return <ItemForm id={b} />;
      return <ItemView id={b} />;
    case 'khata': return <Khata tab={q('tab')} />;
    case 'customers':
    case 'suppliers': {
      const party = a === 'customers' ? 'customer' : 'supplier';
      if (b === 'new') return <PartyForm party={party} />;
      if (b === 'import' && party === 'customer') return <CustomerImport />;
      if (c === 'edit') return <PartyForm party={party} id={b} />;
      return <PartyView party={party} id={b} />;
    }
    case 'payments': return <PaymentView id={b} />;
    case 'purchases':
      if (!b) return <PurchaseList />;
      if (b === 'new') return <PurchaseForm supplierId={q('supplier')} itemId={q('item')} />;
      return <PurchaseView id={b} />;
    case 'expenses': return <Expenses />;
    case 'reports': return <Reports tab={q('tab')} />;
    case 'more': return <More />;
    case 'settings': return <SettingsPage first={q('first') === '1'} />;
    case 'printer': return <PrinterPage />;
    case 'staff': return <StaffPage />;
    case 'backup': return <BackupPage />;
    case 'account': return <AccountPage />;
    default: return <Home />;
  }
}

function SyncBanner() {
  const s = useSync();
  if (s.needSignIn) return null;
  if (!s.online && s.pending) return <div class="banner"><Icon name="cloud-off" size={18} /> Offline · {s.pending} changes saved on this phone, they go online by themselves</div>;
  if (!s.online) return <div class="banner"><Icon name="cloud-off" size={18} /> Offline · billing works, everything is saved on this phone</div>;
  if (s.error) return <div class="banner bad"><Icon name="alert" size={18} /> {s.error}</div>;
  return null;
}

function App() {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState('');
  const route = useRoute();
  const sync = useSync();
  useEffect(() => {
    openStore().then(() => {
      setReady(true);
      void syncNow();
    }).catch((e) => setFailed(String((e as Error)?.message ?? e)));
  }, []);
  if (failed) return <div class="auth"><div class="error">This browser could not open the shop’s storage ({failed}). Close private / incognito mode and try again.</div></div>;
  if (!ready) return <div class="auth"><Spinner /></div>;
  const s = session();
  if (!s) return <Auth />;
  if (sync.needSignIn) return <Auth again phone={s.user.phone} />;
  const tabs = route.path !== '/sell' || !route.query.get('edit');
  return (
    <div class={'app' + (tabs ? '' : ' no-tabs')}>
      <SyncBanner />
      {page(route)}
      {tabs ? <TabBar tabs={TABS} path={route.path} /> : null}
    </div>
  );
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => undefined));
}

render(<App />, document.getElementById('app')!);
