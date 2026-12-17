// The wholesaler's app (owner and staff): orders, bills, stock, customers, money, reports.
import { money, plural } from '../lib/format';
import { go, type Route } from '../lib/router';
import { useSession } from '../lib/store';
import { ErrorBox, Icon, Spinner, TabBar, TopBar, useLoad } from '../lib/ui';
import { AccountPage, BillPage, InstallCard, NotificationsPage, PushCard } from '../pages/common';
import { ReturnPage, ReturnsList } from '../pages/returns';
import { AuditPage, BackupPage, OffersPage, SettingsPage, StaffPage } from './admin';
import { BillEditor, BillsList } from './billing';
import { CustomerEdit, CustomerImport, CustomerPage, CustomersList, PaymentsPage } from './customers';
import { ShopOrderPage, ShopOrders } from './orders';
import { ProductEdit, ProductImport, ProductsList, PurchaseEditor, PurchasePage, PurchasesList } from './products';
import { ReportsPage } from './reports';

export function ShopApp({ route }: { route: Route }) {
  const s = useSession();
  const [p0, p1, p2] = route.parts;
  const q = route.query;
  let page;
  let tabs = true;
  const full = (el: preact.JSX.Element) => { page = el; tabs = false; };
  if (!p0) page = <Dashboard />;
  else if (p0 === 'orders' && p1) full(<ShopOrderPage id={p1} />);
  else if (p0 === 'orders') page = <ShopOrders tab={q.get('tab') ?? 'placed'} />;
  else if (p0 === 'bill') full(<BillEditor orderId={q.get('order')} customerId={q.get('customer')} />);
  else if (p0 === 'bills' && p1) return <BillPage id={p1} />;
  else if (p0 === 'bills') full(<BillsList />);
  else if (p0 === 'products' && p1 === 'import') full(<ProductImport />);
  else if (p0 === 'products' && p1) full(<ProductEdit id={p1} />);
  else if (p0 === 'products') page = <ProductsList q={q.get('q') ?? ''} filter={q.get('f') ?? ''} />;
  else if (p0 === 'purchases' && p1 === 'new') full(<PurchaseEditor />);
  else if (p0 === 'purchases' && p1) full(<PurchasePage id={p1} />);
  else if (p0 === 'purchases') full(<PurchasesList />);
  else if (p0 === 'customers' && p1 === 'import') full(<CustomerImport />);
  else if (p0 === 'customers' && p1 === 'new') full(<CustomerEdit id="new" />);
  else if (p0 === 'customers' && p1 && p2 === 'edit') full(<CustomerEdit id={p1} />);
  else if (p0 === 'customers' && p1) full(<CustomerPage id={p1} />);
  else if (p0 === 'customers') page = <CustomersList status={q.get('status') ?? ''} />;
  else if (p0 === 'payments') full(<PaymentsPage />);
  else if (p0 === 'returns' && p1) return <ReturnPage id={p1} />;
  else if (p0 === 'returns') full(<ReturnsList />);
  else if (p0 === 'reports') full(<ReportsPage kind={p1 ?? 'sales'} />);
  else if (p0 === 'offers') full(<OffersPage />);
  else if (p0 === 'staff') full(<StaffPage />);
  else if (p0 === 'settings') full(<SettingsPage />);
  else if (p0 === 'backup') full(<BackupPage />);
  else if (p0 === 'audit') full(<AuditPage />);
  else if (p0 === 'notifications') return <NotificationsPage />;
  else if (p0 === 'account') full(<AccountPage backTo="/more" />);
  else if (p0 === 'more') page = <More />;
  else page = <Dashboard />;
  return (
    <div class={'app' + (tabs ? '' : ' no-tabs')}>
      {page}
      {tabs ? (
        <TabBar path={route.path} tabs={[
          { path: '/', label: 'Home', icon: 'home' },
          { path: '/orders', label: 'Orders', icon: 'box' },
          { path: '/products', label: 'Stock', icon: 'pill' },
          { path: '/customers', label: 'Customers', icon: 'users' },
          { path: '/more', label: 'More', icon: 'more', badge: s.unread },
        ]} />
      ) : null}
    </div>
  );
}

export function ShopBell() {
  const s = useSession();
  return (
    <button aria-label="Notifications" onClick={() => go('/notifications')}>
      <Icon name="bell" />
      {s.unread ? <span class="dot">{s.unread}</span> : null}
    </button>
  );
}

interface Dash {
  salesToday: number; billsToday: number; salesMonth: number; placed: number; toBill: number; toDeliver: number; claimed: number;
  pending: number; returns: number; low: number; expiring: number; outstanding: number; days: { date: string; total: number }[];
}

function Dashboard() {
  const s = useSession();
  const { data, error, loading, reload } = useLoad<Dash>('/api/dashboard');
  const b = s.business;
  const needsSetup = s.user?.role === 'owner' && b && (!b.gstin || !b.address || !b.dl_no);
  const days: { date: string; total: number }[] = [];
  if (data) {
    const map = new Map(data.days.map((d) => [d.date, d.total]));
    const today = new Date(Date.now() + 5.5 * 3600_000);
    for (let i = 13; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86400_000).toISOString().slice(0, 10);
      days.push({ date: d, total: map.get(d) ?? 0 });
    }
  }
  const max = Math.max(1, ...days.map((d) => d.total));
  const todo: [number, string, string, string, string][] = data ? [
    [data.placed, 'new order', 'new orders', '/orders?tab=placed', 'box'],
    [data.toBill, 'order to bill', 'orders to bill', '/orders?tab=confirmed', 'bill'],
    [data.toDeliver, 'order to deliver', 'orders to deliver', '/orders?tab=packed', 'truck'],
    [data.claimed, 'payment to check', 'payments to check', '/payments', 'money'],
    [data.pending, 'new customer to approve', 'new customers to approve', '/customers?status=pending', 'users'],
    [data.returns, 'return to check', 'returns to check', '/returns', 'undo'],
    [data.low, 'medicine running low', 'medicines running low', '/products?f=low', 'alert'],
    [data.expiring, 'batch expiring in 3 months', 'batches expiring in 3 months', '/reports/expiry', 'clock'],
  ] : [];
  return (
    <>
      <TopBar title={b?.name ?? 'MediOrder'} sub={`Hello, ${s.user?.name}`} actions={<ShopBell />} />
      <div class="page">
        {needsSetup ? (
          <div class="note warn tap" onClick={() => go('/settings')}>Add your GSTIN, drug licence and address in Settings so they print on bills.</div>
        ) : null}
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data ? (
          <>
            <div class="stats">
              <div class="stat tap" onClick={() => go('/reports/sales')}><div class="label">Sales today</div><div class="value">{money(data.salesToday)}</div><div class="tiny muted">{plural(data.billsToday, 'bill')}</div></div>
              <div class="stat tap" onClick={() => go('/reports/sales')}><div class="label">This month</div><div class="value">{money(data.salesMonth)}</div></div>
              <div class="stat tap" onClick={() => go('/reports/outstanding')}><div class="label">To collect</div><div class="value">{money(data.outstanding)}</div></div>
            </div>
            <div class="card">
              <div class="card-title"><h3>Last 14 days</h3><span class="tiny muted">sales</span></div>
              <div class="bars">
                {days.map((d) => (
                  <div class="bar" key={d.date} title={`${d.date}: ${money(d.total)}`}>
                    <div class={'fill' + (d.total ? '' : ' zero')} style={{ height: `${Math.max(2, (d.total / max) * 80)}px` }} />
                    <div class="lbl">{Number(d.date.slice(8))}</div>
                  </div>
                ))}
              </div>
            </div>
            <div class="btn-row">
              <button class="btn" onClick={() => go('/bill')}><Icon name="bill" /> New bill</button>
              <button class="btn ghost" onClick={() => go('/purchases/new')}><Icon name="truck" /> Stock in</button>
              <button class="btn ghost" onClick={() => go('/payments?add=1')}><Icon name="money" /> Money in</button>
            </div>
            {todo.some((t) => t[0]) ? (
              <div class="list">
                {todo.filter((t) => t[0]).map(([n, one, many, path, icon]) => (
                  <div class="item tap" key={path} onClick={() => go(path)}>
                    <Icon name={icon} />
                    <div class="grow">{plural(n, one, many)}</div>
                    <span class="badge warn">{n}</span>
                  </div>
                ))}
              </div>
            ) : <div class="note ok">All done. No orders, payments or customers are waiting.</div>}
          </>
        ) : null}
        <PushCard />
        <InstallCard />
      </div>
    </>
  );
}

function More() {
  const s = useSession();
  const owner = s.user?.role === 'owner';
  const items: [string, string, string, boolean][] = [
    ['/notifications', 'Notifications', 'bell', true],
    ['/bills', 'Bills', 'bill', true],
    ['/payments', 'Payments', 'money', true],
    ['/returns', 'Returns & credit notes', 'undo', true],
    ['/purchases', 'Stock in (purchases)', 'truck', true],
    ['/reports', 'Reports & GST', 'chart', true],
    ['/offers', 'Offers for customers', 'tag', true],
    ['/staff', 'Staff & delivery', 'users', true],
    ['/settings', 'Business settings', 'settings', true],
    ['/backup', 'Backup', 'download', owner],
    ['/audit', 'Activity log', 'list', true],
    ['/account', 'My account', 'user', true],
  ];
  return (
    <>
      <TopBar title="More" />
      <div class="page">
        <div class="list">
          {items.filter((i) => i[3]).map(([path, label, icon]) => (
            <div class="item tap" key={path} onClick={() => go(path)}>
              <Icon name={icon} />
              <div class="grow">{label}</div>
              {path === '/notifications' && s.unread ? <span class="badge danger">{s.unread}</span> : null}
              <Icon name="next" size={18} />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
