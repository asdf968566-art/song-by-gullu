// Reports: sales, GST (GSTR-1 style), money still to collect, payments, stock value, expiry. Every one downloads as Excel.
import { useMemo, useState } from 'preact/hooks';
import { addDays, expiryLabel, istToday, monthPlus, STATES } from '../../../src/shared/calc';
import { toXlsx, type Col } from '../lib/excel';
import { dateLabel, money, plural, waLink, rupees } from '../lib/format';
import { go } from '../lib/router';
import { useSession } from '../lib/store';
import { Chips, Empty, ErrorBox, Field, Icon, SearchBox, Select, shareFile, Spinner, TopBar, useAction, useLoad } from '../lib/ui';

type Kind = 'sales' | 'gst' | 'outstanding' | 'payments' | 'stock' | 'expiry';
const KINDS: [Kind, string][] = [['sales', 'Sales'], ['gst', 'GST'], ['outstanding', 'To collect'], ['payments', 'Payments'], ['stock', 'Stock'], ['expiry', 'Expiry']];
const DATED: Kind[] = ['sales', 'gst', 'payments'];

function periods(): [string, string, string][] {
  const today = istToday();
  const monthStart = today.slice(0, 8) + '01';
  const lastStart = monthPlus(-1) + '-01';
  const lastEnd = addDays(monthStart, -1);
  const y = Number(today.slice(0, 4));
  const fyStart = `${Number(today.slice(5, 7)) >= 4 ? y : y - 1}-04-01`;
  return [
    ['month', monthStart, today],
    ['last', lastStart, lastEnd],
    ['quarter', monthPlus(-2) + '-01', today],
    ['fy', fyStart, today],
  ];
}

const PERIOD_NAMES: [string, string][] = [['month', 'This month'], ['last', 'Last month'], ['quarter', '3 months'], ['fy', 'This year'], ['custom', 'Pick dates']];

export function ReportsPage({ kind: k }: { kind: string }) {
  const kind = (KINDS.some(([x]) => x === k) ? k : 'sales') as Kind;
  const [period, setPeriod] = useState('month');
  const ranges = useMemo(periods, []);
  const [from, setFrom] = useState(ranges[0][1]);
  const [to, setTo] = useState(ranges[0][2]);
  const [months, setMonths] = useState('3');
  const pick = (p: string) => {
    setPeriod(p);
    const r = ranges.find((x) => x[0] === p);
    if (r) {
      setFrom(r[1]);
      setTo(r[2]);
    }
  };
  const path = DATED.includes(kind) ? `/api/reports/${kind}?from=${from}&to=${to}`
    : kind === 'expiry' ? `/api/reports/expiry?months=${months}` : `/api/reports/${kind}`;
  return (
    <>
      <TopBar title="Reports" backTo="/more" />
      <div class="page">
        <Chips value={kind} onChange={(x) => go(`/reports/${x}`, true)} options={KINDS} />
        {DATED.includes(kind) ? (
          <>
            <Chips value={period} onChange={pick} options={PERIOD_NAMES} />
            {period === 'custom' ? (
              <div class="grid2">
                <Field label="From" type="date" value={from} onChange={setFrom} />
                <Field label="To" type="date" value={to} onChange={setTo} />
              </div>
            ) : <div class="small muted">{dateLabel(from)} – {dateLabel(to)}</div>}
          </>
        ) : null}
        {kind === 'expiry' ? (
          <Select label="Expiring within" value={months} onChange={setMonths}
            options={[['0', 'Already expired'], ['1', '1 month'], ['3', '3 months'], ['6', '6 months'], ['12', '12 months']]} />
        ) : null}
        <Report key={path} kind={kind} path={path} months={Number(months)} />
      </div>
    </>
  );
}

/** One report's data; a new key per address, so a report never draws another report's numbers. */
function Report({ kind, path, months }: { kind: Kind; path: string; months: number }) {
  const { data, error, loading, reload } = useLoad<any>(path);
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (loading || !data) return <Spinner />;
  return kind === 'sales' ? <Sales d={data} /> : kind === 'gst' ? <Gst d={data} /> : kind === 'outstanding' ? <Outstanding d={data} />
    : kind === 'payments' ? <Payments d={data} /> : kind === 'stock' ? <Stock d={data} /> : <Expiry d={data} months={months} />;
}

function Download({ name, make }: { name: string; make: () => Promise<Blob> }) {
  const { busy, run } = useAction();
  return (
    <button class="btn outline small" disabled={busy} onClick={() => run(async () => shareFile(await make(), name, name))}>
      <Icon name="download" size={18} /> Excel
    </button>
  );
}

const n = (v: number) => (v / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function Sales({ d }: { d: any }) {
  const t = d.totals;
  const max = Math.max(1, ...d.days.map((x: any) => x.total));
  const xlsx = () => toXlsx([
    { name: 'Days', rows: d.days, cols: [{ title: 'Date', value: (r: any) => r.date }, { title: 'Bills', value: (r: any) => r.count }, { title: 'Sales', value: (r: any) => r.total, money: true }] as Col<any>[] },
    { name: 'Customers', rows: d.customers, cols: [{ title: 'Customer', value: (r: any) => r.firm, width: 30 }, { title: 'City', value: (r: any) => r.city }, { title: 'Bills', value: (r: any) => r.count }, { title: 'Sales', value: (r: any) => r.total, money: true }] as Col<any>[] },
    { name: 'Medicines', rows: d.products, cols: [{ title: 'Medicine', value: (r: any) => r.name, width: 30 }, { title: 'Pack', value: (r: any) => r.pack }, { title: 'Company', value: (r: any) => r.company }, { title: 'Qty', value: (r: any) => r.qty }, { title: 'Free', value: (r: any) => r.free }, { title: 'Taxable', value: (r: any) => r.taxable, money: true }, { title: 'Amount', value: (r: any) => r.amount, money: true }] as Col<any>[] },
    { name: 'Companies', rows: d.companies, cols: [{ title: 'Company', value: (r: any) => r.company || '(none)', width: 30 }, { title: 'Taxable', value: (r: any) => r.taxable, money: true }, { title: 'Amount', value: (r: any) => r.amount, money: true }] as Col<any>[] },
  ]);
  if (!t.count) return <Empty icon="chart" title="No bills in these dates" />;
  return (
    <>
      <div class="stats">
        <div class="stat"><div class="label">Sales</div><div class="value">{money(t.total)}</div><div class="tiny muted">{plural(t.count, 'bill')}</div></div>
        <div class="stat"><div class="label">Before GST</div><div class="value">{money(t.taxable)}</div></div>
        <div class="stat"><div class="label">GST</div><div class="value">{money(t.cgst + t.sgst + t.igst)}</div></div>
        <div class="stat"><div class="label">Discount given</div><div class="value">{money(t.discount)}</div></div>
      </div>
      {d.days.length > 1 ? (
        <div class="card">
          <div class="bars" aria-label="Sales by day">
            {d.days.slice(-31).map((x: any) => (
              <div class="bar" key={x.date} title={`${dateLabel(x.date)}: ${rupees(x.total)}`}>
                <div class="fill" style={`height:${Math.round((x.total / max) * 100)}%`} />
                <div class="lbl">{Number(x.date.slice(8))}</div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div class="row between"><div class="section-title">Top customers</div><Download name={`sales-${d.from}-${d.to}.xlsx`} make={xlsx} /></div>
      <div class="list">
        {d.customers.slice(0, 15).map((c: any) => (
          <div class="item tap" key={c.id} onClick={() => go(`/customers/${c.id}`)}>
            <div class="grow"><div class="bold ellipsis">{c.firm}</div><div class="tiny muted">{[c.city, plural(c.count, 'bill')].filter(Boolean).join(' · ')}</div></div>
            <div class="bold num">{money(c.total)}</div>
          </div>
        ))}
      </div>
      <div class="section-title">Top medicines</div>
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr><th>Medicine</th><th class="n">Qty</th><th class="n">Amount</th></tr></thead>
          <tbody>
            {d.products.slice(0, 30).map((p: any) => (
              <tr key={p.product_id}><td>{p.name} <span class="muted">{p.pack}</span></td><td class="n">{p.qty}{p.free ? `+${p.free}` : ''}</td><td class="n">{n(p.amount)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {d.companies.length ? (
        <>
          <div class="section-title">By company</div>
          <div class="table-wrap">
            <table class="tbl">
              <thead><tr><th>Company</th><th class="n">Amount</th></tr></thead>
              <tbody>{d.companies.slice(0, 20).map((c: any) => <tr key={c.company}><td>{c.company || '—'}</td><td class="n">{n(c.amount)}</td></tr>)}</tbody>
            </table>
          </div>
        </>
      ) : null}
    </>
  );
}

function Gst({ d }: { d: any }) {
  const s = d.totals.sales;
  const cr = d.totals.credit;
  const state = (code: string) => (code ? `${code}-${STATES[code] ?? ''}` : '');
  const xlsx = () => toXlsx([
    {
      name: 'b2b', rows: d.b2b, cols: [
        { title: 'GSTIN of Recipient', value: (r: any) => r.gstin, width: 18 }, { title: 'Receiver Name', value: (r: any) => r.firm, width: 28 },
        { title: 'Invoice Number', value: (r: any) => r.no }, { title: 'Invoice date', value: (r: any) => r.date },
        { title: 'Invoice Value', value: (r: any) => r.value, money: true }, { title: 'Place Of Supply', value: (r: any) => state(r.place) },
        { title: 'Rate', value: (r: any) => r.gst }, { title: 'Taxable Value', value: (r: any) => r.taxable, money: true },
        { title: 'IGST', value: (r: any) => r.igst, money: true }, { title: 'CGST', value: (r: any) => r.cgst, money: true }, { title: 'SGST', value: (r: any) => r.sgst, money: true },
      ] as Col<any>[],
    },
    {
      name: 'b2cs', rows: d.b2c, cols: [
        { title: 'Type', value: (r: any) => (r.interstate ? 'Inter-state' : 'Intra-state') }, { title: 'Rate', value: (r: any) => r.gst },
        { title: 'Taxable Value', value: (r: any) => r.taxable, money: true }, { title: 'IGST', value: (r: any) => r.igst, money: true },
        { title: 'CGST', value: (r: any) => r.cgst, money: true }, { title: 'SGST', value: (r: any) => r.sgst, money: true },
      ] as Col<any>[],
    },
    {
      name: 'hsn', rows: d.hsn, cols: [
        { title: 'HSN', value: (r: any) => r.hsn || '' }, { title: 'Rate', value: (r: any) => r.gst }, { title: 'Total Quantity', value: (r: any) => r.qty },
        { title: 'Taxable Value', value: (r: any) => r.taxable, money: true }, { title: 'IGST', value: (r: any) => r.igst, money: true },
        { title: 'CGST', value: (r: any) => r.cgst, money: true }, { title: 'SGST', value: (r: any) => r.sgst, money: true },
      ] as Col<any>[],
    },
    {
      name: 'cdnr', rows: d.credit, cols: [
        { title: 'GSTIN', value: (r: any) => r.gstin, width: 18 }, { title: 'Party', value: (r: any) => r.firm, width: 28 },
        { title: 'Credit note', value: (r: any) => r.credit_no }, { title: 'Date', value: (r: any) => r.credit_date },
        { title: 'Value', value: (r: any) => r.total, money: true }, { title: 'Taxable Value', value: (r: any) => r.taxable, money: true },
        { title: 'IGST', value: (r: any) => r.igst, money: true }, { title: 'CGST', value: (r: any) => r.cgst, money: true }, { title: 'SGST', value: (r: any) => r.sgst, money: true },
      ] as Col<any>[],
    },
  ]);
  if (!d.hsn.length && !d.credit.length) return <Empty icon="chart" title="No bills in these dates" />;
  return (
    <>
      <div class="card stack tight">
        <div class="row between"><div class="bold">Sales</div><Download name={`gst-${d.from}-${d.to}.xlsx`} make={xlsx} /></div>
        <div class="kv">
          <span>Taxable value</span><span class="num">{money(s.taxable)}</span>
          <span>CGST</span><span class="num">{money(s.cgst)}</span>
          <span>SGST</span><span class="num">{money(s.sgst)}</span>
          <span>IGST</span><span class="num">{money(s.igst)}</span>
        </div>
        {d.credit.length ? (
          <>
            <div class="divider" />
            <div class="bold">Credit notes (returns)</div>
            <div class="kv">
              <span>Taxable value</span><span class="num">−{money(cr.taxable)}</span>
              <span>GST</span><span class="num">−{money(cr.cgst + cr.sgst + cr.igst)}</span>
            </div>
          </>
        ) : null}
        <div class="divider" />
        <div class="kv"><span class="bold">GST to pay</span><span class="bold num">{money(s.cgst + s.sgst + s.igst - cr.cgst - cr.sgst - cr.igst)}</span></div>
        <div class="tiny muted">Before purchase input credit. The Excel file has the GSTR-1 sheets (b2b, b2cs, hsn, cdnr) for your CA.</div>
      </div>
      <div class="section-title">By rate</div>
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr><th>GST</th><th class="n">Taxable</th><th class="n">Tax</th></tr></thead>
          <tbody>
            {Object.values((d.hsn as any[]).reduce((m: Record<number, any>, h: any) => {
              const x = m[h.gst] ?? (m[h.gst] = { gst: h.gst, taxable: 0, tax: 0 });
              x.taxable += h.taxable;
              x.tax += h.igst + h.cgst + h.sgst;
              return m;
            }, {})).map((r: any) => <tr key={r.gst}><td>{r.gst}%</td><td class="n">{n(r.taxable)}</td><td class="n">{n(r.tax)}</td></tr>)}
          </tbody>
        </table>
      </div>
      <div class="small muted">{plural(d.b2b.length, 'bill line')} to GST-registered buyers (B2B); {plural(d.b2c.length, 'rate group')} without GSTIN (B2C).</div>
    </>
  );
}

function Outstanding({ d }: { d: any }) {
  const s = useSession();
  const [q, setQ] = useState('');
  const [only, setOnly] = useState<'all' | 'overdue'>('all');
  const items = (d.items as any[]).filter((r) => (only === 'all' || r.overdue > 0) && (!q || `${r.firm} ${r.city} ${r.phone}`.toLowerCase().includes(q.toLowerCase())));
  const total = (d.items as any[]).reduce((a, r) => a + Math.max(0, r.balance), 0);
  const overdue = (d.items as any[]).reduce((a, r) => a + r.overdue, 0);
  const xlsx = () => toXlsx([{
    name: 'To collect', rows: d.items as any[], cols: [
      { title: 'Customer', value: (r) => r.firm, width: 30 }, { title: 'City', value: (r) => r.city }, { title: 'Phone', value: (r) => r.phone },
      { title: 'Balance', value: (r) => r.balance, money: true }, { title: 'Overdue', value: (r) => r.overdue, money: true },
      { title: '0-30 days', value: (r) => r.aging.d30, money: true }, { title: '31-60 days', value: (r) => r.aging.d60, money: true },
      { title: '61-90 days', value: (r) => r.aging.d90, money: true }, { title: '90+ days', value: (r) => r.aging.older, money: true },
      { title: 'Says paid (to check)', value: (r) => r.claimed, money: true }, { title: 'Last payment', value: (r) => r.last_payment },
    ],
  }]);
  const remind = (r: any) => {
    const lines = [`Dear ${r.firm},`, `Your balance with ${s.business?.name} is ${rupees(r.balance)}.`];
    if (r.overdue > 0) lines.push(`Overdue: ${rupees(r.overdue)}.`);
    if (s.business?.upi_id) lines.push(`Pay by UPI: ${s.business.upi_id}`);
    lines.push('Thank you.');
    window.open(waLink(r.phone, lines.join('\n')), '_blank', 'noopener');
  };
  return (
    <>
      <div class="stats">
        <div class="stat"><div class="label">To collect</div><div class="value">{money(total)}</div></div>
        <div class="stat"><div class="label">Overdue</div><div class="value">{money(overdue)}</div></div>
      </div>
      <div class="row between">
        <Chips value={only} onChange={setOnly} options={[['all', 'All'], ['overdue', 'Overdue']]} />
        <Download name="to-collect.xlsx" make={xlsx} />
      </div>
      <SearchBox value={q} onChange={setQ} placeholder="Search customer" />
      {!items.length ? <Empty icon="money" title="Nothing to collect" /> : (
        <div class="list">
          {items.map((r) => (
            <div class="item" key={r.id}>
              <div class="grow tap" onClick={() => go(`/customers/${r.id}`)}>
                <div class="bold ellipsis">{r.firm}</div>
                <div class="tiny muted">
                  {[r.city, r.overdue > 0 ? `overdue ${money(r.overdue)}` : '', r.aging.older > 0 ? `90+ days ${money(r.aging.older)}` : '',
                    r.claimed ? `says paid ${money(r.claimed)}` : '', r.last_payment ? `last paid ${dateLabel(r.last_payment)}` : ''].filter(Boolean).join(' · ')}
                </div>
              </div>
              <div class="right">
                <div class={'bold num' + (r.balance < 0 ? ' ok-text' : '')}>{r.balance < 0 ? 'Adv ' : ''}{money(Math.abs(r.balance))}</div>
                {r.phone && r.balance > 0 ? <button class="btn wa small" style="margin-top:4px" aria-label={`Remind ${r.firm}`} onClick={() => remind(r)}><Icon name="chat" size={16} /></button> : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

const MODE: Record<string, string> = { cash: 'Cash', upi: 'UPI', cheque: 'Cheque', bank: 'Bank', other: 'Other' };

function Payments({ d }: { d: any }) {
  const total = (d.modes as any[]).reduce((a, m) => a + m.total, 0);
  const xlsx = () => toXlsx([{
    name: 'Payments', rows: d.items as any[], cols: [
      { title: 'Date', value: (r) => r.date }, { title: 'Customer', value: (r) => r.firm, width: 30 }, { title: 'Mode', value: (r) => MODE[r.mode] ?? r.mode },
      { title: 'Reference', value: (r) => r.ref }, { title: 'Amount', value: (r) => r.amount, money: true }, { title: 'Entered by', value: (r) => r.by_name ?? '' },
    ],
  }]);
  if (!d.items.length) return <Empty icon="money" title="No payments in these dates" />;
  return (
    <>
      <div class="stats">
        <div class="stat"><div class="label">Received</div><div class="value">{money(total)}</div><div class="tiny muted">{plural(d.items.length, 'payment')}</div></div>
        {(d.modes as any[]).map((m) => <div class="stat" key={m.mode}><div class="label">{MODE[m.mode] ?? m.mode}</div><div class="value">{money(m.total)}</div></div>)}
      </div>
      <div class="row between"><div class="section-title">Payments</div><Download name={`payments-${d.from}-${d.to}.xlsx`} make={xlsx} /></div>
      <div class="list">
        {[...d.items].reverse().map((p: any) => (
          <div class="item tap" key={p.id} onClick={() => go(`/customers/${p.customer_id}`)}>
            <div class="grow"><div class="bold ellipsis">{p.firm}</div><div class="tiny muted">{dateLabel(p.date)} · {MODE[p.mode] ?? p.mode}{p.ref ? ` · ${p.ref}` : ''}</div></div>
            <div class="bold num">{money(p.amount)}</div>
          </div>
        ))}
      </div>
    </>
  );
}

function Stock({ d }: { d: any }) {
  const [q, setQ] = useState('');
  const items = (d.items as any[]).filter((r) => !q || `${r.name} ${r.company}`.toLowerCase().includes(q.toLowerCase()));
  const value = (d.items as any[]).reduce((a, r) => a + r.cost_value, 0);
  const atRate = (d.items as any[]).reduce((a, r) => a + r.stock * r.rate, 0);
  const xlsx = () => toXlsx([{
    name: 'Stock', rows: d.items as any[], cols: [
      { title: 'Medicine', value: (r) => r.name, width: 30 }, { title: 'Pack', value: (r) => r.pack }, { title: 'Company', value: (r) => r.company },
      { title: 'Rack', value: (r) => r.rack }, { title: 'Stock', value: (r) => r.stock }, { title: 'Reorder at', value: (r) => r.reorder_level },
      { title: 'Rate', value: (r) => r.rate, money: true }, { title: 'MRP', value: (r) => r.mrp, money: true },
      { title: 'Value at cost', value: (r) => r.cost_value, money: true }, { title: 'Value at rate', value: (r) => r.stock * r.rate, money: true },
    ],
  }]);
  return (
    <>
      <div class="stats">
        <div class="stat"><div class="label">Stock at cost</div><div class="value">{money(value)}</div><div class="tiny muted">not expired</div></div>
        <div class="stat"><div class="label">At selling rate</div><div class="value">{money(atRate)}</div><div class="tiny muted">{plural(d.items.length, 'medicine')}</div></div>
      </div>
      <div class="row between"><SearchBox value={q} onChange={setQ} placeholder="Search medicine" /><Download name="stock.xlsx" make={xlsx} /></div>
      {!items.length ? <Empty icon="box" title="No medicines" /> : (
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Medicine</th><th class="n">Stock</th><th class="n">Value</th></tr></thead>
            <tbody>
              {items.slice(0, 300).map((r) => (
                <tr key={r.id} class="tap" onClick={() => go(`/products/${r.id}`)}>
                  <td>{r.name} <span class="muted">{r.pack}</span></td>
                  <td class={'n' + (r.reorder_level && r.stock <= r.reorder_level ? ' danger-text' : '')}>{r.stock}</td>
                  <td class="n">{n(r.cost_value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {items.length > 300 ? <div class="tiny muted">Showing 300 of {items.length}. Search or download the Excel for all.</div> : null}
    </>
  );
}

function Expiry({ d, months }: { d: any; months: number }) {
  const items = d.items as any[];
  const value = items.reduce((a, r) => a + r.qty * r.cost, 0);
  const expired = items.filter((r) => r.expiry < d.today);
  const xlsx = () => toXlsx([{
    name: 'Expiry', rows: items, cols: [
      { title: 'Medicine', value: (r) => r.name, width: 30 }, { title: 'Pack', value: (r) => r.pack }, { title: 'Company', value: (r) => r.company },
      { title: 'Batch', value: (r) => r.batch }, { title: 'Expiry', value: (r) => expiryLabel(r.expiry) }, { title: 'Qty', value: (r) => r.qty },
      { title: 'Cost', value: (r) => r.cost, money: true }, { title: 'MRP', value: (r) => r.mrp, money: true }, { title: 'Value at cost', value: (r) => r.qty * r.cost, money: true },
    ],
  }]);
  if (!items.length) return <Empty icon="clock" title={months ? 'Nothing expiring' : 'Nothing expired'}>Batches with stock show here before they expire.</Empty>;
  return (
    <>
      <div class="stats">
        <div class="stat"><div class="label">Batches</div><div class="value">{items.length}</div><div class="tiny muted">{expired.length} already expired</div></div>
        <div class="stat"><div class="label">Value at cost</div><div class="value">{money(value)}</div></div>
      </div>
      <div class="row between"><div class="small muted">Send these back to the company or sell them first.</div><Download name="expiry.xlsx" make={xlsx} /></div>
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr><th>Medicine</th><th>Batch</th><th>Exp</th><th class="n">Qty</th></tr></thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id} class="tap" onClick={() => go(`/products/${r.product_id}`)}>
                <td>{r.name} <span class="muted">{r.pack}</span></td>
                <td>{r.batch}</td>
                <td class={r.expiry < d.today ? 'danger-text' : ''}>{expiryLabel(r.expiry)}</td>
                <td class="n">{r.qty}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
