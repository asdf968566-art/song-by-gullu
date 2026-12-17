// The delivery person's app: orders given to them, the bill, call / map / WhatsApp, and money taken at the door.
import { useState } from 'preact/hooks';
import { toPaise } from '../../../src/shared/calc';
import { post } from '../lib/api';
import { money, plural, telLink, timeLabel, waLink } from '../lib/format';
import { go, type Route } from '../lib/router';
import { useSession } from '../lib/store';
import { Empty, ErrorBox, Field, Icon, Seg, Select, Sheet, Spinner, TopBar, useAction, useLoad } from '../lib/ui';
import { AccountPage, BillPage, NotificationsPage, OrderStatus } from '../pages/common';

export function DeliveryApp({ route }: { route: Route }) {
  const [p0, p1] = route.parts;
  if (p0 === 'orders' && p1) return <div class="app no-tabs"><DeliveryOrder id={p1} /></div>;
  if (p0 === 'bills' && p1) return <BillPage id={p1} />;
  if (p0 === 'notifications') return <NotificationsPage />;
  if (p0 === 'account') return <div class="app no-tabs"><AccountPage backTo="/" /></div>;
  return <div class="app no-tabs"><DeliveryList /></div>;
}

function DeliveryList() {
  const s = useSession();
  const [tab, setTab] = useState<'todo' | 'done'>('todo');
  const { data, error, loading, reload } = useLoad<{ items: any[] }>('/api/orders');
  const items = (data?.items ?? []).filter((o) => (tab === 'todo' ? o.status !== 'delivered' : o.status === 'delivered'));
  return (
    <>
      <TopBar title="Deliveries" sub={s.user?.name}
        actions={<>
          <button aria-label="Refresh" onClick={reload}><Icon name="repeat" /></button>
          <button aria-label="Notifications" onClick={() => go('/notifications')}><Icon name="bell" />{s.unread ? <span class="dot">{s.unread}</span> : null}</button>
          <button aria-label="Account" onClick={() => go('/account')}><Icon name="user" /></button>
        </>} />
      <div class="page">
        <Seg value={tab} onChange={setTab} options={[['todo', 'To deliver'], ['done', 'Delivered']]} />
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !items.length ? <Empty icon="truck" title={tab === 'todo' ? 'Nothing to deliver' : 'Nothing delivered in 2 days'}>The shop gives you orders here.</Empty> : null}
        {items.length ? (
          <div class="list">
            {items.map((o) => (
              <div class="item tap" key={o.id} onClick={() => go(`/orders/${o.id}`)}>
                <Icon name="truck" />
                <div class="grow">
                  <div class="row"><b class="ellipsis">{o.firm}</b><OrderStatus status={o.status} /></div>
                  <div class="tiny muted ellipsis">{[o.address, o.city].filter(Boolean).join(', ') || o.phone}</div>
                  <div class="tiny muted">#{o.id} · {plural(o.items, 'item')} · {timeLabel(o.updated_at)}</div>
                </div>
                <div class="bold num">{money(o.invoice_total ?? o.estimate)}</div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
}

function DeliveryOrder({ id }: { id: string }) {
  const s = useSession();
  const { data: o, error, loading, reload } = useLoad<any>(`/api/orders/${id}`);
  const [done, setDone] = useState(false);
  const { busy, run } = useAction();
  const start = () => run(async () => { await post(`/api/orders/${id}/status`, { status: 'out' }); await reload(); }, 'On the way');
  const cu = o?.customer;
  const address = cu ? [cu.address, cu.city, cu.pincode].filter(Boolean).join(', ') : '';
  return (
    <>
      <TopBar title={o ? `Order #${o.id}` : 'Order'} sub={cu?.firm} backTo="/" />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !o ? <Spinner /> : null}
        {o ? (
          <>
            <div class="hero">
              <div class="muted small">{cu.firm}</div>
              <div class="big">{money(o.invoice?.total ?? o.estimate)}</div>
              <div class="small">{o.invoice ? `Bill ${o.invoice.no}` : 'No bill yet'} · <OrderStatus status={o.status} /></div>
              {o.balance > 0 ? <div class="small">Total due from this shop: {money(o.balance)}</div> : null}
            </div>
            <div class="card stack tight">
              {cu.contact ? <div class="bold">{cu.contact}</div> : null}
              {address ? <div class="small">{address}</div> : null}
              <div class="btn-row">
                {cu.phone ? <a class="btn outline small" href={telLink(cu.phone)}><Icon name="phone" size={18} /> Call</a> : null}
                {cu.phone ? <a class="btn wa small" target="_blank" rel="noopener" href={waLink(cu.phone, `${s.business?.name}: your order #${o.id} is on the way.`)}><Icon name="chat" size={18} /> WhatsApp</a> : null}
                {address ? <a class="btn outline small" target="_blank" rel="noopener" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${cu.firm}, ${address}`)}`}><Icon name="map" size={18} /> Map</a> : null}
              </div>
            </div>
            {o.note ? <div class="note">{o.note}</div> : null}
            <div class="section-title">{plural(o.lines.length, 'item')}</div>
            <div class="list">
              {o.lines.map((l: any) => (
                <div class="item" key={l.id}>
                  <div class="grow"><div class="bold">{l.name} <span class="muted small">{l.pack}</span></div></div>
                  <div class="bold">{l.qty}{l.free ? ` + ${l.free}` : ''}</div>
                </div>
              ))}
            </div>
            {o.invoice ? <button class="btn outline" onClick={() => go(`/bills/${o.invoice.id}`)}><Icon name="bill" /> Bill (PDF)</button> : null}
            {o.status === 'packed' ? <button class="btn block" disabled={busy} onClick={start}><Icon name="truck" /> Start delivery</button> : null}
            {o.status === 'packed' || o.status === 'out' ? <button class="btn block" disabled={busy} onClick={() => setDone(true)}><Icon name="check" /> Delivered</button> : null}
            {o.status === 'delivered' ? <div class="note ok">Delivered.</div> : null}
          </>
        ) : null}
      </div>
      {done && o ? <DeliveredSheet order={o} onClose={() => setDone(false)} onDone={() => { setDone(false); go('/', true); }} /> : null}
    </>
  );
}

function DeliveredSheet({ order, onClose, onDone }: { order: any; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState('cash');
  const [ref, setRef] = useState('');
  const { busy, run } = useAction();
  const save = () => run(async () => {
    const p = toPaise(amount) || 0;
    await post(`/api/orders/${order.id}/status`, { status: 'delivered', ...(p > 0 ? { amount: p, mode, ref } : {}) });
    onDone();
  }, 'Marked delivered');
  return (
    <Sheet title="Delivered" onClose={onClose}>
      <div class="stack">
        <Field label="Money taken ₹" hint="leave empty if none" inputMode="decimal" value={amount} onChange={setAmount} autofocus />
        {toPaise(amount) > 0 ? (
          <div class="grid2">
            <Select label="How" value={mode} onChange={setMode} options={[['cash', 'Cash'], ['upi', 'UPI'], ['cheque', 'Cheque']]} />
            <Field label={mode === 'cheque' ? 'Cheque no.' : 'Reference'} hint="optional" value={ref} onChange={setRef} />
          </div>
        ) : null}
        <button class="btn block" disabled={busy} onClick={save}>
          {toPaise(amount) > 0 ? `Delivered, took ${money(toPaise(amount))}` : 'Delivered, no money taken'}
        </button>
      </div>
    </Sheet>
  );
}
