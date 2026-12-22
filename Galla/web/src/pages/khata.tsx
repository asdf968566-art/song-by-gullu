// Khata: customers (udhaar they owe) and suppliers (what the shop owes), each with a full ledger,
// payments in / out, WhatsApp reminders and a statement PDF.
import { useMemo, useState } from 'preact/hooks';
import { partyLedger, totalDue } from '../../../src/shared/books';
import { cleanPhone, istToday, matches, newId, STATES, validGstin } from '../../../src/shared/calc';
import { PAY_MODES, type Customer, type Payment, type PayMode, type Supplier } from '../../../src/shared/types';
import { customerTemplate, readSheetRows } from '../lib/excel';
import { money, rupeeInput, shortDate, telLink, toPaise, upiLink, waLink } from '../lib/format';
import { statementPdf } from '../lib/pdf';
import { back, go } from '../lib/router';
import { isOwner, remove, save, useBooks } from '../lib/store';
import { Empty, Field, Icon, SearchBox, Seg, Select, Sheet, TopBar, ask, shareFile, toast, useAction } from '../lib/ui';
import { UpiQr } from './pos';

type Party = 'customer' | 'supplier';

export function Khata({ tab: startTab }: { tab?: string }) {
  const b = useBooks();
  const [tab, setTab] = useState<Party>(startTab === 'suppliers' ? 'supplier' : 'customer');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'due' | 'name'>('due');
  const bal = tab === 'customer' ? b.custBal : b.suppBal;
  const people = (tab === 'customer' ? b.customers : b.suppliers) as (Customer | Supplier)[];
  const list = useMemo(() => {
    const l = people.filter((p) => !q || matches(`${p.name} ${p.phone}`, q));
    return sort === 'due' ? [...l].sort((x, y) => (bal.get(y.id) ?? 0) - (bal.get(x.id) ?? 0)) : l;
  }, [people, q, sort, bal]);
  const due = totalDue(bal);
  return (
    <>
      <TopBar title="Khata" actions={<button aria-label="Add" onClick={() => go(`/${tab}s/new`)}><Icon name="plus" /></button>} />
      <div class="page">
        <Seg value={tab} onChange={(t) => { setTab(t); setQ(''); }} options={[['customer', 'Customers'], ['supplier', 'Suppliers']]} />
        <div class={'hero ' + (tab === 'customer' ? '' : 'alt')}>
          <div class="muted small">{tab === 'customer' ? 'To collect (udhaar)' : 'To pay suppliers'}</div>
          <div class="big">{money(due)}</div>
          <div class="muted small">{people.filter((p) => (bal.get(p.id) ?? 0) > 0).length} of {people.length} {tab === 'customer' ? 'customers' : 'suppliers'}</div>
        </div>
        <div class="row">
          <div class="grow"><SearchBox value={q} onChange={setQ} placeholder="Name or mobile" /></div>
          <button class="btn outline small" onClick={() => setSort(sort === 'due' ? 'name' : 'due')}>{sort === 'due' ? 'By amount' : 'A–Z'}</button>
        </div>
        {list.length ? (
          <div class="list">
            {list.map((p) => {
              const v = bal.get(p.id) ?? 0;
              return (
                <div class="item tap" key={p.id} onClick={() => go(`/${tab}s/${p.id}`)}>
                  <div class="avatar">{p.name.slice(0, 1).toUpperCase()}</div>
                  <div class="grow">
                    <div class="bold ellipsis">{p.name}</div>
                    <div class="tiny muted">{p.phone || 'No phone'}</div>
                  </div>
                  <div class="right">
                    <div class={'bold num ' + (v > 0 ? 'danger-text' : v < 0 ? 'ok-text' : 'muted')}>{money(Math.abs(v))}</div>
                    <div class="tiny muted">{v > 0 ? (tab === 'customer' ? 'to get' : 'to pay') : v < 0 ? 'advance' : 'settled'}</div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : people.length ? <Empty icon="search" title="Nothing found" /> : (
          <Empty icon="book" title={tab === 'customer' ? 'No customers yet' : 'No suppliers yet'}>
            {tab === 'customer' ? 'Customers are added when you give udhaar on a bill, or here with +.' : 'Add the companies and wholesalers you buy from.'}
            {tab === 'customer' ? <div style="margin-top:10px"><a href="#/customers/import">Import from Excel</a></div> : null}
          </Empty>
        )}
      </div>
    </>
  );
}

export function PartyForm({ party, id }: { party: Party; id?: string }) {
  const b = useBooks();
  const old = id ? (b.byId.get(id) as Customer | Supplier | undefined) : undefined;
  const gstOn = b.settings.gstMode !== 'none';
  const [f, setF] = useState(() => ({
    name: old?.name ?? '', phone: old?.phone ?? '', address: old?.address ?? '', gstin: old?.gstin ?? '',
    state: (old as Customer | undefined)?.state ?? '', opening: rupeeInput(Math.abs(old?.opening ?? 0)), advance: (old?.opening ?? 0) < 0,
    limit: rupeeInput((old as Customer | undefined)?.limit ?? 0), note: old?.note ?? '',
  }));
  const { busy, run } = useAction();
  const set = (p: Partial<typeof f>) => setF((o) => ({ ...o, ...p }));
  const submit = () => run(async () => {
    const name = f.name.trim();
    if (!name) throw new Error('Type the name');
    const phone = f.phone ? cleanPhone(f.phone) : '';
    if (f.phone && !phone) throw new Error('Mobile should be 10 digits');
    const gstin = f.gstin.trim().toUpperCase();
    if (gstin && !validGstin(gstin)) throw new Error('GSTIN is not valid');
    const opening = (toPaise(f.opening) || 0) * (f.advance ? -1 : 1);
    const base = { name, phone, address: f.address.trim(), gstin, opening, note: f.note.trim() };
    const rec = party === 'customer'
      ? { ...(old ?? { id: newId(), updatedAt: 0 }), kind: 'customer', ...base, state: f.state || (gstin ? gstin.slice(0, 2) : ''), limit: toPaise(f.limit) || 0 } as Customer
      : { ...(old ?? { id: newId(), updatedAt: 0 }), kind: 'supplier', ...base } as Supplier;
    const [saved] = await save(rec);
    toast('Saved');
    if (old) back(`/${party}s/${saved.id}`);
    else go(`/${party}s/${saved.id}`, true);
  });
  return (
    <>
      <TopBar title={old ? 'Edit' : party === 'customer' ? 'New customer' : 'New supplier'} backTo={old ? `/${party}s/${old.id}` : `/khata${party === 'supplier' ? '?tab=suppliers' : ''}`} />
      <div class="page">
        <div class="card stack">
          <Field label="Name" value={f.name} onChange={(v) => set({ name: v })} autofocus={!old} />
          <Field label="Mobile" hint="for WhatsApp" value={f.phone} onChange={(v) => set({ phone: v })} type="tel" inputMode="numeric" />
          <Field label="Address" value={f.address} onChange={(v) => set({ address: v })} />
          {gstOn ? <Field label="GSTIN" hint="optional" value={f.gstin} onChange={(v) => set({ gstin: v.toUpperCase() })} /> : null}
          {gstOn && party === 'customer' ? (
            <Select label="State (place of supply)" value={f.state} onChange={(v) => set({ state: v })} options={[['', 'Same as shop'], ...Object.entries(STATES).map(([k, v]) => [k, `${v} (${k})`] as [string, string])]} />
          ) : null}
        </div>
        <div class="card stack">
          <Field label={party === 'customer' ? 'Old udhaar (money they owe now)' : 'Money the shop owes them now'} hint="₹" value={f.opening} onChange={(v) => set({ opening: v })} inputMode="decimal" placeholder="0" />
          <label class="check"><input type="checkbox" checked={f.advance} onChange={(e) => set({ advance: (e.target as HTMLInputElement).checked })} /> This is an advance (they paid extra)</label>
          {party === 'customer' ? <Field label="Credit limit" hint="₹, 0 = no limit" value={f.limit} onChange={(v) => set({ limit: v })} inputMode="decimal" /> : null}
          <Field label="Note" value={f.note} onChange={(v) => set({ note: v })} />
        </div>
        <button class="btn block" disabled={busy} onClick={submit}>Save</button>
      </div>
    </>
  );
}

export function PartyView({ party, id }: { party: Party; id: string }) {
  const b = useBooks();
  const p = b.byId.get(id) as Customer | Supplier | undefined;
  const [payOpen, setPayOpen] = useState<false | 'in' | 'out'>(false);
  const { run } = useAction();
  const entries = useMemo(() => (p ? partyLedger(b, party, id) : []), [b, id]);
  if (!p || p.deleted) return <><TopBar title="Khata" backTo="/khata" /><Empty title="Not found" /></>;
  const s = b.settings;
  const bal = (party === 'customer' ? b.custBal : b.suppBal).get(id) ?? 0;
  const owner = isOwner();
  const remind = () => {
    const link = s.upi && bal > 0 ? upiLink(s.upi, s.name, bal, `Khata ${p.name}`) : '';
    const text = [`Namaste ${p.name} ji,`, `Your balance at *${s.name}* is *${money(bal)}*.`, link ? `Pay by UPI: ${link}` : '', 'Thank you!'].filter(Boolean).join('\n');
    window.open(p.phone ? waLink(p.phone, text) : `https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  };
  const statement = () => run(async () => shareFile(await statementPdf(s, p, entries, bal), `Khata-${p.name.replace(/\W+/g, '_')}.pdf`, `Khata ${p.name}`));
  const del = async () => {
    if (bal && !(await ask('Balance is not zero', `${p.name} still has ${money(bal)} on the khata. Delete anyway?`, 'Delete', true))) return;
    if (!bal && !(await ask(`Delete ${p.name}?`, 'Old bills and payments stay; the name leaves the list.', 'Delete', true))) return;
    await remove(p);
    go('/khata', true);
  };
  return (
    <>
      <TopBar title={p.name} sub={p.phone || undefined} backTo={`/khata${party === 'supplier' ? '?tab=suppliers' : ''}`}
        actions={<button aria-label="Edit" onClick={() => go(`/${party}s/${p.id}/edit`)}><Icon name="edit" /></button>} />
      <div class="page">
        <div class={'hero ' + (bal < 0 ? 'ok' : '')}>
          <div class="muted small">{bal > 0 ? (party === 'customer' ? 'They have to pay' : 'You have to pay') : bal < 0 ? 'Advance' : 'All settled'}</div>
          <div class="big">{money(Math.abs(bal))}</div>
          {party === 'customer' && (p as Customer).limit ? <div class="muted small">Credit limit {money((p as Customer).limit)}</div> : null}
        </div>
        <div class="btn-row">
          {party === 'customer' ? (
            <>
              <button class="btn" onClick={() => setPayOpen('in')}><Icon name="money" /> Got payment</button>
              <button class="btn wa" onClick={remind}><Icon name="chat" /> Remind</button>
            </>
          ) : (
            <button class="btn" onClick={() => setPayOpen('out')}><Icon name="money" /> Pay supplier</button>
          )}
        </div>
        <div class="btn-row">
          {party === 'customer' ? <a class="btn outline small" href={`#/sell?customer=${p.id}`}><Icon name="receipt" size={16} /> New bill</a> : <a class="btn outline small" href={`#/purchases/new?supplier=${p.id}`}><Icon name="truck" size={16} /> New purchase</a>}
          {party === 'customer' ? <button class="btn outline small" onClick={() => setPayOpen('out')}>Give money / add udhaar</button> : null}
          {p.phone ? <a class="btn outline small" href={telLink(p.phone)}><Icon name="phone" size={16} /> Call</a> : null}
          <button class="btn outline small" onClick={statement}><Icon name="file" size={16} /> Statement</button>
        </div>
        <div class="section-title">Entries</div>
        {entries.length ? (
          <div class="list">
            {entries.map((e, k) => (
              <div class={'item' + (e.refId ? ' tap' : '')} key={k} onClick={() => e.refId && go(e.kind === 'bill' ? `/bills/${e.refId}` : e.kind === 'purchase' ? `/purchases/${e.refId}` : e.kind === 'return' ? `/returns/${e.refId}` : `/payments/${e.refId}`)}>
                <div class="grow">
                  <div>{e.what}</div>
                  <div class="tiny muted">{e.date ? shortDate(e.date) : ''}{e.ref ? ' · ' + e.ref : ''}</div>
                </div>
                <div class="right">
                  {e.plus ? <div class="num danger-text bold">+{money(e.plus)}</div> : null}
                  {e.minus ? <div class="num ok-text bold">−{money(e.minus)}</div> : null}
                  <div class="tiny muted num">Bal. {money(e.balance)}</div>
                </div>
              </div>
            ))}
          </div>
        ) : <p class="small muted">No entries yet.</p>}
        {owner ? <button class="btn danger-ghost" onClick={del}><Icon name="trash" /> Delete</button> : null}
      </div>
      {payOpen ? <PaySheet party={party} p={p} dir={payOpen} balance={bal} onClose={() => setPayOpen(false)} /> : null}
    </>
  );
}

/** Money in from a customer, money out to a supplier, or (dir 'out' for a customer) money given / udhaar added. */
function PaySheet({ party, p, dir, balance, onClose }: { party: Party; p: Customer | Supplier; dir: 'in' | 'out'; balance: number; onClose: () => void }) {
  const b = useBooks();
  const s = b.settings;
  const [amount, setAmount] = useState(balance > 0 && !(party === 'customer' && dir === 'out') ? rupeeInput(balance) : '');
  const [mode, setMode] = useState<PayMode>('cash');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(istToday());
  const { busy, run } = useAction();
  const giving = party === 'customer' && dir === 'out';
  const submit = () => run(async () => {
    const a = toPaise(amount);
    if (!(a > 0)) throw new Error('Type the amount');
    await save<Payment>({ id: newId(), kind: 'payment', updatedAt: 0, party, partyId: p.id, date, time: date === istToday() ? Date.now() : Date.parse(date + 'T12:00:00+05:30'), amount: giving ? -a : a, mode, note: note.trim() });
    toast(giving ? 'Added to khata' : party === 'customer' ? `Got ${money(a)} from ${p.name}` : `Paid ${money(a)} to ${p.name}`);
    onClose();
  });
  const a = toPaise(amount) || 0;
  return (
    <Sheet title={giving ? 'Give money / add udhaar' : party === 'customer' ? 'Payment received' : 'Payment to supplier'} onClose={onClose}>
      <div class="stack">
        <Field label="Amount ₹" value={amount} onChange={setAmount} inputMode="decimal" autofocus />
        <Select label="Mode" value={mode} onChange={(v) => setMode(v as PayMode)} options={PAY_MODES} />
        {mode === 'upi' && party === 'customer' && !giving && s.upi && a > 0 ? <UpiQr upi={s.upi} name={s.name} amount={a} note={`Khata ${p.name}`} /> : null}
        <Field label="Date" type="date" value={date} onChange={setDate} max={istToday()} />
        <Field label="Note" value={note} onChange={setNote} placeholder="optional" />
        {a ? <div class="note">Balance becomes {money(balance + (giving ? a : -a))}</div> : null}
        <button class="btn block" disabled={busy} onClick={submit}>Save</button>
      </div>
    </Sheet>
  );
}

export function PaymentView({ id }: { id: string }) {
  const b = useBooks();
  const x = b.byId.get(id) as Payment | undefined;
  if (!x) return <><TopBar title="Payment" backTo="/khata" /><Empty title="Not found" /></>;
  const p = b.byId.get(x.partyId) as Customer | Supplier | undefined;
  const cancel = async () => {
    if (!(await ask('Cancel this payment?', 'The khata balance goes back to before it.', 'Cancel payment', true))) return;
    await save({ ...x, cancelled: true });
    toast('Payment cancelled');
  };
  return (
    <>
      <TopBar title="Payment" backTo={p ? `/${x.party}s/${p.id}` : '/khata'} />
      <div class="page">
        {x.cancelled ? <div class="error">This payment is cancelled.</div> : null}
        <div class="card kv">
          <span>{x.party === 'customer' ? 'Customer' : 'Supplier'}</span><span>{p?.name ?? ''}</span>
          <span>Amount</span><span class="bold">{money(Math.abs(x.amount))}{x.amount < 0 ? ' (given / added)' : ''}</span>
          <span>Mode</span><span>{x.mode.toUpperCase()}</span>
          <span>Date</span><span>{shortDate(x.date)}</span>
          {x.note ? <><span>Note</span><span>{x.note}</span></> : null}
          {x.by ? <><span>By</span><span>{x.by}</span></> : null}
        </div>
        {isOwner() && !x.cancelled ? <button class="btn danger-ghost" onClick={cancel}>Cancel payment</button> : null}
      </div>
    </>
  );
}

export function CustomerImport() {
  const b = useBooks();
  const [rows, setRows] = useState<Record<string, unknown>[] | null>(null);
  const [error, setError] = useState('');
  const { busy, run } = useAction();
  const pick = async (e: Event) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    setError('');
    try {
      setRows(await readSheetRows(file, 'customers'));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const doImport = () => run(async () => {
    const byName = new Map(b.customers.map((c) => [c.name.toLowerCase(), c]));
    const out: Customer[] = [];
    for (const r of rows ?? []) {
      const name = String(r.name).trim().slice(0, 100);
      if (byName.has(name.toLowerCase())) continue;
      const opening = Math.round(Number(String(r.opening ?? '0').replace(/[₹,\s]/g, '')) * 100) || 0;
      out.push({ id: newId(), kind: 'customer', updatedAt: 0, name, phone: cleanPhone(String(r.phone ?? '')), address: String(r.address ?? ''), gstin: String(r.gstin ?? '').toUpperCase(), state: '', opening, limit: 0, note: '' });
    }
    for (let i = 0; i < out.length; i += 300) await save(...out.slice(i, i + 300));
    toast(`${out.length} customers added`);
    go('/khata', true);
  });
  return (
    <>
      <TopBar title="Import customers" backTo="/khata" />
      <div class="page">
        <div class="card stack">
          <p class="small">Excel or CSV with columns <b>Name, Phone, Address, GSTIN, Balance</b>. Balance = udhaar they owe now. Names already in your khata are skipped.</p>
          <button class="btn outline" onClick={async () => shareFile(await customerTemplate(), 'Galla-customers-template.xlsx')}><Icon name="download" /> Download a sample sheet</button>
          <label class="btn"><Icon name="upload" /> Choose file<input type="file" accept=".xlsx,.csv" hidden onChange={pick} /></label>
          {error ? <div class="error">{error}</div> : null}
        </div>
        {rows ? (
          <>
            <div class="section-title">{rows.length} customers found</div>
            <div class="list">{rows.slice(0, 30).map((r, k) => <div class="item" key={k}><div class="grow bold">{String(r.name)}</div><div class="small">{String(r.phone ?? '')}</div></div>)}</div>
            <button class="btn block" disabled={busy} onClick={doImport}>Import</button>
          </>
        ) : null}
      </div>
    </>
  );
}
