// Bills: the list, one bill (print, share, WhatsApp, edit, return, cancel), returns (credit notes).
import { useMemo, useState } from 'preact/hooks';
import { billProfit, istToday, lineCalc, matches, newId, paid } from '../../../src/shared/calc';
import { modeName, nextNumber, partyLedger } from '../../../src/shared/books';
import { billText } from '../../../src/shared/receipt';
import { PAY_MODES, type Bill, type Line, type PayMode, type Return } from '../../../src/shared/types';
import { dateLabel, money, plural, qtyText, shortDate, timeOf, toQty, waLink } from '../lib/format';
import { billPdf } from '../lib/pdf';
import { billUpi, printBill, printerPrefs, receiptPng } from '../lib/print';
import { go } from '../lib/router';
import { getBooks, isOwner, save, series, useBooks } from '../lib/store';
import { Badge, Chips, Empty, Field, Icon, SearchBox, Select, Sheet, TopBar, ask, shareFile, toast, useAction } from '../lib/ui';

type Range = 'today' | 'yesterday' | 'week' | 'month' | 'all';

function rangeFrom(r: Range): [string, string] {
  const t = istToday();
  const d = (n: number) => new Date(Date.parse(t + 'T00:00:00Z') - n * 86400_000).toISOString().slice(0, 10);
  if (r === 'today') return [t, t];
  if (r === 'yesterday') return [d(1), d(1)];
  if (r === 'week') return [d(6), t];
  if (r === 'month') return [t.slice(0, 8) + '01', t];
  return ['0000', '9999'];
}

export function BillList() {
  const b = useBooks();
  const [q, setQ] = useState('');
  const [range, setRange] = useState<Range>('today');
  const [show, setShow] = useState<'bills' | 'returns'>('bills');
  const [from, to] = rangeFrom(range);
  const list = useMemo(() => {
    const src = show === 'bills' ? b.bills : b.returns;
    return (src as (Bill | Return)[]).filter((x) => x.date >= from && x.date <= to && (!q || matches(`${x.no} ${x.party} ${(x as Bill).phone ?? ''} ${x.lines.map((l) => l.name).join(' ')}`, q)));
  }, [b, q, range, show]);
  const total = list.filter((x) => !x.cancelled).reduce((a, x) => a + x.totals.total, 0);
  return (
    <>
      <TopBar title="Bills" backTo="/" actions={<button aria-label="New bill" onClick={() => go('/sell')}><Icon name="plus" /></button>} />
      <div class="page">
        <SearchBox value={q} onChange={setQ} placeholder="Bill no., customer, phone or item" />
        <Chips value={range} onChange={setRange} options={[['today', 'Today'], ['yesterday', 'Yesterday'], ['week', '7 days'], ['month', 'This month'], ['all', 'All']]} />
        {b.returns.length ? <div class="seg"><button class={show === 'bills' ? 'on' : ''} onClick={() => setShow('bills')}>Bills</button><button class={show === 'returns' ? 'on' : ''} onClick={() => setShow('returns')}>Returns</button></div> : null}
        <div class="row between small muted"><span>{plural(list.length, show === 'bills' ? 'bill' : 'return')}</span><span class="bold">{money(total)}</span></div>
        {list.length ? (
          <div class="list">
            {list.slice(0, 300).map((x) => <BillRow key={x.id} x={x} />)}
          </div>
        ) : <Empty icon="receipt" title={show === 'bills' ? 'No bills here' : 'No returns here'}>{show === 'bills' ? <a href="#/sell">Make a bill</a> : null}</Empty>}
        {list.length > 300 ? <p class="small muted center">Showing the newest 300. Search to find older ones.</p> : null}
      </div>
    </>
  );
}

export function BillRow({ x }: { x: Bill | Return }) {
  const isBill = x.kind === 'bill';
  const credit = isBill ? (x as Bill).credit : 0;
  return (
    <div class="item tap" onClick={() => go(`/${isBill ? 'bills' : 'returns'}/${x.id}`)}>
      <div class="grow">
        <div class="row">
          <span class="bold">{x.no}</span>
          <span class="muted small ellipsis">{x.party || (isBill ? 'Walk-in' : '')}</span>
        </div>
        <div class="tiny muted">{shortDate(x.date)}, {timeOf(x.time)} · {plural(x.lines.length, 'item')}{isBill ? ' · ' + (x as Bill).pays.map((p) => modeName(p.mode)).join(' + ') : ''}</div>
      </div>
      <div class="right">
        <div class={'bold num' + (x.cancelled ? ' strike' : '')}>{isBill ? '' : '−'}{money(x.totals.total)}</div>
        {x.cancelled ? <Badge tone="danger">Cancelled</Badge> : credit ? <Badge tone="warn">Udhaar {money(credit)}</Badge> : null}
      </div>
    </div>
  );
}

export function BillView({ id, fresh }: { id: string; fresh?: boolean }) {
  const b = useBooks();
  const x = b.byId.get(id) as Bill | undefined;
  const { busy, run } = useAction();
  const [more, setMore] = useState(false);
  if (!x || x.deleted) return <><TopBar title="Bill" backTo="/bills" /><Empty icon="receipt" title="Bill not found" /></>;
  const s = b.settings;
  const balance = x.customerId ? b.custBal.get(x.customerId) ?? 0 : 0;
  const owner = isOwner();
  const returned = b.returns.filter((r) => r.billId === x.id && !r.cancelled);
  const doPrint = () => run(() => printBill(x, s, balance));
  const share = async (kind: 'png' | 'pdf') => run(async () => {
    const blob = kind === 'png' ? await receiptPng(x, s, balance) : await billPdf(x, s, balance);
    await shareFile(blob, `Bill-${x.no.replace(/[^\w-]/g, '_')}.${kind}`, `Bill ${x.no}`);
  });
  const whatsapp = () => {
    const text = billText(x, s, balance, billUpi(x, s, balance));
    window.open(x.phone ? waLink(x.phone, text) : `https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  };
  const cancel = async () => {
    if (!(await ask(`Cancel bill ${x.no}?`, 'Stock goes back and any udhaar comes off the khata. The bill stays in the list as cancelled.', 'Cancel bill', true))) return;
    await save({ ...x, cancelled: true });
    toast('Bill cancelled');
  };
  const restoreBill = async () => {
    await save({ ...x, cancelled: false });
    toast('Bill is back');
  };
  const got = paid(x);
  const gst = s.gstMode === 'regular';
  return (
    <>
      <TopBar title={`Bill ${x.no}`} sub={`${dateLabel(x.date)}, ${timeOf(x.time)}${x.by ? ' · by ' + x.by : ''}`} backTo="/bills"
        actions={<button aria-label="More" onClick={() => setMore(true)}><Icon name="more" /></button>} />
      <div class="page">
        {fresh ? <div class="note ok row between"><span>Bill saved.</span><a href="#/sell" class="bold">New bill →</a></div> : null}
        {x.cancelled ? <div class="error">This bill is cancelled.</div> : null}
        <div class="btn-row">
          <button class="btn" disabled={busy} onClick={doPrint}><Icon name="printer" /> Print</button>
          <button class="btn wa" onClick={whatsapp}><Icon name="chat" /> WhatsApp</button>
        </div>
        <div class="card">
          <div class="row between">
            <div>
              <div class="bold">{x.party || 'Walk-in customer'}</div>
              <div class="tiny muted">{[x.phone, x.gstin && 'GSTIN ' + x.gstin].filter(Boolean).join(' · ')}</div>
            </div>
            {x.customerId ? <a class="btn small ghost" href={`#/customers/${x.customerId}`}>Khata</a> : null}
          </div>
          <div class="divider" />
          {x.lines.map((l, i) => {
            const value = Math.round(l.qty * l.price) - (l.disc || 0);
            return (
              <div class="row between billline" key={i}>
                <div class="grow">
                  <div>{l.name}</div>
                  <div class="tiny muted">{qtyText(l.qty)} {l.unit} × {money(l.price)}{l.disc ? ` − ${money(l.disc)}` : ''}{gst && l.gst ? ` · GST ${l.gst}%` : ''}</div>
                </div>
                <div class="num">{money(value)}</div>
              </div>
            );
          })}
          <div class="divider" />
          <div class="kv">
            {x.billDisc ? <><span>Discount</span><span>−{money(x.billDisc)}</span></> : null}
            {gst ? <><span>Taxable</span><span>{money(x.totals.taxable)}</span></> : null}
            {gst && x.totals.tax ? (x.interstate ? <><span>IGST</span><span>{money(x.totals.igst)}</span></> : <><span>CGST / SGST</span><span>{money(x.totals.cgst)} / {money(x.totals.sgst)}</span></>) : null}
            {x.totals.roundOff ? <><span>Round off</span><span>{money(x.totals.roundOff)}</span></> : null}
            <span class="bold">Total</span><span class="bold big-num">{money(x.totals.total)}</span>
            {x.pays.map((p, i) => <><span key={'p' + i}>Paid · {modeName(p.mode)}</span><span>{money(p.amount)}</span></>)}
            {x.given && x.given > got ? <><span>Change given</span><span>{money(x.given - got)}</span></> : null}
            {x.credit ? <><span class="warn-text">Udhaar</span><span class="warn-text bold">{money(x.credit)}</span></> : null}
            {x.customerId ? <><span>Khata now</span><span>{money(balance)}</span></> : null}
            {owner ? <><span>Profit</span><span>{money(billProfit(x))}</span></> : null}
          </div>
          {x.note ? <p class="small muted" style="margin-top:8px">Note: {x.note}</p> : null}
        </div>
        {returned.length ? (
          <div class="card flat">
            <div class="bold small">Returns on this bill</div>
            {returned.map((r) => <a key={r.id} class="row between small" href={`#/returns/${r.id}`}><span>{r.no} · {shortDate(r.date)}</span><span>−{money(r.totals.total)}</span></a>)}
          </div>
        ) : null}
        <div class="btn-row">
          <button class="btn outline" onClick={() => share('png')}><Icon name="share" /> Picture</button>
          <button class="btn outline" onClick={() => share('pdf')}><Icon name="file" /> PDF</button>
        </div>
      </div>
      {more ? (
        <Sheet title={`Bill ${x.no}`} onClose={() => setMore(false)}>
          <div class="list flat">
            {!x.cancelled && (owner || x.date === istToday()) ? <MenuRow icon="edit" text="Edit bill" onClick={() => go(`/sell?edit=${x.id}`)} /> : null}
            {!x.cancelled ? <MenuRow icon="undo" text="Return items" onClick={() => go(`/bills/${x.id}/return`)} /> : null}
            <MenuRow icon="copy" text="Bill again (same items)" onClick={() => {
              localStorage.setItem('galla-cart', JSON.stringify({ lines: x.lines.map((l) => ({ ...l, key: newId() })), customerId: x.customerId, party: x.party, phone: x.phone, billDisc: 0, note: '' }));
              go('/sell');
            }} />
            {printerPrefs().way !== 'system' ? <MenuRow icon="printer" text="Print with phone's print (A4 / PDF)" onClick={() => printBill(x, { ...s, paper: 'a4' }, balance, 'system')} /> : null}
            {owner && !x.cancelled ? <MenuRow icon="x" text="Cancel bill" danger onClick={cancel} /> : null}
            {owner && x.cancelled ? <MenuRow icon="undo" text="Undo cancel" onClick={restoreBill} /> : null}
          </div>
        </Sheet>
      ) : null}
    </>
  );
}

export function MenuRow({ icon, text, sub, onClick, danger }: { icon: string; text: string; sub?: string; onClick: () => void; danger?: boolean }) {
  return (
    <div class={'item tap' + (danger ? ' danger-text' : '')} onClick={onClick}>
      <Icon name={icon} />
      <div class="grow">
        <div>{text}</div>
        {sub ? <div class="tiny muted">{sub}</div> : null}
      </div>
      <Icon name="next" size={18} />
    </div>
  );
}

// ---- returns ----

export function ReturnForm({ billId }: { billId: string }) {
  const b = useBooks();
  const x = b.byId.get(billId) as Bill | undefined;
  const [qty, setQty] = useState<Record<number, string>>({});
  const [reason, setReason] = useState('');
  const [restock, setRestock] = useState(true);
  const [mode, setMode] = useState<PayMode | 'khata'>(x?.credit ? 'khata' : 'cash');
  const { busy, run } = useAction();
  if (!x) return <><TopBar title="Return" backTo="/bills" /><Empty title="Bill not found" /></>;
  const s = b.settings;
  const gstOn = s.gstMode === 'regular';
  const already = new Map<number, number>();
  for (const r of b.returns) if (r.billId === x.id && !r.cancelled) r.lines.forEach((l) => {
    const i = x.lines.findIndex((bl) => bl.name === l.name && bl.price === l.price);
    if (i >= 0) already.set(i, (already.get(i) ?? 0) + l.qty);
  });
  // Each line's share of the bill discount, per unit, so a return gives back what was really paid.
  const lines: Line[] = [];
  x.lines.forEach((l, i) => {
    const q = toQty(qty[i] || '');
    if (!(q > 0)) return;
    const left = l.qty - (already.get(i) ?? 0);
    const use = Math.min(q, left);
    const full = lineCalc(l, x.interstate, gstOn);
    const billShare = x.totals.discount - x.lines.reduce((a, bl) => a + (bl.disc || 0), 0);
    const lineShare = x.totals.gross ? Math.round((billShare * full.gross) / x.totals.gross) : 0;
    const perUnitDisc = l.qty ? ((l.disc || 0) + lineShare) / l.qty : 0;
    lines.push({ ...l, qty: use, disc: Math.round(perUnitDisc * use) });
  });
  const t = lines.length ? lines.reduce((acc, l) => {
    const o = lineCalc(l, x.interstate, gstOn);
    acc.taxable += o.taxable; acc.cgst += o.cgst; acc.sgst += o.sgst; acc.igst += o.igst; acc.tax += o.tax; acc.gross += o.gross; acc.discount += o.discount; acc.qty += l.qty;
    return acc;
  }, { items: lines.length, qty: 0, gross: 0, discount: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0, roundOff: 0, total: 0 }) : null;
  if (t) {
    const amount = t.taxable + t.tax;
    t.total = s.roundOff ? Math.round(amount / 100) * 100 : amount;
    t.roundOff = t.total - amount;
  }
  const submit = () => run(async () => {
    if (!t) throw new Error('Type how many of each item came back');
    const ser = series();
    const n = nextNumber(getBooks(), ser, 'return');
    const toKhata = mode === 'khata' ? (x.customerId ? t.total : 0) : 0;
    if (mode === 'khata' && !x.customerId) throw new Error('This bill has no customer khata. Choose a refund mode.');
    const r: Return = {
      id: newId(), kind: 'return', updatedAt: 0, no: `${s.prefix || ''}R${ser}-${n}`, series: ser, n, date: istToday(), time: Date.now(),
      billId: x.id, billNo: x.no, customerId: x.customerId, party: x.party, lines, interstate: x.interstate, totals: t,
      refund: mode === 'khata' ? [] : [{ mode: mode as PayMode, amount: t.total }], toKhata, restock, reason: reason.trim(),
    };
    const [saved] = await save(r);
    toast(`Return ${saved.no} saved`);
    go(`/returns/${saved.id}`, true);
  });
  return (
    <>
      <TopBar title={`Return from ${x.no}`} backTo={`/bills/${x.id}`} />
      <div class="page">
        <p class="small muted">Type how many of each item came back.</p>
        <div class="list">
          {x.lines.map((l, i) => {
            const left = Math.round((l.qty - (already.get(i) ?? 0)) * 1000) / 1000;
            return (
              <div class="item" key={i}>
                <div class="grow">
                  <div class="bold">{l.name}</div>
                  <div class="tiny muted">Sold {qtyText(l.qty)} {l.unit} at {money(l.price)}{already.get(i) ? ` · ${qtyText(already.get(i)!)} returned before` : ''}</div>
                </div>
                <input class="input qty-in" inputMode="decimal" placeholder="0" disabled={left <= 0} aria-label={`Return quantity ${l.name}`}
                  value={qty[i] || ''} onInput={(e) => setQty((o) => ({ ...o, [i]: (e.target as HTMLInputElement).value }))} />
                <button class="btn small ghost" disabled={left <= 0} onClick={() => setQty((o) => ({ ...o, [i]: String(left) }))}>All</button>
              </div>
            );
          })}
        </div>
        <Field label="Reason" value={reason} onChange={setReason} placeholder="e.g. damaged, wrong size" />
        <label class="check"><input type="checkbox" checked={restock} onChange={(e) => setRestock((e.target as HTMLInputElement).checked)} /> Put the items back in stock</label>
        <Select label="Money back" value={mode} onChange={(v) => setMode(v as PayMode | 'khata')}
          options={[...(x.customerId ? [['khata', 'Take off their khata'] as [string, string]] : []), ...PAY_MODES.map(([m, l]) => [m, `Refund in ${l}`] as [string, string])]} />
        {t ? <div class="note">Return value {money(t.total)}{gstOn && t.tax ? ` (GST ${money(t.tax)})` : ''}</div> : null}
        <button class="btn block" disabled={busy || !t} onClick={submit}>Save return</button>
      </div>
    </>
  );
}

export function ReturnView({ id }: { id: string }) {
  const b = useBooks();
  const r = b.byId.get(id) as Return | undefined;
  const { run } = useAction();
  if (!r) return <><TopBar title="Return" backTo="/bills" /><Empty title="Return not found" /></>;
  const s = b.settings;
  const cancel = async () => {
    if (!(await ask(`Cancel return ${r.no}?`, 'Stock and khata go back to how they were before the return.', 'Cancel return', true))) return;
    await save({ ...r, cancelled: true });
  };
  return (
    <>
      <TopBar title={`Return ${r.no}`} sub={`${dateLabel(r.date)}, ${timeOf(r.time)}`} backTo={`/bills/${r.billId}`} />
      <div class="page">
        {r.cancelled ? <div class="error">This return is cancelled.</div> : null}
        <div class="card">
          <div class="bold">{r.party || 'Walk-in customer'} · bill <a href={`#/bills/${r.billId}`}>{r.billNo}</a></div>
          <div class="divider" />
          {r.lines.map((l, i) => (
            <div class="row between billline" key={i}>
              <div class="grow"><div>{l.name}</div><div class="tiny muted">{qtyText(l.qty)} {l.unit} × {money(l.price)}{l.disc ? ` − ${money(l.disc)}` : ''}</div></div>
              <div class="num">{money(Math.round(l.qty * l.price) - (l.disc || 0))}</div>
            </div>
          ))}
          <div class="divider" />
          <div class="kv">
            <span class="bold">Return value</span><span class="bold">{money(r.totals.total)}</span>
            {r.refund.map((p, i) => <><span key={i}>Refund · {modeName(p.mode)}</span><span>{money(p.amount)}</span></>)}
            {r.toKhata ? <><span>Off khata</span><span>{money(r.toKhata)}</span></> : null}
            <span>Back in stock</span><span>{r.restock ? 'Yes' : 'No'}</span>
            {r.reason ? <><span>Reason</span><span>{r.reason}</span></> : null}
          </div>
        </div>
        <div class="btn-row">
          <button class="btn" onClick={() => run(() => printBill(r, s))}><Icon name="printer" /> Print</button>
          <button class="btn outline" onClick={() => run(async () => shareFile(await billPdf(r, s), `Return-${r.no}.pdf`))}><Icon name="file" /> PDF</button>
        </div>
        {isOwner() && !r.cancelled ? <button class="btn danger-ghost" onClick={cancel}>Cancel return</button> : null}
      </div>
    </>
  );
}

/** Khata statement text (WhatsApp reminder). */
export function reminderText(name: string, balance: number, shop: string, upi: string): string {
  return [`Namaste ${name},`, `Your khata balance at ${shop} is *${money(balance)}*.`, upi ? `Pay by UPI: ${upi}` : '', 'Thank you!'].filter(Boolean).join('\n');
}

export function useLedger(party: 'customer' | 'supplier', id: string) {
  const b = useBooks();
  return useMemo(() => partyLedger(b, party, id), [b, id]);
}
