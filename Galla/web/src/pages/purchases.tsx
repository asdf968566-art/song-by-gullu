// Purchases (stock in from suppliers) and shop expenses.
import { useMemo, useState } from 'preact/hooks';
import { byExpense } from '../../../src/shared/books';
import { istToday, matches, newId, purchaseTotals } from '../../../src/shared/calc';
import { GST_RATES, PAY_MODES, UNITS, type Expense, type Item, type PayMode, type Purchase, type PurchaseLine, type Supplier } from '../../../src/shared/types';
import { dateLabel, money, plural, qtyText, rupeeInput, shortDate, toPaise, toQty } from '../lib/format';
import { go } from '../lib/router';
import { Scanner } from '../lib/scan';
import { isOwner, save, useBooks } from '../lib/store';
import { Chips, Empty, Field, Icon, SearchBox, Select, Sheet, TopBar, ask, toast, useAction } from '../lib/ui';

export function PurchaseList() {
  const b = useBooks();
  const [q, setQ] = useState('');
  const list = b.purchases.filter((p) => !q || matches(`${p.supplier} ${p.billNo} ${p.lines.map((l) => l.name).join(' ')}`, q));
  const month = istToday().slice(0, 8) + '01';
  const monthTotal = b.purchases.filter((p) => !p.cancelled && p.date >= month).reduce((a, p) => a + p.total, 0);
  return (
    <>
      <TopBar title="Purchases" sub={`This month ${money(monthTotal)}`} backTo="/more" actions={<button aria-label="New purchase" onClick={() => go('/purchases/new')}><Icon name="plus" /></button>} />
      <div class="page">
        <SearchBox value={q} onChange={setQ} placeholder="Supplier, bill no. or item" />
        {list.length ? (
          <div class="list">
            {list.slice(0, 300).map((p) => (
              <div class="item tap" key={p.id} onClick={() => go(`/purchases/${p.id}`)}>
                <div class="grow">
                  <div class="bold">{p.supplier || 'Purchase'}{p.billNo ? <span class="muted small"> · {p.billNo}</span> : null}</div>
                  <div class="tiny muted">{shortDate(p.date)} · {plural(p.lines.length, 'item')}</div>
                </div>
                <div class="right">
                  <div class={'bold num' + (p.cancelled ? ' strike' : '')}>{money(p.total)}</div>
                  {p.credit && !p.cancelled ? <div class="tiny warn-text">Unpaid {money(p.credit)}</div> : null}
                </div>
              </div>
            ))}
          </div>
        ) : <Empty icon="truck" title="No purchases yet">When goods come in, add them here: stock goes up and the supplier's khata is kept.</Empty>}
      </div>
    </>
  );
}

interface PLine extends PurchaseLine {
  key: string;
}

export function PurchaseForm({ supplierId, itemId }: { supplierId?: string; itemId?: string }) {
  const b = useBooks();
  const gstOn = b.settings.gstMode === 'regular';
  const startItem = itemId ? (b.byId.get(itemId) as Item | undefined) : undefined;
  const [sup, setSup] = useState(supplierId ?? '');
  const [supName, setSupName] = useState('');
  const [billNo, setBillNo] = useState('');
  const [date, setDate] = useState(istToday());
  const [lines, setLines] = useState<PLine[]>(() => startItem ? [{ key: newId(), itemId: startItem.id, name: startItem.name, unit: startItem.unit, qty: 1, cost: startItem.cost, gst: gstOn ? startItem.gst : 0 }] : []);
  const [other, setOther] = useState('');
  const [paidText, setPaidText] = useState('');
  const [mode, setMode] = useState<PayMode>('cash');
  const [updateCost, setUpdateCost] = useState(true);
  const [note, setNote] = useState('');
  const [picker, setPicker] = useState(false);
  const [scan, setScan] = useState(false);
  const { busy, run } = useAction();
  const t = purchaseTotals(lines, toPaise(other) || 0);
  const paidAmt = paidText === '' ? t.total : Math.min(t.total, Math.max(0, toPaise(paidText) || 0));
  const supplier = sup ? (b.byId.get(sup) as Supplier | undefined) : undefined;

  const addItem = (i: Item) => {
    setLines((o) => {
      const at = o.findIndex((l) => l.itemId === i.id);
      if (at >= 0) return o.map((l, k) => (k === at ? { ...l, qty: l.qty + 1 } : l));
      return [...o, { key: newId(), itemId: i.id, name: i.name, unit: i.unit, qty: 1, cost: i.cost, gst: gstOn ? i.gst : 0 }];
    });
  };
  const setLine = (key: string, p: Partial<PLine>) => setLines((o) => o.map((l) => (l.key === key ? { ...l, ...p } : l)));

  const submit = () => run(async () => {
    const good = lines.filter((l) => l.qty > 0);
    if (!good.length) throw new Error('Add the items that came in');
    let supplierId = sup;
    let supplierName = supplier?.name ?? '';
    if (!supplierId && supName.trim()) {
      const [s] = await save<Supplier>({ id: newId(), kind: 'supplier', updatedAt: 0, name: supName.trim(), phone: '', address: '', gstin: '', opening: 0, note: '' });
      supplierId = s.id;
      supplierName = s.name;
    }
    const credit = t.total - paidAmt;
    if (credit > 0 && !supplierId) throw new Error('Choose the supplier for the unpaid amount');
    const p: Purchase = {
      id: newId(), kind: 'purchase', updatedAt: 0, supplierId, supplier: supplierName, billNo: billNo.trim(), date,
      time: date === istToday() ? Date.now() : Date.parse(date + 'T12:00:00+05:30'),
      lines: good.map(({ key: _k, ...l }) => l), taxable: t.taxable, tax: t.tax, other: toPaise(other) || 0, total: t.total,
      paid: paidAmt, mode, credit, updateCost, note: note.trim(),
    };
    const recs: (Purchase | Item)[] = [p];
    if (updateCost) {
      for (const l of good) {
        const it = b.byId.get(l.itemId) as Item | undefined;
        if (it && l.cost && it.cost !== l.cost) recs.push({ ...it, cost: l.cost });
      }
    }
    await save(...recs);
    toast('Purchase saved · stock updated');
    go('/purchases', true);
  });

  return (
    <>
      <TopBar title="New purchase" backTo="/purchases" actions={<button aria-label="Scan barcode" onClick={() => setScan(true)}><Icon name="scan" /></button>} />
      <div class="page">
        <div class="card stack">
          <Select label="Supplier" value={sup} onChange={setSup} options={[['', 'New / not in list'], ...b.suppliers.map((s) => [s.id, s.name] as [string, string])]} />
          {!sup ? <Field label="Supplier name" hint="saved for next time" value={supName} onChange={setSupName} placeholder="optional" /> : null}
          <div class="grid2">
            <Field label="Their bill no." value={billNo} onChange={setBillNo} placeholder="optional" />
            <Field label="Date" type="date" value={date} onChange={setDate} max={istToday()} />
          </div>
        </div>
        <div class="row between">
          <div class="section-title">Items · {lines.length}</div>
          <button class="btn small ghost" onClick={() => setPicker(true)}><Icon name="plus" size={16} /> Add item</button>
        </div>
        {lines.length ? (
          <div class="list">
            {lines.map((l) => (
              <div class="item column" key={l.key}>
                <div class="row between" style="width:100%">
                  <div class="bold grow ellipsis">{l.name}</div>
                  <button class="icon-btn" aria-label={`Remove ${l.name}`} onClick={() => setLines((o) => o.filter((x) => x.key !== l.key))}><Icon name="x" size={18} /></button>
                </div>
                <div class={gstOn ? 'grid3' : 'grid2'} style="width:100%">
                  <label class="field"><span>Qty ({l.unit})</span><input class="input" inputMode="decimal" value={qtyText(l.qty)} aria-label={`Quantity ${l.name}`} onChange={(e) => setLine(l.key, { qty: toQty((e.target as HTMLInputElement).value) || 0 })} /></label>
                  <label class="field"><span>Cost ₹ each</span><input class="input" inputMode="decimal" value={rupeeInput(l.cost)} aria-label={`Cost ${l.name}`} onChange={(e) => setLine(l.key, { cost: toPaise((e.target as HTMLInputElement).value) || 0 })} /></label>
                  {gstOn ? <label class="field"><span>GST %</span><select class="input" value={String(l.gst)} onChange={(e) => setLine(l.key, { gst: Number((e.target as HTMLSelectElement).value) })}>{GST_RATES.map((g) => <option key={g} value={g}>{g}%</option>)}</select></label> : null}
                </div>
                <div class="tiny muted right" style="width:100%">{money(Math.round(l.qty * l.cost))}</div>
              </div>
            ))}
          </div>
        ) : <Empty icon="box" title="No items yet"><button class="btn small" onClick={() => setPicker(true)}>Add item</button></Empty>}
        <div class="card stack">
          <Field label="Freight / other charges ₹" value={other} onChange={setOther} inputMode="decimal" placeholder="0" />
          <div class="kv">
            <span>Goods</span><span>{money(t.taxable)}</span>
            {gstOn ? <><span>GST</span><span>{money(t.tax)}</span></> : null}
            <span class="bold">Total</span><span class="bold">{money(t.total)}</span>
          </div>
          <div class="grid2">
            <Field label="Paid now ₹" value={paidText} onChange={setPaidText} inputMode="decimal" placeholder={rupeeInput(t.total)} />
            <Select label="Paid by" value={mode} onChange={(v) => setMode(v as PayMode)} options={PAY_MODES} />
          </div>
          {t.total - paidAmt > 0 ? <div class="note warn">{money(t.total - paidAmt)} goes on the supplier's khata</div> : null}
          <label class="check"><input type="checkbox" checked={updateCost} onChange={(e) => setUpdateCost((e.target as HTMLInputElement).checked)} /> Update items' purchase price</label>
          <Field label="Note" value={note} onChange={setNote} placeholder="optional" />
        </div>
        <button class="btn block" disabled={busy} onClick={submit}>Save purchase</button>
      </div>
      {picker ? <ItemPicker onClose={() => setPicker(false)} onPick={(i) => addItem(i)} /> : null}
      {scan ? <Scanner keepOpen onClose={() => setScan(false)} onCode={(c) => {
        const it = b.items.find((i) => i.code && i.code.toLowerCase() === c.toLowerCase());
        if (it) addItem(it);
        else toast(`No item with code ${c}. Add it in Items first.`, true);
      }} /> : null}
    </>
  );
}

function ItemPicker({ onPick, onClose }: { onPick: (i: Item) => void; onClose: () => void }) {
  const b = useBooks();
  const s = b.settings;
  const [q, setQ] = useState('');
  const [newOne, setNewOne] = useState(false);
  const [price, setPrice] = useState('');
  const [unit, setUnit] = useState('pcs');
  const list = useMemo(() => b.items.filter((i) => !i.noStock && (!q || matches(`${i.name} ${i.code}`, q))).slice(0, 60), [q, b.items]);
  const create = async () => {
    if (!q.trim()) return toast('Type the item name', true);
    const [it] = await save<Item>({ id: newId(), kind: 'item', updatedAt: 0, name: q.trim(), code: '', category: '', unit, price: toPaise(price) || 0, mrp: 0, cost: 0, gst: 0, hsn: '', taxIncl: s.taxIncl, opening: 0, lowAt: s.lowStock });
    onPick(it);
    onClose();
  };
  return (
    <Sheet title="Add item" onClose={onClose}>
      <div class="stack">
        <SearchBox value={q} onChange={setQ} placeholder="Item name or barcode" autofocus />
        {newOne ? (
          <div class="card flat stack">
            <div class="grid2">
              <Field label="Sale price ₹" value={price} onChange={setPrice} inputMode="decimal" />
              <Select label="Unit" value={unit} onChange={setUnit} options={UNITS.map((u) => [u, u])} />
            </div>
            <button class="btn" onClick={create}>Create “{q}”</button>
          </div>
        ) : null}
        <div class="list flat">
          {list.map((i) => (
            <div class="item tap" key={i.id} onClick={() => { onPick(i); toast(`${i.name} added`); }}>
              <div class="grow"><div class="bold">{i.name}</div><div class="tiny muted">Stock {qtyText(b.stock.get(i.id) ?? 0)} {i.unit}</div></div>
              <div class="small">{money(i.cost)}</div>
            </div>
          ))}
          {q.trim() && !newOne && !b.items.some((i) => i.name.toLowerCase() === q.trim().toLowerCase())
            ? <div class="item tap" onClick={() => setNewOne(true)}><Icon name="plus" /><div class="grow">New item “{q.trim()}”</div></div> : null}
        </div>
        <button class="btn block outline" onClick={onClose}>Done</button>
      </div>
    </Sheet>
  );
}

export function PurchaseView({ id }: { id: string }) {
  const b = useBooks();
  const p = b.byId.get(id) as Purchase | undefined;
  if (!p) return <><TopBar title="Purchase" backTo="/purchases" /><Empty title="Not found" /></>;
  const gstOn = b.settings.gstMode === 'regular';
  const cancel = async () => {
    if (!(await ask('Cancel this purchase?', 'Its stock comes off and the supplier khata goes back.', 'Cancel purchase', true))) return;
    await save({ ...p, cancelled: true });
    toast('Purchase cancelled');
  };
  return (
    <>
      <TopBar title={p.supplier || 'Purchase'} sub={`${dateLabel(p.date)}${p.billNo ? ' · bill ' + p.billNo : ''}`} backTo="/purchases" />
      <div class="page">
        {p.cancelled ? <div class="error">This purchase is cancelled.</div> : null}
        <div class="card">
          {p.lines.map((l, k) => (
            <div class="row between billline" key={k}>
              <div class="grow"><a href={`#/items/${l.itemId}`}>{l.name}</a><div class="tiny muted">{qtyText(l.qty)} {l.unit} × {money(l.cost)}{gstOn && l.gst ? ` + GST ${l.gst}%` : ''}</div></div>
              <div class="num">{money(Math.round(l.qty * l.cost))}</div>
            </div>
          ))}
          <div class="divider" />
          <div class="kv">
            <span>Goods</span><span>{money(p.taxable)}</span>
            {p.tax ? <><span>GST</span><span>{money(p.tax)}</span></> : null}
            {p.other ? <><span>Other charges</span><span>{money(p.other)}</span></> : null}
            <span class="bold">Total</span><span class="bold">{money(p.total)}</span>
            <span>Paid ({p.mode.toUpperCase()})</span><span>{money(p.paid)}</span>
            {p.credit ? <><span class="warn-text">On supplier khata</span><span class="warn-text">{money(p.credit)}</span></> : null}
            {p.note ? <><span>Note</span><span>{p.note}</span></> : null}
          </div>
        </div>
        {p.supplierId ? <a class="btn outline" href={`#/suppliers/${p.supplierId}`}>Supplier khata</a> : null}
        {isOwner() && !p.cancelled ? <button class="btn danger-ghost" onClick={cancel}>Cancel purchase</button> : null}
      </div>
    </>
  );
}

// ---- expenses ----

export function Expenses() {
  const b = useBooks();
  const t = istToday();
  const [month, setMonth] = useState(t.slice(0, 7));
  const [adding, setAdding] = useState<Expense | true | false>(false);
  const months = useMemo(() => {
    const set = new Set<string>([t.slice(0, 7)]);
    for (const e of b.expenses) set.add(e.date.slice(0, 7));
    return [...set].sort().reverse().slice(0, 12);
  }, [b.expenses]);
  const from = month + '-01';
  const to = month + '-31';
  const list = b.expenses.filter((e) => e.date >= from && e.date <= to);
  const cats = byExpense(b, from, to);
  const total = cats.reduce((a, c) => a + c.amount, 0);
  return (
    <>
      <TopBar title="Expenses" sub={`${new Date(from).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })} · ${money(total)}`} backTo="/more"
        actions={<button aria-label="Add expense" onClick={() => setAdding(true)}><Icon name="plus" /></button>} />
      <div class="page">
        <Chips value={month} onChange={setMonth} options={months.map((m) => [m, new Date(m + '-01').toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })] as [string, string])} />
        {cats.length ? (
          <div class="card">
            {cats.map((c) => (
              <div class="barrow" key={c.category}>
                <div class="row between small"><span>{c.category}</span><span class="bold">{money(c.amount)}</span></div>
                <div class="hbar"><div style={`width:${Math.max(3, (c.amount / (cats[0].amount || 1)) * 100)}%`} /></div>
              </div>
            ))}
          </div>
        ) : null}
        {list.length ? (
          <div class="list">
            {list.map((e) => (
              <div class="item tap" key={e.id} onClick={() => setAdding(e)}>
                <div class="grow">
                  <div class="bold">{e.category}</div>
                  <div class="tiny muted">{shortDate(e.date)} · {e.mode.toUpperCase()}{e.note ? ' · ' + e.note : ''}</div>
                </div>
                <div class={'bold num' + (e.cancelled ? ' strike' : '')}>{money(e.amount)}</div>
              </div>
            ))}
          </div>
        ) : <Empty icon="wallet" title="No expenses this month">Rent, electricity, salary, tea… add them to see your real profit.</Empty>}
      </div>
      {adding ? <ExpenseSheet old={adding === true ? undefined : adding} onClose={() => setAdding(false)} /> : null}
    </>
  );
}

export function ExpenseSheet({ old, onClose }: { old?: Expense; onClose: () => void }) {
  const b = useBooks();
  const s = b.settings;
  const [category, setCategory] = useState(old?.category ?? s.expenseCategories[0] ?? 'Other');
  const [amount, setAmount] = useState(rupeeInput(old?.amount ?? 0));
  const [mode, setMode] = useState<PayMode>(old?.mode ?? 'cash');
  const [date, setDate] = useState(old?.date ?? istToday());
  const [note, setNote] = useState(old?.note ?? '');
  const [newCat, setNewCat] = useState('');
  const { busy, run } = useAction();
  const submit = () => run(async () => {
    const a = toPaise(amount);
    if (!(a > 0)) throw new Error('Type the amount');
    let cat = category;
    if (cat === '__new') {
      cat = newCat.trim() || 'Other';
      if (isOwner() && !s.expenseCategories.includes(cat)) await save({ ...s, expenseCategories: [...s.expenseCategories, cat] });
    }
    await save<Expense>({ ...(old ?? { id: newId(), kind: 'expense', updatedAt: 0, time: Date.now() }), kind: 'expense', category: cat, amount: a, mode, date, note: note.trim() } as Expense);
    toast('Expense saved');
    onClose();
  });
  const cancel = async () => {
    if (!old || !(await ask('Delete this expense?', '', 'Delete', true))) return;
    await save({ ...old, cancelled: true });
    onClose();
  };
  return (
    <Sheet title={old ? 'Expense' : 'Add expense'} onClose={onClose}>
      <div class="stack">
        <div class="chips wrap">
          {[...s.expenseCategories, '__new'].map((c) => (
            <button key={c} class={'chip' + (category === c ? ' on' : '')} onClick={() => setCategory(c)}>{c === '__new' ? '+ New' : c}</button>
          ))}
        </div>
        {category === '__new' ? <Field label="New category" value={newCat} onChange={setNewCat} /> : null}
        <Field label="Amount ₹" value={amount} onChange={setAmount} inputMode="decimal" autofocus={!old} />
        <div class="grid2">
          <Select label="Paid by" value={mode} onChange={(v) => setMode(v as PayMode)} options={PAY_MODES} />
          <Field label="Date" type="date" value={date} onChange={setDate} max={istToday()} />
        </div>
        <Field label="Note" value={note} onChange={setNote} placeholder="optional" />
        <button class="btn block" disabled={busy} onClick={submit}>Save</button>
        {old && isOwner() && !old.cancelled ? <button class="btn danger-ghost" onClick={cancel}>Delete expense</button> : null}
      </div>
    </Sheet>
  );
}
