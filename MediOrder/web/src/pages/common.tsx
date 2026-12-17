// Pages and pieces used by customers, the shop and delivery people alike.
import { useEffect, useState } from 'preact/hooks';
import { expiryLabel, KINDS, STATES } from '../../../src/shared/calc';
import { api, post, put } from '../lib/api';
import { dateLabel, money, rupees, statusLabel, statusTone, timeLabel, waLink } from '../lib/format';
import { invoicePdf, type InvoiceData } from '../lib/pdf';
import { canInstall, disablePush, enablePush, install, isStandalone, pushState } from '../lib/push';
import { go } from '../lib/router';
import { isShop, refreshSession, setUnread, useSession } from '../lib/store';
import {
  Area, ask, Badge, Empty, ErrorBox, Field, Icon, shareFile, Spinner, Toggle, TopBar, toast, useAction, useLoad,
} from '../lib/ui';
import { ChangePassword, signOut } from './auth';
import type { Med } from '../lib/catalog';

export function MedThumb({ med }: { med?: Pick<Med, 'img'> | null }) {
  return (
    <div class="thumb">
      {med?.img ? <img src={`/api/files/${med.img}`} alt="" loading="lazy" /> : <Icon name="pill" />}
    </div>
  );
}

const STEPS = ['placed', 'confirmed', 'packed', 'out', 'delivered'];

export function Timeline({ status, pickup }: { status: string; pickup?: number }) {
  if (status === 'cancelled') return <Badge tone="danger">Cancelled</Badge>;
  const at = STEPS.indexOf(status);
  const names: Record<string, string> = { placed: 'Placed', confirmed: 'Accepted', packed: 'Packed', out: pickup ? 'Ready' : 'On the way', delivered: pickup ? 'Picked up' : 'Delivered' };
  return (
    <div class="timeline" aria-label={`Order status: ${statusLabel(status)}`}>
      {STEPS.map((s, i) => (
        <div key={s} class={'step' + (i <= at ? ' done' : '')}>
          <div class="bar" />
          {names[s]}
        </div>
      ))}
    </div>
  );
}

export function OrderStatus({ status }: { status: string }) {
  return <Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>;
}

// ---- bill ----

export function BillPage({ id }: { id: string }) {
  const s = useSession();
  const shop = isShop(s.user);
  const { data, error, loading, reload } = useLoad<InvoiceData & { id: number; customer_id: number; order_id: number | null; status: string }>(`/api/invoices/${id}`);
  const { busy, run } = useAction();
  const pdf = () => run(async () => {
    const blob = await invoicePdf(data!);
    await shareFile(blob, `${data!.no.replace(/\//g, '-')}.pdf`, `Bill ${data!.no}`);
  });
  const cancel = async () => {
    const why = await ask('Cancel this bill?', 'Its medicines go back into stock and it leaves the customer\'s account.', 'Cancel bill', true, { label: 'Reason' });
    if (why) await run(async () => { await post(`/api/invoices/${id}/cancel`, { reason: why === 'yes' ? '' : why }); await reload(); }, 'Bill cancelled');
  };
  return (
    <div class="app no-tabs">
      <TopBar title={data ? `Bill ${data.no}` : 'Bill'} sub={data ? dateLabel(data.date) : ''} backTo={shop ? '/bills' : '/bills'} />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data ? (
          <>
            {data.status === 'cancelled' ? <div class="note warn">This bill is cancelled.</div> : null}
            <div class="hero">
              <div class="muted small">{data.party.firm}</div>
              <div class="big">{rupees(data.total)}</div>
              <div class="muted small">Due by {dateLabel(data.due_date)}</div>
            </div>
            <div class="btn-row">
              <button class="btn" disabled={busy} onClick={pdf}><Icon name="share" /> {busy ? 'Making PDF…' : 'Share PDF'}</button>
              {shop && data.party.phone ? (
                <a class="btn wa" target="_blank" rel="noopener" href={waLink(data.party.phone,
                  `Bill ${data.no} dated ${dateLabel(data.date)}: ${rupees(data.total)}. Due by ${dateLabel(data.due_date)}. — ${data.business.name}`)}>
                  <Icon name="chat" /> WhatsApp
                </a>
              ) : null}
            </div>
            <div class="list">
              {data.lines.map((l, i) => (
                <div class="item" key={i}>
                  <div class="grow">
                    <div class="bold">{l.name} <span class="muted small">{l.pack}</span></div>
                    <div class="tiny muted">
                      {l.batch ? `Batch ${l.batch}` : ''}{l.expiry ? ` · Exp ${expiryLabel(l.expiry)}` : ''} · MRP {rupees(l.mrp)} · GST {l.gst}%
                    </div>
                    <div class="small">{l.qty}{l.free ? ` + ${l.free} free` : ''} × {rupees(l.rate)}{l.disc ? ` − ${l.disc}%` : ''}</div>
                  </div>
                  <div class="bold num">{rupees(l.taxable + l.tax)}</div>
                </div>
              ))}
            </div>
            <div class="card kv">
              <span>Gross</span><span class="num">{rupees(data.gross)}</span>
              {data.discount ? <><span>Discount</span><span class="num">− {rupees(data.discount)}</span></> : null}
              <span>Taxable</span><span class="num">{rupees(data.taxable)}</span>
              {data.interstate ? <><span>IGST</span><span class="num">{rupees(data.igst)}</span></> : <><span>CGST + SGST</span><span class="num">{rupees(data.cgst + data.sgst)}</span></>}
              {data.round_off ? <><span>Round off</span><span class="num">{rupees(data.round_off)}</span></> : null}
              <span class="bold">Total</span><span class="bold num">{rupees(data.total)}</span>
            </div>
            <div class="btn-row">
              {data.order_id ? <button class="btn outline" onClick={() => go(`/orders/${data.order_id}`)}>See order #{data.order_id}</button> : null}
              {shop ? <button class="btn outline" onClick={() => go(`/customers/${data.customer_id}`)}>Customer</button> : null}
              {shop && data.status === 'active' ? <button class="btn danger-ghost" disabled={busy} onClick={cancel}>Cancel bill</button> : null}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

export function BillRow({ b, showFirm }: { b: { id: number; no: string; date: string; total: number; status: string; firm?: string; city?: string; due_date?: string }; showFirm?: boolean }) {
  return (
    <div class="item tap" onClick={() => go(`/bills/${b.id}`)}>
      <Icon name="bill" />
      <div class="grow">
        <div class="bold">{showFirm ? b.firm : b.no}</div>
        <div class="tiny muted">{showFirm ? `${b.no} · ` : ''}{dateLabel(b.date)}</div>
      </div>
      <div class="right">
        <div class="bold num">{money(b.total)}</div>
        {b.status === 'cancelled' ? <Badge tone="danger">Cancelled</Badge> : null}
      </div>
    </div>
  );
}

// ---- khata ----

export interface Ledger {
  balance: number;
  overdue: number;
  claimed: number;
  credit_limit: number;
  aging: { d30: number; d60: number; d90: number; older: number };
  unpaid: { id: number; no: string; date: string; due_date: string; total: number; due: number; days: number }[];
  entries: { date: string; kind: string; id: number; ref: string; debit: number; credit: number; balance: number }[];
}

export function LedgerView({ l, open }: { l: Ledger; open?: (kind: string, id: number) => void }) {
  const [all, setAll] = useState(false);
  const entries = [...l.entries].reverse();
  const shown = all ? entries : entries.slice(0, 30);
  return (
    <>
      {l.balance > 0 ? (
        <div class="stats">
          <div class="stat"><div class="label">Up to 30 days</div><div class="value">{money(l.aging.d30)}</div></div>
          <div class="stat"><div class="label">31–60 days</div><div class="value">{money(l.aging.d60)}</div></div>
          <div class="stat"><div class="label">61–90 days</div><div class="value">{money(l.aging.d90)}</div></div>
          <div class="stat"><div class="label">Older</div><div class={'value' + (l.aging.older ? ' danger-text' : '')}>{money(l.aging.older)}</div></div>
        </div>
      ) : null}
      {l.unpaid.length ? (
        <>
          <div class="section-title">Unpaid bills</div>
          <div class="list">
            {l.unpaid.map((u) => (
              <div class="item tap" key={u.id} onClick={() => open?.('invoice', u.id)}>
                <div class="grow">
                  <div class="bold">{u.no}</div>
                  <div class="tiny muted">{dateLabel(u.date)} · {u.days} days old · due {dateLabel(u.due_date)}</div>
                </div>
                <div class="right">
                  <div class={'bold num' + (u.due_date < new Date().toISOString().slice(0, 10) ? ' danger-text' : '')}>{money(u.due)}</div>
                  {u.due !== u.total ? <div class="tiny muted">of {money(u.total)}</div> : null}
                </div>
              </div>
            ))}
          </div>
        </>
      ) : null}
      <div class="section-title">Account entries</div>
      {shown.length ? (
        <div class="list">
          {shown.map((e, i) => (
            <div class={'item' + (open && e.kind !== 'opening' ? ' tap' : '')} key={i} onClick={() => e.kind !== 'opening' && open?.(e.kind, e.id)}>
              <Icon name={e.kind === 'invoice' ? 'bill' : e.kind === 'payment' ? 'money' : e.kind === 'credit' ? 'undo' : 'book'} />
              <div class="grow">
                <div class="small bold">{e.ref}</div>
                <div class="tiny muted">{e.date ? dateLabel(e.date) : 'Start'}</div>
              </div>
              <div class="right">
                <div class={'num bold ' + (e.debit ? '' : 'ok-text')}>{e.debit ? money(e.debit) : '− ' + money(e.credit)}</div>
                <div class="tiny muted num">Bal {money(e.balance)}</div>
              </div>
            </div>
          ))}
        </div>
      ) : <Empty icon="book" title="No entries yet" />}
      {!all && entries.length > 30 ? <button class="btn outline" onClick={() => setAll(true)}>Show all {entries.length}</button> : null}
    </>
  );
}

// ---- notifications ----

export function NotificationsPage() {
  const { data, error, loading, reload } = useLoad<{ items: { id: number; title: string; body: string; link: string; read: number; created_at: number }[] }>('/api/notifications');
  useEffect(() => {
    post('/api/notifications/read').then(() => setUnread(0)).catch(() => undefined);
  }, []);
  return (
    <div class="app no-tabs">
      <TopBar title="Notifications" backTo="/" />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !data.items.length ? <Empty icon="bell" title="Nothing new" /> : null}
        {data?.items.length ? (
          <div class="list">
            {data.items.map((n) => (
              <div key={n.id} class={'item' + (n.link ? ' tap' : '')} onClick={() => n.link && (location.hash = n.link)}>
                <Icon name="bell" class={n.read ? 'muted' : ''} />
                <div class="grow">
                  <div class={n.read ? '' : 'bold'}>{n.title}</div>
                  {n.body ? <div class="small muted">{n.body}</div> : null}
                  <div class="tiny muted">{timeLabel(n.created_at)}</div>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ---- account ----

export function PushCard() {
  const [state, setState] = useState(pushState());
  const { busy, run } = useAction();
  if (state === 'unsupported' && !/iPhone|iPad/.test(navigator.userAgent)) return null;
  return (
    <div class="card stack tight">
      <Toggle
        label="Order and payment alerts"
        sub={state === 'blocked' ? 'Blocked in the phone settings' : 'Get a notification on this phone'}
        checked={state === 'on'}
        onChange={(on) => run(async () => {
          if (on) {
            const msg = await enablePush();
            if (msg) toast(msg, true);
          } else await disablePush();
          setState(pushState());
        })}
      />
      {busy ? <div class="tiny muted">Please wait…</div> : null}
    </div>
  );
}

export function InstallCard() {
  const [, tick] = useState(0);
  if (isStandalone()) return null;
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  if (!ios && !canInstall()) return null;
  return (
    <div class="card stack tight">
      <div class="row"><Icon name="download" /><div class="bold grow">Add the app to this phone</div></div>
      {ios ? (
        <p class="small muted">In Safari tap Share, then "Add to Home Screen".</p>
      ) : (
        <button class="btn ghost" onClick={async () => { await install(); tick((n) => n + 1); }}>Install app</button>
      )}
    </div>
  );
}

export function AccountPage({ backTo }: { backTo?: string }) {
  const s = useSession();
  const u = s.user!;
  const cu = s.customer;
  const [pw, setPw] = useState(false);
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState({ contact: cu?.contact ?? u.name, email: cu?.email ?? '', address: cu?.address ?? '', city: cu?.city ?? '', pincode: cu?.pincode ?? '' });
  const { busy, run } = useAction();
  const save = () => run(async () => {
    await put('/api/me/profile', cu ? f : { name: f.contact });
    await refreshSession();
    setEdit(false);
  }, 'Saved');
  const b = s.business;
  return (
    <>
      <TopBar title="Account" backTo={backTo} />
      <div class="page">
        <div class="card stack tight">
          <div class="row">
            <div class="thumb" style="width:46px;height:46px;border-radius:50%;background:var(--primary-soft);display:grid;place-items:center;color:var(--primary)"><Icon name="user" /></div>
            <div class="grow">
              <div class="bold">{cu ? cu.firm : u.name}</div>
              <div class="small muted">{cu ? `${u.name} · ${u.phone}` : `${u.phone} · ${u.role === 'owner' ? 'Owner' : u.role === 'staff' ? 'Staff' : 'Delivery'}`}</div>
            </div>
          </div>
          {cu ? (
            <div class="kv small" style="margin-top:8px">
              <span>Type</span><span>{KINDS[cu.kind] ?? cu.kind}</span>
              <span>Address</span><span>{[cu.address, cu.city, cu.pincode].filter(Boolean).join(', ')}</span>
              {cu.state_code ? <><span>State</span><span>{STATES[cu.state_code]}</span></> : null}
              {cu.gstin ? <><span>GSTIN</span><span>{cu.gstin}</span></> : null}
              {cu.dl_no ? <><span>Drug licence</span><span>{cu.dl_no}</span></> : null}
              <span>Credit days</span><span>{cu.credit_days}</span>
            </div>
          ) : null}
          {!edit ? <button class="btn outline small" onClick={() => setEdit(true)}><Icon name="edit" size={18} /> Change my details</button> : null}
        </div>
        {edit ? (
          <div class="card stack">
            <Field label="Your name" value={f.contact} onChange={(v) => setF({ ...f, contact: v })} />
            {cu ? (
              <>
                <Field label="Email" type="email" value={f.email} onChange={(v) => setF({ ...f, email: v })} />
                <Area label="Address" rows={2} value={f.address} onChange={(v) => setF({ ...f, address: v })} />
                <div class="grid2">
                  <Field label="City" value={f.city} onChange={(v) => setF({ ...f, city: v })} />
                  <Field label="PIN code" value={f.pincode} onChange={(v) => setF({ ...f, pincode: v })} />
                </div>
                <p class="tiny muted">To change the firm name, GSTIN or licence number, ask the shop.</p>
              </>
            ) : null}
            <div class="btn-row">
              <button class="btn outline" onClick={() => setEdit(false)}>Cancel</button>
              <button class="btn" disabled={busy} onClick={save}>Save</button>
            </div>
          </div>
        ) : null}
        <PushCard />
        <InstallCard />
        {pw ? <ChangePassword onDone={() => setPw(false)} /> : <button class="btn outline" onClick={() => setPw(true)}><Icon name="lock" /> Change password</button>}
        {b && !isShop(u) ? (
          <div class="card stack tight">
            <div class="bold">{b.name}</div>
            <div class="small muted">{[b.address, b.city].filter(Boolean).join(', ')}</div>
            <div class="btn-row">
              {b.phone ? <a class="btn outline small" href={`tel:${b.phone}`}><Icon name="phone" size={18} /> Call</a> : null}
              {b.whatsapp || b.phone ? <a class="btn wa small" target="_blank" rel="noopener" href={waLink(b.whatsapp || b.phone, 'Hello')}><Icon name="chat" size={18} /> WhatsApp</a> : null}
            </div>
          </div>
        ) : null}
        <button class="btn danger-ghost" onClick={async () => { if (await ask('Sign out?', '', 'Sign out')) await signOut(); }}><Icon name="logout" /> Sign out</button>
        <p class="tiny muted center">MediOrder · {__BUILD__}</p>
      </div>
    </>
  );
}

declare const __BUILD__: string;

/** Shows a stored photo / PDF (licence, written order list, payment proof). */
export function FileView({ id, label }: { id: number; label: string }) {
  // A PDF doesn't load as a picture: then show a button that opens it.
  const [notImage, setNotImage] = useState(false);
  if (notImage) return <a class="btn outline" href={`/api/files/${id}`} target="_blank" rel="noopener"><Icon name="file" /> Open {label}</a>;
  return (
    <a href={`/api/files/${id}`} target="_blank" rel="noopener">
      <img class="photo" src={`/api/files/${id}`} alt={label} onError={() => setNotImage(true)} />
    </a>
  );
}

/** Loads a ledger for the khata pages. */
export function useLedger(path: string) {
  return useLoad<Ledger>(path);
}

export async function loadLedger(path: string) {
  return api<Ledger>(path);
}
