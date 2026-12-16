// The customer's app: chemists, hospitals, clinics and doctors order from the wholesaler.
import { useMemo, useState } from 'preact/hooks';
import qrcode from 'qrcode-generator';
import { line, schemeFree, toPaise, totals } from '../../../src/shared/calc';
import { api, fileToDataUrl, pickFile, post } from '../lib/api';
import { addToCart, clearCart, setQty, useCart } from '../lib/cart';
import { medById, schemeLabel, searchMeds, stockLabel, useCatalog, type Med } from '../lib/catalog';
import { dateLabel, money, plural, rupees, timeLabel, upiLink, waLink } from '../lib/format';
import { go, type Route } from '../lib/router';
import { useSession } from '../lib/store';
import {
  Area, ask, Badge, Chips, Empty, ErrorBox, Field, Icon, SearchBox, Select, Sheet, Spinner, Stepper, TabBar, Toggle, TopBar,
  toast, useAction, useLoad,
} from '../lib/ui';
import {
  AccountPage, BillPage, BillRow, FileView, InstallCard, LedgerView, MedThumb, NotificationsPage, OrderStatus, PushCard, Timeline,
  type Ledger,
} from '../pages/common';
import { ReturnPage, ReturnsList } from '../pages/returns';

export function BuyerApp({ route }: { route: Route }) {
  const { count } = useCart();
  const s = useSession();
  const [p0, p1] = route.parts;
  let page;
  let tabs = true;
  if (!p0) page = <Home />;
  else if (p0 === 'medicines') page = <Medicines q={route.query.get('q') ?? ''} cat={route.query.get('cat') ?? ''} />;
  else if (p0 === 'product' && p1) { page = <Product id={Number(p1)} />; tabs = false; }
  else if (p0 === 'cart') page = <Cart />;
  else if (p0 === 'orders' && p1) { page = <OrderPage id={p1} />; tabs = false; }
  else if (p0 === 'orders') page = <Orders />;
  else if (p0 === 'bills' && p1) return <BillPage id={p1} />;
  else if (p0 === 'bills') { page = <Bills />; tabs = false; }
  else if (p0 === 'khata') page = <Khata />;
  else if (p0 === 'returns' && p1) return <ReturnPage id={p1} />;
  else if (p0 === 'returns') { page = <ReturnsList />; tabs = false; }
  else if (p0 === 'notifications') return <NotificationsPage />;
  else if (p0 === 'account') page = <AccountPage backTo="/" />;
  else page = <Home />;
  return (
    <div class={'app' + (tabs ? '' : ' no-tabs')}>
      {page}
      {tabs ? (
        <TabBar path={route.path} tabs={[
          { path: '/', label: 'Home', icon: 'home', badge: s.unread },
          { path: '/medicines', label: 'Medicines', icon: 'search', match: (p) => p.startsWith('/medicines') },
          { path: '/cart', label: 'Cart', icon: 'cart', badge: count },
          { path: '/orders', label: 'Orders', icon: 'box' },
          { path: '/khata', label: 'Khata', icon: 'book' },
        ]} />
      ) : null}
    </div>
  );
}

function BellButton() {
  const s = useSession();
  return (
    <>
      <button aria-label="Notifications" onClick={() => go('/notifications')}>
        <Icon name="bell" />
        {s.unread ? <span class="dot">{s.unread}</span> : null}
      </button>
      <button aria-label="Account" onClick={() => go('/account')}>
        <Icon name="user" />
      </button>
    </>
  );
}

// ---- home ----

function Home() {
  const s = useSession();
  const b = s.business!;
  const ledger = useLoad<Ledger>('/api/ledger');
  const orders = useLoad<{ items: OrderRow[] }>('/api/orders');
  const offers = useLoad<{ items: { id: number; title: string; body: string; product_id: number | null }[] }>('/api/offers');
  const open = orders.data?.items.filter((o) => !['delivered', 'cancelled'].includes(o.status)) ?? [];
  const last = orders.data?.items.find((o) => o.status !== 'cancelled' && o.items > 0);
  const { busy, run } = useAction();
  const reorder = (id: number) => run(async () => {
    const o = await api<{ lines: { product_id: number; qty: number }[] }>(`/api/orders/${id}`);
    let added = 0;
    for (const l of o.lines) {
      if (medById(l.product_id)) {
        addToCart(l.product_id, l.qty);
        added++;
      }
    }
    toast(added ? `${plural(added, 'medicine')} added to the cart` : 'These medicines are no longer sold');
    if (added) go('/cart');
  });
  return (
    <>
      <TopBar title={b.name} sub={s.customer?.firm} actions={<BellButton />} />
      <div class="page">
        <div class="search" onClick={() => go('/medicines')}>
          <Icon name="search" size={20} />
          <input class="input" placeholder="Search medicine, salt or company" readOnly aria-label="Search medicines" />
        </div>
        {ledger.data ? (
          <div class="hero tap" onClick={() => go('/khata')}>
            <div class="row between">
              <div>
                <div class="muted small">{ledger.data.balance > 0 ? 'You owe' : ledger.data.balance < 0 ? 'Advance with the shop' : 'Account'}</div>
                <div class="big">{ledger.data.balance ? money(Math.abs(ledger.data.balance)) : 'All paid'}</div>
                {ledger.data.overdue > 0 ? <div class="small">Overdue: {money(ledger.data.overdue)}</div> : null}
              </div>
              {ledger.data.balance > 0 && b.upi_id ? <span class="btn small" style="background:#fff;color:var(--primary-dark)">Pay now</span> : <Icon name="next" />}
            </div>
          </div>
        ) : null}
        <div class="btn-row">
          <button class="btn ghost" onClick={() => go('/cart?list=1')}><Icon name="camera" /> Order by photo</button>
          {last ? <button class="btn ghost" disabled={busy} onClick={() => reorder(last.id)}><Icon name="repeat" /> Order again</button> : null}
        </div>
        {offers.data?.items.length ? (
          <>
            <div class="section-title">Offers</div>
            {offers.data.items.map((o) => (
              <div key={o.id} class={'card' + (o.product_id ? ' tap' : '')} onClick={() => o.product_id && go(`/product/${o.product_id}`)}>
                <div class="row"><Icon name="tag" class="ok-text" /><div class="bold grow">{o.title}</div></div>
                {o.body ? <div class="small muted" style="margin-top:4px">{o.body}</div> : null}
              </div>
            ))}
          </>
        ) : null}
        {open.length ? (
          <>
            <div class="section-title">Orders on the way</div>
            <div class="stack tight">
              {open.map((o) => (
                <div key={o.id} class="card tap stack tight" onClick={() => go(`/orders/${o.id}`)}>
                  <div class="row between"><div class="bold">Order #{o.id}</div><OrderStatus status={o.status} /></div>
                  <Timeline status={o.status} pickup={o.pickup} />
                </div>
              ))}
            </div>
          </>
        ) : null}
        <div class="stats">
          <div class="stat tap" onClick={() => go('/bills')}><div class="label">Bills</div><div class="value"><Icon name="bill" /></div></div>
          <div class="stat tap" onClick={() => go('/returns')}><div class="label">Expiry / returns</div><div class="value"><Icon name="undo" /></div></div>
          {b.phone ? <a class="stat tap" href={`tel:${b.phone}`}><div class="label">Call the shop</div><div class="value"><Icon name="phone" /></div></a> : null}
          {b.whatsapp || b.phone ? <a class="stat tap" target="_blank" rel="noopener" href={waLink(b.whatsapp || b.phone, `Hello, this is ${s.customer?.firm}.`)}><div class="label">WhatsApp</div><div class="value"><Icon name="chat" /></div></a> : null}
        </div>
        {b.delivery_note ? <div class="note">{b.delivery_note}</div> : null}
        <PushCard />
        <InstallCard />
      </div>
    </>
  );
}

// ---- medicines ----

function MedRow({ m, compact }: { m: Med; compact?: boolean }) {
  const { qty } = useCart();
  const q = qty(m.id);
  const [st, tone] = stockLabel(m);
  const sch = schemeLabel(m);
  const canBuy = m.r != null && m.r > 0 && m.sc !== 'X' && m.lv !== 0;
  return (
    <div class="med">
      <div onClick={() => go(`/product/${m.id}`)} style="cursor:pointer"><MedThumb med={m} /></div>
      <div class="grow" onClick={() => go(`/product/${m.id}`)} style="cursor:pointer">
        <div class="name">{m.n}</div>
        <div class="meta">{[m.p, m.c].filter(Boolean).join(' · ')}</div>
        {!compact && m.s ? <div class="meta ellipsis">{m.s}</div> : null}
        <div class="row wrap" style="gap:6px;margin-top:4px">
          {m.r != null ? <span class="price">{rupees(m.r)}</span> : null}
          <span class="tiny muted">MRP {rupees(m.m)}</span>
          {sch ? <Badge tone="ok">{sch}</Badge> : null}
          {st ? <Badge tone={tone}>{st}</Badge> : null}
          {m.sc && m.sc !== 'OTC' ? <Badge tone="info">Sch {m.sc}</Badge> : null}
        </div>
      </div>
      <div style="align-self:center">
        {!canBuy ? (
          <span class="tiny muted">{m.sc === 'X' ? 'Counter only' : m.lv === 0 ? '' : 'Ask shop'}</span>
        ) : q ? (
          <Stepper value={q} min={0} step={1} label={m.n} onChange={(v) => setQty(m.id, v && v < m.mq ? (q > v ? 0 : m.mq) : v)} />
        ) : (
          <button class="btn small" aria-label={`Add ${m.n}`} onClick={() => { addToCart(m.id, Math.max(1, m.mq)); }}>Add</button>
        )}
      </div>
    </div>
  );
}

function Medicines({ q, cat }: { q: string; cat: string }) {
  const { items, ready } = useCatalog();
  const [text, setText] = useState(q);
  const cats = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) if (i.k) m.set(i.k, (m.get(i.k) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k]) => k);
  }, [items]);
  const list = useMemo(() => searchMeds(cat ? items.filter((i) => i.k === cat) : items, text, 120), [items, text, cat]);
  const { count } = useCart();
  const setQ = (v: string) => {
    setText(v);
    history.replaceState(null, '', `#/medicines?q=${encodeURIComponent(v)}${cat ? '&cat=' + encodeURIComponent(cat) : ''}`);
  };
  return (
    <>
      <TopBar title="Medicines" sub={ready ? `${items.length} medicines` : ''} actions={<BellButton />} />
      <div class="page">
        <SearchBox value={text} onChange={setQ} placeholder="Search medicine, salt or company" autofocus={!q} />
        {cats.length > 1 ? (
          <Chips value={cat} onChange={(c) => go(`/medicines?q=${encodeURIComponent(text)}${c ? '&cat=' + encodeURIComponent(c) : ''}`, true)}
            options={[['', 'All'], ...cats.map((c) => [c, c] as [string, string])]} />
        ) : null}
        {!ready ? <Spinner /> : list.length ? (
          <div class="list">{list.map((m) => <MedRow key={m.id} m={m} />)}</div>
        ) : (
          <Empty icon="search" title={text ? `No medicine matches "${text}"` : 'No medicines yet'}>
            Can't find it? Write it in the cart's note or send a photo of your list.
          </Empty>
        )}
        {count ? <div style="height:56px" /> : null}
      </div>
      {count ? <CartBar /> : null}
    </>
  );
}

function CartBar() {
  const { cart } = useCart();
  const s = useSession();
  const est = estimate([...cart.entries()], s.customer?.discount ?? 0);
  return (
    <button class="cartbar" onClick={() => go('/cart')}>
      <span><b>{plural(cart.size, 'item')}</b> · about {money(est.total)}</span>
      <span class="row bold">Cart <Icon name="cart" size={20} /></span>
    </button>
  );
}

function estimate(entries: [number, number][], disc: number) {
  const lines = entries.map(([id, qty]) => {
    const m = medById(id);
    return m && m.r != null ? { qty, free: 0, rate: m.r, disc, gst: m.g } : null;
  }).filter(Boolean) as { qty: number; free: number; rate: number; disc: number; gst: number }[];
  return totals(lines, false);
}

function Product({ id }: { id: number }) {
  const { byId, ready } = useCatalog();
  const m = byId.get(id);
  const extra = useLoad<{ substitutes: number[] }>(`/api/products/${id}`);
  const subs = (extra.data?.substitutes ?? []).map((x) => byId.get(x)).filter(Boolean) as Med[];
  return (
    <>
      <TopBar title={m?.n ?? 'Medicine'} sub={m?.c} backTo="/medicines" />
      <div class="page">
        {!ready ? <Spinner /> : !m ? <Empty title="This medicine is no longer sold" /> : (
          <>
            {m.img ? <img class="photo" src={`/api/files/${m.img}`} alt={m.n} /> : null}
            <div class="list"><MedRow m={m} /></div>
            <div class="card kv">
              {m.s ? <><span>Salt</span><span>{m.s}</span></> : null}
              {m.p ? <><span>Pack</span><span>{m.p}</span></> : null}
              {m.c ? <><span>Company</span><span>{m.c}</span></> : null}
              <span>MRP</span><span>{rupees(m.m)}</span>
              {m.r != null ? <><span>Your rate</span><span>{rupees(m.r)} + GST {m.g}%</span></> : null}
              {m.sb && m.sf ? <><span>Scheme</span><span>Buy {m.sb}, get {m.sf} free</span></> : null}
              {m.mq > 1 ? <><span>Order at least</span><span>{m.mq}</span></> : null}
              {m.sc ? <><span>Schedule</span><span>{m.sc}</span></> : null}
            </div>
            {subs.length ? (
              <>
                <div class="section-title">Same salt, other brands</div>
                <div class="list">{subs.map((x) => <MedRow key={x.id} m={x} compact />)}</div>
              </>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}

// ---- cart ----

function Cart() {
  const s = useSession();
  const b = s.business!;
  const cu = s.customer!;
  const { cart } = useCart();
  const { ready } = useCatalog();
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState('');
  const [pickup, setPickup] = useState(false);
  const { busy, run } = useAction();
  const entries = [...cart.entries()];
  const lines = entries.map(([id, qty]) => ({ m: medById(id), id, qty }));
  const missing = ready ? lines.filter((l) => !l.m) : [];
  const interstate = !!(b.state_code && cu.state_code && b.state_code !== cu.state_code);
  const est = totals(lines.filter((l) => l.m && l.m.r != null).map((l) => ({ qty: l.qty, free: 0, rate: l.m!.r!, disc: cu.discount, gst: l.m!.g })), interstate);
  const wantsList = new URLSearchParams(location.hash.split('?')[1] || '').get('list') === '1';
  const addPhoto = async () => {
    const file = await pickFile('image/*,application/pdf');
    if (file) {
      try {
        setPhoto(await fileToDataUrl(file));
      } catch (e) {
        toast((e as Error).message, true);
      }
    }
  };
  const place = () => run(async () => {
    let listFile: number | undefined;
    if (photo) listFile = (await post<{ id: number }>('/api/files', { kind: 'list', data: photo })).id;
    const items = lines.filter((l) => l.m).map((l) => ({ product_id: l.id, qty: l.qty }));
    const res = await post<{ id: number; over_limit: boolean }>('/api/orders', { items, note, list_file: listFile, pickup });
    clearCart();
    setNote('');
    setPhoto('');
    toast(res.over_limit ? 'Order sent. It is over your credit limit, so the shop will call you.' : 'Order sent to the shop');
    go(`/orders/${res.id}`, true);
  });
  const empty = !entries.length && !photo && !note.trim();
  return (
    <>
      <TopBar title="Cart" sub={entries.length ? plural(entries.length, 'medicine') : ''} />
      <div class="page">
        {missing.length ? <div class="note warn">{plural(missing.length, 'medicine')} in your cart is no longer sold and was left out.</div> : null}
        {entries.length ? (
          <div class="list">
            {lines.filter((l) => l.m).map(({ m, qty }) => {
              const free = schemeFree(qty, m!.sb, m!.sf);
              const amt = m!.r != null ? line({ qty, free, rate: m!.r, disc: cu.discount, gst: m!.g }, interstate).amount : 0;
              return (
                <div class="med" key={m!.id}>
                  <MedThumb med={m} />
                  <div class="grow">
                    <div class="name">{m!.n}</div>
                    <div class="meta">{[m!.p, m!.c].filter(Boolean).join(' · ')}</div>
                    <div class="small">{rupees(m!.r ?? 0)} × {qty}{free ? <span class="ok-text"> + {free} free</span> : null}</div>
                    <div class="row" style="margin-top:6px">
                      <Stepper value={qty} min={0} label={m!.n} onChange={(v) => setQty(m!.id, v && v < m!.mq ? m!.mq : v)} />
                      <button class="icon-btn" aria-label={`Remove ${m!.n}`} onClick={() => setQty(m!.id, 0)}><Icon name="trash" size={20} /></button>
                    </div>
                  </div>
                  <div class="price">{money(amt)}</div>
                </div>
              );
            })}
          </div>
        ) : (
          <Empty icon="cart" title="Your cart is empty">
            <button class="btn" style="margin-top:10px" onClick={() => go('/medicines')}>Find medicines</button>
          </Empty>
        )}
        {(wantsList || photo || entries.length || note) ? (
          <div class="card stack">
            <div class="bold">Anything else?</div>
            <Area label="Note for the shop" rows={3} value={note} onChange={setNote} placeholder="Medicines not in the list, quantities, time to deliver…" />
            {photo ? (
              <div class="row">
                {photo.startsWith('data:image') ? <img src={photo} alt="Your list" style="width:72px;height:72px;object-fit:cover;border-radius:10px" /> : <Icon name="file" />}
                <div class="grow small">Photo of your list added</div>
                <button class="btn small outline" onClick={() => setPhoto('')}>Remove</button>
              </div>
            ) : (
              <button class="btn ghost" onClick={addPhoto}><Icon name="camera" /> Add a photo of your list</button>
            )}
            <Toggle label="I will pick it up" sub="No delivery needed" checked={pickup} onChange={setPickup} />
          </div>
        ) : (
          <button class="btn ghost" onClick={addPhoto}><Icon name="camera" /> Order by sending a photo of your list</button>
        )}
        {entries.length ? (
          <div class="card kv">
            <span>Items</span><span class="num">{rupees(est.taxable)}</span>
            <span>GST</span><span class="num">{rupees(est.tax)}</span>
            <span class="bold">About</span><span class="bold num">{rupees(est.total)}</span>
          </div>
        ) : null}
        {entries.length && b.min_order && est.total < b.min_order ? <div class="note warn">Minimum order is {money(b.min_order)}.</div> : null}
        <p class="tiny muted">The bill can change a little: the shop checks stock, batches and schemes when packing.</p>
        <button class="btn block" disabled={busy || empty || (!!entries.length && !!b.min_order && est.total < b.min_order)} onClick={place}>
          {busy ? 'Sending…' : 'Place order'}
        </button>
      </div>
    </>
  );
}

// ---- orders ----

interface OrderRow {
  id: number; status: string; items: number; estimate: number; invoice_total: number | null; invoice_no: string | null; created_at: number;
  note: string; pickup: number; list_file: number | null;
}

function Orders() {
  const { data, error, loading, reload } = useLoad<{ items: OrderRow[] }>('/api/orders');
  return (
    <>
      <TopBar title="My orders" actions={<BellButton />} />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !data.items.length ? <Empty icon="box" title="No orders yet"><button class="btn" style="margin-top:10px" onClick={() => go('/medicines')}>Order now</button></Empty> : null}
        {data?.items.length ? (
          <div class="list">
            {data.items.map((o) => (
              <div class="item tap" key={o.id} onClick={() => go(`/orders/${o.id}`)}>
                <div class="grow">
                  <div class="row"><span class="bold">#{o.id}</span><OrderStatus status={o.status} /></div>
                  <div class="tiny muted">{timeLabel(o.created_at)} · {o.items ? plural(o.items, 'item') : 'Written list'}</div>
                </div>
                <div class="right">
                  <div class="bold num">{money(o.invoice_total ?? o.estimate)}</div>
                  {o.invoice_no ? <div class="tiny muted">Billed</div> : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}
        <button class="btn outline" onClick={() => go('/bills')}><Icon name="bill" /> My bills</button>
      </div>
    </>
  );
}

function OrderPage({ id }: { id: string }) {
  const { data, error, loading, reload } = useLoad<any>(`/api/orders/${id}`);
  const { busy, run } = useAction();
  const cancel = async () => {
    if (await ask('Cancel this order?', '', 'Cancel order', true)) await run(async () => { await post(`/api/orders/${id}/cancel`, {}); await reload(); }, 'Order cancelled');
  };
  const again = () => {
    let n = 0;
    for (const l of data.lines) if (medById(l.product_id)) { addToCart(l.product_id, l.qty); n++; }
    toast(n ? `${plural(n, 'medicine')} added to the cart` : 'These medicines are no longer sold');
    if (n) go('/cart');
  };
  return (
    <>
      <TopBar title={`Order #${id}`} sub={data ? timeLabel(data.created_at) : ''} backTo="/orders" />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data ? (
          <>
            <div class="card stack tight">
              <div class="row between"><OrderStatus status={data.status} />{data.pickup ? <Badge>Pick up</Badge> : null}</div>
              <Timeline status={data.status} pickup={data.pickup} />
              {data.reason ? <div class="small muted">Reason: {data.reason}</div> : null}
              {data.delivery && ['out', 'packed'].includes(data.status) ? (
                <div class="row small"><Icon name="truck" size={18} /> {data.delivery.name} <a href={`tel:${data.delivery.phone}`}>{data.delivery.phone}</a></div>
              ) : null}
            </div>
            {data.invoice ? (
              <div class="card tap row" onClick={() => go(`/bills/${data.invoice.id}`)}>
                <Icon name="bill" />
                <div class="grow"><div class="bold">Bill {data.invoice.no}</div><div class="tiny muted">{dateLabel(data.invoice.date)}</div></div>
                <div class="bold num">{money(data.invoice.total)}</div>
              </div>
            ) : null}
            {data.lines.length ? (
              <div class="list">
                {data.lines.map((l: any) => (
                  <div class="item" key={l.id}>
                    <div class="grow">
                      <div class="bold">{l.name} <span class="small muted">{l.pack}</span></div>
                      <div class="small">{l.qty}{l.free ? <span class="ok-text"> + {l.free} free</span> : null} × {rupees(l.rate)}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            {data.note ? <div class="card"><div class="tiny muted">Note</div><div style="white-space:pre-wrap">{data.note}</div></div> : null}
            {data.list_file ? <FileView id={data.list_file} label="Your list" /> : null}
            {!data.invoice ? <div class="card kv"><span>Estimate</span><span class="num bold">{rupees(data.estimate)}</span></div> : null}
            <div class="btn-row">
              {data.lines.length ? <button class="btn ghost" onClick={again}><Icon name="repeat" /> Order again</button> : null}
              {data.status === 'placed' ? <button class="btn danger-ghost" disabled={busy} onClick={cancel}>Cancel order</button> : null}
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}

function Bills() {
  const { data, error, loading, reload } = useLoad<{ items: any[] }>('/api/invoices');
  return (
    <>
      <TopBar title="My bills" backTo="/orders" />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !data.items.length ? <Empty icon="bill" title="No bills yet" /> : null}
        {data?.items.length ? <div class="list">{data.items.map((b) => <BillRow key={b.id} b={b} />)}</div> : null}
      </div>
    </>
  );
}

// ---- khata and paying ----

function Khata() {
  const s = useSession();
  const b = s.business!;
  const { data, error, loading, reload } = useLoad<Ledger>('/api/ledger');
  const [pay, setPay] = useState(false);
  const open = (kind: string, id: number) => {
    if (kind === 'invoice') go(`/bills/${id}`);
    if (kind === 'credit') go(`/returns/${id}`);
  };
  return (
    <>
      <TopBar title="Khata" sub="Your account with the shop" actions={<BellButton />} />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data ? (
          <>
            <div class="hero">
              <div class="muted small">{data.balance > 0 ? 'You owe' : data.balance < 0 ? 'Advance with the shop' : 'Balance'}</div>
              <div class="big">{data.balance ? money(Math.abs(data.balance)) : 'All paid'}</div>
              {data.overdue > 0 ? <div class="small">Overdue: {money(data.overdue)}</div> : null}
              {data.claimed > 0 ? <div class="small">Being checked by the shop: {money(data.claimed)}</div> : null}
              {data.credit_limit ? <div class="small muted">Credit limit {money(data.credit_limit)}</div> : null}
            </div>
            <button class="btn block" onClick={() => setPay(true)}><Icon name="money" /> Pay / I have paid</button>
            <LedgerView l={data} open={open} />
          </>
        ) : null}
      </div>
      {pay && data ? <PaySheet due={Math.max(0, data.balance - data.claimed)} upi={b.upi_id} name={b.upi_name || b.name} firm={s.customer!.firm} onClose={() => setPay(false)} onDone={reload} /> : null}
    </>
  );
}

function PaySheet({ due, upi, name, firm, onClose, onDone }: { due: number; upi: string; name: string; firm: string; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(due ? String(due / 100) : '');
  const [mode, setMode] = useState('upi');
  const [ref, setRef] = useState('');
  const [proof, setProof] = useState('');
  const { busy, run } = useAction();
  const paise = toPaise(amount);
  const link = upi && paise > 0 ? upiLink(upi, name, paise, `Payment from ${firm}`.slice(0, 50)) : '';
  const qr = useMemo(() => {
    if (!link) return '';
    const q = qrcode(0, 'M');
    q.addData(link);
    q.make();
    return q.createDataURL(6, 2);
  }, [link]);
  const claim = () => run(async () => {
    if (!(paise >= 100)) throw new Error('Enter the amount you paid');
    await post('/api/payments/claim', { amount: paise, mode, ref, proof: proof || undefined });
    onDone();
    onClose();
  }, 'Sent. The shop will check and confirm it.');
  return (
    <Sheet title="Pay the shop" onClose={onClose}>
      <div class="stack">
        <Field label="Amount (₹)" inputMode="decimal" value={amount} onChange={setAmount} />
        {upi ? (
          <>
            <a class="btn block" href={link || undefined} aria-disabled={!link}><Icon name="money" /> Pay with a UPI app</a>
            {qr ? (
              <div class="qr card flat">
                <img src={qr} alt="UPI QR code" />
                <div class="tiny muted center">{upi} · scan with any UPI app</div>
              </div>
            ) : null}
          </>
        ) : <div class="note">The shop has not added a UPI ID. Pay them the usual way and tell them below.</div>}
        <div class="divider" />
        <div class="bold">After paying, tell the shop</div>
        <Select label="Paid by" value={mode} onChange={setMode} options={[['upi', 'UPI'], ['bank', 'Bank transfer'], ['cheque', 'Cheque'], ['cash', 'Cash'], ['other', 'Other']]} />
        <Field label={mode === 'cheque' ? 'Cheque number' : 'UTR / reference number'} hint="optional" value={ref} onChange={setRef} />
        <button class="btn ghost" onClick={async () => {
          const f = await pickFile('image/*');
          if (f) setProof(await fileToDataUrl(f, 1400).catch((e) => (toast(e.message, true), '')));
        }}><Icon name="camera" /> {proof ? 'Screenshot added' : 'Add payment screenshot'}</button>
        <button class="btn block" disabled={busy} onClick={claim}>I have paid {paise > 0 ? money(paise) : ''}</button>
      </div>
    </Sheet>
  );
}

