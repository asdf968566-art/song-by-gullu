// Items and stock: list, add / edit, stock history and corrections, Excel import and export.
import { useMemo, useState } from 'preact/hooks';
import { itemMoves, lowStock } from '../../../src/shared/books';
import { istToday, matches, newId } from '../../../src/shared/calc';
import { ADJ_REASONS, GST_RATES, UNITS, type Item, type StockAdj } from '../../../src/shared/types';
import { itemTemplate, readSheetRows, toXlsx } from '../lib/excel';
import { money, qtyText, rupeeInput, shortDate, toPaise, toQty } from '../lib/format';
import { back, go } from '../lib/router';
import { Scanner } from '../lib/scan';
import { isOwner, remove, save, useBooks } from '../lib/store';
import { Badge, Chips, Empty, Field, Icon, SearchBox, Select, Sheet, Toggle, TopBar, ask, shareFile, toast, useAction } from '../lib/ui';

export function ItemList({ filter }: { filter?: string }) {
  const b = useBooks();
  const [q, setQ] = useState('');
  const [cat, setCat] = useState(filter === 'low' ? '__low' : '');
  const [scan, setScan] = useState(false);
  const owner = isOwner();
  const low = useMemo(() => new Set(lowStock(b).map((i) => i.id)), [b]);
  const list = useMemo(() => b.items.filter((i) =>
    (!cat || (cat === '__low' ? low.has(i.id) : i.category === cat)) && (!q || matches(`${i.name} ${i.code} ${i.category}`, q))), [b, q, cat]);
  const cats = b.settings.categories.filter((c) => b.items.some((i) => i.category === c));
  const exportAll = async () => {
    const blob = await toXlsx([{
      name: 'Items', rows: b.items, cols: [
        { title: 'Name', value: (i: Item) => i.name, width: 30 }, { title: 'Barcode', value: (i) => i.code, width: 16 },
        { title: 'Category', value: (i) => i.category }, { title: 'Unit', value: (i) => i.unit },
        { title: 'Sale price', value: (i) => i.price, money: true }, { title: 'MRP', value: (i) => i.mrp, money: true },
        { title: 'Purchase price', value: (i) => i.cost, money: true }, { title: 'GST %', value: (i) => i.gst },
        { title: 'HSN', value: (i) => i.hsn }, { title: 'Stock', value: (i) => (i.noStock ? '' : b.stock.get(i.id) ?? 0) },
        { title: 'Low stock', value: (i) => i.lowAt },
      ],
    }]);
    await shareFile(blob, 'Items.xlsx', 'Items');
  };
  return (
    <>
      <TopBar title="Items" sub={`${b.items.length} items${low.size ? ` · ${low.size} running low` : ''}`}
        actions={<>
          <button aria-label="Scan barcode" onClick={() => setScan(true)}><Icon name="scan" /></button>
          <button aria-label="Add item" onClick={() => go('/items/new')}><Icon name="plus" /></button>
        </>} />
      <div class="page">
        <SearchBox value={q} onChange={setQ} placeholder="Search items" />
        <Chips value={cat} onChange={setCat} options={[['', 'All'], ...(low.size ? [['__low', `Running low (${low.size})`] as [string, string]] : []), ...cats.map((c) => [c, c] as [string, string])]} />
        {list.length ? (
          <div class="list">
            {list.slice(0, 400).map((i) => {
              const st = b.stock.get(i.id);
              return (
                <div class="item tap" key={i.id} onClick={() => go(`/items/${i.id}`)}>
                  <div class="grow">
                    <div class="bold ellipsis">{i.name}</div>
                    <div class="tiny muted">{[i.category, i.code].filter(Boolean).join(' · ') || i.unit}</div>
                  </div>
                  <div class="right">
                    <div class="bold num">{money(i.price)}</div>
                    {st !== undefined ? <div class={'tiny num ' + (low.has(i.id) ? 'danger-text bold' : 'muted')}>{qtyText(st)} {i.unit}</div> : <div class="tiny muted">no stock count</div>}
                  </div>
                </div>
              );
            })}
          </div>
        ) : b.items.length ? <Empty icon="search" title="Nothing found" /> : (
          <Empty icon="box" title="Add your first items">
            <div class="btn-row" style="margin-top:12px">
              <a class="btn" href="#/items/new">Add item</a>
              <a class="btn outline" href="#/items/import">Import from Excel</a>
            </div>
          </Empty>
        )}
        {b.items.length ? (
          <div class="btn-row">
            <a class="btn outline small" href="#/items/import"><Icon name="upload" size={16} /> Import</a>
            {owner ? <button class="btn outline small" onClick={exportAll}><Icon name="download" size={16} /> Export Excel</button> : null}
          </div>
        ) : null}
      </div>
      {scan ? <Scanner onClose={() => setScan(false)} onCode={(c) => {
        const it = b.items.find((i) => i.code && i.code.toLowerCase() === c.toLowerCase());
        if (it) go(`/items/${it.id}`);
        else go(`/items/new?code=${encodeURIComponent(c)}`);
      }} /> : null}
    </>
  );
}

export function ItemForm({ id, code: startCode }: { id?: string; code?: string }) {
  const b = useBooks();
  const s = b.settings;
  const old = id ? (b.byId.get(id) as Item | undefined) : undefined;
  const gstOn = s.gstMode === 'regular';
  const [f, setF] = useState(() => ({
    name: old?.name ?? '', code: old?.code ?? startCode ?? '', category: old?.category ?? '', unit: old?.unit ?? 'pcs',
    price: rupeeInput(old?.price ?? 0), mrp: rupeeInput(old?.mrp ?? 0), cost: rupeeInput(old?.cost ?? 0),
    gst: String(old?.gst ?? 0), hsn: old?.hsn ?? '', taxIncl: old?.taxIncl ?? s.taxIncl,
    opening: old ? qtyText(old.opening) : '', lowAt: old ? qtyText(old.lowAt) : String(s.lowStock), noStock: old?.noStock ?? false,
  }));
  const [scan, setScan] = useState(false);
  const [newCat, setNewCat] = useState('');
  const { busy, run } = useAction();
  const set = (p: Partial<typeof f>) => setF((o) => ({ ...o, ...p }));
  const submit = () => run(async () => {
    const name = f.name.trim();
    if (!name) throw new Error('Type the item name');
    const price = toPaise(f.price);
    if (!(price >= 0)) throw new Error('Sale price is not a number');
    const code = f.code.trim();
    if (code) {
      const dup = b.items.find((i) => i.id !== id && i.code && i.code.toLowerCase() === code.toLowerCase());
      if (dup) throw new Error(`Barcode ${code} is already on ${dup.name}`);
    }
    const same = b.items.find((i) => i.id !== id && i.name.toLowerCase() === name.toLowerCase());
    if (same && !(await ask('Same name', `“${same.name}” is already in your items. Save another one?`, 'Save'))) return;
    let category = f.category;
    if (category === '__new') {
      category = newCat.trim();
      if (category && !s.categories.includes(category) && isOwner()) await save({ ...s, categories: [...s.categories, category] });
    }
    const item: Item = {
      ...(old ?? { id: newId(), kind: 'item', updatedAt: 0 }), kind: 'item',
      name, code, category, unit: f.unit, price, mrp: toPaise(f.mrp) || 0, cost: toPaise(f.cost) || 0,
      gst: Number(f.gst) || 0, hsn: f.hsn.trim(), taxIncl: f.taxIncl,
      opening: old ? old.opening : toQty(f.opening) || 0, lowAt: toQty(f.lowAt) || 0, noStock: f.noStock,
    } as Item;
    const [saved] = await save(item);
    toast(old ? 'Item saved' : 'Item added');
    if (old) back(`/items/${saved.id}`);
    else go('/items', true);
  });
  return (
    <>
      <TopBar title={old ? 'Edit item' : 'New item'} backTo={old ? `/items/${old.id}` : '/items'} />
      <div class="page">
        <div class="card stack">
          <Field label="Item name" value={f.name} onChange={(v) => set({ name: v })} autofocus={!old} placeholder="e.g. Tata Salt 1kg" />
          <div class="row" style="align-items:flex-end">
            <div class="grow"><Field label="Barcode / code" hint="optional" value={f.code} onChange={(v) => set({ code: v })} /></div>
            <button class="btn outline" aria-label="Scan barcode" onClick={() => setScan(true)}><Icon name="scan" /></button>
          </div>
          <div class="grid2">
            <Field label="Sale price ₹" value={f.price} onChange={(v) => set({ price: v })} inputMode="decimal" />
            <Select label="Unit" value={f.unit} onChange={(v) => set({ unit: v })} options={UNITS.map((u) => [u, u])} />
          </div>
          <div class="grid2">
            <Field label="Purchase price ₹" hint="for profit" value={f.cost} onChange={(v) => set({ cost: v })} inputMode="decimal" />
            <Field label="MRP ₹" hint="optional" value={f.mrp} onChange={(v) => set({ mrp: v })} inputMode="decimal" />
          </div>
          <Select label="Category" value={f.category} onChange={(v) => set({ category: v })}
            options={[['', 'None'], ...s.categories.map((c) => [c, c] as [string, string]), ['__new', '+ New category']]} />
          {f.category === '__new' ? <Field label="New category" value={newCat} onChange={setNewCat} /> : null}
        </div>
        {gstOn ? (
          <div class="card stack">
            <div class="grid2">
              <Select label="GST %" value={f.gst} onChange={(v) => set({ gst: v })} options={GST_RATES.map((g) => [String(g), g + '%'])} />
              <Field label="HSN / SAC" value={f.hsn} onChange={(v) => set({ hsn: v })} inputMode="numeric" />
            </div>
            <Toggle label="Sale price includes GST" sub={f.taxIncl ? 'GST is worked out from inside the price' : 'GST is added on top of the price'} checked={f.taxIncl} onChange={(v) => set({ taxIncl: v })} />
          </div>
        ) : null}
        <div class="card stack">
          <Toggle label="Count stock for this item" sub="Off for services and loose items" checked={!f.noStock} onChange={(v) => set({ noStock: !v })} />
          {!f.noStock ? (
            <div class="grid2">
              {!old ? <Field label="Stock now" value={f.opening} onChange={(v) => set({ opening: v })} inputMode="decimal" placeholder="0" /> : <div class="field"><span>Stock now</span><div class="input">{qtyText(b.stock.get(old.id) ?? 0)} {old.unit}</div></div>}
              <Field label="Warn when stock is at" value={f.lowAt} onChange={(v) => set({ lowAt: v })} inputMode="decimal" />
            </div>
          ) : null}
          {old && !f.noStock ? <p class="tiny muted">To change the stock, use “Correct stock” on the item page.</p> : null}
        </div>
        <button class="btn block" disabled={busy} onClick={submit}>{old ? 'Save' : 'Add item'}</button>
      </div>
      {scan ? <Scanner onClose={() => setScan(false)} onCode={(c) => set({ code: c })} /> : null}
    </>
  );
}

export function ItemView({ id }: { id: string }) {
  const b = useBooks();
  const i = b.byId.get(id) as Item | undefined;
  const [adj, setAdj] = useState(false);
  if (!i || i.deleted) return <><TopBar title="Item" backTo="/items" /><Empty title="Item not found" /></>;
  const st = b.stock.get(i.id);
  const moves = itemMoves(b, i.id);
  const owner = isOwner();
  const sold30 = moves.filter((m) => m.what === 'Sold' && m.date >= new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10)).reduce((a, m) => a - m.qty, 0);
  const del = async () => {
    if (!(await ask(`Delete ${i.name}?`, 'Old bills keep the item’s name. It won’t show in the list any more.', 'Delete', true))) return;
    await remove(i);
    toast('Item deleted');
    go('/items', true);
  };
  return (
    <>
      <TopBar title={i.name} sub={[i.category, i.code].filter(Boolean).join(' · ')} backTo="/items"
        actions={<button aria-label="Edit" onClick={() => go(`/items/${i.id}/edit`)}><Icon name="edit" /></button>} />
      <div class="page">
        <div class="stats">
          <div class="stat"><div class="label">Sale price</div><div class="value">{money(i.price)}</div></div>
          {st !== undefined ? <div class="stat"><div class="label">In stock</div><div class={'value' + (st <= i.lowAt ? ' danger-text' : '')}>{qtyText(st)} <span class="small">{i.unit}</span></div></div> : null}
          {owner && i.cost ? <div class="stat"><div class="label">Profit each</div><div class="value">{money(i.price - i.cost)}</div></div> : null}
          <div class="stat"><div class="label">Sold in 30 days</div><div class="value">{qtyText(sold30)}</div></div>
        </div>
        {st !== undefined ? (
          <div class="btn-row">
            <button class="btn ghost" onClick={() => setAdj(true)}><Icon name="edit" /> Correct stock</button>
            <a class="btn ghost" href={`#/purchases/new?item=${i.id}`}><Icon name="truck" /> Stock in</a>
          </div>
        ) : null}
        <div class="section-title">History</div>
        {moves.length ? (
          <div class="list">
            {moves.slice(0, 100).map((m, k) => (
              <div class="item tap" key={k} onClick={() => m.refId && go(m.what === 'Sold' ? `/bills/${m.refId}` : m.what === 'Bought' ? `/purchases/${m.refId}` : m.what === 'Returned' ? `/returns/${m.refId}` : `/items/${i.id}`)}>
                <div class="grow">
                  <div>{m.what} <span class="muted small">· {m.ref}</span></div>
                  <div class="tiny muted">{shortDate(m.date)}</div>
                </div>
                <div class={'num bold ' + (m.qty < 0 ? 'danger-text' : 'ok-text')}>{m.qty > 0 ? '+' : ''}{qtyText(m.qty)}</div>
              </div>
            ))}
          </div>
        ) : <p class="small muted">No sales or stock changes yet. Opening stock: {qtyText(i.opening)}.</p>}
        {owner ? <button class="btn danger-ghost" onClick={del}><Icon name="trash" /> Delete item</button> : null}
      </div>
      {adj ? <AdjustSheet item={i} stock={st ?? 0} onClose={() => setAdj(false)} /> : null}
    </>
  );
}

function AdjustSheet({ item, stock, onClose }: { item: Item; stock: number; onClose: () => void }) {
  const [mode, setMode] = useState<'set' | 'add' | 'remove'>('set');
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('count');
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  const n = toQty(qty);
  const change = !(n >= 0) ? 0 : mode === 'set' ? Math.round((n - stock) * 1000) / 1000 : mode === 'add' ? n : -n;
  const submit = () => run(async () => {
    if (!(n >= 0)) throw new Error('Type a quantity');
    if (!change) throw new Error('Stock is already that');
    await save<StockAdj>({ id: newId(), kind: 'stockadj', updatedAt: 0, itemId: item.id, date: istToday(), time: Date.now(), qty: change, reason: ADJ_REASONS.find((r) => r[0] === reason)?.[1] ?? reason, note: note.trim() });
    toast('Stock corrected');
    onClose();
  });
  return (
    <Sheet title={`Correct stock: ${item.name}`} onClose={onClose}>
      <div class="stack">
        <div class="note">Stock now: <b>{qtyText(stock)} {item.unit}</b></div>
        <div class="seg">
          <button class={mode === 'set' ? 'on' : ''} onClick={() => setMode('set')}>Set to</button>
          <button class={mode === 'add' ? 'on' : ''} onClick={() => setMode('add')}>Add</button>
          <button class={mode === 'remove' ? 'on' : ''} onClick={() => setMode('remove')}>Remove</button>
        </div>
        <Field label={mode === 'set' ? 'Counted stock' : 'Quantity'} value={qty} onChange={setQty} inputMode="decimal" autofocus />
        <Select label="Reason" value={reason} onChange={setReason} options={ADJ_REASONS} />
        <Field label="Note" value={note} onChange={setNote} placeholder="optional" />
        {change ? <div class={'note ' + (change < 0 ? 'warn' : 'ok')}>Stock becomes {qtyText(stock + change)} ({change > 0 ? '+' : ''}{qtyText(change)})</div> : null}
        <button class="btn block" disabled={busy} onClick={submit}>Save</button>
      </div>
    </Sheet>
  );
}

export function ItemImport() {
  const b = useBooks();
  const s = b.settings;
  const [rows, setRows] = useState<Record<string, unknown>[] | null>(null);
  const [error, setError] = useState('');
  const { busy, run } = useAction();
  const pick = async (e: Event) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    setError('');
    try {
      setRows(await readSheetRows(file, 'items'));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const num = (v: unknown) => {
    const n = Number(String(v ?? '').replace(/[₹,%\s]/g, ''));
    return Number.isFinite(n) ? n : 0;
  };
  const doImport = () => run(async () => {
    if (!rows?.length) return;
    const byName = new Map(b.items.map((i) => [i.name.toLowerCase(), i]));
    const byCode = new Map(b.items.filter((i) => i.code).map((i) => [i.code.toLowerCase(), i]));
    const out: Item[] = [];
    const cats = new Set(s.categories);
    let updated = 0;
    for (const r of rows) {
      const name = String(r.name).trim().slice(0, 120);
      const code = String(r.code ?? '').trim();
      const old = (code && byCode.get(code.toLowerCase())) || byName.get(name.toLowerCase());
      const unit = String(r.unit ?? '').trim().toLowerCase();
      const category = String(r.category ?? '').trim();
      if (category) cats.add(category);
      const item: Item = {
        ...(old ?? { id: newId(), kind: 'item', updatedAt: 0, opening: num(r.opening), lowAt: r.lowAt != null ? num(r.lowAt) : s.lowStock }),
        kind: 'item', name, code: code || old?.code || '', category: category || old?.category || '',
        unit: UNITS.includes(unit) ? unit : old?.unit || 'pcs',
        price: r.price != null ? Math.round(num(r.price) * 100) : old?.price ?? 0,
        mrp: r.mrp != null ? Math.round(num(r.mrp) * 100) : old?.mrp ?? 0,
        cost: r.cost != null ? Math.round(num(r.cost) * 100) : old?.cost ?? 0,
        gst: r.gst != null ? num(r.gst) : old?.gst ?? 0, hsn: String(r.hsn ?? old?.hsn ?? ''),
        taxIncl: old?.taxIncl ?? s.taxIncl,
      } as Item;
      if (old) updated++;
      out.push(item);
    }
    for (let i = 0; i < out.length; i += 300) await save(...out.slice(i, i + 300));
    if (isOwner() && cats.size !== s.categories.length) await save({ ...s, categories: [...cats] });
    toast(`${out.length - updated} added, ${updated} updated`);
    go('/items', true);
  });
  return (
    <>
      <TopBar title="Import items" backTo="/items" />
      <div class="page">
        <div class="card stack">
          <p class="small">Pick an Excel (.xlsx) or CSV file. The first row should have column names like <b>Name, Barcode, Category, Unit, Sale price, MRP, Purchase price, GST %, HSN, Stock</b>. Items with the same name or barcode are updated.</p>
          <button class="btn outline" onClick={async () => shareFile(await itemTemplate(), 'Galla-items-template.xlsx')}><Icon name="download" /> Download a sample sheet</button>
          <label class="btn"><Icon name="upload" /> Choose file<input type="file" accept=".xlsx,.csv" hidden onChange={pick} /></label>
          {error ? <div class="error">{error}</div> : null}
        </div>
        {rows ? (
          <>
            <div class="section-title">{rows.length} items found</div>
            <div class="list">
              {rows.slice(0, 30).map((r, k) => (
                <div class="item" key={k}>
                  <div class="grow"><div class="bold">{String(r.name)}</div><div class="tiny muted">{[r.code, r.category, r.unit].filter(Boolean).join(' · ')}</div></div>
                  <div class="right small">{r.price != null ? money(Math.round(num(r.price) * 100)) : ''}{r.opening != null ? <div class="tiny muted">Stock {String(r.opening)}</div> : null}</div>
                </div>
              ))}
            </div>
            {rows.length > 30 ? <p class="small muted center">…and {rows.length - 30} more</p> : null}
            <button class="btn block" disabled={busy || !rows.length} onClick={doImport}>Import {rows.length} items</button>
          </>
        ) : null}
        <Badge>Tip</Badge>
        <p class="small muted">Stock in the file is used only for new items. To change stock of items you already have, use Purchase (stock in) or Correct stock.</p>
      </div>
    </>
  );
}
