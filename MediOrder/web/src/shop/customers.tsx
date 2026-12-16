// Customers (approve, edit, give app login, khata) and payments (check what customers say they paid, record money in).
import { useEffect, useState } from 'preact/hooks';
import { KINDS, STATES, toPaise } from '../../../src/shared/calc';
import { pickFile, post, put } from '../lib/api';
import { customerTemplate, readSheetRows, toXlsx } from '../lib/excel';
import { dateLabel, money, plural, rupeeInput, rupees, telLink, timeLabel, todayIso, waLink } from '../lib/format';
import { go } from '../lib/router';
import { useSession } from '../lib/store';
import {
  Area, ask, Badge, Chips, copy, Empty, ErrorBox, Field, Icon, SearchBox, Select, Seg, Sheet, shareFile, Spinner, TopBar, useAction,
  useLoad,
} from '../lib/ui';
import { BillRow, FileView, LedgerView, OrderStatus, type Ledger } from '../pages/common';
import { CustomerPicker } from '../pages/returns';
import { ShopBell } from './index';

const stateOptions: [string, string][] = [['', 'Select state'], ...Object.entries(STATES).map(([k, v]) => [k, v] as [string, string])];
const statusTone = (s: string) => ({ approved: 'ok', pending: 'warn', blocked: 'danger', rejected: 'danger' } as Record<string, string>)[s] ?? '';

export function CustomersList({ status }: { status: string }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (query) params.set('q', query);
  const { data, error, loading, reload } = useLoad<{ items: any[] }>(`/api/customers?${params}`);
  return (
    <>
      <TopBar title="Customers" actions={<ShopBell />} />
      <div class="page">
        <SearchBox value={q} onChange={setQ} placeholder="Name, phone, city or GSTIN" />
        <Chips value={status} onChange={(s) => go(`/customers?status=${s}`, true)} options={[['', 'All'], ['pending', 'To approve'], ['approved', 'Approved'], ['blocked', 'On hold']]} />
        <div class="btn-row">
          <button class="btn" onClick={() => go('/customers/new')}><Icon name="plus" /> Add customer</button>
          <button class="btn ghost" onClick={() => go('/customers/import')}><Icon name="upload" /> Excel import</button>
        </div>
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !data.items.length ? <Empty icon="users" title="No customers here">Customers can sign up themselves from the app, or you can add them.</Empty> : null}
        {data?.items.length ? (
          <div class="list">
            {data.items.map((c) => (
              <div class="item tap" key={c.id} onClick={() => go(`/customers/${c.id}`)}>
                <Icon name="store" />
                <div class="grow">
                  <div class="bold ellipsis">{c.firm}</div>
                  <div class="tiny muted">{[c.city, c.phone].filter(Boolean).join(' · ')}</div>
                  {c.status !== 'approved' ? <Badge tone={statusTone(c.status)}>{c.status === 'pending' ? 'To approve' : c.status === 'blocked' ? 'On hold' : 'Rejected'}</Badge> : null}
                </div>
                <div class="right">
                  <div class={'bold num' + (c.balance > 0 ? '' : ' muted')}>{money(c.balance)}</div>
                  {c.credit_limit && c.balance > c.credit_limit ? <Badge tone="danger">Over limit</Badge> : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
}

export function CustomerPage({ id }: { id: string }) {
  const s = useSession();
  const { data: c, error, loading, reload } = useLoad<any>(`/api/customers/${id}`);
  const [tab, setTab] = useState<'khata' | 'orders' | 'bills'>('khata');
  const ledger = useLoad<Ledger>(tab === 'khata' ? `/api/customers/${id}/ledger` : null, [tab]);
  const orders = useLoad<{ items: any[] }>(tab === 'orders' ? `/api/orders?customer_id=${id}` : null, [tab]);
  const bills = useLoad<{ items: any[] }>(tab === 'bills' ? `/api/invoices?customer_id=${id}` : null, [tab]);
  const [pay, setPay] = useState(false);
  const [login, setLogin] = useState<{ phone: string; password: string } | null>(null);
  const { busy, run } = useAction();
  const setStatus = async (status: string) => {
    let reason = '';
    if (status === 'rejected' || status === 'blocked') {
      const r = await ask(status === 'rejected' ? 'Reject this customer?' : 'Put this customer on hold?', 'They will not be able to order.', status === 'rejected' ? 'Reject' : 'Hold', true,
        status === 'rejected' ? { label: 'Reason (they see it)' } : undefined);
      if (!r) return;
      reason = r === 'yes' ? '' : r;
    }
    await run(async () => { await post(`/api/customers/${id}/status`, { status, reason }); await reload(); }, status === 'approved' ? 'Customer approved' : 'Saved');
  };
  const giveLogin = () => run(async () => setLogin(await post(`/api/customers/${id}/login`, {})));
  const open = (kind: string, eid: number) => {
    if (kind === 'invoice') go(`/bills/${eid}`);
    if (kind === 'credit') go(`/returns/${eid}`);
  };
  const statement = () => run(async () => {
    const l = ledger.data!;
    const blob = await toXlsx([{
      name: 'Statement', rows: l.entries,
      cols: [
        { title: 'Date', value: (e) => e.date }, { title: 'Details', value: (e) => e.ref, width: 34 },
        { title: 'Debit', value: (e) => e.debit || null, money: true }, { title: 'Credit', value: (e) => e.credit || null, money: true },
        { title: 'Balance', value: (e) => e.balance, money: true },
      ],
    }]);
    await shareFile(blob, `${c.firm.replace(/[^\w]+/g, '-')}-statement.xlsx`, `${c.firm} statement`);
  });
  const remind = () => {
    const l = ledger.data!;
    const b = s.business!;
    const lines = [`Dear ${c.contact || c.firm},`, `Your balance with ${b.name} is ${rupees(l.balance)}.`];
    if (l.overdue > 0) lines.push(`Overdue: ${rupees(l.overdue)}.`);
    if (b.upi_id) lines.push(`Pay by UPI: ${b.upi_id}`);
    lines.push('Thank you.');
    window.open(waLink(c.phone, lines.join('\n')), '_blank', 'noopener');
  };
  return (
    <>
      <TopBar title={c?.firm ?? 'Customer'} sub={c ? [KINDS[c.kind], c.city].filter(Boolean).join(' · ') : ''} backTo="/customers"
        actions={c ? <button aria-label="Edit" onClick={() => go(`/customers/${id}/edit`)}><Icon name="edit" /></button> : null} />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !c ? <Spinner /> : null}
        {c ? (
          <>
            {c.status !== 'approved' ? (
              <div class="card stack tight">
                <div class="row between"><div class="bold">{c.status === 'pending' ? 'Wants to order' : c.status === 'blocked' ? 'On hold' : 'Rejected'}</div><Badge tone={statusTone(c.status)}>{c.status}</Badge></div>
                {c.status === 'pending' ? <p class="small muted">Check the drug licence before approving.</p> : null}
                {c.license_file ? <FileView id={c.license_file} label="Licence" /> : null}
                <div class="btn-row">
                  <button class="btn" disabled={busy} onClick={() => setStatus('approved')}><Icon name="check" /> Approve</button>
                  {c.status === 'pending' ? <button class="btn danger-ghost" disabled={busy} onClick={() => setStatus('rejected')}>Reject</button> : null}
                </div>
              </div>
            ) : null}
            <div class="hero">
              <div class="muted small">{c.balance > 0 ? 'To collect' : c.balance < 0 ? 'Advance' : 'Balance'}</div>
              <div class="big">{money(Math.abs(c.balance))}</div>
              {c.overdue > 0 ? <div class="small">Overdue: {money(c.overdue)}</div> : null}
              {c.claimed > 0 ? <div class="small">Says paid, to check: {money(c.claimed)}</div> : null}
              {c.credit_limit ? <div class="small muted">Limit {money(c.credit_limit)} · {c.credit_days} days{c.discount ? ` · ${c.discount}% off` : ''}</div> : null}
            </div>
            <div class="btn-row">
              <button class="btn" onClick={() => go(`/bill?customer=${id}`)}><Icon name="bill" /> New bill</button>
              <button class="btn ghost" onClick={() => setPay(true)}><Icon name="money" /> Money in</button>
            </div>
            <div class="card kv small">
              {c.contact ? <><span>Contact</span><span>{c.contact}</span></> : null}
              {c.phone ? <><span>Phone</span><span><a href={telLink(c.phone)}>{c.phone}</a> · <a href={waLink(c.phone, '')} target="_blank" rel="noopener">WhatsApp</a></span></> : null}
              {c.address ? <><span>Address</span><span>{[c.address, c.city, c.pincode].filter(Boolean).join(', ')}</span></> : null}
              {c.state_code ? <><span>State</span><span>{STATES[c.state_code]}</span></> : null}
              {c.gstin ? <><span>GSTIN</span><span>{c.gstin}</span></> : null}
              {c.dl_no ? <><span>Drug licence</span><span>{c.dl_no}{c.dl_expiry ? ` (till ${c.dl_expiry})` : ''}</span></> : null}
              {c.reg_no ? <><span>Reg. no.</span><span>{c.reg_no}</span></> : null}
              {c.notes ? <><span>Notes</span><span>{c.notes}</span></> : null}
              <span>App login</span><span>{c.logins.length ? c.logins.map((l: any) => `${l.phone}${l.last_login ? ' · ' + timeLabel(l.last_login) : ' · not used yet'}`).join(', ') : 'None'}</span>
            </div>
            <div class="btn-row">
              <button class="btn outline small" disabled={busy || !c.phone} onClick={giveLogin}><Icon name="lock" size={18} /> {c.logins.length ? 'New password' : 'Give app login'}</button>
              {c.status === 'approved' ? <button class="btn outline small" disabled={busy} onClick={() => setStatus('blocked')}>Put on hold</button> : null}
            </div>
            <Seg value={tab} onChange={setTab} options={[['khata', 'Khata'], ['orders', 'Orders'], ['bills', 'Bills']]} />
            {tab === 'khata' ? (
              ledger.data ? (
                <>
                  <div class="btn-row">
                    {c.phone && ledger.data.balance > 0 ? <button class="btn wa small" onClick={remind}><Icon name="chat" size={18} /> Payment reminder</button> : null}
                    <button class="btn outline small" disabled={busy} onClick={statement}><Icon name="download" size={18} /> Statement</button>
                  </div>
                  <LedgerView l={ledger.data} open={open} />
                </>
              ) : ledger.error ? <ErrorBox error={ledger.error} retry={ledger.reload} /> : <Spinner />
            ) : null}
            {tab === 'orders' ? (
              orders.data ? (orders.data.items.length ? (
                <div class="list">
                  {orders.data.items.map((o) => (
                    <div class="item tap" key={o.id} onClick={() => go(`/orders/${o.id}`)}>
                      <div class="grow"><div class="row"><b>#{o.id}</b><OrderStatus status={o.status} /></div><div class="tiny muted">{timeLabel(o.created_at)}</div></div>
                      <div class="bold num">{money(o.invoice_total ?? o.estimate)}</div>
                    </div>
                  ))}
                </div>
              ) : <Empty icon="box" title="No orders" />) : <Spinner />
            ) : null}
            {tab === 'bills' ? (
              bills.data ? (bills.data.items.length ? <div class="list">{bills.data.items.map((b) => <BillRow key={b.id} b={b} />)}</div> : <Empty icon="bill" title="No bills" />) : <Spinner />
            ) : null}
          </>
        ) : null}
      </div>
      {pay && c ? <MoneyIn customer={{ id: c.id, firm: c.firm }} onClose={() => setPay(false)} onDone={() => { setPay(false); reload(); ledger.reload(); }} /> : null}
      {login && c ? <LoginSheet firm={c.firm} login={login} onClose={() => { setLogin(null); reload(); }} /> : null}
    </>
  );
}

function LoginSheet({ firm, login, onClose }: { firm: string; login: { phone: string; password: string }; onClose: () => void }) {
  const s = useSession();
  const site = location.origin;
  const text = `${s.business?.name}: order medicines on our app.\nOpen: ${site}\nMobile: ${login.phone}\nPassword: ${login.password}\n(You will set your own password when you sign in.)`;
  return (
    <Sheet title="App login" onClose={onClose}>
      <div class="stack">
        <p class="small muted">Send this to {firm}. The password is shown only now.</p>
        <div class="card flat kv">
          <span>Mobile</span><span class="bold">{login.phone}</span>
          <span>Password</span><span class="bold">{login.password}</span>
        </div>
        <div class="btn-row">
          <a class="btn wa" target="_blank" rel="noopener" href={waLink(login.phone, text)}><Icon name="chat" /> Send on WhatsApp</a>
          <button class="btn outline" onClick={() => copy(text, 'Login copied')}><Icon name="copy" /> Copy</button>
        </div>
      </div>
    </Sheet>
  );
}

export function MoneyIn({ customer, onClose, onDone }: { customer: { id: number; firm: string } | null; onClose: () => void; onDone: () => void }) {
  const [cust, setCust] = useState(customer);
  const [pick, setPick] = useState(!customer);
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState('cash');
  const [ref, setRef] = useState('');
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  const save = () => run(async () => {
    const p = toPaise(amount);
    if (!(p > 0)) throw new Error('Enter the amount');
    if (!cust) throw new Error('Pick the customer');
    await post('/api/payments', { customer_id: cust.id, amount: p, mode, ref, date, note });
    onDone();
  }, 'Payment saved');
  if (pick) return <CustomerPicker onClose={() => (cust ? setPick(false) : onClose())} onPick={(c) => { setCust(c); setPick(false); }} />;
  return (
    <Sheet title="Money in" onClose={onClose}>
      <div class="stack">
        <button class="btn outline" onClick={() => setPick(true)}><Icon name="store" /> {cust?.firm ?? 'Pick the customer'}</button>
        <Field label="Amount ₹" inputMode="decimal" value={amount} onChange={setAmount} autofocus />
        <div class="grid2">
          <Select label="Paid by" value={mode} onChange={setMode} options={[['cash', 'Cash'], ['upi', 'UPI'], ['cheque', 'Cheque'], ['bank', 'Bank transfer'], ['other', 'Other']]} />
          <Field label="Date" type="date" value={date} onChange={setDate} />
        </div>
        <Field label={mode === 'cheque' ? 'Cheque number' : 'Reference'} hint="optional" value={ref} onChange={setRef} />
        <Field label="Note" hint="optional" value={note} onChange={setNote} />
        <button class="btn block" disabled={busy} onClick={save}>Save {toPaise(amount) > 0 ? money(toPaise(amount)) : ''}</button>
      </div>
    </Sheet>
  );
}

export function CustomerEdit({ id }: { id: string }) {
  const isNew = id === 'new';
  const { data } = useLoad<any>(isNew ? null : `/api/customers/${id}`);
  const [f, setF] = useState<Record<string, string> | null>(isNew ? {
    firm: '', kind: 'chemist', contact: '', phone: '', email: '', address: '', city: '', state_code: '', pincode: '', gstin: '', dl_no: '',
    dl_expiry: '', reg_no: '', credit_limit: '', credit_days: '30', discount: '', opening_balance: '', notes: '',
  } : null);
  const { busy, run } = useAction();
  useEffect(() => {
    if (data && !f) {
      setF({
        ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v == null ? '' : String(v)])),
        credit_limit: rupeeInput(data.credit_limit), opening_balance: data.opening_balance ? String(data.opening_balance / 100) : '',
        discount: data.discount ? String(data.discount) : '',
      });
    }
  }, [data, f]);
  const set = (k: string) => (v: string) => setF({ ...f!, [k]: v });
  const save = () => run(async () => {
    const body = {
      ...f!, credit_limit: toPaise(f!.credit_limit) || 0, credit_days: Number(f!.credit_days) || 0, discount: Number(f!.discount) || 0,
      opening_balance: toPaise(f!.opening_balance) || 0,
    };
    if (isNew) {
      const r = await post<{ id: number }>('/api/customers', body);
      go(`/customers/${r.id}`, true);
    } else {
      await put(`/api/customers/${id}`, body);
      go(`/customers/${id}`, true);
    }
  }, 'Saved');
  return (
    <>
      <TopBar title={isNew ? 'Add customer' : 'Edit customer'} backTo={isNew ? '/customers' : `/customers/${id}`} />
      <div class="page">
        {!f ? <Spinner /> : (
          <>
            <div class="card stack">
              <Select label="Type" value={f.kind} onChange={set('kind')} options={Object.entries(KINDS) as [string, string][]} />
              <Field label="Firm name" value={f.firm} onChange={set('firm')} />
              <div class="grid2">
                <Field label="Contact person" value={f.contact} onChange={set('contact')} />
                <Field label="Mobile" type="tel" inputMode="numeric" value={f.phone} onChange={set('phone')} />
              </div>
              <Area label="Address" rows={2} value={f.address} onChange={set('address')} />
              <div class="grid2">
                <Field label="City" value={f.city} onChange={set('city')} />
                <Field label="PIN code" inputMode="numeric" value={f.pincode} onChange={set('pincode')} />
              </div>
              <Select label="State" value={f.state_code} onChange={set('state_code')} options={stateOptions} />
            </div>
            <div class="card stack">
              <Field label="GSTIN" value={f.gstin} onChange={(v) => set('gstin')(v.toUpperCase())} maxLength={15} />
              <div class="grid2">
                <Field label="Drug licence no." value={f.dl_no} onChange={set('dl_no')} />
                <Field label="Licence valid till" type="date" value={f.dl_expiry} onChange={set('dl_expiry')} />
              </div>
              <Field label="Registration no." hint="doctors, hospitals" value={f.reg_no} onChange={set('reg_no')} />
            </div>
            <div class="card stack">
              <div class="grid2">
                <Field label="Credit limit ₹" hint="0 = none" inputMode="decimal" value={f.credit_limit} onChange={set('credit_limit')} />
                <Field label="Credit days" inputMode="numeric" value={f.credit_days} onChange={set('credit_days')} />
              </div>
              <div class="grid2">
                <Field label="Extra discount %" inputMode="decimal" value={f.discount} onChange={set('discount')} />
                <Field label="Old balance ₹" hint="before the app" inputMode="decimal" value={f.opening_balance} onChange={set('opening_balance')} />
              </div>
              <Area label="Notes (only the shop sees)" rows={2} value={f.notes} onChange={set('notes')} />
            </div>
            <button class="btn block" disabled={busy} onClick={save}>{isNew ? 'Add customer' : 'Save'}</button>
          </>
        )}
      </div>
    </>
  );
}

export function CustomerImport() {
  const [rows, setRows] = useState<Record<string, unknown>[] | null>(null);
  const [cols, setCols] = useState<string[]>([]);
  const [result, setResult] = useState<{ added: number; updated: number; errors: string[] } | null>(null);
  const [progress, setProgress] = useState('');
  const { busy, run } = useAction();
  const choose = () => run(async () => {
    const file = await pickFile('.xlsx,.csv');
    if (!file) return;
    const r = await readSheetRows(file, 'customers');
    if (!r.rows.length) throw new Error('No customers found in this file');
    setRows(r.rows);
    setCols(r.columns);
    setResult(null);
  });
  const send = () => run(async () => {
    const out = { added: 0, updated: 0, errors: [] as string[] };
    for (let i = 0; i < rows!.length; i += 200) {
      setProgress(`Adding ${Math.min(i + 200, rows!.length)} of ${rows!.length}…`);
      const r = await post<typeof out>('/api/customers/import', { rows: rows!.slice(i, i + 200) });
      out.added += r.added;
      out.updated += r.updated;
      out.errors.push(...r.errors);
    }
    setProgress('');
    setRows(null);
    setResult(out);
  });
  return (
    <>
      <TopBar title="Excel import" sub="Customers and old balances" backTo="/customers" />
      <div class="page">
        <div class="card stack tight">
          <p class="small">The first row should have column names like <b>Name, Phone, Address, City, GSTIN, DL No, Opening balance</b>. Only Name is needed.</p>
          <p class="tiny muted">The same phone number (or the same name and city) updates that customer. Imported customers are approved.</p>
          <button class="btn outline small" onClick={() => run(async () => shareFile(await customerTemplate(), 'customer-list-format.xlsx'))}><Icon name="download" size={18} /> Sample file</button>
        </div>
        <button class="btn" disabled={busy} onClick={choose}><Icon name="upload" /> Choose Excel file</button>
        {rows ? (
          <div class="card stack tight">
            <div class="small">{plural(rows.length, 'customer')} found. Columns: {cols.join(', ')}</div>
            <button class="btn" disabled={busy} onClick={send}>{progress || `Add ${plural(rows.length, 'customer')}`}</button>
          </div>
        ) : null}
        {result ? (
          <div class="card stack tight">
            <div class="note ok">{plural(result.added, 'customer')} added, {result.updated} updated.</div>
            {result.errors.length ? <div class="small muted">{result.errors.map((e) => <div key={e}>{e}</div>)}</div> : null}
            <button class="btn ghost" onClick={() => go('/customers')}>See customers</button>
          </div>
        ) : null}
      </div>
    </>
  );
}

export function PaymentsPage() {
  const s = useSession();
  const [tab, setTab] = useState<'claimed' | 'confirmed' | 'rejected'>('claimed');
  const { data, error, loading, reload } = useLoad<{ items: any[] }>(`/api/payments?status=${tab}`, [tab]);
  const [add, setAdd] = useState(new URLSearchParams(location.hash.split('?')[1] || '').get('add') === '1');
  const [proof, setProof] = useState<number | null>(null);
  const { busy, run } = useAction();
  const act = async (p: any, action: 'confirm' | 'reject') => {
    if (action === 'reject') {
      const why = await ask(p.status === 'confirmed' ? 'Remove this payment?' : 'Payment not received?', `${p.firm}: ${rupees(p.amount)}`, 'Remove', true, { label: 'Note (optional)' });
      if (!why) return;
      await run(async () => { await post(`/api/payments/${p.id}/reject`, { note: why === 'yes' ? '' : why }); await reload(); }, 'Removed');
    } else await run(async () => { await post(`/api/payments/${p.id}/confirm`, {}); await reload(); }, 'Payment confirmed');
  };
  return (
    <>
      <TopBar title="Payments" backTo="/more" actions={<button aria-label="Money in" onClick={() => setAdd(true)}><Icon name="plus" /></button>} />
      <div class="page">
        <button class="btn" onClick={() => setAdd(true)}><Icon name="money" /> Money in</button>
        <Seg value={tab} onChange={setTab} options={[['claimed', 'To check'], ['confirmed', 'Received'], ['rejected', 'Removed']]} />
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !data.items.length ? <Empty icon="money" title={tab === 'claimed' ? 'Nothing to check' : 'No payments'} /> : null}
        {data?.items.length ? (
          <div class="list">
            {data.items.map((p) => (
              <div class="item" key={p.id} style="flex-direction:column;align-items:stretch;gap:6px">
                <div class="row between">
                  <div class="grow tap" onClick={() => go(`/customers/${p.customer_id}`)}>
                    <div class="bold">{p.firm}</div>
                    <div class="tiny muted">{dateLabel(p.date)} · {p.mode.toUpperCase()}{p.ref ? ` · ${p.ref}` : ''}{p.by_name ? ` · by ${p.by_name}` : ''}</div>
                    {p.note ? <div class="tiny muted">{p.note}</div> : null}
                  </div>
                  <div class="bold num">{money(p.amount)}</div>
                </div>
                {p.status === 'claimed' ? (
                  <div class="btn-row">
                    {p.proof_file ? <button class="btn outline small" onClick={() => setProof(p.proof_file)}>Screenshot</button> : null}
                    <button class="btn danger-ghost small" disabled={busy} onClick={() => act(p, 'reject')}>Not received</button>
                    <button class="btn small" disabled={busy} onClick={() => act(p, 'confirm')}><Icon name="check" size={18} /> Received</button>
                  </div>
                ) : null}
                {p.status === 'confirmed' && s.user?.role === 'owner' ? (
                  <div class="row" style="justify-content:flex-end"><button class="btn outline small" disabled={busy} onClick={() => act(p, 'reject')}>Remove</button></div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {add ? <MoneyIn customer={null} onClose={() => setAdd(false)} onDone={() => { setAdd(false); setTab('confirmed'); reload(); }} /> : null}
      {proof ? <Sheet title="Payment screenshot" onClose={() => setProof(null)}><FileView id={proof} label="Screenshot" /></Sheet> : null}
    </>
  );
}

