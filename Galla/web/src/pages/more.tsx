// More: the menu, shop settings, printer, staff logins, backup, account.
import { useState } from 'preact/hooks';
import { EMPTY_SETTINGS } from '../../../src/shared/books';
import { STATES, cleanPhone, validGstin } from '../../../src/shared/calc';
import type { AnyRecord, GstMode, Paper, Settings } from '../../../src/shared/types';
import { api } from '../lib/api';
import { timeLabel } from '../lib/format';
import { bluetoothSupported, connectBluetooth, printerPrefs, setPrinterPrefs, testPrint, type PrintWay } from '../lib/print';
import { go } from '../lib/router';
import { allRecords, isOwner, pendingCount, restore, save, session, signOut, syncNow, useBooks, useSync } from '../lib/store';
import { Badge, Empty, Field, Icon, Seg, Select, Sheet, Spinner, Toggle, TopBar, ask, shareFile, toast, useAction, useLoad } from '../lib/ui';
import { MenuRow } from './bills';

export function More() {
  const s = session();
  const owner = isOwner();
  const sync = useSync();
  const out = async () => {
    const n = pendingCount();
    if (n && !(await ask('Not synced yet', `${n} changes are only on this phone. Signing out now loses them. Connect to the internet first.`, 'Sign out anyway', true))) return;
    if (!n && !(await ask('Sign out?', 'The shop’s data leaves this phone. It comes back when you sign in.', 'Sign out'))) return;
    await signOut();
    location.hash = '#/';
    location.reload();
  };
  return (
    <>
      <TopBar title="More" sub={`${s?.user.name} · ${owner ? 'Owner' : 'Staff'}`} />
      <div class="page">
        <div class="list">
          <MenuRow icon="receipt" text="Bills" sub="All bills, returns, reprint" onClick={() => go('/bills')} />
          <MenuRow icon="truck" text="Purchases" sub="Stock in from suppliers" onClick={() => go('/purchases')} />
          <MenuRow icon="wallet" text="Expenses" sub="Rent, salary, bills" onClick={() => go('/expenses')} />
          <MenuRow icon="chart" text="Reports" sub="Profit, GST, stock, day book, Excel" onClick={() => go('/reports')} />
          <MenuRow icon="users" text="Suppliers" onClick={() => go('/khata?tab=suppliers')} />
        </div>
        <div class="list">
          {owner ? <MenuRow icon="store" text="Shop settings" sub="Name, address, GST, UPI, bill" onClick={() => go('/settings')} /> : null}
          <MenuRow icon="printer" text="Printer" sub={printerName()} onClick={() => go('/printer')} />
          {owner ? <MenuRow icon="user" text="Staff logins" sub="Let staff bill from their phones" onClick={() => go('/staff')} /> : null}
          <MenuRow icon="cloud" text="Backup" sub={sync.lastSync ? `Online copy saved ${timeLabel(sync.lastSync)}` : 'Download a copy'} onClick={() => go('/backup')} />
          <MenuRow icon="lock" text="Account" sub="Password" onClick={() => go('/account')} />
        </div>
        <button class="btn danger-ghost" onClick={out}><Icon name="logout" /> Sign out</button>
        <p class="tiny muted center">Galla · build {__BUILD__}</p>
      </div>
    </>
  );
}

declare const __BUILD__: string;

function printerName(): string {
  const p = printerPrefs();
  return p.way === 'bluetooth' ? `Bluetooth: ${p.deviceName || 'printer'}` : p.way === 'rawbt' ? 'RawBT app' : 'Phone print';
}

export function SettingsPage({ first }: { first?: boolean }) {
  const b = useBooks();
  const [f, setF] = useState<Settings>(() => ({ ...EMPTY_SETTINGS, ...b.settings }));
  const [cats, setCats] = useState(b.settings.categories.join(', '));
  const [exp, setExp] = useState(b.settings.expenseCategories.join(', '));
  const { busy, run } = useAction();
  const set = (p: Partial<Settings>) => setF((o) => ({ ...o, ...p }));
  if (!isOwner()) return <><TopBar title="Shop settings" backTo="/more" /><Empty icon="lock" title="Only the owner can change settings" /></>;
  const submit = () => run(async () => {
    if (!f.name.trim()) throw new Error('Type the shop name');
    const gstin = f.gstin.trim().toUpperCase();
    if (gstin && !validGstin(gstin)) throw new Error('GSTIN is not valid');
    if (f.gstMode !== 'none' && !gstin) throw new Error('Type your GSTIN, or set GST to “No GST”');
    const upi = f.upi.trim();
    if (upi && !/^[\w.-]{2,}@[\w.-]{2,}$/.test(upi)) throw new Error('UPI ID looks wrong (like name@okbank)');
    const phone = f.phone ? cleanPhone(f.phone) || f.phone.trim() : '';
    const list = (t: string) => [...new Set(t.split(',').map((x) => x.trim()).filter(Boolean))].slice(0, 60);
    await save({ ...f, name: f.name.trim(), gstin, upi, phone, state: f.state || (gstin ? gstin.slice(0, 2) : ''), prefix: f.prefix.trim().slice(0, 6), categories: list(cats), expenseCategories: list(exp) });
    if (f.name.trim() !== session()?.shop.name) await api('/api/shop', { name: f.name.trim() }).catch(() => undefined);
    toast('Settings saved');
    go(first ? '/items/new' : '/more', true);
  });
  return (
    <>
      <TopBar title={first ? 'Your shop' : 'Shop settings'} backTo={first ? undefined : '/more'} />
      <div class="page">
        {first ? <div class="note">These show on your bills. You can change them later in More → Shop settings.</div> : null}
        <div class="card stack">
          <Field label="Shop name" value={f.name} onChange={(v) => set({ name: v })} />
          <Field label="Address" value={f.address} onChange={(v) => set({ address: v })} placeholder="Shop no., market, city" />
          <div class="grid2">
            <Field label="Phone on bill" value={f.phone} onChange={(v) => set({ phone: v })} type="tel" />
            <Field label="Email" hint="optional" value={f.email} onChange={(v) => set({ email: v })} type="email" />
          </div>
          <Field label="UPI ID" hint="for the QR code on bills" value={f.upi} onChange={(v) => set({ upi: v.trim() })} placeholder="name@okbank" />
        </div>
        <div class="card stack">
          <div class="bold">GST</div>
          <Seg value={f.gstMode} onChange={(v: GstMode) => set({ gstMode: v })} options={[['none', 'No GST'], ['regular', 'Regular'], ['composition', 'Composition']]} />
          {f.gstMode !== 'none' ? (
            <>
              <Field label="GSTIN" value={f.gstin} onChange={(v) => set({ gstin: v.toUpperCase() })} />
              <Select label="State" value={f.state} onChange={(v) => set({ state: v })} options={[['', 'From GSTIN'], ...Object.entries(STATES).map(([k, v]) => [k, `${v} (${k})`] as [string, string])]} />
            </>
          ) : null}
          {f.gstMode === 'regular' ? <Toggle label="Prices include GST" sub="New items: GST is inside the sale price" checked={f.taxIncl} onChange={(v) => set({ taxIncl: v })} /> : null}
          {f.gstMode === 'composition' ? <p class="small muted">Bills say “Bill of Supply” and carry the composition note; no GST is charged.</p> : null}
        </div>
        <div class="card stack">
          <div class="bold">Bill</div>
          <div class="grid2">
            <Field label="Bill number start" hint="optional" value={f.prefix} onChange={(v) => set({ prefix: v })} placeholder="e.g. GS/" />
            <Select label="Paper" value={f.paper} onChange={(v) => set({ paper: v as Paper })} options={[['58', '58 mm (2 inch)'], ['80', '80 mm (3 inch)'], ['a4', 'A4 / normal printer']]} />
          </div>
          <Field label="Message at the bottom" value={f.footer} onChange={(v) => set({ footer: v })} />
          <Toggle label="Round off to the rupee" checked={f.roundOff} onChange={(v) => set({ roundOff: v })} />
          <Toggle label="Show MRP and savings on bill" checked={f.showMrp} onChange={(v) => set({ showMrp: v })} />
        </div>
        <div class="card stack">
          <div class="bold">Stock</div>
          <Field label="Warn when stock is at (for new items)" value={String(f.lowStock)} onChange={(v) => set({ lowStock: Number(v) || 0 })} inputMode="numeric" />
          <Field label="Item categories" hint="comma separated" value={cats} onChange={setCats} />
          <Field label="Expense categories" hint="comma separated" value={exp} onChange={setExp} />
        </div>
        <button class="btn block" disabled={busy} onClick={submit}>{first ? 'Save and add items' : 'Save'}</button>
        {first ? <button class="btn block outline" onClick={() => go('/', true)}>Later</button> : null}
        {!first ? <DeleteShop /> : null}
      </div>
    </>
  );
}

function DeleteShop() {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState('');
  const { busy, run } = useAction();
  const del = () => run(async () => {
    await api('/api/shop/delete', { password: pw });
    await signOut();
    location.hash = '#/';
    location.reload();
  });
  return (
    <>
      <button class="btn danger-ghost small" onClick={() => setOpen(true)}>Delete shop and all its data</button>
      {open ? (
        <Sheet title="Delete shop" onClose={() => setOpen(false)}>
          <div class="stack">
            <div class="error">Every bill, item, khata and login of this shop is deleted for good, on every phone. Download a backup first.</div>
            <Field label="Your password" type="password" value={pw} onChange={setPw} />
            <button class="btn danger block" disabled={busy || !pw} onClick={del}>Delete for good</button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}

export function PrinterPage() {
  const b = useBooks();
  const [p, setP] = useState(printerPrefs());
  const { busy, run } = useAction();
  const update = (x: Partial<typeof p>) => {
    setPrinterPrefs(x);
    setP(printerPrefs());
  };
  const owner = isOwner();
  return (
    <>
      <TopBar title="Printer" backTo="/more" />
      <div class="page">
        <div class="card stack">
          <div class="bold">How to print bills</div>
          <Seg value={p.way} onChange={(v: PrintWay) => update({ way: v })} options={[['system', 'Phone print'], ['bluetooth', 'Bluetooth'], ['rawbt', 'RawBT app']]} />
          {p.way === 'system' ? <p class="small muted">Uses the phone’s print screen: Wi-Fi / USB printers, or “Save as PDF”. Works on every phone.</p> : null}
          {p.way === 'bluetooth' ? (
            <>
              <p class="small muted">For small Bluetooth thermal printers (58 / 80 mm). Works in Chrome on Android and on computers. Turn the printer on, then connect.</p>
              {!bluetoothSupported() ? <div class="note warn">This browser can’t use Bluetooth. Use Chrome, or the RawBT app.</div> : null}
              <button class="btn ghost" disabled={busy || !bluetoothSupported()} onClick={() => run(async () => {
                const name = await connectBluetooth();
                setP(printerPrefs());
                toast(`Connected to ${name}`);
              })}><Icon name="bluetooth" /> {p.deviceName ? `Connected: ${p.deviceName} · change` : 'Connect printer'}</button>
            </>
          ) : null}
          {p.way === 'rawbt' ? (
            <p class="small muted">Install the free “RawBT” app from the Play Store, pair your printer in it once, then bills print through it. Works with almost every Bluetooth, USB and Wi-Fi receipt printer.
              {' '}<a href="https://play.google.com/store/apps/details?id=ru.a402d.rawbtprinter" target="_blank" rel="noopener">Get RawBT</a></p>
          ) : null}
          {p.way !== 'system' ? (
            <>
              <Toggle label="Print as picture" sub="Hindi names and ₹ print right; turn off if your printer is slow" checked={p.picture} onChange={(v) => update({ picture: v })} />
              <Toggle label="Cut paper after the bill" checked={p.cut} onChange={(v) => update({ cut: v })} />
            </>
          ) : null}
        </div>
        <div class="card kv">
          <span>Paper</span><span>{b.settings.paper === 'a4' ? 'A4' : `${b.settings.paper} mm`}{owner ? <> · <a href="#/settings">change</a></> : null}</span>
        </div>
        <button class="btn block" disabled={busy} onClick={() => run(() => testPrint(b.settings))}><Icon name="printer" /> Test print</button>
      </div>
    </>
  );
}

interface StaffRow { id: number; role: string; name: string; phone: string; active: number; last_login: number | null }
interface DeviceRow { device_id: string; series: string; name: string; last_seen: number }

export function StaffPage() {
  const { data, error, loading, reload } = useLoad<{ staff: StaffRow[]; devices: DeviceRow[] }>('/api/staff');
  const [adding, setAdding] = useState(false);
  const [edit, setEdit] = useState<StaffRow | null>(null);
  const sync = useSync();
  return (
    <>
      <TopBar title="Staff logins" backTo="/more" actions={<button aria-label="Add staff" onClick={() => setAdding(true)}><Icon name="plus" /></button>} />
      <div class="page">
        <p class="small muted">Staff sign in on their own phone with their mobile number and password. They can make bills, add items, take payments and see reports. They can’t change settings, delete or cancel.</p>
        {!sync.online ? <div class="note warn">Needs internet.</div> : null}
        {loading ? <Spinner /> : error ? <div class="error">{error}</div> : (
          <>
            <div class="list">
              {data!.staff.map((u) => (
                <div class={'item' + (u.role === 'staff' ? ' tap' : '')} key={u.id} onClick={() => u.role === 'staff' && setEdit(u)}>
                  <div class="avatar">{u.name.slice(0, 1).toUpperCase()}</div>
                  <div class="grow">
                    <div class="bold">{u.name} {u.role === 'owner' ? <Badge tone="primary">Owner</Badge> : !u.active ? <Badge tone="danger">Off</Badge> : null}</div>
                    <div class="tiny muted">{u.phone}{u.last_login ? ` · last sign-in ${timeLabel(u.last_login)}` : ' · never signed in'}</div>
                  </div>
                </div>
              ))}
            </div>
            <div class="section-title">Phones billing ({data!.devices.length})</div>
            <div class="list">
              {data!.devices.map((d) => (
                <div class="item" key={d.device_id}>
                  <div class="avatar">{d.series}</div>
                  <div class="grow"><div>{d.name || 'Phone'}</div><div class="tiny muted">Bills {d.series}-1, {d.series}-2… · seen {timeLabel(d.last_seen)}</div></div>
                </div>
              ))}
            </div>
            <p class="tiny muted">Each phone gets its own letter so bill numbers never clash, even without internet.</p>
          </>
        )}
      </div>
      {adding ? <StaffSheet onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} /> : null}
      {edit ? <StaffSheet old={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} /> : null}
    </>
  );
}

function StaffSheet({ old, onClose, onDone }: { old?: StaffRow; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(old?.name ?? '');
  const [phone, setPhone] = useState(old?.phone ?? '');
  const [pw, setPw] = useState('');
  const { busy, run } = useAction();
  const submit = () => run(async () => {
    if (old) await api(`/api/staff/${old.id}`, { name, ...(pw ? { password: pw } : {}) });
    else await api('/api/staff', { name, phone, password: pw });
    toast(old ? 'Saved' : `Login made for ${name}. Tell them the password.`);
    onDone();
  });
  const toggle = () => run(async () => {
    await api(`/api/staff/${old!.id}`, { active: !old!.active });
    toast(old!.active ? 'Login turned off' : 'Login turned on');
    onDone();
  });
  const del = () => run(async () => {
    if (!(await ask(`Delete ${old!.name}'s login?`, 'Their bills stay.', 'Delete', true))) return;
    await api(`/api/staff/${old!.id}/delete`, {});
    onDone();
  });
  return (
    <Sheet title={old ? old.name : 'New staff login'} onClose={onClose}>
      <div class="stack">
        <Field label="Name" value={name} onChange={setName} autofocus={!old} />
        {!old ? <Field label="Mobile (their login)" value={phone} onChange={setPhone} type="tel" inputMode="numeric" /> : null}
        <Field label={old ? 'New password (leave empty to keep)' : 'Password'} value={pw} onChange={setPw} type="text" autocomplete="new-password" />
        <button class="btn block" disabled={busy} onClick={submit}>Save</button>
        {old ? (
          <div class="btn-row">
            <button class="btn outline" disabled={busy} onClick={toggle}>{old.active ? 'Turn off login' : 'Turn on login'}</button>
            <button class="btn danger-ghost" disabled={busy} onClick={del}>Delete</button>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

export function BackupPage() {
  const sync = useSync();
  const { busy, run } = useAction();
  const b = useBooks();
  const download = () => run(async () => {
    const data = { app: 'galla', v: 1, shop: session()?.shop.name, at: new Date().toISOString(), records: allRecords() };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    await shareFile(blob, `Galla-backup-${new Date().toISOString().slice(0, 10)}.json`, 'Galla backup');
  });
  const pick = (e: Event) => run(async () => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const data = JSON.parse(await file.text()) as { app?: string; records?: AnyRecord[] };
    if (data.app !== 'galla' || !Array.isArray(data.records)) throw new Error('This is not a Galla backup file');
    if (!(await ask('Restore backup?', `${data.records.length} records. Only missing or older entries on this phone are replaced.`, 'Restore'))) return;
    const n = await restore(data.records);
    toast(`${n} entries restored`);
  });
  return (
    <>
      <TopBar title="Backup" backTo="/more" />
      <div class="page">
        <div class="card stack">
          <div class="row"><Icon name={sync.online ? 'cloud' : 'cloud-off'} /><div class="grow bold">{sync.pending ? `${sync.pending} changes waiting for internet` : 'Everything is saved online'}</div></div>
          <p class="small muted">Every bill and change is saved on this phone first and then online, so a lost or broken phone loses nothing: sign in on a new phone and the whole shop comes back.</p>
          <div class="kv small">
            <span>Last sync</span><span>{sync.lastSync ? timeLabel(sync.lastSync) : 'not yet'}</span>
            <span>Bills</span><span>{b.bills.length}</span>
            <span>Items</span><span>{b.items.length}</span>
            <span>Customers</span><span>{b.customers.length}</span>
          </div>
          <button class="btn ghost" disabled={busy || !sync.online} onClick={() => run(async () => { await syncNow(); toast('Synced'); })}><Icon name="repeat" /> Sync now</button>
        </div>
        <div class="card stack">
          <div class="bold">Your own copy</div>
          <p class="small muted">A file with all your shop’s data. Keep it on Google Drive or WhatsApp it to yourself.</p>
          <button class="btn" disabled={busy} onClick={download}><Icon name="download" /> Download backup</button>
          {isOwner() ? <label class="btn outline"><Icon name="upload" /> Restore from file<input type="file" accept=".json,application/json" hidden onChange={pick} /></label> : null}
        </div>
      </div>
    </>
  );
}

export function AccountPage() {
  const s = session();
  const [old, setOld] = useState('');
  const [pw, setPw] = useState('');
  const { busy, run } = useAction();
  const submit = () => run(async () => {
    if (pw.length < 6) throw new Error('New password needs at least 6 characters');
    await api('/api/password', { old, password: pw });
    setOld('');
    setPw('');
    toast('Password changed. Other phones need to sign in again.');
  });
  return (
    <>
      <TopBar title="Account" backTo="/more" />
      <div class="page">
        <div class="card kv">
          <span>Name</span><span>{s?.user.name}</span>
          <span>Mobile</span><span>{s?.user.phone}</span>
          <span>Shop</span><span>{s?.shop.name}</span>
          <span>Role</span><span>{s?.user.role === 'owner' ? 'Owner' : 'Staff'}</span>
        </div>
        <div class="card stack">
          <div class="bold">Change password</div>
          <Field label="Current password" type="password" value={old} onChange={setOld} autocomplete="current-password" />
          <Field label="New password" type="password" value={pw} onChange={setPw} autocomplete="new-password" />
          <button class="btn" disabled={busy || !old || !pw} onClick={submit}>Change password</button>
        </div>
      </div>
    </>
  );
}
