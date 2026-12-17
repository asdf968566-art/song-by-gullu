// Making GST bills (from an order, a phone order or at the counter) and the list of bills.
import { useEffect, useState } from 'preact/hooks';
import { expiryLabel, line, schemeFree, toPaise, totals } from '../../../src/shared/calc';
import { api, post } from '../lib/api';
import { medById, useCatalog, type Med } from '../lib/catalog';
import { money, rupeeInput, rupees, todayIso } from '../lib/format';
import { go } from '../lib/router';
import { useSession } from '../lib/store';
import { Empty, ErrorBox, Field, Icon, SearchBox, Spinner, TopBar, toast, useAction, useLoad } from '../lib/ui';
import { BillRow } from '../pages/common';
import { CustomerPicker, MedPicker } from '../pages/returns';

interface Batch { id: number; batch: string; expiry: string; mrp: number; qty: number }

interface Line {
  key: number;
  product_id: number;
  name: string;
  pack: string;
  batch_id: number | null;
  batch: string;
  expiry: string;
  available: number | null;
  batches?: Batch[];
  qty: string;
  free: string;
  rate: string; // rupees as typed
  disc: string;
  gst: number;
}

interface Cust { id: number; firm: string; city: string; state_code: string; discount: number; phone: string }

let keySeq = 1;
const thisMonth = () => todayIso().slice(0, 7);

/** Batches a medicine can be billed from: not expired, with stock, earliest expiry first. */
async function batchesOf(productId: number): Promise<Batch[]> {
  const p = await api<{ batches?: Batch[] }>(`/api/products/${productId}`);
  return (p.batches ?? []).filter((b) => b.qty > 0 && (!b.expiry || b.expiry >= thisMonth()));
}

export function BillEditor({ orderId, customerId }: { orderId: string | null; customerId: string | null }) {
  const s = useSession();
  const biz = s.business!;
  const { items } = useCatalog();
  const [cust, setCust] = useState<Cust | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [short, setShort] = useState<{ name: string; want: number; got: number }[]>([]);
  const [date, setDate] = useState(todayIso());
  const [loading, setLoading] = useState(!!(orderId || customerId));
  const [error, setError] = useState('');
  const [pickCust, setPickCust] = useState(false);
  const [pickMed, setPickMed] = useState(false);
  const { busy, run } = useAction();

  const loadCustomer = async (id: number) => {
    const c = await api<Cust>(`/api/customers/${id}`);
    setCust(c);
    return c;
  };

  useEffect(() => {
    (async () => {
      try {
        if (orderId) {
          const [o, plan] = await Promise.all([api<any>(`/api/orders/${orderId}`), api<{ lines: any[]; short: any[] }>(`/api/orders/${orderId}/plan`)]);
          if (o.invoice && o.invoice.status === 'active') {
            go(`/bills/${o.invoice.id}`, true);
            return;
          }
          const c = await loadCustomer(o.customer_id);
          setShort(plan.short);
          setLines(plan.lines.map((l) => ({
            key: keySeq++, product_id: l.product_id, name: l.name, pack: l.pack, batch_id: l.batch_id, batch: l.batch, expiry: l.expiry,
            available: l.available, qty: String(l.qty), free: String(l.free || ''), rate: rupeeInput(l.rate), disc: c.discount ? String(c.discount) : '', gst: l.gst,
          })));
        } else if (customerId) await loadCustomer(Number(customerId));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    })();
  }, [orderId, customerId]);

  const interstate = !!(biz.state_code && cust?.state_code && biz.state_code !== cust.state_code);
  const calc = lines.map((l) => {
    const li = { qty: Number(l.qty) || 0, free: Number(l.free) || 0, rate: toPaise(l.rate) || 0, disc: Number(l.disc) || 0, gst: l.gst };
    return { li, out: line(li, interstate) };
  });
  const t = totals(calc.map((c) => c.li), interstate);
  const set = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const addMed = async (m: Med) => {
    setPickMed(false);
    const qty = Math.max(1, m.mq);
    const base: Line = {
      key: keySeq++, product_id: m.id, name: m.n, pack: m.p, batch_id: null, batch: '', expiry: '', available: null,
      qty: String(qty), free: String(schemeFree(qty, m.sb, m.sf) || ''), rate: rupeeInput(m.r ?? 0),
      disc: cust?.discount ? String(cust.discount) : '', gst: m.g,
    };
    try {
      const bs = await batchesOf(m.id);
      const minExp = biz.min_expiry_months ? (() => {
        const d = new Date();
        d.setMonth(d.getMonth() + biz.min_expiry_months);
        return d.toISOString().slice(0, 7);
      })() : '';
      const b = bs.find((x) => !x.expiry || x.expiry >= minExp) ?? bs[0];
      if (b) Object.assign(base, { batch_id: b.id, batch: b.batch, expiry: b.expiry, available: b.qty, batches: bs });
      else if (m.lv !== -1) toast(`${m.n} has no stock. Add stock first, or bill it without a batch.`, true);
    } catch {
      /* bill without batch */
    }
    setLines((ls) => [...ls, base]);
  };

  const changeBatch = async (l: Line) => {
    try {
      const bs = l.batches ?? (await batchesOf(l.product_id));
      set(l.key, { batches: bs });
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  const save = () => run(async () => {
    if (!cust) throw new Error('Pick the customer');
    if (!lines.length) throw new Error('Add at least one medicine');
    for (const l of lines) {
      const n = (Number(l.qty) || 0) + (Number(l.free) || 0);
      if (n <= 0) throw new Error(`${l.name}: quantity is 0`);
      if (l.available != null && n > l.available) throw new Error(`${l.name}: batch ${l.batch} has only ${l.available}`);
    }
    const res = await post<{ id: number; no: string }>('/api/invoices', {
      customer_id: cust.id, order_id: orderId ? Number(orderId) : undefined, date,
      lines: lines.map((l) => ({
        product_id: l.product_id, batch_id: l.batch_id ?? undefined, qty: Number(l.qty) || 0, free: Number(l.free) || 0,
        rate: toPaise(l.rate) || 0, disc: Number(l.disc) || 0, gst: l.gst,
      })),
    });
    toast(`Bill ${res.no} made`);
    go(`/bills/${res.id}`, true);
  });

  return (
    <>
      <TopBar title={orderId ? `Bill for order #${orderId}` : 'New bill'} sub={cust?.firm} backTo={orderId ? `/orders/${orderId}` : '/'} />
      <div class="page">
        {error ? <ErrorBox error={error} /> : null}
        {loading ? <Spinner /> : (
          <>
            <div class="card stack tight">
              {cust ? (
                <div class="row">
                  <Icon name="store" />
                  <div class="grow"><div class="bold">{cust.firm}</div><div class="tiny muted">{[cust.city, cust.phone].filter(Boolean).join(' · ')}{interstate ? ' · other state (IGST)' : ''}</div></div>
                  {!orderId ? <button class="btn small outline" onClick={() => setPickCust(true)}>Change</button> : null}
                </div>
              ) : <button class="btn" onClick={() => setPickCust(true)}><Icon name="store" /> Pick the customer</button>}
              <Field label="Bill date" type="date" value={date} onChange={setDate} max={todayIso()} />
            </div>
            {short.length ? (
              <div class="note warn">
                Short in stock: {short.map((x) => `${x.name} (${x.got} of ${x.want})`).join(', ')}
              </div>
            ) : null}
            {lines.length ? (
              <div class="list">
                {lines.map((l, i) => (
                  <div class="item" key={l.key} style="flex-direction:column;align-items:stretch;gap:6px">
                    <div class="row between top">
                      <div class="grow">
                        <div class="bold">{l.name} <span class="small muted">{l.pack}</span></div>
                        <div class="tiny muted">
                          {l.batch_id ? <>Batch {l.batch}{l.expiry ? ` · Exp ${expiryLabel(l.expiry)}` : ''} · {l.available} left </> : 'No batch'}
                          {l.batches ? null : <> · <a href="#" onClick={(e) => { e.preventDefault(); void changeBatch(l); }}>change</a></>}
                        </div>
                      </div>
                      <div class="right">
                        <div class="bold num">{rupees(calc[i].out.amount)}</div>
                        <button class="icon-btn" aria-label={`Remove ${l.name}`} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Icon name="trash" size={18} /></button>
                      </div>
                    </div>
                    {l.batches ? (
                      <select class="input" aria-label="Batch" value={String(l.batch_id ?? '')} onChange={(e) => {
                        const id = Number((e.target as HTMLSelectElement).value);
                        const b = l.batches!.find((x) => x.id === id);
                        set(l.key, b ? { batch_id: b.id, batch: b.batch, expiry: b.expiry, available: b.qty } : { batch_id: null, batch: '', expiry: '', available: null });
                      }}>
                        {l.batches.map((b) => <option key={b.id} value={b.id}>{b.batch} · Exp {expiryLabel(b.expiry) || '—'} · {b.qty} left</option>)}
                        <option value="">No batch (stock not counted)</option>
                      </select>
                    ) : null}
                    <div class="grid3" style="grid-template-columns:1fr 1fr 1.2fr 1fr">
                      <Field label="Qty" inputMode="numeric" value={l.qty} onChange={(v) => {
                        const m = medById(l.product_id);
                        set(l.key, { qty: v, free: m ? String(schemeFree(Number(v) || 0, m.sb, m.sf) || '') : l.free });
                      }} />
                      <Field label="Free" inputMode="numeric" value={l.free} onChange={(v) => set(l.key, { free: v })} />
                      <Field label="Rate ₹" inputMode="decimal" value={l.rate} onChange={(v) => set(l.key, { rate: v })} />
                      <Field label="Disc %" inputMode="decimal" value={l.disc} onChange={(v) => set(l.key, { disc: v })} />
                    </div>
                    <div class="tiny muted">GST {l.gst}% · taxable {rupees(calc[i].out.taxable)}</div>
                  </div>
                ))}
              </div>
            ) : <Empty icon="bill" title="No medicines on the bill yet" />}
            <button class="btn ghost" onClick={() => setPickMed(true)}><Icon name="plus" /> Add medicine</button>
            {lines.length ? (
              <div class="card kv">
                <span>Gross</span><span class="num">{rupees(t.gross)}</span>
                {t.discount ? <><span>Discount</span><span class="num">− {rupees(t.discount)}</span></> : null}
                <span>Taxable</span><span class="num">{rupees(t.taxable)}</span>
                {interstate ? <><span>IGST</span><span class="num">{rupees(t.igst)}</span></> : <><span>CGST + SGST</span><span class="num">{rupees(t.cgst + t.sgst)}</span></>}
                <span>Round off</span><span class="num">{rupees(t.roundOff)}</span>
                <span class="bold">Total</span><span class="bold num">{rupees(t.total)}</span>
              </div>
            ) : null}
            <button class="btn block" disabled={busy || !cust || !lines.length} onClick={save}>{busy ? 'Saving…' : `Save bill ${lines.length ? money(t.total) : ''}`}</button>
          </>
        )}
      </div>
      {pickCust ? <CustomerPicker onClose={() => setPickCust(false)} onPick={(c) => { setPickCust(false); void loadCustomer(c.id).catch((e) => toast(e.message, true)); }} /> : null}
      {pickMed ? <MedPicker items={items.filter((m) => m.a)} onClose={() => setPickMed(false)} onPick={(m) => void addMed(m)} /> : null}
    </>
  );
}

export function BillsList() {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const { data, error, loading, reload } = useLoad<{ items: any[] }>(`/api/invoices${query ? '?q=' + encodeURIComponent(query) : ''}`);
  const [more, setMore] = useState<any[]>([]);
  const [end, setEnd] = useState(false);
  const all = [...(data?.items ?? []), ...more];
  const loadMore = async () => {
    const last = all[all.length - 1];
    const r = await api<{ items: any[] }>(`/api/invoices?before=${last.id}${query ? '&q=' + encodeURIComponent(query) : ''}`);
    setMore([...more, ...r.items]);
    if (r.items.length < 50) setEnd(true);
  };
  useEffect(() => {
    const t = setTimeout(() => { setQuery(q.trim()); setMore([]); setEnd(false); }, 350);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <>
      <TopBar title="Bills" backTo="/more" actions={<button aria-label="New bill" onClick={() => go('/bill')}><Icon name="plus" /></button>} />
      <div class="page">
        <SearchBox value={q} onChange={setQ} placeholder="Bill number or customer" />
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !all.length ? <Empty icon="bill" title="No bills" /> : null}
        {all.length ? <div class="list">{all.map((b) => <BillRow key={b.id} b={b} showFirm />)}</div> : null}
        {all.length >= 50 && !end ? <button class="btn outline" onClick={loadMore}>Show more</button> : null}
      </div>
    </>
  );
}
