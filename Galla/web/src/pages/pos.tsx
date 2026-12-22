// New bill (counter screen): find items by name / barcode / scanner gun, cart, customer, discount, payment, save.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import qrcode from 'qrcode-generator';
import { billNo, nextNumber, type Books } from '../../../src/shared/books';
import { billTotals, cleanPhone, istToday, matches, newId, paid } from '../../../src/shared/calc';
import { UNITS, type Bill, type Customer, type Item, type Line, type Pay, type PayMode } from '../../../src/shared/types';
import { money, qtyText, rupeeInput, toPaise, toQty, upiLink } from '../lib/format';
import { go } from '../lib/router';
import { Scanner } from '../lib/scan';
import { getBooks, save, series, useBooks } from '../lib/store';
import { Badge, Chips, Empty, Field, Icon, SearchBox, Select, Sheet, TopBar, ask, toast } from '../lib/ui';

interface CartLine extends Line {
  key: string;
}

interface Draft {
  lines: CartLine[];
  customerId: string;
  party: string;
  phone: string;
  billDisc: number;
  note: string;
}

const DRAFT = 'galla-cart';
const HELD = 'galla-held';
const emptyDraft = (): Draft => ({ lines: [], customerId: '', party: '', phone: '', billDisc: 0, note: '' });

function loadDraft(): Draft {
  try {
    return { ...emptyDraft(), ...JSON.parse(localStorage.getItem(DRAFT) || '{}') };
  } catch {
    return emptyDraft();
  }
}

function heldList(): (Draft & { at: number })[] {
  try {
    return JSON.parse(localStorage.getItem(HELD) || '[]');
  } catch {
    return [];
  }
}

export function lineFromItem(i: Item, gstOn: boolean, qty = 1): CartLine {
  return {
    key: newId(), itemId: i.id, name: i.name, unit: i.unit || 'pcs', qty, price: i.price, taxIncl: i.taxIncl,
    gst: gstOn ? i.gst || 0 : 0, disc: 0, hsn: i.hsn || '', cost: i.cost || 0, mrp: i.mrp || 0,
  };
}

/** Items sold most in the last 30 days, for the quick buttons. */
function topItems(b: Books, n = 12): Item[] {
  const since = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const count = new Map<string, number>();
  for (const x of b.bills) {
    if (x.date < since) break;
    if (x.cancelled) continue;
    for (const l of x.lines) if (l.itemId) count.set(l.itemId, (count.get(l.itemId) ?? 0) + 1);
  }
  const byId = new Map(b.items.map((i) => [i.id, i]));
  const top = [...count.entries()].sort((a, c) => c[1] - a[1]).map(([id]) => byId.get(id)).filter(Boolean) as Item[];
  for (const i of b.items) {
    if (top.length >= n) break;
    if (!top.includes(i)) top.push(i);
  }
  return top.slice(0, n);
}

export function Pos({ editId, customerId }: { editId?: string; customerId?: string }) {
  const b = useBooks();
  const s = b.settings;
  const gstOn = s.gstMode === 'regular';
  const editing = editId ? (b.byId.get(editId) as Bill | undefined) : undefined;
  const [d, setD] = useState<Draft>(() => {
    if (editing) {
      return {
        lines: editing.lines.map((l) => ({ ...l, key: newId() })), customerId: editing.customerId, party: editing.party,
        phone: editing.phone, billDisc: editing.billDisc, note: editing.note,
      };
    }
    const draft = loadDraft();
    const c = customerId ? (getBooks().byId.get(customerId) as Customer | undefined) : undefined;
    if (c && !draft.customerId) return { ...draft, customerId: c.id, party: c.name, phone: c.phone };
    return draft;
  });
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [scan, setScan] = useState(false);
  const [editLine, setEditLine] = useState<CartLine | null>(null);
  const [quick, setQuick] = useState<string | null>(null);
  const [pay, setPay] = useState(false);
  const [held, setHeld] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!editing) localStorage.setItem(DRAFT, JSON.stringify(d));
  }, [d]);

  const set = (p: Partial<Draft>) => setD((o) => ({ ...o, ...p }));
  const totals = useMemo(() => billTotals(d.lines, d.billDisc, false, gstOn, s.roundOff), [d.lines, d.billDisc, gstOn, s.roundOff]);

  const addItem = (i: Item, qty = 1) => {
    setD((o) => {
      const at = o.lines.findIndex((l) => l.itemId === i.id && !l.disc);
      if (at >= 0) {
        const lines = [...o.lines];
        lines[at] = { ...lines[at], qty: Math.round((lines[at].qty + qty) * 1000) / 1000 };
        return { ...o, lines };
      }
      return { ...o, lines: [...o.lines, lineFromItem(i, gstOn, qty)] };
    });
    const st = b.stock.get(i.id);
    if (st !== undefined && st <= 0) toast(`${i.name}: stock shows ${qtyText(st)}`, true);
  };

  const byCode = (code: string) => {
    const c = code.trim().toLowerCase();
    return b.items.find((i) => i.code && i.code.toLowerCase() === c);
  };

  const onCode = (code: string) => {
    const i = byCode(code);
    if (i) addItem(i);
    else {
      toast(`No item with code ${code}`, true);
      setQuick(code);
    }
  };

  const results = useMemo(() => {
    const t = q.trim();
    if (!t) return cat ? b.items.filter((i) => i.category === cat) : [];
    const exact = byCode(t);
    const list = b.items.filter((i) => matches(`${i.name} ${i.code} ${i.category}`, t));
    if (exact && !list.includes(exact)) list.unshift(exact);
    return list.slice(0, 60);
  }, [q, cat, b.items]);

  const top = useMemo(() => topItems(b), [b.bills.length, b.items.length]);

  const onEnter = () => {
    const t = q.trim();
    if (!t) return;
    const exact = byCode(t);
    if (exact) addItem(exact);
    else if (results.length === 1) addItem(results[0]);
    else if (!results.length) setQuick(t);
    else return;
    setQ('');
  };

  const hold = () => {
    if (!d.lines.length) return;
    localStorage.setItem(HELD, JSON.stringify([{ ...d, at: Date.now() }, ...heldList()].slice(0, 20)));
    setD(emptyDraft());
    toast('Bill put on hold');
  };

  const clear = async () => {
    if (d.lines.length && !(await ask('Clear this bill?', 'All items in the cart will be removed.', 'Clear', true))) return;
    setD(emptyDraft());
  };

  const cats = s.categories.filter((c) => b.items.some((i) => i.category === c));
  const qtyOf = (id: string) => d.lines.filter((l) => l.itemId === id).reduce((a, l) => a + l.qty, 0);

  return (
    <>
      <TopBar
        title={editing ? `Edit bill ${editing.no}` : 'New bill'}
        backTo={editing ? `/bills/${editing.id}` : undefined}
        actions={
          <>
            {!editing ? (
              <button aria-label="Bills on hold" onClick={() => setHeld(true)}>
                <Icon name="pause" />
                {heldList().length ? <span class="dot">{heldList().length}</span> : null}
              </button>
            ) : null}
            <button aria-label="Scan barcode" onClick={() => setScan(true)}><Icon name="scan" /></button>
          </>
        }
      />
      <div class="page pos">
        <div ref={searchRef} onKeyDown={(e) => e.key === 'Enter' && onEnter()}>
          <SearchBox value={q} onChange={setQ} placeholder="Item name or barcode" />
        </div>
        {cats.length && !q ? <Chips value={cat} onChange={setCat} options={[['', 'Top items'], ...cats.map((c) => [c, c] as [string, string])]} /> : null}
        {q || cat ? (
          <div class="list">
            {results.map((i) => <ItemPick key={i.id} i={i} stock={b.stock.get(i.id)} inCart={qtyOf(i.id)} onAdd={() => { addItem(i); setQ(''); }} />)}
            {q && !results.length ? (
              <div class="item tap" onClick={() => setQuick(q)}>
                <Icon name="plus" />
                <div class="grow">Add “{q}” to this bill</div>
              </div>
            ) : null}
          </div>
        ) : top.length ? (
          <div class="tiles">
            {top.map((i) => (
              <button key={i.id} class="tile" onClick={() => addItem(i)}>
                <span class="ellipsis2">{i.name}</span>
                <b>{money(i.price)}</b>
                {qtyOf(i.id) ? <span class="tile-n">{qtyText(qtyOf(i.id))}</span> : null}
              </button>
            ))}
            <button class="tile ghost" onClick={() => setQuick('')}><Icon name="plus" /><span>Loose item</span></button>
          </div>
        ) : (
          <Empty icon="box" title="No items yet">
            Type a name above to bill it, or <a href="#/items/new">add your items</a>.
          </Empty>
        )}

        {d.lines.length ? (
          <>
            <div class="row between">
              <div class="section-title">Cart · {d.lines.length}</div>
              <div class="row">
                {!editing ? <button class="btn small outline" onClick={hold}><Icon name="pause" size={16} /> Hold</button> : null}
                <button class="btn small danger-ghost" onClick={clear}>Clear</button>
              </div>
            </div>
            <div class="list">
              {d.lines.map((l, idx) => {
                const st = l.itemId ? b.stock.get(l.itemId) : undefined;
                const short = st !== undefined && qtyOf(l.itemId) > st;
                const value = Math.round(l.qty * l.price) - (l.disc || 0);
                return (
                  <div class="cartline" key={l.key}>
                    <div class="grow tap" onClick={() => setEditLine(l)}>
                      <div class="bold ellipsis">{l.name}</div>
                      <div class="tiny muted">
                        {money(l.price)} / {l.unit}{l.disc ? ` · less ${money(l.disc)}` : ''}{gstOn && l.gst ? ` · GST ${l.gst}%` : ''}
                        {short ? <span class="warn-text"> · only {qtyText(st!)} in stock</span> : null}
                      </div>
                    </div>
                    <div class="qtybox">
                      <button aria-label={`Less ${l.name}`} onClick={() => setD((o) => ({ ...o, lines: o.lines.map((x, j) => (j === idx ? { ...x, qty: Math.max(0, Math.round((x.qty - 1) * 1000) / 1000) } : x)).filter((x) => x.qty > 0) }))}>−</button>
                      <span class="tap" onClick={() => setEditLine(l)}>{qtyText(l.qty)}</span>
                      <button aria-label={`More ${l.name}`} onClick={() => setD((o) => ({ ...o, lines: o.lines.map((x, j) => (j === idx ? { ...x, qty: Math.round((x.qty + 1) * 1000) / 1000 } : x)) }))}>+</button>
                    </div>
                    <div class="amt num">{money(value)}</div>
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
      </div>

      {d.lines.length ? (
        <button class="chargebar" onClick={() => setPay(true)}>
          <span>
            <span class="small">{d.lines.length} items · {qtyText(totals.qty)} qty</span>
            {d.party ? <span class="small"> · {d.party}</span> : null}
          </span>
          <span class="bold">Charge {money(totals.total)} <Icon name="next" size={18} /></span>
        </button>
      ) : null}

      {scan ? <Scanner keepOpen onCode={onCode} onClose={() => setScan(false)} /> : null}
      {editLine ? (
        <LineSheet line={editLine} gstOn={gstOn} onClose={() => setEditLine(null)}
          onSave={(l) => { setD((o) => ({ ...o, lines: o.lines.map((x) => (x.key === l.key ? l : x)).filter((x) => x.qty > 0) })); setEditLine(null); }} />
      ) : null}
      {quick !== null ? (
        <QuickItem text={quick} gstOn={gstOn} onClose={() => setQuick(null)}
          onAdd={(l) => { setD((o) => ({ ...o, lines: [...o.lines, l] })); setQuick(null); setQ(''); }} />
      ) : null}
      {held ? (
        <HeldSheet onClose={() => setHeld(false)} onPick={(h) => {
          if (d.lines.length) localStorage.setItem(HELD, JSON.stringify([{ ...d, at: Date.now() }, ...heldList()]));
          setD(h);
          setHeld(false);
        }} />
      ) : null}
      {pay ? <PaySheet draft={d} set={set} editing={editing} onClose={() => setPay(false)} onDone={(bill) => {
        if (!editing) {
          // Written here: the page closes right away, before the effect that keeps the draft would run.
          localStorage.setItem(DRAFT, JSON.stringify(emptyDraft()));
          setD(emptyDraft());
        }
        go(`/bills/${bill.id}?new=1`, true);
      }} /> : null}
    </>
  );
}

function ItemPick({ i, stock, inCart, onAdd }: { i: Item; stock?: number; inCart: number; onAdd: () => void }) {
  return (
    <div class="item tap" onClick={onAdd}>
      <div class="grow">
        <div class="bold ellipsis">{i.name}</div>
        <div class="tiny muted">
          {[i.code, i.category].filter(Boolean).join(' · ')}
          {stock !== undefined ? <> · <span class={stock <= (i.lowAt || 0) ? 'warn-text' : ''}>Stock {qtyText(stock)} {i.unit}</span></> : null}
        </div>
      </div>
      <div class="right">
        <div class="bold num">{money(i.price)}</div>
        {inCart ? <Badge tone="primary">{qtyText(inCart)} in bill</Badge> : null}
      </div>
    </div>
  );
}

function LineSheet({ line, gstOn, onSave, onClose }: { line: CartLine; gstOn: boolean; onSave: (l: CartLine) => void; onClose: () => void }) {
  const [qty, setQty] = useState(qtyText(line.qty));
  const [price, setPrice] = useState(rupeeInput(line.price));
  const [disc, setDisc] = useState(rupeeInput(line.disc));
  const [gst, setGst] = useState(String(line.gst));
  const [amount, setAmount] = useState('');
  const save = () => {
    let q = toQty(qty);
    const p = toPaise(price);
    // "Sell for ₹20" of a ₹60/kg item → 0.333 kg.
    if (amount && p > 0) q = Math.round((toPaise(amount) / p) * 1000) / 1000;
    if (!(q >= 0) || !(p >= 0)) return toast('Check the quantity and price', true);
    onSave({ ...line, qty: q, price: p, disc: Math.max(0, toPaise(disc) || 0), gst: Number(gst) || 0 });
  };
  return (
    <Sheet title={line.name} onClose={onClose}>
      <div class="stack">
        <div class="grid2">
          <Field label={`Quantity (${line.unit})`} value={qty} onChange={setQty} inputMode="decimal" autofocus />
          <Field label="Price" hint="₹ each" value={price} onChange={setPrice} inputMode="decimal" />
        </div>
        {['kg', 'g', 'l', 'ml', 'm'].includes(line.unit) ? (
          <Field label="Or sell for an amount" hint="₹, works out the quantity" value={amount} onChange={setAmount} inputMode="decimal" placeholder="e.g. 20" />
        ) : null}
        <div class="grid2">
          <Field label="Discount" hint="₹ on this line" value={disc} onChange={setDisc} inputMode="decimal" />
          {gstOn ? <Select label="GST %" value={gst} onChange={setGst} options={[0, 5, 18, 40, 0.25, 3, 12, 28].map((g) => [String(g), g + '%'])} /> : <div />}
        </div>
        <div class="btn-row">
          <button class="btn danger-ghost" onClick={() => onSave({ ...line, qty: 0 })}>Remove</button>
          <button class="btn" onClick={save}>Done</button>
        </div>
      </div>
    </Sheet>
  );
}

/** An item that isn't in the list: bill it once, or also save it as an item. */
function QuickItem({ text, gstOn, onAdd, onClose }: { text: string; gstOn: boolean; onAdd: (l: CartLine) => void; onClose: () => void }) {
  const s = getBooks().settings;
  const looksLikeCode = /^\d{6,}$/.test(text.trim());
  const [name, setName] = useState(looksLikeCode ? '' : text);
  const [code] = useState(looksLikeCode ? text.trim() : '');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('1');
  const [unit, setUnit] = useState('pcs');
  const [keep, setKeep] = useState(looksLikeCode);
  const add = async () => {
    const p = toPaise(price);
    const q = toQty(qty);
    if (!name.trim()) return toast('Type the item name', true);
    if (!(p > 0)) return toast('Type the price', true);
    if (!(q > 0)) return toast('Type the quantity', true);
    let itemId = '';
    if (keep) {
      const [it] = await save<Item>({
        id: newId(), kind: 'item', updatedAt: 0, name: name.trim(), code, category: '', unit, price: p, mrp: 0, cost: 0,
        gst: 0, hsn: '', taxIncl: s.taxIncl, opening: 0, lowAt: 0, noStock: true,
      });
      itemId = it.id;
      toast('Item saved');
    }
    onAdd({ key: newId(), itemId, name: name.trim(), unit, qty: q, price: p, taxIncl: true, gst: 0, disc: 0, hsn: '', cost: 0 });
  };
  return (
    <Sheet title="Add to bill" onClose={onClose}>
      <div class="stack">
        {code ? <div class="note">Barcode {code} is not in your items.</div> : null}
        <Field label="Item name" value={name} onChange={setName} autofocus={!looksLikeCode} />
        <div class="grid3">
          <Field label="Price ₹" value={price} onChange={setPrice} inputMode="decimal" autofocus={looksLikeCode} />
          <Field label="Qty" value={qty} onChange={setQty} inputMode="decimal" />
          <Select label="Unit" value={unit} onChange={setUnit} options={UNITS.map((u) => [u, u])} />
        </div>
        <label class="check"><input type="checkbox" checked={keep} onChange={(e) => setKeep((e.target as HTMLInputElement).checked)} /> Also save in my items</label>
        <button class="btn block" onClick={add}>Add</button>
      </div>
    </Sheet>
  );
}

function HeldSheet({ onPick, onClose }: { onPick: (d: Draft) => void; onClose: () => void }) {
  const [list, setList] = useState(heldList());
  const drop = (i: number) => {
    const l = list.filter((_, j) => j !== i);
    localStorage.setItem(HELD, JSON.stringify(l));
    setList(l);
  };
  return (
    <Sheet title="Bills on hold" onClose={onClose}>
      {list.length ? (
        <div class="list flat">
          {list.map((h, i) => (
            <div class="item" key={h.at}>
              <div class="grow tap" onClick={() => { drop(i); onPick(h); }}>
                <div class="bold">{h.party || 'Walk-in'} · {h.lines.length} items</div>
                <div class="tiny muted">{new Date(h.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })} · {h.lines.map((l) => l.name).join(', ').slice(0, 60)}</div>
              </div>
              <button class="icon-btn" aria-label="Remove" onClick={() => drop(i)}><Icon name="trash" size={18} /></button>
            </div>
          ))}
        </div>
      ) : <Empty icon="pause" title="No bills on hold">Tap Hold on a bill to serve the next customer first.</Empty>}
    </Sheet>
  );
}

// ---- payment ----

type Way = PayMode | 'credit' | 'split';

function PaySheet({ draft, set, editing, onClose, onDone }: { draft: Draft; set: (p: Partial<Draft>) => void; editing?: Bill; onClose: () => void; onDone: (b: Bill) => void }) {
  const b = useBooks();
  const s = b.settings;
  const gstOn = s.gstMode === 'regular';
  const cust = draft.customerId ? (b.byId.get(draft.customerId) as Customer | undefined) : undefined;
  const interstate = gstOn && !!cust?.state && !!s.state && cust.state !== s.state;
  const t = billTotals(draft.lines, draft.billDisc, interstate, gstOn, s.roundOff);
  const old = editing ? paid(editing) : 0;
  const [way, setWay] = useState<Way>(() => editing ? (editing.credit && !old ? 'credit' : editing.pays.length > 1 ? 'split' : (editing.pays[0]?.mode ?? 'cash')) : 'cash');
  const [given, setGiven] = useState(editing?.given ? rupeeInput(editing.given) : '');
  const [part, setPart] = useState(editing && editing.credit && old ? rupeeInput(old) : '');
  const [split, setSplit] = useState<Record<string, string>>(() => {
    const o: Record<string, string> = {};
    for (const p of editing?.pays ?? []) o[p.mode] = rupeeInput(p.amount);
    return o;
  });
  const [discText, setDiscText] = useState(rupeeInput(draft.billDisc));
  const [discPct, setDiscPct] = useState(false);
  const [pickCust, setPickCust] = useState(false);
  const [busy, setBusy] = useState(false);
  const balance = cust ? b.custBal.get(cust.id) ?? 0 : 0;

  const applyDisc = (text: string, pct: boolean) => {
    setDiscText(text);
    const v = pct ? Math.round((billTotals(draft.lines, 0, false, gstOn, false).total * (Number(text) || 0)) / 100) : toPaise(text) || 0;
    set({ billDisc: Math.max(0, v) });
  };

  let pays: Pay[] = [];
  let credit = 0;
  if (way === 'credit') {
    const p = Math.min(t.total, Math.max(0, toPaise(part) || 0));
    if (p) pays = [{ mode: 'cash', amount: p }];
    credit = t.total - p;
  } else if (way === 'split') {
    pays = (['cash', 'upi', 'card'] as PayMode[]).map((m) => ({ mode: m, amount: Math.max(0, toPaise(split[m] || '') || 0) })).filter((p) => p.amount);
    credit = Math.max(0, t.total - pays.reduce((a, p) => a + p.amount, 0));
  } else pays = [{ mode: way, amount: t.total }];
  const over = way === 'split' ? pays.reduce((a, p) => a + p.amount, 0) - t.total : 0;
  const cashGiven = way === 'cash' ? toPaise(given) || 0 : 0;
  const change = cashGiven > t.total ? cashGiven - t.total : 0;
  const limitHit = cust && cust.limit > 0 && credit > 0 && balance + credit - (editing?.credit ?? 0) > cust.limit;

  const finish = async () => {
    if (!draft.lines.length) return;
    if (credit > 0 && !draft.customerId) {
      toast('Choose the customer for udhaar', true);
      setPickCust(true);
      return;
    }
    if (over > 0) return toast(`Payments are ${money(over)} more than the bill`, true);
    if (cashGiven && cashGiven < t.total) return toast('Cash received is less than the bill', true);
    if (limitHit && !(await ask('Over the credit limit', `${cust!.name}'s khata would be ${money(balance + credit)}, over the limit of ${money(cust!.limit)}.`, 'Save anyway'))) return;
    setBusy(true);
    try {
      const ser = editing?.series ?? series();
      const n = editing?.n ?? nextNumber(getBooks(), ser);
      const bill: Bill = {
        id: editing?.id ?? newId(), kind: 'bill', updatedAt: 0, by: editing?.by,
        no: editing?.no ?? billNo(s.prefix, ser, n), series: ser, n,
        date: editing?.date ?? istToday(), time: editing?.time ?? Date.now(),
        customerId: draft.customerId, party: cust?.name ?? draft.party.trim(), phone: cust?.phone ?? cleanPhone(draft.phone),
        gstin: cust?.gstin ?? '', state: cust?.state || s.state,
        lines: draft.lines.map(({ key: _k, ...l }) => l), billDisc: Math.min(draft.billDisc, t.gross), interstate,
        totals: (({ perLine: _p, ...rest }) => rest)(t), pays, credit, given: cashGiven, note: draft.note.trim(),
      };
      const [saved] = await save(bill);
      toast(editing ? 'Bill updated' : `Bill ${saved.no} saved`);
      onDone(saved);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const ways: [Way, string][] = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['credit', 'Udhaar'], ['split', 'Split']];
  const quickCash = [...new Set([t.total, Math.ceil(t.total / 5000) * 5000, Math.ceil(t.total / 10000) * 10000, Math.ceil(t.total / 50000) * 50000, Math.ceil(t.total / 200000) * 200000])].filter((v) => v >= t.total).slice(0, 4);

  return (
    <Sheet title={`Charge ${money(t.total)}`} onClose={onClose}>
      <div class="stack">
        <div class="card flat tap row" onClick={() => setPickCust(true)}>
          <Icon name="user" />
          <div class="grow">
            <div class="bold">{cust?.name || draft.party || 'Walk-in customer'}</div>
            <div class="tiny muted">{cust ? `${cust.phone || 'No phone'} · Khata ${money(balance)}` : 'Tap to choose a customer (needed for udhaar)'}</div>
          </div>
          <Icon name="next" />
        </div>

        <div class="grid2">
          <Field label={discPct ? 'Discount %' : 'Discount ₹'} value={discText} onChange={(v) => applyDisc(v, discPct)} inputMode="decimal" placeholder="0" />
          <div class="field">
            <span>&nbsp;</span>
            <div class="seg"><button class={!discPct ? 'on' : ''} onClick={() => { setDiscPct(false); applyDisc('', false); }}>₹</button><button class={discPct ? 'on' : ''} onClick={() => { setDiscPct(true); applyDisc('', true); }}>%</button></div>
          </div>
        </div>

        <div class="kv">
          <span>Items</span><span>{t.items} · qty {qtyText(t.qty)}</span>
          {t.discount ? <><span>Discount</span><span>−{money(t.discount)}</span></> : null}
          {gstOn ? <><span>Taxable</span><span>{money(t.taxable)}</span></> : null}
          {gstOn && t.tax ? (interstate ? <><span>IGST</span><span>{money(t.igst)}</span></> : <><span>CGST + SGST</span><span>{money(t.cgst)} + {money(t.sgst)}</span></>) : null}
          {t.roundOff ? <><span>Round off</span><span>{money(t.roundOff)}</span></> : null}
          <span class="bold">Total</span><span class="bold big-num">{money(t.total)}</span>
        </div>

        <Chips value={way} onChange={setWay} options={ways} />

        {way === 'cash' ? (
          <>
            <Field label="Cash received" hint="to work out the change" value={given} onChange={setGiven} inputMode="decimal" placeholder={rupeeInput(t.total)} />
            <div class="chips">{quickCash.map((v) => <button key={v} class="chip" onClick={() => setGiven(rupeeInput(v))}>{money(v)}</button>)}</div>
            {change ? <div class="note ok bold">Give back {money(change)}</div> : null}
          </>
        ) : null}
        {way === 'upi' && s.upi ? <UpiQr upi={s.upi} name={s.name} amount={t.total} /> : null}
        {way === 'upi' && !s.upi ? <div class="note">Add your UPI ID in Settings to show a QR code here.</div> : null}
        {way === 'credit' ? (
          <>
            <Field label="Paid now (cash)" hint="the rest goes on khata" value={part} onChange={setPart} inputMode="decimal" placeholder="0" />
            <div class="note warn">Udhaar {money(credit)}{cust ? ` · ${cust.name}'s khata becomes ${money(balance + credit - (editing?.credit ?? 0))}` : ''}</div>
          </>
        ) : null}
        {way === 'split' ? (
          <>
            <div class="grid3">
              {(['cash', 'upi', 'card'] as PayMode[]).map((m) => (
                <Field key={m} label={m === 'upi' ? 'UPI' : m[0].toUpperCase() + m.slice(1)} value={split[m] || ''} onChange={(v) => setSplit((o) => ({ ...o, [m]: v }))} inputMode="decimal" placeholder="0" />
              ))}
            </div>
            {credit ? <div class="note warn">{money(credit)} left: goes on khata (udhaar)</div> : null}
          </>
        ) : null}
        {limitHit ? <div class="error">Over {cust!.name}'s credit limit of {money(cust!.limit)}</div> : null}
        <Field label="Note on bill" value={draft.note} onChange={(v) => set({ note: v })} placeholder="optional" />
        <button class="btn block big" disabled={busy} onClick={finish}>{busy ? 'Saving…' : editing ? 'Save changes' : `Save bill · ${money(t.total)}`}</button>
      </div>
      {pickCust ? <CustomerPicker onClose={() => setPickCust(false)} onPick={(c, walk) => {
        if (c) set({ customerId: c.id, party: c.name, phone: c.phone });
        else set({ customerId: '', party: walk?.name ?? '', phone: walk?.phone ?? '' });
        setPickCust(false);
      }} /> : null}
    </Sheet>
  );
}

export function UpiQr({ upi, name, amount, note = '' }: { upi: string; name: string; amount: number; note?: string }) {
  const svg = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(upiLink(upi, name, amount, note || 'Bill'));
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }, [upi, amount]);
  return (
    <div class="card flat center">
      <div class="qr" dangerouslySetInnerHTML={{ __html: svg }} />
      <div class="small muted">Scan with any UPI app · {money(amount)} to {upi}</div>
    </div>
  );
}

export function CustomerPicker({ onPick, onClose, walkIn = true }: { onPick: (c: Customer | null, walk?: { name: string; phone: string }) => void; onClose: () => void; walkIn?: boolean }) {
  const b = useBooks();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const list = b.customers.filter((c) => matches(`${c.name} ${c.phone}`, q)).slice(0, 50);
  const add = async () => {
    if (!name.trim()) return toast('Type the name', true);
    const ph = phone ? cleanPhone(phone) : '';
    if (phone && !ph) return toast('Phone should be 10 digits', true);
    const [c] = await save<Customer>({ id: newId(), kind: 'customer', updatedAt: 0, name: name.trim(), phone: ph, address: '', gstin: '', state: '', opening: 0, limit: 0, note: '' });
    onPick(c);
  };
  return (
    <Sheet title="Customer" onClose={onClose}>
      {adding ? (
        <div class="stack">
          <Field label="Name" value={name} onChange={setName} autofocus />
          <Field label="Mobile (for WhatsApp bills and reminders)" value={phone} onChange={setPhone} type="tel" inputMode="numeric" />
          <div class="btn-row">
            {walkIn ? <button class="btn outline" onClick={() => onPick(null, { name: name.trim(), phone: cleanPhone(phone) })}>Just on this bill</button> : null}
            <button class="btn" onClick={add}>Save customer</button>
          </div>
        </div>
      ) : (
        <div class="stack">
          <SearchBox value={q} onChange={(v) => { setQ(v); setName(v); }} placeholder="Name or mobile" autofocus />
          <div class="list flat">
            <div class="item tap" onClick={() => { setAdding(true); if (/^\d+$/.test(q)) { setPhone(q); setName(''); } }}>
              <Icon name="plus" /><div class="grow bold">New customer{q ? ` “${q}”` : ''}</div>
            </div>
            {walkIn ? <div class="item tap" onClick={() => onPick(null)}><Icon name="user" /><div class="grow">Walk-in (no name)</div></div> : null}
            {list.map((c) => {
              const bal = b.custBal.get(c.id) ?? 0;
              return (
                <div class="item tap" key={c.id} onClick={() => onPick(c)}>
                  <div class="grow">
                    <div class="bold">{c.name}</div>
                    <div class="tiny muted">{c.phone}</div>
                  </div>
                  {bal ? <span class={'num small ' + (bal > 0 ? 'danger-text' : 'ok-text')}>{money(Math.abs(bal))} {bal > 0 ? 'due' : 'adv.'}</span> : null}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Sheet>
  );
}
