// Orders on the shop's side: accept, change, bill, send out, mark delivered.
import { useState } from 'preact/hooks';
import { toPaise } from '../../../src/shared/calc';
import { post, put } from '../lib/api';
import { useCatalog } from '../lib/catalog';
import { dateLabel, money, plural, rupees, telLink, timeLabel, waLink } from '../lib/format';
import { go } from '../lib/router';
import {
  ask, Badge, Chips, Empty, ErrorBox, Field, Icon, Select, Sheet, Spinner, Stepper, TopBar, useAction, useLoad,
} from '../lib/ui';
import { FileView, OrderStatus, Timeline } from '../pages/common';
import { MedPicker } from '../pages/returns';
import { ShopBell } from './index';

const TABS: [string, string][] = [['placed', 'New'], ['confirmed', 'To bill'], ['packed', 'Packed'], ['out', 'On the way'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled'], ['', 'All']];

export function ShopOrders({ tab }: { tab: string }) {
  const { data, error, loading, reload } = useLoad<{ items: any[] }>(`/api/orders${tab ? '?status=' + tab : ''}`);
  return (
    <>
      <TopBar title="Orders" actions={<ShopBell />} />
      <div class="page">
        <Chips value={tab} onChange={(t) => go(`/orders?tab=${t}`, true)} options={TABS} />
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !data.items.length ? <Empty icon="box" title="No orders here" /> : null}
        {data?.items.length ? (
          <div class="list">
            {data.items.map((o) => (
              <div class="item tap" key={o.id} onClick={() => go(`/orders/${o.id}`)}>
                <div class="grow">
                  <div class="row"><span class="bold ellipsis">{o.firm}</span></div>
                  <div class="tiny muted">#{o.id} · {timeLabel(o.created_at)} · {o.items ? plural(o.items, 'item') : 'Written list'}{o.city ? ` · ${o.city}` : ''}</div>
                  <div class="row wrap" style="gap:6px;margin-top:4px">
                    <OrderStatus status={o.status} />
                    {o.over_limit ? <Badge tone="danger">Over credit limit</Badge> : null}
                    {o.pickup ? <Badge>Pick up</Badge> : null}
                    {o.list_file ? <Badge tone="info">Photo</Badge> : null}
                    {o.delivery_name ? <Badge><Icon name="truck" size={13} /> {o.delivery_name}</Badge> : null}
                  </div>
                </div>
                <div class="right">
                  <div class="bold num">{money(o.invoice_total ?? o.estimate)}</div>
                  {o.invoice_no ? <div class="tiny muted">{o.invoice_no}</div> : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}
        <button class="btn ghost" onClick={() => go('/bill')}><Icon name="plus" /> Phone order / counter bill</button>
      </div>
    </>
  );
}

export function ShopOrderPage({ id }: { id: string }) {
  const { data, error, loading, reload } = useLoad<any>(`/api/orders/${id}`);
  const [editing, setEditing] = useState(false);
  const [sending, setSending] = useState<'' | 'out' | 'delivered'>('');
  const { busy, run } = useAction();
  const status = (s: string, extra: Record<string, unknown> = {}) => run(async () => {
    await post(`/api/orders/${id}/status`, { status: s, ...extra });
    await reload();
  }, s === 'confirmed' ? 'Order accepted' : 'Saved');
  const cancel = async () => {
    const why = await ask('Cancel this order?', 'The customer gets a notification.', 'Cancel order', true, { label: 'Reason (the customer sees it)' });
    if (why) await run(async () => { await post(`/api/orders/${id}/cancel`, { reason: why === 'yes' ? '' : why }); await reload(); }, 'Order cancelled');
  };
  const cu = data?.customer;
  const short = data?.lines.filter((l: any) => l.tracked && l.stock < l.qty + l.free) ?? [];
  return (
    <>
      <TopBar title={`Order #${id}`} sub={cu?.firm} backTo="/orders" />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data ? (
          <>
            <div class="card stack tight">
              <div class="row between">
                <div class="bold tap" onClick={() => go(`/customers/${cu.id}`)}>{cu.firm}</div>
                <OrderStatus status={data.status} />
              </div>
              <div class="small muted">{[cu.address, cu.city].filter(Boolean).join(', ')}</div>
              <div class="small">Balance: <b class={data.balance > 0 ? 'warn-text' : ''}>{rupees(data.balance)}</b>{cu.credit_limit ? ` · limit ${money(cu.credit_limit)}` : ''}</div>
              {data.over_limit ? <div class="note warn">This order goes over the customer's credit limit.</div> : null}
              <Timeline status={data.status} pickup={data.pickup} />
              <div class="tiny muted">{timeLabel(data.created_at)}{data.pickup ? ' · customer will pick up' : ''}</div>
              {cu.phone ? (
                <div class="btn-row">
                  <a class="btn outline small" href={telLink(cu.phone)}><Icon name="phone" size={18} /> Call</a>
                  <a class="btn wa small" target="_blank" rel="noopener" href={waLink(cu.phone, `About your order #${id}: `)}><Icon name="chat" size={18} /> WhatsApp</a>
                </div>
              ) : null}
            </div>
            {data.invoice ? (
              <div class="card tap row" onClick={() => go(`/bills/${data.invoice.id}`)}>
                <Icon name="bill" />
                <div class="grow"><div class="bold">Bill {data.invoice.no}</div><div class="tiny muted">{dateLabel(data.invoice.date)}{data.invoice.status === 'cancelled' ? ' · cancelled' : ''}</div></div>
                <div class="bold num">{money(data.invoice.total)}</div>
              </div>
            ) : null}
            {data.note ? <div class="card"><div class="tiny muted">Customer's note</div><div style="white-space:pre-wrap">{data.note}</div></div> : null}
            {data.list_file ? <FileView id={data.list_file} label="Customer's list" /> : null}
            {data.lines.length ? (
              <div class="list">
                {data.lines.map((l: any) => (
                  <div class="item" key={l.id}>
                    <div class="grow">
                      <div class="bold">{l.name} <span class="small muted">{l.pack}</span></div>
                      <div class="small">{l.qty}{l.free ? <span class="ok-text"> + {l.free} free</span> : null} × {rupees(l.rate)}</div>
                    </div>
                    {l.tracked ? <Badge tone={l.stock >= l.qty + l.free ? 'ok' : l.stock > 0 ? 'warn' : 'danger'}>Stock {l.stock}</Badge> : null}
                  </div>
                ))}
              </div>
            ) : null}
            {short.length && !data.invoice ? <div class="note warn">{plural(short.length, 'medicine')} short in stock. The bill will take what there is.</div> : null}
            {!data.invoice && data.status !== 'cancelled' ? <div class="card kv"><span>Estimate</span><span class="bold num">{rupees(data.estimate)}</span></div> : null}
            <div class="btn-row">
              {data.status === 'placed' ? <button class="btn" disabled={busy} onClick={() => status('confirmed')}><Icon name="check" /> Accept</button> : null}
              {['placed', 'confirmed'].includes(data.status) && !data.invoice ? (
                <button class="btn" disabled={busy} onClick={() => go(`/bill?order=${id}`)}><Icon name="bill" /> Make bill</button>
              ) : null}
              {['placed', 'confirmed'].includes(data.status) && !data.invoice ? (
                <button class="btn ghost" onClick={() => setEditing(true)}><Icon name="edit" /> {data.lines.length ? 'Change items' : 'Type in the list'}</button>
              ) : null}
              {data.status === 'packed' && !data.pickup ? <button class="btn" disabled={busy} onClick={() => setSending('out')}><Icon name="truck" /> Send out</button> : null}
              {['packed', 'out'].includes(data.status) ? <button class="btn ghost" disabled={busy} onClick={() => setSending('delivered')}><Icon name="check" /> {data.pickup ? 'Picked up' : 'Delivered'}</button> : null}
              {!['cancelled', 'delivered'].includes(data.status) && !(data.invoice && data.invoice.status === 'active') ? (
                <button class="btn danger-ghost" disabled={busy} onClick={cancel}>Cancel order</button>
              ) : null}
            </div>
            {data.delivery ? <div class="small muted row"><Icon name="truck" size={18} /> {data.delivery.name} · {data.delivery.phone}</div> : null}
          </>
        ) : null}
      </div>
      {editing && data ? <EditItems id={id} lines={data.lines} onClose={() => setEditing(false)} onSaved={reload} /> : null}
      {sending && data ? <SendSheet mode={sending} order={data} onClose={() => setSending('')} onDone={(s, extra) => { setSending(''); void status(s, extra); }} /> : null}
    </>
  );
}

function EditItems({ id, lines, onClose, onSaved }: { id: string; lines: any[]; onClose: () => void; onSaved: () => void }) {
  const { items } = useCatalog();
  const [rows, setRows] = useState<{ product_id: number; name: string; pack: string; qty: number; free: number | null }[]>(
    lines.map((l) => ({ product_id: l.product_id, name: l.name, pack: l.pack, qty: l.qty, free: l.free })));
  const [pick, setPick] = useState(false);
  const { busy, run } = useAction();
  const save = () => run(async () => {
    await put(`/api/orders/${id}/items`, { items: rows.filter((r) => r.qty > 0).map((r) => ({ product_id: r.product_id, qty: r.qty, free: r.free ?? undefined })) });
    onSaved();
    onClose();
  }, 'Order changed');
  return (
    <Sheet title="Change items" onClose={onClose}>
      <div class="stack">
        <div class="list">
          {rows.map((r, i) => (
            <div class="item" key={r.product_id} style="flex-wrap:wrap">
              <div class="grow"><div class="bold">{r.name}</div><div class="tiny muted">{r.pack}</div></div>
              <Stepper value={r.qty} min={0} label={r.name} onChange={(v) => setRows(rows.map((x, j) => (j === i ? { ...x, qty: v, free: null } : x)))} />
            </div>
          ))}
          {!rows.length ? <div class="item muted small">No medicines yet</div> : null}
        </div>
        <button class="btn ghost" onClick={() => setPick(true)}><Icon name="plus" /> Add medicine</button>
        <p class="tiny muted">Free packs follow each medicine's scheme. You can change them on the bill.</p>
        <button class="btn block" disabled={busy} onClick={save}>Save</button>
      </div>
      {pick ? (
        <MedPicker items={items.filter((m) => m.a)} onClose={() => setPick(false)} onPick={(m) => {
          if (!rows.some((r) => r.product_id === m.id)) setRows([...rows, { product_id: m.id, name: m.n, pack: m.p, qty: Math.max(1, m.mq), free: null }]);
          setPick(false);
        }} />
      ) : null}
    </Sheet>
  );
}

function SendSheet({ mode, order, onClose, onDone }: { mode: 'out' | 'delivered'; order: any; onClose: () => void; onDone: (s: string, extra: Record<string, unknown>) => void }) {
  const staff = useLoad<{ items: { id: number; name: string; role: string; status: string }[] }>('/api/staff');
  const [who, setWho] = useState(String(order.delivery_user ?? ''));
  const [amount, setAmount] = useState('');
  const [payMode, setPayMode] = useState('cash');
  const people = (staff.data?.items ?? []).filter((p) => p.status === 'active');
  return (
    <Sheet title={mode === 'out' ? 'Send out' : order.pickup ? 'Picked up' : 'Delivered'} onClose={onClose}>
      <div class="stack">
        {mode === 'out' ? (
          <>
            <Select label="Delivery person" value={who} onChange={setWho}
              options={[['', 'No one (shop delivers)'], ...people.map((p) => [String(p.id), `${p.name}${p.role === 'delivery' ? '' : ` (${p.role})`}`] as [string, string])]} />
            {!people.some((p) => p.role === 'delivery') ? <p class="tiny muted">Add delivery people in More → Staff & delivery. They get the order on their phone.</p> : null}
            <button class="btn block" onClick={() => onDone('out', { delivery_user: who ? Number(who) : null })}>Send out</button>
          </>
        ) : (
          <>
            <Field label="Money collected (₹)" hint="leave empty if none" inputMode="decimal" value={amount} onChange={setAmount} />
            {amount ? <Select label="Paid by" value={payMode} onChange={setPayMode} options={[['cash', 'Cash'], ['upi', 'UPI'], ['cheque', 'Cheque'], ['bank', 'Bank']]} /> : null}
            <button class="btn block" onClick={() => onDone('delivered', amount ? { amount: toPaise(amount), mode: payMode } : {})}>Mark {order.pickup ? 'picked up' : 'delivered'}</button>
          </>
        )}
      </div>
    </Sheet>
  );
}
