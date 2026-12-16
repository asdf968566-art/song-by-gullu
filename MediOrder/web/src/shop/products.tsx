// Medicines, stock by batch, Excel import, and stock coming in (purchases).
import { useEffect, useMemo, useState } from 'preact/hooks';
import { expiryLabel, parseExpiry, toPaise } from '../../../src/shared/calc';
import { del, fileToDataUrl, pickFile, post, put } from '../lib/api';
import { loadCatalog, searchMeds, stockLabel, useCatalog, type Med } from '../lib/catalog';
import { productTemplate, readSheetRows } from '../lib/excel';
import { dateLabel, money, plural, rupeeInput, rupees, todayIso } from '../lib/format';
import { back, go } from '../lib/router';
import { useSession } from '../lib/store';
import {
  ask, Badge, Chips, Empty, ErrorBox, Field, Icon, SearchBox, Select, Sheet, shareFile, Spinner, Toggle, TopBar, toast, useAction,
  useLoad,
} from '../lib/ui';
import { MedThumb } from '../pages/common';
import { MedPicker } from '../pages/returns';
import { ShopBell } from './index';

const GST: [string, string][] = ['0', '5', '12', '18', '28'].map((g) => [g, `${g}%`] as [string, string]);
const SCHEDULES: [string, string][] = [['', 'None'], ['H', 'H'], ['H1', 'H1'], ['X', 'X (counter only)'], ['G', 'G'], ['OTC', 'OTC']];

export function ProductsList({ q, filter }: { q: string; filter: string }) {
  const { items, ready, reload } = useCatalog();
  const [text, setText] = useState(q);
  const base = useMemo(() => items.filter((m) => {
    if (filter === 'low') return m.a && m.lv === 1;
    if (filter === 'out') return m.a && m.lv === 0;
    if (filter === 'off') return !m.a;
    if (filter === 'norate') return m.a && !m.r;
    return true;
  }), [items, filter]);
  const list = useMemo(() => searchMeds(base, text, 150), [base, text]);
  return (
    <>
      <TopBar title="Medicines & stock" sub={ready ? plural(items.filter((m) => m.a).length, 'medicine') : ''} actions={<ShopBell />} />
      <div class="page">
        <SearchBox value={text} onChange={(v) => { setText(v); history.replaceState(null, '', `#/products?q=${encodeURIComponent(v)}&f=${filter}`); }} placeholder="Search medicine, salt or company" />
        <Chips value={filter} onChange={(f) => go(`/products?q=${encodeURIComponent(text)}&f=${f}`, true)}
          options={[['', 'All'], ['low', 'Running low'], ['out', 'Out of stock'], ['norate', 'No rate'], ['off', 'Not selling']]} />
        <div class="btn-row">
          <button class="btn" onClick={() => go('/products/new')}><Icon name="plus" /> Add medicine</button>
          <button class="btn ghost" onClick={() => go('/products/import')}><Icon name="upload" /> Excel import</button>
        </div>
        {!ready ? <Spinner /> : list.length ? (
          <div class="list">
            {list.map((m) => {
              const [st, tone] = stockLabel(m);
              return (
                <div class="med tap" key={m.id} onClick={() => go(`/products/${m.id}`)} style="cursor:pointer">
                  <MedThumb med={m} />
                  <div class="grow">
                    <div class="name">{m.n} {!m.a ? <Badge tone="danger">Not selling</Badge> : null}</div>
                    <div class="meta">{[m.p, m.c].filter(Boolean).join(' · ')}{m.rk ? ` · Rack ${m.rk}` : ''}</div>
                    <div class="row wrap" style="gap:6px;margin-top:3px">
                      <span class="price">{m.r ? rupees(m.r) : <span class="warn-text">No rate</span>}</span>
                      <span class="tiny muted">MRP {rupees(m.m)} · GST {m.g}%</span>
                      {m.sb && m.sf ? <Badge tone="ok">{m.sb}+{m.sf}</Badge> : null}
                    </div>
                  </div>
                  <div class="right" style="align-self:center">{st ? <Badge tone={tone}>{st}</Badge> : <span class="tiny muted">No stock kept</span>}</div>
                </div>
              );
            })}
          </div>
        ) : (
          <Empty icon="pill" title={items.length ? 'No medicine matches' : 'No medicines yet'}>
            {items.length ? null : 'Add them one by one, or bring your whole list from Excel.'}
          </Empty>
        )}
        <button class="btn outline small" onClick={() => reload().catch((e) => toast(e.message, true))}><Icon name="repeat" size={18} /> Refresh list</button>
      </div>
    </>
  );
}

interface Form {
  name: string; company: string; salt: string; pack: string; category: string; hsn: string; gst: string; mrp: string; rate: string;
  scheme_buy: string; scheme_free: string; min_qty: string; schedule: string; rack: string; reorder_level: string; active: boolean;
  image_file: number | null;
}

const blank: Form = {
  name: '', company: '', salt: '', pack: '', category: '', hsn: '3004', gst: '5', mrp: '', rate: '', scheme_buy: '', scheme_free: '',
  min_qty: '1', schedule: '', rack: '', reorder_level: '', active: true, image_file: null,
};

function fromMed(m: Med): Form {
  return {
    name: m.n, company: m.c, salt: m.s, pack: m.p, category: m.k, hsn: m.h, gst: String(m.g), mrp: rupeeInput(m.m), rate: rupeeInput(m.r ?? 0),
    scheme_buy: m.sb ? String(m.sb) : '', scheme_free: m.sf ? String(m.sf) : '', min_qty: String(m.mq || 1), schedule: m.sc, rack: m.rk ?? '',
    reorder_level: m.rl ? String(m.rl) : '', active: !!m.a, image_file: m.img,
  };
}

export function ProductEdit({ id }: { id: string }) {
  const isNew = id === 'new';
  const { byId, ready } = useCatalog();
  const med = isNew ? undefined : byId.get(Number(id));
  const [f, setF] = useState<Form | null>(isNew ? blank : null);
  const detail = useLoad<{ batches: any[]; sold30: number; substitutes: number[] }>(isNew ? null : `/api/products/${id}`);
  const [batch, setBatch] = useState<any | null>(null);
  const { busy, run } = useAction();
  useEffect(() => {
    if (!f && med) setF(fromMed(med));
  }, [med, f]);
  const set = (k: keyof Form) => (v: string | boolean) => setF({ ...f!, [k]: v });
  const save = () => run(async () => {
    const body = {
      ...f!, gst: Number(f!.gst), mrp: toPaise(f!.mrp) || 0, rate: toPaise(f!.rate) || 0, scheme_buy: Number(f!.scheme_buy) || 0,
      scheme_free: Number(f!.scheme_free) || 0, min_qty: Number(f!.min_qty) || 1, reorder_level: Number(f!.reorder_level) || 0,
    };
    if (isNew) {
      const r = await post<{ id: number }>('/api/products', body);
      await loadCatalog(true).catch(() => undefined);
      go(`/products/${r.id}`, true);
    } else {
      await put(`/api/products/${id}`, body);
      await loadCatalog(true).catch(() => undefined);
    }
  }, 'Saved');
  const photo = () => run(async () => {
    const file = await pickFile('image/*', true);
    if (!file) return;
    const r = await post<{ id: number }>('/api/files', { kind: 'product', data: await fileToDataUrl(file, 800) });
    setF({ ...f!, image_file: r.id });
  });
  const total = (detail.data?.batches ?? []).reduce((s, b) => s + b.qty, 0);
  return (
    <>
      <TopBar title={isNew ? 'Add medicine' : med?.n ?? 'Medicine'} sub={med?.c} backTo="/products" />
      <div class="page">
        {!isNew && ready && !med ? <Empty title="Medicine not found" /> : null}
        {!f ? (ready ? null : <Spinner />) : (
          <>
            {!isNew ? (
              <div class="card stack tight">
                <div class="row between"><h3>Stock</h3><span class="bold">{total}</span></div>
                {detail.data ? <div class="tiny muted">Sold in the last 30 days: {detail.data.sold30}</div> : null}
                {detail.error ? <ErrorBox error={detail.error} retry={detail.reload} /> : null}
                {(detail.data?.batches ?? []).map((b) => {
                  const expired = b.expiry && b.expiry < todayIso().slice(0, 7);
                  return (
                    <div class="row between tap" key={b.id} style="padding:6px 0;border-top:1px solid var(--line)" onClick={() => setBatch(b)}>
                      <div>
                        <div class="bold small">{b.batch}</div>
                        <div class="tiny muted">Exp {expiryLabel(b.expiry) || '—'}{b.mrp ? ` · MRP ${rupees(b.mrp)}` : ''}{b.cost ? ` · cost ${rupees(b.cost)}` : ''}</div>
                      </div>
                      <div class="row">
                        {expired ? <Badge tone="danger">Expired</Badge> : null}
                        <span class="bold num">{b.qty}</span>
                        <Icon name="edit" size={16} />
                      </div>
                    </div>
                  );
                })}
                <div class="btn-row">
                  <button class="btn ghost small" onClick={() => setBatch({ batch: '', expiry: '', qty: '', mrp: med?.m ?? 0, cost: 0 })}><Icon name="plus" size={18} /> Add batch / stock</button>
                  <button class="btn ghost small" onClick={() => go('/purchases/new')}><Icon name="truck" size={18} /> Stock in</button>
                </div>
              </div>
            ) : null}
            <div class="card stack">
              <Field label="Medicine name" value={f.name} onChange={set('name')} />
              <div class="grid2">
                <Field label="Company" value={f.company} onChange={set('company')} />
                <Field label="Pack" placeholder="10 tab, 100 ml" value={f.pack} onChange={set('pack')} />
              </div>
              <Field label="Salt / composition" value={f.salt} onChange={set('salt')} placeholder="Paracetamol 500mg" />
              <div class="grid2">
                <Field label="Category" placeholder="Tablet, Syrup…" value={f.category} onChange={set('category')} />
                <Select label="Schedule" value={f.schedule} onChange={set('schedule')} options={SCHEDULES} />
              </div>
            </div>
            <div class="card stack">
              <div class="grid2">
                <Field label="MRP ₹" inputMode="decimal" value={f.mrp} onChange={set('mrp')} />
                <Field label="Rate ₹" hint="without GST" inputMode="decimal" value={f.rate} onChange={set('rate')} />
              </div>
              <div class="grid2">
                <Select label="GST" value={f.gst} onChange={set('gst')} options={GST.some((g) => g[0] === f.gst) ? GST : [...GST, [f.gst, `${f.gst}%`]]} />
                <Field label="HSN" inputMode="numeric" value={f.hsn} onChange={set('hsn')} />
              </div>
              <div class="grid3">
                <Field label="Scheme buy" inputMode="numeric" value={f.scheme_buy} onChange={set('scheme_buy')} placeholder="10" />
                <Field label="Get free" inputMode="numeric" value={f.scheme_free} onChange={set('scheme_free')} placeholder="1" />
                <Field label="Min order" inputMode="numeric" value={f.min_qty} onChange={set('min_qty')} />
              </div>
              <div class="grid2">
                <Field label="Rack" value={f.rack} onChange={set('rack')} />
                <Field label="Alert below" hint="stock" inputMode="numeric" value={f.reorder_level} onChange={set('reorder_level')} />
              </div>
              <Toggle label="Customers can order it" checked={f.active} onChange={set('active')} />
              <div class="row">
                {f.image_file ? <img src={`/api/files/${f.image_file}`} alt="" style="width:64px;height:64px;border-radius:10px;object-fit:cover" /> : null}
                <button class="btn outline small" disabled={busy} onClick={photo}><Icon name="camera" size={18} /> {f.image_file ? 'Change photo' : 'Add photo'}</button>
                {f.image_file ? <button class="btn outline small" onClick={() => setF({ ...f, image_file: null })}>Remove</button> : null}
              </div>
            </div>
            <button class="btn block" disabled={busy} onClick={save}>{isNew ? 'Add medicine' : 'Save changes'}</button>
          </>
        )}
      </div>
      {batch ? <BatchSheet productId={Number(id)} b={batch} onClose={() => setBatch(null)} onSaved={() => { setBatch(null); detail.reload(); void loadCatalog(true).catch(() => undefined); }} /> : null}
    </>
  );
}

function BatchSheet({ productId, b, onClose, onSaved }: { productId: number; b: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ batch: b.batch, expiry: expiryLabel(b.expiry), qty: String(b.qty ?? ''), mrp: rupeeInput(b.mrp), cost: rupeeInput(b.cost) });
  const { busy, run } = useAction();
  const save = () => run(async () => {
    if (f.expiry && !parseExpiry(f.expiry)) throw new Error('Write the expiry like 03/27');
    const body = { product_id: productId, batch: f.batch, expiry: f.expiry, qty: Number(f.qty) || 0, mrp: toPaise(f.mrp) || 0, cost: toPaise(f.cost) || 0 };
    if (b.id) await put(`/api/batches/${b.id}`, body);
    else await post('/api/batches', body);
    onSaved();
  }, 'Stock saved');
  return (
    <Sheet title={b.id ? `Batch ${b.batch}` : 'Add batch'} onClose={onClose}>
      <div class="stack">
        <div class="grid2">
          <Field label="Batch number" value={f.batch} onChange={(v) => setF({ ...f, batch: v.toUpperCase() })} />
          <Field label="Expiry" placeholder="03/27" value={f.expiry} onChange={(v) => setF({ ...f, expiry: v })} />
        </div>
        <Field label="Stock now" hint="packs on the shelf" inputMode="numeric" value={f.qty} onChange={(v) => setF({ ...f, qty: v })} />
        <div class="grid2">
          <Field label="MRP ₹" inputMode="decimal" value={f.mrp} onChange={(v) => setF({ ...f, mrp: v })} />
          <Field label="Cost ₹" hint="purchase rate" inputMode="decimal" value={f.cost} onChange={(v) => setF({ ...f, cost: v })} />
        </div>
        <button class="btn block" disabled={busy || !f.batch.trim()} onClick={save}>Save</button>
      </div>
    </Sheet>
  );
}

export function ProductImport() {
  const [rows, setRows] = useState<Record<string, unknown>[] | null>(null);
  const [cols, setCols] = useState<string[]>([]);
  const [file, setFile] = useState('');
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState<{ added: number; updated: number; batches: number; errors: string[] } | null>(null);
  const { busy, run } = useAction();
  const choose = () => run(async () => {
    const f = await pickFile('.xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv');
    if (!f) return;
    const r = await readSheetRows(f, 'products');
    if (!r.rows.length) throw new Error('No medicines found in this file');
    setRows(r.rows);
    setCols(r.columns);
    setFile(f.name);
    setResult(null);
  });
  const send = () => run(async () => {
    const out = { added: 0, updated: 0, batches: 0, errors: [] as string[] };
    for (let i = 0; i < rows!.length; i += 200) {
      setProgress(`Adding ${Math.min(i + 200, rows!.length)} of ${rows!.length}…`);
      const r = await post<typeof out>('/api/products/import', { rows: rows!.slice(i, i + 200) });
      out.added += r.added;
      out.updated += r.updated;
      out.batches += r.batches;
      out.errors.push(...r.errors);
    }
    setProgress('');
    setResult(out);
    setRows(null);
    await loadCatalog(true).catch(() => undefined);
  });
  return (
    <>
      <TopBar title="Excel import" sub="Medicines and stock" backTo="/products" />
      <div class="page">
        <div class="card stack tight">
          <p class="small">Bring your medicine list from Excel (or a CSV file). The first row should have column names like
            <b> Name, Company, Pack, Salt, MRP, Rate, GST, Scheme, Batch, Expiry, Qty</b>. Only Name is needed.</p>
          <p class="tiny muted">The same name + pack + company updates that medicine. A batch with Qty sets that batch's stock.</p>
          <button class="btn outline small" onClick={() => run(async () => shareFile(await productTemplate(), 'medicine-list-format.xlsx'))}><Icon name="download" size={18} /> Sample file</button>
        </div>
        <button class="btn" disabled={busy} onClick={choose}><Icon name="upload" /> Choose Excel file</button>
        {rows ? (
          <div class="card stack tight">
            <div class="bold">{file}</div>
            <div class="small">{plural(rows.length, 'row')} found. Columns: {cols.join(', ')}</div>
            <div class="table-wrap">
              <table class="tbl">
                <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                <tbody>{rows.slice(0, 5).map((r, i) => <tr key={i}>{cols.map((c) => <td key={c}>{String(r[c] ?? '')}</td>)}</tr>)}</tbody>
              </table>
            </div>
            <button class="btn" disabled={busy} onClick={send}>{progress || `Add ${plural(rows.length, 'row')}`}</button>
          </div>
        ) : null}
        {result ? (
          <div class="card stack tight">
            <div class="note ok">{plural(result.added, 'new medicine')} added, {result.updated} updated, stock set for {plural(result.batches, 'batch', 'batches')}.</div>
            {result.errors.length ? (
              <>
                <div class="bold small">{plural(result.errors.length, 'row')} left out:</div>
                <div class="small muted" style="max-height:200px;overflow:auto">{result.errors.map((e) => <div key={e}>{e}</div>)}</div>
              </>
            ) : null}
            <button class="btn ghost" onClick={() => go('/products')}>See medicines</button>
          </div>
        ) : null}
      </div>
    </>
  );
}

// ---- purchases (stock in) ----

export function PurchasesList() {
  const { data, error, loading, reload } = useLoad<{ items: any[] }>('/api/purchases');
  return (
    <>
      <TopBar title="Stock in" sub="Purchases from companies / stockists" backTo="/more" />
      <div class="page">
        <button class="btn" onClick={() => go('/purchases/new')}><Icon name="plus" /> Add purchase bill</button>
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !data.items.length ? <Empty icon="truck" title="No purchases yet" /> : null}
        {data?.items.length ? (
          <div class="list">
            {data.items.map((p) => (
              <div class="item tap" key={p.id} onClick={() => go(`/purchases/${p.id}`)}>
                <Icon name="truck" />
                <div class="grow"><div class="bold">{p.supplier}</div><div class="tiny muted">{p.bill_no ? `Bill ${p.bill_no} · ` : ''}{dateLabel(p.date)} · {plural(p.items, 'item')}</div></div>
                <div class="bold num">{money(p.total)}</div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
}

interface PLine { key: number; med: Med; batch: string; expiry: string; qty: string; free: string; cost: string; mrp: string; gst: number }
let pk = 1;

export function PurchaseEditor() {
  const { items } = useCatalog();
  const list = useLoad<{ suppliers: string[] }>('/api/purchases');
  const [supplier, setSupplier] = useState('');
  const [billNo, setBillNo] = useState('');
  const [date, setDate] = useState(todayIso());
  const [lines, setLines] = useState<PLine[]>([]);
  const [pick, setPick] = useState(false);
  const { busy, run } = useAction();
  const set = (key: number, patch: Partial<PLine>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const total = lines.reduce((s, l) => s + Math.round((Number(l.qty) || 0) * (toPaise(l.cost) || 0) * (1 + l.gst / 100)), 0);
  const save = () => run(async () => {
    for (const l of lines) {
      if (!l.batch.trim()) throw new Error(`${l.med.n}: batch number is needed`);
      if (l.expiry && !parseExpiry(l.expiry)) throw new Error(`${l.med.n}: write the expiry like 03/27`);
    }
    const r = await post<{ id: number }>('/api/purchases', {
      supplier, bill_no: billNo, date,
      items: lines.map((l) => ({ product_id: l.med.id, batch: l.batch, expiry: l.expiry, qty: Number(l.qty) || 0, free: Number(l.free) || 0, cost: toPaise(l.cost) || 0, mrp: toPaise(l.mrp) || 0, gst: l.gst })),
    });
    await loadCatalog(true).catch(() => undefined);
    go(`/purchases/${r.id}`, true);
  }, 'Stock added');
  return (
    <>
      <TopBar title="Stock in" sub="Add a purchase bill" backTo="/purchases" />
      <div class="page">
        <div class="card stack">
          <label class="field">
            <span>Supplier</span>
            <input class="input" list="suppliers" value={supplier} onInput={(e) => setSupplier((e.target as HTMLInputElement).value)} placeholder="Company or stockist" />
            <datalist id="suppliers">{(list.data?.suppliers ?? []).map((s) => <option key={s} value={s} />)}</datalist>
          </label>
          <div class="grid2">
            <Field label="Their bill number" value={billNo} onChange={setBillNo} />
            <Field label="Date" type="date" value={date} onChange={setDate} />
          </div>
        </div>
        {lines.map((l) => (
          <div class="card stack tight" key={l.key}>
            <div class="row between">
              <div class="bold">{l.med.n} <span class="small muted">{l.med.p}</span></div>
              <button class="icon-btn" aria-label="Remove" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Icon name="trash" size={18} /></button>
            </div>
            <div class="grid2">
              <Field label="Batch" value={l.batch} onChange={(v) => set(l.key, { batch: v.toUpperCase() })} />
              <Field label="Expiry" placeholder="03/27" value={l.expiry} onChange={(v) => set(l.key, { expiry: v })} />
            </div>
            <div class="grid3" style="grid-template-columns:1fr 1fr 1fr 1fr">
              <Field label="Qty" inputMode="numeric" value={l.qty} onChange={(v) => set(l.key, { qty: v })} />
              <Field label="Free" inputMode="numeric" value={l.free} onChange={(v) => set(l.key, { free: v })} />
              <Field label="Cost ₹" inputMode="decimal" value={l.cost} onChange={(v) => set(l.key, { cost: v })} />
              <Field label="MRP ₹" inputMode="decimal" value={l.mrp} onChange={(v) => set(l.key, { mrp: v })} />
            </div>
          </div>
        ))}
        <button class="btn ghost" onClick={() => setPick(true)}><Icon name="plus" /> Add medicine</button>
        {lines.length ? <div class="card kv"><span>Total with GST (about)</span><span class="bold num">{rupees(total)}</span></div> : null}
        <button class="btn block" disabled={busy || !supplier.trim() || !lines.length} onClick={save}>Save and add stock</button>
      </div>
      {pick ? <MedPicker items={items} onClose={() => setPick(false)} onPick={(m) => {
        setLines([...lines, { key: pk++, med: m, batch: '', expiry: '', qty: '', free: '', cost: '', mrp: rupeeInput(m.m), gst: m.g }]);
        setPick(false);
      }} /> : null}
    </>
  );
}

export function PurchasePage({ id }: { id: string }) {
  const s = useSession();
  const { data, error, loading, reload } = useLoad<any>(`/api/purchases/${id}`);
  const { busy, run } = useAction();
  const remove = async () => {
    if (await ask('Delete this purchase?', 'Its stock is taken out again.', 'Delete', true)) {
      await run(async () => { await del(`/api/purchases/${id}`); await loadCatalog(true).catch(() => undefined); back('/purchases'); }, 'Purchase deleted');
    }
  };
  return (
    <>
      <TopBar title={data?.supplier ?? 'Purchase'} sub={data ? `${data.bill_no ? 'Bill ' + data.bill_no + ' · ' : ''}${dateLabel(data.date)}` : ''} backTo="/purchases" />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data ? (
          <>
            <div class="list">
              {data.lines.map((l: any) => (
                <div class="item" key={l.id}>
                  <div class="grow">
                    <div class="bold">{l.name}</div>
                    <div class="tiny muted">Batch {l.batch}{l.expiry ? ` · Exp ${expiryLabel(l.expiry)}` : ''} · MRP {rupees(l.mrp)} · GST {l.gst}%</div>
                  </div>
                  <div class="right small">{l.qty}{l.free ? ` + ${l.free}` : ''} × {rupees(l.cost)}</div>
                </div>
              ))}
            </div>
            <div class="card kv"><span>Total</span><span class="bold num">{rupees(data.total)}</span></div>
            {s.user?.role === 'owner' ? <button class="btn danger-ghost" disabled={busy} onClick={remove}>Delete purchase</button> : null}
          </>
        ) : null}
      </div>
    </>
  );
}

