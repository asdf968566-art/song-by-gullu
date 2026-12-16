// Expiry / breakage / wrong-item returns. The customer asks; the shop approves and a credit note is made.
import { useMemo, useState } from 'preact/hooks';
import { expiryLabel, toPaise } from '../../../src/shared/calc';
import { post } from '../lib/api';
import { searchMeds, useCatalog, type Med } from '../lib/catalog';
import { dateLabel, money, plural, rupeeInput, rupees, timeLabel } from '../lib/format';
import { creditNotePdf, type CreditData } from '../lib/pdf';
import { go } from '../lib/router';
import { isShop, useSession } from '../lib/store';
import {
  Area, ask, Badge, Chips, Empty, ErrorBox, Field, Icon, SearchBox, Select, Sheet, shareFile, Spinner, TopBar, useAction, useLoad,
} from '../lib/ui';

const REASONS: [string, string][] = [['expiry', 'Expired / near expiry'], ['breakage', 'Broken / damaged'], ['wrong', 'Wrong item sent'], ['other', 'Other']];
const reasonLabel = (r: string) => REASONS.find((x) => x[0] === r)?.[1] ?? r;
const tone = (s: string) => (s === 'approved' ? 'ok' : s === 'rejected' ? 'danger' : 'warn');
const statusText = (s: string) => (s === 'approved' ? 'Credit given' : s === 'rejected' ? 'Not accepted' : 'Waiting');

export function ReturnsList({ customerId }: { customerId?: number }) {
  const s = useSession();
  const shop = isShop(s.user);
  const [status, setStatus] = useState(shop ? 'requested' : '');
  const q = new URLSearchParams();
  if (shop && status) q.set('status', status);
  if (customerId) q.set('customer_id', String(customerId));
  const { data, error, loading, reload } = useLoad<{ items: any[] }>(`/api/returns?${q}`);
  return (
    <>
      <TopBar title={shop ? 'Returns' : 'Expiry & returns'} backTo={shop ? '/more' : '/'} />
      <div class="page">
        {!shop ? (
          <div class="card stack tight">
            <p class="small muted">Send back expired, broken or wrong medicines. When the shop accepts them, the amount is taken off your account.</p>
            <button class="btn" onClick={() => go('/returns/new')}><Icon name="plus" /> New return</button>
          </div>
        ) : (
          <div class="row between">
            <Chips value={status} onChange={setStatus} options={[['requested', 'To check'], ['approved', 'Credited'], ['rejected', 'Rejected'], ['', 'All']]} />
          </div>
        )}
        {shop ? <button class="btn ghost" onClick={() => go('/returns/new')}><Icon name="plus" /> Make a return for a customer</button> : null}
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !data.items.length ? <Empty icon="undo" title="No returns" /> : null}
        {data?.items.length ? (
          <div class="list">
            {data.items.map((r) => (
              <div class="item tap" key={r.id} onClick={() => go(`/returns/${r.id}`)}>
                <Icon name="undo" />
                <div class="grow">
                  <div class="bold">{shop ? r.firm : reasonLabel(r.reason)}</div>
                  <div class="tiny muted">{shop ? reasonLabel(r.reason) + ' · ' : ''}{plural(r.items, 'item')} · {timeLabel(r.created_at)}</div>
                </div>
                <div class="right">
                  {r.total ? <div class="bold num">{money(r.total)}</div> : null}
                  <Badge tone={tone(r.status)}>{statusText(r.status)}</Badge>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
}

export function ReturnPage({ id }: { id: string }) {
  if (id === 'new') return <NewReturn />;
  return <ReturnDetail id={id} />;
}

function ReturnDetail({ id }: { id: string }) {
  const s = useSession();
  const shop = isShop(s.user);
  const { data, error, loading, reload } = useLoad<any>(`/api/returns/${id}`);
  const [edit, setEdit] = useState<Record<number, { qty: string; rate: string; restock: boolean }>>({});
  const [reply, setReply] = useState('');
  const { busy, run } = useAction();
  const lines = data?.lines ?? [];
  const val = (l: any) => edit[l.id] ?? { qty: String(l.qty), rate: rupeeInput(l.rate), restock: false };
  const approve = () => run(async () => {
    await post(`/api/returns/${id}/approve`, {
      reply,
      items: lines.map((l: any) => {
        const v = val(l);
        return { id: l.id, qty: Number(v.qty) || 0, rate: toPaise(v.rate) || 0, restock: v.restock };
      }),
    });
    await reload();
  }, 'Credit note made');
  const reject = async () => {
    const why = await ask('Reject this return?', 'Tell the customer why.', 'Reject', true, { label: 'Reason', required: true });
    if (why) await run(async () => { await post(`/api/returns/${id}/reject`, { reply: why }); await reload(); }, 'Return rejected');
  };
  const pdf = () => run(async () => {
    const d: CreditData = { ...data, reason: reasonLabel(data.reason) };
    await shareFile(await creditNotePdf(d), `${String(data.credit_no).replace(/\//g, '-')}.pdf`, `Credit note ${data.credit_no}`);
  });
  const est = lines.reduce((sum: number, l: any) => {
    const v = val(l);
    return sum + Math.round((Number(v.qty) || 0) * (toPaise(v.rate) || 0) * (1 + l.gst / 100));
  }, 0);
  return (
    <div class="app no-tabs">
      <TopBar title={data?.credit_no ? `Credit note ${data.credit_no}` : `Return #${id}`} sub={data ? (shop ? data.firm : timeLabel(data.created_at)) : ''} backTo="/returns" />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data ? (
          <>
            <div class="card stack tight">
              <div class="row between"><div class="bold">{reasonLabel(data.reason)}</div><Badge tone={tone(data.status)}>{statusText(data.status)}</Badge></div>
              {data.note ? <div class="small" style="white-space:pre-wrap">{data.note}</div> : null}
              {data.reply ? <div class="small muted">Shop: {data.reply}</div> : null}
              {data.status === 'approved' ? <div class="row between"><span>Credit</span><span class="bold num">{rupees(data.total)}</span></div> : null}
              {data.credit_date ? <div class="tiny muted">{dateLabel(data.credit_date)}</div> : null}
            </div>
            <div class="list">
              {lines.map((l: any) => {
                const v = val(l);
                const canEdit = shop && data.status === 'requested';
                return (
                  <div class="item" key={l.id} style="flex-direction:column;align-items:stretch">
                    <div class="row between">
                      <div class="bold">{l.name}</div>
                      {!canEdit ? <div class="num">{l.qty}{l.rate && data.status === 'approved' ? ` × ${rupees(l.rate)}` : ''}</div> : null}
                    </div>
                    <div class="tiny muted">{l.batch ? `Batch ${l.batch}` : 'No batch'}{l.expiry ? ` · Exp ${expiryLabel(l.expiry)}` : ''} · GST {l.gst}%{l.restock ? ' · back in stock' : ''}</div>
                    {canEdit ? (
                      <div class="grid3" style="margin-top:8px;align-items:end">
                        <Field label="Qty" inputMode="numeric" value={v.qty} onChange={(x) => setEdit({ ...edit, [l.id]: { ...v, qty: x } })} />
                        <Field label="Rate ₹" inputMode="decimal" value={v.rate} onChange={(x) => setEdit({ ...edit, [l.id]: { ...v, rate: x } })} />
                        <label class="check small"><input type="checkbox" checked={v.restock} onChange={(e) => setEdit({ ...edit, [l.id]: { ...v, restock: (e.target as HTMLInputElement).checked } })} /> Good, back to stock</label>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
            {shop && data.status === 'requested' ? (
              <div class="card stack">
                <div class="row between"><span>Credit with GST (about)</span><span class="bold num">{rupees(Math.round(est / 100) * 100)}</span></div>
                <Area label="Message to the customer" rows={2} value={reply} onChange={setReply} />
                <div class="btn-row">
                  <button class="btn danger-ghost" disabled={busy} onClick={reject}>Reject</button>
                  <button class="btn" disabled={busy} onClick={approve}>Approve & give credit</button>
                </div>
              </div>
            ) : null}
            {data.status === 'approved' ? <button class="btn" disabled={busy} onClick={pdf}><Icon name="share" /> Credit note PDF</button> : null}
            {shop ? <button class="btn outline" onClick={() => go(`/customers/${data.customer_id}`)}>Customer</button> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

interface RetLine { med: Med; qty: string; batch: string; expiry: string }

function NewReturn() {
  const s = useSession();
  const shop = isShop(s.user);
  const { items } = useCatalog();
  const [reason, setReason] = useState('expiry');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<RetLine[]>([]);
  const [pick, setPick] = useState(false);
  const [customer, setCustomer] = useState<{ id: number; firm: string } | null>(null);
  const [pickCustomer, setPickCustomer] = useState(false);
  const { busy, run } = useAction();
  const submit = () => run(async () => {
    if (shop && !customer) throw new Error('Pick the customer');
    if (!lines.length) throw new Error('Add the medicines you are sending back');
    const res = await post<{ id: number }>('/api/returns', {
      customer_id: customer?.id, reason, note,
      items: lines.map((l) => ({ product_id: l.med.id, qty: Number(l.qty) || 0, batch: l.batch, expiry: l.expiry })),
    });
    go(`/returns/${res.id}`, true);
  }, shop ? 'Return saved' : 'Sent to the shop');
  const set = (i: number, patch: Partial<RetLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <div class="app no-tabs">
      <TopBar title="New return" backTo="/returns" />
      <div class="page">
        {shop ? (
          <button class="btn outline" onClick={() => setPickCustomer(true)}><Icon name="store" /> {customer ? customer.firm : 'Pick the customer'}</button>
        ) : null}
        <Select label="Why are you returning?" value={reason} onChange={setReason} options={REASONS} />
        {lines.length ? (
          <div class="list">
            {lines.map((l, i) => (
              <div class="item" key={i} style="flex-direction:column;align-items:stretch">
                <div class="row between">
                  <div class="bold">{l.med.n} <span class="small muted">{l.med.p}</span></div>
                  <button class="icon-btn" aria-label="Remove" onClick={() => setLines(lines.filter((_, j) => j !== i))}><Icon name="trash" size={20} /></button>
                </div>
                <div class="grid3" style="margin-top:6px">
                  <Field label="Qty" inputMode="numeric" value={l.qty} onChange={(v) => set(i, { qty: v })} />
                  <Field label="Batch" value={l.batch} onChange={(v) => set(i, { batch: v.toUpperCase() })} />
                  <Field label="Expiry" placeholder="03/27" value={l.expiry} onChange={(v) => set(i, { expiry: v })} />
                </div>
              </div>
            ))}
          </div>
        ) : <Empty icon="undo" title="Add the medicines you are sending back" />}
        <button class="btn ghost" onClick={() => setPick(true)}><Icon name="plus" /> Add medicine</button>
        <Area label="Note" rows={2} value={note} onChange={setNote} placeholder="Bill number, anything the shop should know" />
        <button class="btn block" disabled={busy || !lines.length} onClick={submit}>{shop ? 'Save return' : 'Send to the shop'}</button>
      </div>
      {pick ? <MedPicker items={items} onClose={() => setPick(false)} onPick={(m) => { setLines([...lines, { med: m, qty: '1', batch: '', expiry: '' }]); setPick(false); }} /> : null}
      {pickCustomer ? <CustomerPicker onClose={() => setPickCustomer(false)} onPick={(c) => { setCustomer(c); setPickCustomer(false); }} /> : null}
    </div>
  );
}

export function MedPicker({ items, onPick, onClose, title = 'Add medicine' }: { items: Med[]; onPick: (m: Med) => void; onClose: () => void; title?: string }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => searchMeds(items, q, 40), [items, q]);
  return (
    <Sheet title={title} onClose={onClose}>
      <div class="stack">
        <SearchBox value={q} onChange={setQ} placeholder="Search medicine" autofocus />
        <div class="list">
          {list.map((m) => (
            <div class="item tap" key={m.id} onClick={() => onPick(m)}>
              <div class="grow">
                <div class="bold">{m.n} <span class="small muted">{m.p}</span></div>
                <div class="tiny muted">{[m.c, m.s].filter(Boolean).join(' · ')}</div>
              </div>
              {m.q != null ? <span class="tiny muted">{m.q}</span> : null}
            </div>
          ))}
          {!list.length ? <div class="item muted small">No medicine found</div> : null}
        </div>
      </div>
    </Sheet>
  );
}

export function CustomerPicker({ onPick, onClose }: { onPick: (c: { id: number; firm: string; city: string; phone: string }) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const { data } = useLoad<{ items: any[] }>(`/api/customers?status=approved${q ? '&q=' + encodeURIComponent(q) : ''}`, [q]);
  return (
    <Sheet title="Pick the customer" onClose={onClose}>
      <div class="stack">
        <SearchBox value={q} onChange={setQ} placeholder="Name, phone, city or GSTIN" autofocus />
        <div class="list">
          {(data?.items ?? []).slice(0, 50).map((c) => (
            <div class="item tap" key={c.id} onClick={() => onPick(c)}>
              <div class="grow">
                <div class="bold">{c.firm}</div>
                <div class="tiny muted">{[c.city, c.phone].filter(Boolean).join(' · ')}</div>
              </div>
              {c.balance ? <span class="small num">{money(c.balance)}</span> : null}
            </div>
          ))}
          {data && !data.items.length ? <div class="item muted small">No customer found</div> : null}
        </div>
        <button class="btn ghost" onClick={() => { onClose(); go('/customers/new'); }}><Icon name="plus" /> New customer</button>
      </div>
    </Sheet>
  );
}
