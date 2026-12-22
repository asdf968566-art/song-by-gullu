// Reports: summary, day book, items, customers, GST (GSTR-1 / 3B figures), stock, udhaar, expenses. All to Excel.
import { useMemo, useState } from 'preact/hooks';
import {
  byCustomer, byDay, byExpense, byItem, dayBook, gstReport, modeName, stockValue, summary, totalDue, type Books,
} from '../../../src/shared/books';
import { addDays, financialYear, fyStart, istToday, monthStart, STATES } from '../../../src/shared/calc';
import { toXlsx, type Col } from '../lib/excel';
import { money, qtyText, shortDate, timeOf } from '../lib/format';
import { go } from '../lib/router';
import { isOwner, useBooks } from '../lib/store';
import { Chips, Empty, Field, Icon, TopBar, shareFile, useAction } from '../lib/ui';

type Tab = 'summary' | 'day' | 'items' | 'customers' | 'gst' | 'stock' | 'dues' | 'expenses';
type Range = 'today' | 'yesterday' | '7' | 'month' | 'lastmonth' | 'fy' | 'custom';

function rangeOf(r: Range, from: string, to: string): [string, string] {
  const t = istToday();
  switch (r) {
    case 'today': return [t, t];
    case 'yesterday': return [addDays(t, -1), addDays(t, -1)];
    case '7': return [addDays(t, -6), t];
    case 'month': return [monthStart(t), t];
    case 'lastmonth': {
      const end = addDays(monthStart(t), -1);
      return [monthStart(end), end];
    }
    case 'fy': return [fyStart(t), t];
    default: return [from || t, to || t];
  }
}

const rs = (paise: number) => Math.round(paise) / 100;

export function Reports({ tab: startTab }: { tab?: string }) {
  const b = useBooks();
  const owner = isOwner();
  const [tab, setTab] = useState<Tab>((startTab as Tab) || 'summary');
  const [range, setRange] = useState<Range>(startTab === 'day' ? 'today' : 'month');
  const [from, setFrom] = useState(istToday());
  const [to, setTo] = useState(istToday());
  const [day, setDay] = useState(istToday());
  const [f, t] = rangeOf(range, from, to);
  const { busy, run } = useAction();
  const tabs: [Tab, string][] = [
    ['summary', 'Summary'], ['day', 'Day book'], ['items', 'Items'], ['customers', 'Customers'],
    ...(b.settings.gstMode !== 'none' ? [['gst', 'GST'] as [Tab, string]] : []),
    ['stock', 'Stock'], ['dues', 'Udhaar'], ['expenses', 'Expenses'],
  ];
  const usesRange = !['day', 'stock', 'dues'].includes(tab);
  const exportIt = () => run(async () => {
    const blob = await exportReport(b, tab, f, t, day, owner);
    await shareFile(blob, `Galla-${tab}-${tab === 'day' ? day : f + '_' + t}.xlsx`, 'Report');
  });
  return (
    <>
      <TopBar title="Reports" sub={usesRange ? (f === t ? shortDate(f) : `${shortDate(f)} – ${shortDate(t)}`) : undefined} backTo="/more"
        actions={<button aria-label="Download Excel" disabled={busy} onClick={exportIt}><Icon name="download" /></button>} />
      <div class="page">
        <Chips value={tab} onChange={setTab} options={tabs} />
        {usesRange ? (
          <>
            <Chips value={range} onChange={setRange} options={[['today', 'Today'], ['yesterday', 'Yesterday'], ['7', '7 days'], ['month', 'This month'], ['lastmonth', 'Last month'], ['fy', `FY ${financialYear(istToday())}`], ['custom', 'Dates']]} />
            {range === 'custom' ? (
              <div class="grid2">
                <Field label="From" type="date" value={from} onChange={setFrom} max={istToday()} />
                <Field label="To" type="date" value={to} onChange={setTo} max={istToday()} />
              </div>
            ) : null}
          </>
        ) : null}
        {tab === 'day' ? <Field label="Date" type="date" value={day} onChange={setDay} max={istToday()} /> : null}
        {tab === 'summary' ? <SummaryView b={b} f={f} t={t} owner={owner} /> : null}
        {tab === 'day' ? <DayBookView b={b} day={day} /> : null}
        {tab === 'items' ? <ItemsView b={b} f={f} t={t} owner={owner} /> : null}
        {tab === 'customers' ? <CustomersView b={b} f={f} t={t} /> : null}
        {tab === 'gst' ? <GstView b={b} f={f} t={t} /> : null}
        {tab === 'stock' ? <StockView b={b} owner={owner} /> : null}
        {tab === 'dues' ? <DuesView b={b} /> : null}
        {tab === 'expenses' ? <ExpenseView b={b} f={f} t={t} /> : null}
        <button class="btn outline" disabled={busy} onClick={exportIt}><Icon name="download" /> Download Excel</button>
      </div>
    </>
  );
}

function SummaryView({ b, f, t, owner }: { b: Books; f: string; t: string; owner: boolean }) {
  const s = useMemo(() => summary(b, f, t), [b, f, t]);
  const days = useMemo(() => byDay(b, f, t), [b, f, t]);
  const max = Math.max(1, ...days.map((d) => d.sales));
  return (
    <>
      <div class="stats">
        <div class="stat"><div class="label">Sales</div><div class="value">{money(s.sales - s.returns)}</div><div class="tiny muted">{s.bills} bills</div></div>
        {owner ? <div class="stat"><div class="label">Gross profit</div><div class="value">{money(s.profit)}</div></div> : null}
        {owner ? <div class="stat"><div class="label">Net profit</div><div class={'value ' + (s.netProfit < 0 ? 'danger-text' : 'ok-text')}>{money(s.netProfit)}</div><div class="tiny muted">after expenses</div></div> : null}
        <div class="stat"><div class="label">Expenses</div><div class="value">{money(s.expenses)}</div></div>
        <div class="stat"><div class="label">Purchases</div><div class="value">{money(s.purchases)}</div></div>
        <div class="stat"><div class="label">Udhaar received</div><div class="value">{money(s.received)}</div></div>
      </div>
      <div class="card">
        <div class="bold small" style="margin-bottom:6px">Sales by payment</div>
        <div class="kv">
          {Object.entries(s.byMode).sort((a, c) => c[1] - a[1]).map(([m, v]) => <><span key={m}>{modeName(m)}</span><span>{money(v)}</span></>)}
          {s.returns ? <><span>Returns</span><span>−{money(s.returns)}</span></> : null}
          {s.discount ? <><span>Discounts given</span><span>{money(s.discount)}</span></> : null}
          {s.tax ? <><span>GST collected</span><span>{money(s.tax)}</span></> : null}
          <span>Cash in</span><span>{money(s.cashIn)}</span>
          <span>Cash out</span><span>{money(s.cashOut)}</span>
          <span class="bold">Cash in hand (change)</span><span class="bold">{money(s.cashIn - s.cashOut)}</span>
        </div>
      </div>
      {days.length > 1 ? (
        <div class="card">
          <div class="bold small">Sales by day</div>
          <div class="bars">
            {[...days].reverse().slice(-31).map((d) => (
              <div class="bar" key={d.date} title={`${shortDate(d.date)}: ${money(d.sales)}`}>
                <div class={'fill' + (d.sales ? '' : ' zero')} style={`height:${Math.max(3, (d.sales / max) * 100)}%`} />
                <span class="lbl">{d.date.slice(8)}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {days.length ? (
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Date</th><th class="n">Bills</th><th class="n">Sales</th>{owner ? <th class="n">Profit</th> : null}<th class="n">Expenses</th></tr></thead>
            <tbody>{days.map((d) => <tr key={d.date}><td>{shortDate(d.date)}</td><td class="n">{d.bills}</td><td class="n">{money(d.sales)}</td>{owner ? <td class="n">{money(d.profit)}</td> : null}<td class="n">{money(d.expenses)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : <Empty icon="chart" title="No sales in these dates" />}
    </>
  );
}

function DayBookView({ b, day }: { b: Books; day: string }) {
  const rows = useMemo(() => dayBook(b, day), [b, day]);
  const byMode = new Map<string, { in: number; out: number }>();
  for (const r of rows) {
    const m = byMode.get(r.mode) ?? { in: 0, out: 0 };
    m.in += r.inAmt;
    m.out += r.outAmt;
    byMode.set(r.mode, m);
  }
  return (
    <>
      <div class="card">
        <div class="kv">
          {[...byMode.entries()].map(([m, v]) => <><span key={m}>{modeName(m)}</span><span>{m === 'credit' ? money(v.in) : `+${money(v.in)} / −${money(v.out)} = ${money(v.in - v.out)}`}</span></>)}
        </div>
        {!rows.length ? <p class="small muted">Nothing on this day.</p> : null}
      </div>
      {rows.length ? (
        <div class="list">
          {rows.map((r, k) => (
            <div class="item tap" key={k} onClick={() => go(r.what.startsWith('Bill') ? `/bills/${r.refId}` : r.what.startsWith('Return') ? `/returns/${r.refId}` : r.what === 'Purchase' ? `/purchases/${r.refId}` : r.what.startsWith('Pa') || r.what.startsWith('Money') ? `/payments/${r.refId}` : '/expenses')}>
              <div class="grow">
                <div>{r.what} <span class="muted small">{r.ref}</span></div>
                <div class="tiny muted">{timeOf(r.time)} · {modeName(r.mode)}</div>
              </div>
              <div class={'num bold ' + (r.outAmt ? 'danger-text' : r.mode === 'credit' ? 'warn-text' : 'ok-text')}>{r.outAmt ? '−' + money(r.outAmt) : '+' + money(r.inAmt)}</div>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

function ItemsView({ b, f, t, owner }: { b: Books; f: string; t: string; owner: boolean }) {
  const rows = useMemo(() => byItem(b, f, t), [b, f, t]);
  if (!rows.length) return <Empty icon="box" title="No items sold in these dates" />;
  return (
    <div class="table-wrap">
      <table class="tbl">
        <thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Sales</th>{owner ? <th class="n">Profit</th> : null}</tr></thead>
        <tbody>
          {rows.slice(0, 500).map((r) => <tr key={r.key}><td class="wrap">{r.name}</td><td class="n">{qtyText(r.qty)} {r.unit}</td><td class="n">{money(r.amount)}</td>{owner ? <td class="n">{money(r.profit)}</td> : null}</tr>)}
          <tr class="total"><td>Total</td><td /><td class="n">{money(rows.reduce((a, r) => a + r.amount, 0))}</td>{owner ? <td class="n">{money(rows.reduce((a, r) => a + r.profit, 0))}</td> : null}</tr>
        </tbody>
      </table>
    </div>
  );
}

function CustomersView({ b, f, t }: { b: Books; f: string; t: string }) {
  const rows = useMemo(() => byCustomer(b, f, t), [b, f, t]);
  if (!rows.length) return <Empty icon="users" title="No sales in these dates" />;
  return (
    <div class="list">
      {rows.slice(0, 300).map((r) => (
        <div class={'item' + (r.id ? ' tap' : '')} key={r.id || 'walkin'} onClick={() => r.id && go(`/customers/${r.id}`)}>
          <div class="grow"><div class="bold">{r.name}</div><div class="tiny muted">{r.bills} bills{r.phone ? ' · ' + r.phone : ''}</div></div>
          <div class="right"><div class="bold num">{money(r.amount)}</div>{r.id ? <div class="tiny muted">Khata {money(b.custBal.get(r.id) ?? 0)}</div> : null}</div>
        </div>
      ))}
    </div>
  );
}

function GstView({ b, f, t }: { b: Books; f: string; t: string }) {
  const g = useMemo(() => gstReport(b, f, t), [b, f, t]);
  const comp = b.settings.gstMode === 'composition';
  const outTax = g.out.cgst + g.out.sgst + g.out.igst;
  return (
    <>
      {comp ? <div class="note">Composition scheme: your sales total for CMP-08 is {money(summary(b, f, t).sales - summary(b, f, t).returns)}.</div> : null}
      <div class="stats">
        <div class="stat"><div class="label">Taxable sales</div><div class="value">{money(g.out.taxable)}</div></div>
        <div class="stat"><div class="label">GST on sales</div><div class="value">{money(outTax)}</div></div>
        <div class="stat"><div class="label">GST on purchases (ITC)</div><div class="value">{money(g.inTax)}</div></div>
        <div class="stat"><div class="label">GST to pay</div><div class="value">{money(Math.max(0, outTax - g.inTax))}</div></div>
      </div>
      <div class="section-title">By rate (GSTR-3B 3.1)</div>
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr><th>Rate</th><th class="n">Taxable</th><th class="n">CGST</th><th class="n">SGST</th><th class="n">IGST</th></tr></thead>
          <tbody>
            {g.rates.map((r) => <tr key={r.rate}><td>{r.rate}%</td><td class="n">{money(r.taxable)}</td><td class="n">{money(r.cgst)}</td><td class="n">{money(r.sgst)}</td><td class="n">{money(r.igst)}</td></tr>)}
            <tr class="total"><td>Total</td><td class="n">{money(g.out.taxable)}</td><td class="n">{money(g.out.cgst)}</td><td class="n">{money(g.out.sgst)}</td><td class="n">{money(g.out.igst)}</td></tr>
          </tbody>
        </table>
      </div>
      <div class="section-title">B2B bills (customers with GSTIN): {new Set(g.b2b.map((r) => r.no)).size}</div>
      {g.b2b.length ? (
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Bill</th><th>Date</th><th>GSTIN</th><th class="n">Rate</th><th class="n">Taxable</th><th class="n">Tax</th></tr></thead>
            <tbody>{g.b2b.map((r, k) => <tr key={k}><td>{r.no}</td><td>{shortDate(r.date)}</td><td>{r.gstin}</td><td class="n">{r.rate}%</td><td class="n">{money(r.taxable)}</td><td class="n">{money(r.cgst + r.sgst + r.igst)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : <p class="small muted">None.</p>}
      <div class="section-title">HSN summary</div>
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr><th>HSN</th><th>Item</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Taxable</th><th class="n">Tax</th></tr></thead>
          <tbody>{g.hsn.map((r, k) => <tr key={k}><td>{r.hsn || '—'}</td><td class="wrap">{r.name}</td><td class="n">{qtyText(r.qty)}</td><td class="n">{r.rate}%</td><td class="n">{money(r.taxable)}</td><td class="n">{money(r.cgst + r.sgst + r.igst)}</td></tr>)}</tbody>
        </table>
      </div>
      {g.notes.length ? <p class="small muted">{g.notes.length} credit note rows (returns) are in the Excel file.</p> : null}
      <p class="small muted">Download Excel for GSTR-1 sheets (B2B, B2CS, HSN, credit notes) and purchase ITC. Check with your CA before filing.</p>
    </>
  );
}

function StockView({ b, owner }: { b: Books; owner: boolean }) {
  const v = stockValue(b);
  const [q, setQ] = useState('');
  const rows = b.items.filter((i) => !i.noStock && (!q || i.name.toLowerCase().includes(q.toLowerCase())));
  return (
    <>
      <div class="stats">
        <div class="stat"><div class="label">Items in stock</div><div class="value">{v.count}</div></div>
        {owner ? <div class="stat"><div class="label">Stock value (cost)</div><div class="value">{money(v.cost)}</div></div> : null}
        <div class="stat"><div class="label">Stock value (sale)</div><div class="value">{money(v.sale)}</div></div>
      </div>
      <Field label="Find" value={q} onChange={setQ} placeholder="Item name" />
      <div class="table-wrap">
        <table class="tbl">
          <thead><tr><th>Item</th><th class="n">Stock</th>{owner ? <th class="n">Value (cost)</th> : null}</tr></thead>
          <tbody>{rows.slice(0, 500).map((i) => {
            const st = b.stock.get(i.id) ?? 0;
            return <tr key={i.id} onClick={() => go(`/items/${i.id}`)}><td class="wrap">{i.name}</td><td class={'n' + (st <= i.lowAt ? ' danger-text' : '')}>{qtyText(st)} {i.unit}</td>{owner ? <td class="n">{money(Math.round(Math.max(0, st) * i.cost))}</td> : null}</tr>;
          })}</tbody>
        </table>
      </div>
    </>
  );
}

function DuesView({ b }: { b: Books }) {
  const cust = b.customers.map((c) => ({ c, v: b.custBal.get(c.id) ?? 0 })).filter((r) => r.v > 0).sort((a, c) => c.v - a.v);
  const supp = b.suppliers.map((c) => ({ c, v: b.suppBal.get(c.id) ?? 0 })).filter((r) => r.v > 0).sort((a, c) => c.v - a.v);
  return (
    <>
      <div class="stats">
        <div class="stat"><div class="label">Customers owe you</div><div class="value danger-text">{money(totalDue(b.custBal))}</div></div>
        <div class="stat"><div class="label">You owe suppliers</div><div class="value">{money(totalDue(b.suppBal))}</div></div>
      </div>
      {cust.length ? <div class="list">{cust.map(({ c, v }) => <div class="item tap" key={c.id} onClick={() => go(`/customers/${c.id}`)}><div class="grow"><div class="bold">{c.name}</div><div class="tiny muted">{c.phone}</div></div><div class="bold num danger-text">{money(v)}</div></div>)}</div> : <p class="small muted">No customer udhaar.</p>}
      {supp.length ? (
        <>
          <div class="section-title">Suppliers</div>
          <div class="list">{supp.map(({ c, v }) => <div class="item tap" key={c.id} onClick={() => go(`/suppliers/${c.id}`)}><div class="grow bold">{c.name}</div><div class="bold num">{money(v)}</div></div>)}</div>
        </>
      ) : null}
    </>
  );
}

function ExpenseView({ b, f, t }: { b: Books; f: string; t: string }) {
  const rows = useMemo(() => byExpense(b, f, t), [b, f, t]);
  const total = rows.reduce((a, r) => a + r.amount, 0);
  if (!rows.length) return <Empty icon="wallet" title="No expenses in these dates"><a href="#/expenses">Add expense</a></Empty>;
  return (
    <div class="card">
      {rows.map((r) => (
        <div class="barrow" key={r.category}>
          <div class="row between small"><span>{r.category} <span class="muted">· {r.count}</span></span><span class="bold">{money(r.amount)}</span></div>
          <div class="hbar"><div style={`width:${Math.max(3, (r.amount / rows[0].amount) * 100)}%`} /></div>
        </div>
      ))}
      <div class="divider" />
      <div class="row between bold"><span>Total</span><span>{money(total)}</span></div>
    </div>
  );
}

// ---- Excel ----

async function exportReport(b: Books, tab: Tab, f: string, t: string, day: string, owner: boolean): Promise<Blob> {
  const stateName = (code: string) => (code ? `${code}-${STATES[code] ?? ''}` : '');
  if (tab === 'summary') {
    const s = summary(b, f, t);
    const lines: [string, number][] = [
      ['Bills', s.bills], ['Sales', rs(s.sales)], ['Returns', rs(s.returns)], ['Net sales', rs(s.sales - s.returns)],
      ['Discounts', rs(s.discount)], ['GST collected', rs(s.tax)],
      ...Object.entries(s.byMode).map(([m, v]) => [`Sales by ${modeName(m)}`, rs(v)] as [string, number]),
      ['Udhaar received', rs(s.received)], ['Purchases', rs(s.purchases)], ['Paid to suppliers', rs(s.supplierPaid)],
      ['Expenses', rs(s.expenses)], ['Cash in', rs(s.cashIn)], ['Cash out', rs(s.cashOut)],
      ...(owner ? [['Gross profit', rs(s.profit)], ['Net profit', rs(s.netProfit)]] as [string, number][] : []),
    ];
    const days = byDay(b, f, t);
    return toXlsx([
      { name: 'Summary', rows: lines, cols: [{ title: `${f} to ${t}`, value: (r) => r[0], width: 28 }, { title: 'Amount', value: (r) => r[1] }] },
      { name: 'By day', rows: days, cols: [{ title: 'Date', value: (r) => r.date }, { title: 'Bills', value: (r) => r.bills }, { title: 'Sales', value: (r) => rs(r.sales) }, ...(owner ? [{ title: 'Profit', value: (r: typeof days[0]) => rs(r.profit) }] : []), { title: 'Expenses', value: (r) => rs(r.expenses) }] },
      { name: 'Bills', rows: b.bills.filter((x) => x.date >= f && x.date <= t), cols: billCols() },
    ]);
  }
  if (tab === 'day') {
    return toXlsx([{ name: 'Day book', rows: dayBook(b, day), cols: [
      { title: 'Time', value: (r) => timeOf(r.time) }, { title: 'What', value: (r) => r.what, width: 22 }, { title: 'Party / note', value: (r) => r.ref, width: 22 },
      { title: 'Mode', value: (r) => modeName(r.mode) }, { title: 'In', value: (r) => rs(r.inAmt) }, { title: 'Out', value: (r) => rs(r.outAmt) },
    ] }]);
  }
  if (tab === 'items') {
    return toXlsx([{ name: 'Items sold', rows: byItem(b, f, t), cols: [
      { title: 'Item', value: (r) => r.name, width: 30 }, { title: 'Qty', value: (r) => r.qty }, { title: 'Unit', value: (r) => r.unit },
      { title: 'Sales', value: (r) => rs(r.amount) }, ...(owner ? [{ title: 'Profit', value: (r: { profit: number }) => rs(r.profit) }] : []),
    ] }]);
  }
  if (tab === 'customers') {
    return toXlsx([{ name: 'Customers', rows: byCustomer(b, f, t), cols: [
      { title: 'Customer', value: (r) => r.name, width: 26 }, { title: 'Phone', value: (r) => r.phone }, { title: 'Bills', value: (r) => r.bills },
      { title: 'Sales', value: (r) => rs(r.amount) }, { title: 'Khata now', value: (r) => (r.id ? rs(b.custBal.get(r.id) ?? 0) : '') },
    ] }]);
  }
  if (tab === 'gst') {
    const g = gstReport(b, f, t);
    type Row = typeof g.b2b[0];
    const b2bCols: Col<Row>[] = [
      { title: 'GSTIN of recipient', value: (r) => r.gstin, width: 18 }, { title: 'Receiver name', value: (r) => r.party, width: 22 },
      { title: 'Invoice number', value: (r) => r.no }, { title: 'Invoice date', value: (r) => r.date }, { title: 'Invoice value', value: (r) => rs(r.total) },
      { title: 'Place of supply', value: (r) => stateName(r.state) }, { title: 'Rate', value: (r) => r.rate }, { title: 'Taxable value', value: (r) => rs(r.taxable) },
      { title: 'IGST', value: (r) => rs(r.igst) }, { title: 'CGST', value: (r) => rs(r.cgst) }, { title: 'SGST', value: (r) => rs(r.sgst) },
    ];
    return toXlsx([
      { name: 'Summary', rows: g.rates, cols: [{ title: 'Rate %', value: (r) => r.rate }, { title: 'Taxable', value: (r) => rs(r.taxable) }, { title: 'CGST', value: (r) => rs(r.cgst) }, { title: 'SGST', value: (r) => rs(r.sgst) }, { title: 'IGST', value: (r) => rs(r.igst) }] },
      { name: 'b2b', rows: g.b2b, cols: b2bCols },
      { name: 'b2cs', rows: g.b2cs, cols: [{ title: 'Type', value: () => 'OE' }, { title: 'Place of supply', value: (r) => stateName(r.state) }, { title: 'Rate', value: (r) => r.rate }, { title: 'Taxable value', value: (r) => rs(r.taxable) }, { title: 'IGST', value: (r) => rs(r.igst) }, { title: 'CGST', value: (r) => rs(r.cgst) }, { title: 'SGST', value: (r) => rs(r.sgst) }] },
      { name: 'cdnr (returns)', rows: g.notes, cols: b2bCols.map((c) => ({ ...c, title: c.title.replace('Invoice', 'Note') })) },
      { name: 'hsn', rows: g.hsn, cols: [{ title: 'HSN', value: (r) => r.hsn }, { title: 'Description', value: (r) => r.name, width: 26 }, { title: 'UQC', value: (r) => r.unit.toUpperCase() }, { title: 'Total quantity', value: (r) => r.qty }, { title: 'Total value', value: (r) => rs(r.total) }, { title: 'Rate', value: (r) => r.rate }, { title: 'Taxable value', value: (r) => rs(r.taxable) }, { title: 'IGST', value: (r) => rs(r.igst) }, { title: 'CGST', value: (r) => rs(r.cgst) }, { title: 'SGST', value: (r) => rs(r.sgst) }] },
      { name: 'Purchases ITC', rows: g.itc, cols: [{ title: 'Date', value: (r) => r.date }, { title: 'Supplier', value: (r) => r.supplier, width: 22 }, { title: 'GSTIN', value: (r) => r.gstin, width: 18 }, { title: 'Bill no.', value: (r) => r.billNo }, { title: 'Taxable', value: (r) => rs(r.taxable) }, { title: 'GST', value: (r) => rs(r.tax) }, { title: 'Total', value: (r) => rs(r.total) }] },
    ]);
  }
  if (tab === 'stock') {
    return toXlsx([{ name: 'Stock', rows: b.items.filter((i) => !i.noStock), cols: [
      { title: 'Item', value: (i) => i.name, width: 30 }, { title: 'Barcode', value: (i) => i.code }, { title: 'Category', value: (i) => i.category },
      { title: 'Stock', value: (i) => b.stock.get(i.id) ?? 0 }, { title: 'Unit', value: (i) => i.unit },
      ...(owner ? [{ title: 'Cost', value: (i: { cost: number }) => rs(i.cost) }] : []), { title: 'Sale price', value: (i) => rs(i.price) },
      ...(owner ? [{ title: 'Value at cost', value: (i: { id: string; cost: number }) => rs(Math.round(Math.max(0, b.stock.get(i.id) ?? 0) * i.cost)) }] : []),
    ] }]);
  }
  if (tab === 'dues') {
    return toXlsx([
      { name: 'Customers', rows: b.customers, cols: [{ title: 'Customer', value: (c) => c.name, width: 26 }, { title: 'Phone', value: (c) => c.phone }, { title: 'Balance', value: (c) => rs(b.custBal.get(c.id) ?? 0) }] },
      { name: 'Suppliers', rows: b.suppliers, cols: [{ title: 'Supplier', value: (c) => c.name, width: 26 }, { title: 'Phone', value: (c) => c.phone }, { title: 'Balance', value: (c) => rs(b.suppBal.get(c.id) ?? 0) }] },
    ]);
  }
  return toXlsx([
    { name: 'By category', rows: byExpense(b, f, t), cols: [{ title: 'Category', value: (r) => r.category, width: 22 }, { title: 'Entries', value: (r) => r.count }, { title: 'Amount', value: (r) => rs(r.amount) }] },
    { name: 'Expenses', rows: b.expenses.filter((e) => !e.cancelled && e.date >= f && e.date <= t), cols: [{ title: 'Date', value: (e) => e.date }, { title: 'Category', value: (e) => e.category }, { title: 'Amount', value: (e) => rs(e.amount) }, { title: 'Mode', value: (e) => modeName(e.mode) }, { title: 'Note', value: (e) => e.note, width: 26 }] },
  ]);
}

function billCols(): Col<import('../../../src/shared/types').Bill>[] {
  return [
    { title: 'Bill no.', value: (x) => x.no }, { title: 'Date', value: (x) => x.date }, { title: 'Time', value: (x) => timeOf(x.time) },
    { title: 'Customer', value: (x) => x.party, width: 22 }, { title: 'Phone', value: (x) => x.phone }, { title: 'Items', value: (x) => x.lines.length },
    { title: 'Taxable', value: (x) => rs(x.totals.taxable) }, { title: 'GST', value: (x) => rs(x.totals.tax) }, { title: 'Total', value: (x) => rs(x.totals.total) },
    { title: 'Paid', value: (x) => x.pays.map((p) => `${modeName(p.mode)} ${p.amount / 100}`).join(', '), width: 20 }, { title: 'Udhaar', value: (x) => rs(x.credit) },
    { title: 'Status', value: (x) => (x.cancelled ? 'Cancelled' : '') }, { title: 'By', value: (x) => x.by ?? '' },
  ];
}
