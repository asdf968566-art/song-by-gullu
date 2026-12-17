// Owner pages: business settings (printed on bills), staff and delivery logins, offers, backup, activity log.
import { useEffect, useState } from 'preact/hooks';
import { STATES, toPaise } from '../../../src/shared/calc';
import { api, del, fileToDataUrl, pickFile, post, put } from '../lib/api';
import { useCatalog } from '../lib/catalog';
import { money, rupeeInput, timeLabel, waLink } from '../lib/format';
import { refreshSession, useSession, type Business } from '../lib/store';
import {
  Area, ask, Badge, copy, Empty, ErrorBox, Field, Icon, Select, Sheet, shareFile, Spinner, Toggle, TopBar, useAction, useLoad,
} from '../lib/ui';
import { MedPicker } from '../pages/returns';

const stateOptions: [string, string][] = [['', 'Select state'], ...Object.entries(STATES).map(([k, v]) => [k, v] as [string, string])];

export function SettingsPage() {
  const s = useSession();
  const owner = s.user?.role === 'owner';
  const { data, error, reload } = useLoad<Business>('/api/settings');
  const [f, setF] = useState<Record<string, string | boolean> | null>(null);
  const { busy, run } = useAction();
  useEffect(() => {
    if (data && !f) {
      setF({
        ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === 'boolean' ? v : v == null ? '' : String(v)])),
        min_order: rupeeInput(data.min_order),
      });
    }
  }, [data, f]);
  if (error) return <><TopBar title="Settings" backTo="/more" /><div class="page"><ErrorBox error={error} retry={reload} /></div></>;
  if (!f) return <><TopBar title="Settings" backTo="/more" /><div class="page"><Spinner /></div></>;
  const set = (k: string) => (v: string | boolean) => setF({ ...f, [k]: v });
  const t = (k: string) => String(f[k] ?? '');
  const logo = () => run(async () => {
    const file = await pickFile('image/*');
    if (!file) return;
    const { id } = await post<{ id: number }>('/api/files', { kind: 'logo', data: await fileToDataUrl(file, 600) });
    setF({ ...f, logo_file: String(id) });
  });
  const save = () => run(async () => {
    await put('/api/settings', {
      ...f,
      min_order: toPaise(t('min_order')) || 0,
      min_expiry_months: Number(t('min_expiry_months')) || 0,
      default_credit_days: Number(t('default_credit_days')) || 0,
      logo_file: t('logo_file') ? Number(t('logo_file')) : null,
    });
    await refreshSession();
  }, 'Settings saved');
  return (
    <>
      <TopBar title="Settings" sub="Printed on every bill" backTo="/more" />
      <div class="page">
        {!owner ? <div class="note">Only the owner can change settings.</div> : null}
        <fieldset disabled={!owner} class="stack" style="border:0;padding:0;margin:0">
          <div class="card stack">
            <div class="row">
              {t('logo_file') ? <img class="thumb" src={`/api/files/${t('logo_file')}`} alt="Logo" /> : <div class="thumb"><Icon name="store" /></div>}
              <div class="grow"><div class="bold">Logo</div><div class="tiny muted">Shows in the app and on bills</div></div>
              <button class="btn outline small" type="button" onClick={logo}>{t('logo_file') ? 'Change' : 'Add'}</button>
              {t('logo_file') ? <button class="btn danger-ghost small" type="button" onClick={() => set('logo_file')('')}>Remove</button> : null}
            </div>
            <Field label="Business name" value={t('name')} onChange={set('name')} />
            <Area label="Address" rows={2} value={t('address')} onChange={set('address')} />
            <div class="grid2">
              <Field label="City" value={t('city')} onChange={set('city')} />
              <Field label="PIN code" inputMode="numeric" value={t('pincode')} onChange={set('pincode')} />
            </div>
            <Select label="State" value={t('state_code')} onChange={set('state_code')} options={stateOptions} />
            <div class="grid2">
              <Field label="Phone" type="tel" value={t('phone')} onChange={set('phone')} />
              <Field label="WhatsApp" type="tel" value={t('whatsapp')} onChange={set('whatsapp')} />
            </div>
            <Field label="Email" type="email" value={t('email')} onChange={set('email')} />
          </div>
          <div class="section-title">Licences</div>
          <div class="card stack">
            <Field label="GSTIN" value={t('gstin')} maxLength={15} onChange={(v) => set('gstin')(v.toUpperCase())} />
            <Field label="Drug licence no. (20B / 21B)" value={t('dl_no')} onChange={set('dl_no')} />
            <Field label="FSSAI no." hint="optional" value={t('fssai')} onChange={set('fssai')} />
          </div>
          <div class="section-title">Getting paid</div>
          <div class="card stack">
            <div class="grid2">
              <Field label="UPI ID" placeholder="name@bank" value={t('upi_id')} onChange={set('upi_id')} />
              <Field label="Name on UPI" value={t('upi_name')} onChange={set('upi_name')} />
            </div>
            <div class="grid2">
              <Field label="Bank" value={t('bank_name')} onChange={set('bank_name')} />
              <Field label="Branch" value={t('bank_branch')} onChange={set('bank_branch')} />
            </div>
            <div class="grid2">
              <Field label="Account no." inputMode="numeric" value={t('bank_account')} onChange={set('bank_account')} />
              <Field label="IFSC" value={t('bank_ifsc')} onChange={(v) => set('bank_ifsc')(v.toUpperCase())} />
            </div>
          </div>
          <div class="section-title">Bills and orders</div>
          <div class="card stack">
            <div class="grid2">
              <Field label="Bill number starts with" value={t('invoice_prefix')} maxLength={6} onChange={set('invoice_prefix')} />
              <Field label="Credit note starts with" value={t('credit_prefix')} maxLength={6} onChange={set('credit_prefix')} />
            </div>
            <div class="grid2">
              <Field label="Credit days for new customers" inputMode="numeric" value={t('default_credit_days')} onChange={set('default_credit_days')} />
              <Field label="Minimum order ₹" hint="0 = none" inputMode="decimal" value={t('min_order')} onChange={set('min_order')} />
            </div>
            <Select label="Don't sell batches expiring within" value={t('min_expiry_months')} onChange={set('min_expiry_months')}
              options={[['0', 'No limit'], ['1', '1 month'], ['2', '2 months'], ['3', '3 months'], ['4', '4 months'], ['6', '6 months']]} />
            <Toggle label="Show stock numbers to customers" sub="Off: they only see In stock / Few left / Out of stock" checked={!!f.show_stock_qty} onChange={set('show_stock_qty')} />
            <Area label="Terms on the bill" rows={3} value={t('terms')} onChange={set('terms')} />
            <Area label="Delivery note for customers" placeholder="e.g. Orders before 2 pm are delivered the same day." rows={2} value={t('delivery_note')} onChange={set('delivery_note')} />
          </div>
        </fieldset>
        {owner ? <button class="btn block" disabled={busy} onClick={save}>Save settings</button> : null}
      </div>
    </>
  );
}

export function StaffPage() {
  const s = useSession();
  const owner = s.user?.role === 'owner';
  const { data, error, loading, reload } = useLoad<{ items: any[] }>('/api/staff');
  const [add, setAdd] = useState(false);
  const [edit, setEdit] = useState<any | null>(null);
  const [login, setLogin] = useState<{ name: string; phone: string; password: string } | null>(null);
  const ROLE: Record<string, string> = { owner: 'Owner', staff: 'Staff', delivery: 'Delivery' };
  return (
    <>
      <TopBar title="Staff & delivery" backTo="/more" actions={owner ? <button aria-label="Add" onClick={() => setAdd(true)}><Icon name="plus" /></button> : null} />
      <div class="page">
        <div class="note">Staff can take orders, make bills and change stock. Delivery people only see the orders given to them.</div>
        {owner ? <button class="btn" onClick={() => setAdd(true)}><Icon name="plus" /> Add a person</button> : null}
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data ? (
          <div class="list">
            {data.items.map((u) => (
              <div class={'item' + (owner && u.role !== 'owner' ? ' tap' : '')} key={u.id} onClick={() => owner && u.role !== 'owner' && setEdit(u)}>
                <Icon name={u.role === 'delivery' ? 'truck' : 'user'} />
                <div class="grow">
                  <div class="bold">{u.name}</div>
                  <div class="tiny muted">{u.phone} · {u.last_login ? `last seen ${timeLabel(u.last_login)}` : 'not signed in yet'}</div>
                </div>
                <Badge tone={u.status === 'active' ? '' : 'danger'}>{u.status === 'active' ? ROLE[u.role] : 'Blocked'}</Badge>
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {add ? <StaffSheet onClose={() => setAdd(false)} onDone={(l) => { setAdd(false); setLogin(l); reload(); }} /> : null}
      {edit ? <StaffSheet user={edit} onClose={() => setEdit(null)} onDone={(l) => { setEdit(null); if (l) setLogin(l); reload(); }} /> : null}
      {login ? <StaffLogin login={login} onClose={() => setLogin(null)} /> : null}
    </>
  );
}

function StaffSheet({ user, onClose, onDone }: { user?: any; onClose: () => void; onDone: (login: { name: string; phone: string; password: string } | null) => void }) {
  const [name, setName] = useState(user?.name ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [role, setRole] = useState(user?.role ?? 'staff');
  const { busy, run } = useAction();
  const save = () => run(async () => {
    if (user) {
      await put(`/api/staff/${user.id}`, { name, role, status: user.status });
      onDone(null);
    } else {
      const r = await post<{ phone: string; password: string }>('/api/staff', { name, phone, role });
      onDone({ name, ...r });
    }
  }, user ? 'Saved' : undefined);
  const block = () => run(async () => {
    const blocking = user.status === 'active';
    if (blocking && !(await ask(`Block ${user.name}?`, 'They are signed out and cannot sign in.', 'Block', true))) return;
    await put(`/api/staff/${user.id}`, { name: user.name, role: user.role, status: blocking ? 'blocked' : 'active' });
    onDone(null);
  }, user.status === 'active' ? 'Blocked' : 'Unblocked');
  const reset = () => run(async () => {
    if (!(await ask(`New password for ${user.name}?`, 'The old password stops working.', 'Make new password'))) return;
    const r = await post<{ phone: string; password: string }>(`/api/staff/${user.id}/reset`, {});
    onDone({ name: user.name, ...r });
  });
  return (
    <Sheet title={user ? user.name : 'Add a person'} onClose={onClose}>
      <div class="stack">
        <Field label="Name" value={name} onChange={setName} />
        {!user ? <Field label="Mobile" type="tel" inputMode="numeric" value={phone} onChange={setPhone} /> : null}
        <Select label="Work" value={role} onChange={setRole} options={[['staff', 'Staff (orders, bills, stock)'], ['delivery', 'Delivery']]} />
        <button class="btn block" disabled={busy} onClick={save}>{user ? 'Save' : 'Add and get login'}</button>
        {user ? (
          <div class="btn-row">
            <button class="btn outline" disabled={busy} onClick={reset}>New password</button>
            <button class={'btn ' + (user.status === 'active' ? 'danger-ghost' : 'outline')} disabled={busy} onClick={block}>{user.status === 'active' ? 'Block' : 'Unblock'}</button>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

function StaffLogin({ login, onClose }: { login: { name: string; phone: string; password: string }; onClose: () => void }) {
  const s = useSession();
  const text = `${s.business?.name} app login for ${login.name}\nOpen: ${location.origin}\nMobile: ${login.phone}\nPassword: ${login.password}\n(Set your own password after signing in.)`;
  return (
    <Sheet title="Login" onClose={onClose}>
      <div class="stack">
        <p class="small muted">Give this to {login.name}. The password is shown only now.</p>
        <div class="card flat kv"><span>Mobile</span><span class="bold">{login.phone}</span><span>Password</span><span class="bold">{login.password}</span></div>
        <div class="btn-row">
          <a class="btn wa" target="_blank" rel="noopener" href={waLink(login.phone, text)}><Icon name="chat" /> WhatsApp</a>
          <button class="btn outline" onClick={() => copy(text, 'Login copied')}><Icon name="copy" /> Copy</button>
        </div>
      </div>
    </Sheet>
  );
}

export function OffersPage() {
  const { data, error, loading, reload } = useLoad<{ items: any[] }>('/api/offers');
  const cat = useCatalog();
  const [add, setAdd] = useState(false);
  const { busy, run } = useAction();
  const toggle = (o: any) => run(async () => { await put(`/api/offers/${o.id}`, { active: !o.active }); await reload(); });
  const remove = (o: any) => run(async () => {
    if (!(await ask('Delete this offer?', o.title, 'Delete', true))) return;
    await del(`/api/offers/${o.id}`);
    await reload();
  }, 'Deleted');
  return (
    <>
      <TopBar title="Offers" backTo="/more" actions={<button aria-label="Add" onClick={() => setAdd(true)}><Icon name="plus" /></button>} />
      <div class="page">
        <div class="note">Offers show on your customers' home page. You can also send them as a notification.</div>
        <button class="btn" onClick={() => setAdd(true)}><Icon name="plus" /> New offer</button>
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !data.items.length ? <Empty icon="tag" title="No offers yet" /> : null}
        {data?.items.length ? (
          <div class="list">
            {data.items.map((o) => (
              <div class="item" key={o.id} style="align-items:flex-start">
                <Icon name="tag" />
                <div class="grow">
                  <div class="bold">{o.title}</div>
                  {o.body ? <div class="small">{o.body}</div> : null}
                  {o.product_id ? <div class="tiny muted">{cat.byId.get(o.product_id)?.n ?? 'Medicine'}</div> : null}
                  <div class="btn-row" style="margin-top:6px">
                    <button class="btn outline small" disabled={busy} onClick={() => toggle(o)}>{o.active ? 'Hide' : 'Show again'}</button>
                    <button class="btn danger-ghost small" disabled={busy} onClick={() => remove(o)}>Delete</button>
                  </div>
                </div>
                {!o.active ? <Badge>Hidden</Badge> : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {add ? <OfferSheet onClose={() => setAdd(false)} onDone={() => { setAdd(false); reload(); }} /> : null}
    </>
  );
}

function OfferSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const cat = useCatalog();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [product, setProduct] = useState<{ id: number; n: string } | null>(null);
  const [pick, setPick] = useState(false);
  const [notify, setNotify] = useState(true);
  const { busy, run } = useAction();
  const save = () => run(async () => {
    await post('/api/offers', { title, body: text, product_id: product?.id ?? null, notify });
    onDone();
  }, notify ? 'Offer sent' : 'Offer added');
  if (pick) return <MedPicker items={cat.items} title="Medicine on offer" onClose={() => setPick(false)} onPick={(m) => { setProduct(m); setPick(false); if (!title) setTitle(m.n); }} />;
  return (
    <Sheet title="New offer" onClose={onClose}>
      <div class="stack">
        <Field label="Title" placeholder="e.g. Buy 10 get 2 free on Dolo 650" value={title} onChange={setTitle} />
        <Area label="Details" rows={2} value={text} onChange={setText} />
        <button class="btn outline" onClick={() => setPick(true)}><Icon name="pill" /> {product ? product.n : 'Link a medicine (optional)'}</button>
        <Toggle label="Send a notification" sub="to every approved customer" checked={notify} onChange={setNotify} />
        <button class="btn block" disabled={busy || !title.trim()} onClick={save}>Add offer</button>
      </div>
    </Sheet>
  );
}

export function BackupPage() {
  const { busy, run } = useAction();
  const download = () => run(async () => {
    const data = await api('/api/backup');
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    await shareFile(blob, `mediorder-backup-${new Date().toISOString().slice(0, 10)}.json`, 'MediOrder backup');
  });
  const restore = () => run(async () => {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    let backup: { app?: string; at?: string; tables?: Record<string, unknown[]> };
    try {
      backup = JSON.parse(await file.text());
    } catch {
      throw new Error('This is not a backup file');
    }
    if (backup.app !== 'mediorder') throw new Error('This is not a MediOrder backup file');
    const counts = `${backup.tables?.customers?.length ?? 0} customers, ${backup.tables?.products?.length ?? 0} medicines, ${backup.tables?.invoices?.length ?? 0} bills`;
    const r = await ask('Replace everything?', `Everything in the app now is replaced by the backup of ${backup.at?.slice(0, 10)} (${counts}). Type RESTORE to go on.`, 'Restore', true, { label: 'Type RESTORE', required: true });
    if (!r || r.trim().toUpperCase() !== 'RESTORE') return;
    await post('/api/restore', { confirm: 'RESTORE', backup });
    location.reload();
  }, 'Backup restored');
  return (
    <>
      <TopBar title="Backup" backTo="/more" />
      <div class="page">
        <div class="card stack tight">
          <div class="bold">Download a backup</div>
          <p class="small muted">One file with all customers, medicines, stock, orders, bills and payments. Keep it on Google Drive or WhatsApp it to yourself every week.</p>
          <button class="btn" disabled={busy} onClick={download}><Icon name="download" /> Download backup</button>
        </div>
        <div class="card stack tight">
          <div class="bold">Restore</div>
          <p class="small muted">Puts a backup file back. Everything in the app now is replaced, and everyone has to sign in again.</p>
          <button class="btn danger-ghost" disabled={busy} onClick={restore}><Icon name="undo" /> Restore from a file</button>
        </div>
      </div>
    </>
  );
}

export function AuditPage() {
  const { data, error, loading, reload } = useLoad<{ items: any[] }>('/api/audit');
  const detail = (d: string) => {
    if (!d) return '';
    try {
      const v = JSON.parse(d);
      if (typeof v !== 'object' || v === null) return String(v);
      return Object.entries(v).map(([k, x]) => `${k}: ${/amount|total|limit|opening/.test(k) && typeof x === 'number' ? money(x) : String(x)}`).join(', ');
    } catch {
      return d;
    }
  };
  return (
    <>
      <TopBar title="Activity" sub="Who did what" backTo="/more" />
      <div class="page">
        {error ? <ErrorBox error={error} retry={reload} /> : null}
        {loading && !data ? <Spinner /> : null}
        {data && !data.items.length ? <Empty icon="list" title="Nothing yet" /> : null}
        {data?.items.length ? (
          <div class="list">
            {data.items.map((a) => (
              <div class="item" key={a.id}>
                <div class="grow">
                  <div class="small"><b>{a.name ?? 'System'}</b> · {a.action}</div>
                  {a.detail ? <div class="tiny muted" style="overflow-wrap:anywhere">{detail(a.detail)}</div> : null}
                </div>
                <div class="tiny muted">{timeLabel(a.created_at)}</div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
}
