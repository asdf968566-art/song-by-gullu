// Sign in, sign up (customers), first-run setup (owner), password change, waiting for approval.
import { useState } from 'preact/hooks';
import { KINDS, STATES, cleanPhone, validGstin } from '../../../src/shared/calc';
import { fileToDataUrl, pickFile, post, put } from '../lib/api';
import { go, type Route } from '../lib/router';
import { refreshSession, signedOut, type PublicInfo, useSession } from '../lib/store';
import { Area, Field, Icon, Select, TopBar, toast, useAction } from '../lib/ui';
import { telLink, waLink } from '../lib/format';

const stateOptions: [string, string][] = [['', 'Select state'], ...Object.entries(STATES).map(([k, v]) => [k, v] as [string, string])];

function Brand({ name, sub }: { name: string; sub: string }) {
  return (
    <div class="brand">
      <img src="/icon-192.png" alt="" />
      <div>
        <h1>{name}</h1>
        <div class="muted small">{sub}</div>
      </div>
    </div>
  );
}

export function AuthPages({ route, pub }: { route: Route; pub: PublicInfo | null }) {
  if (pub && !pub.setupDone) return <Setup pub={pub} />;
  if (route.path === '/register') return <Register pub={pub} />;
  return <SignIn pub={pub} />;
}

function SignIn({ pub }: { pub: PublicInfo | null }) {
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const { busy, run } = useAction();
  const submit = (e: Event) => {
    e.preventDefault();
    setError('');
    void run(async () => {
      try {
        await post('/api/login', { phone, password });
        await refreshSession();
        go('/', true);
      } catch (err) {
        setError((err as Error).message);
      }
    });
  };
  const b = pub?.business;
  return (
    <form class="auth" onSubmit={submit}>
      <Brand name={b?.name || 'MediOrder'} sub="Order medicines, see bills and your account" />
      <div class="card stack">
        <h2>Sign in</h2>
        {error ? <div class="error">{error}</div> : null}
        <Field label="Mobile number" type="tel" inputMode="numeric" autocomplete="username" value={phone} onChange={setPhone} placeholder="10-digit number" />
        <Field label="Password" type="password" autocomplete="current-password" value={password} onChange={setPassword} />
        <button class="btn block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </div>
      <div class="card stack tight">
        <div class="bold">New customer?</div>
        <p class="muted small">Chemists, hospitals, clinics and doctors can ask for an account. The shop checks your licence and approves it.</p>
        <button type="button" class="btn ghost block" onClick={() => go('/register')}>Create an account</button>
      </div>
      {b?.phone ? (
        <div class="row center small muted" style="justify-content:center">
          Forgot your password? <a href={telLink(b.phone)}>Call the shop</a>
        </div>
      ) : null}
    </form>
  );
}

function Register({ pub }: { pub: PublicInfo | null }) {
  const [f, setF] = useState({
    kind: 'chemist', firm: '', contact: '', phone: '', password: '', address: '', city: '', state_code: '', pincode: '',
    gstin: '', dl_no: '', dl_expiry: '', reg_no: '', email: '',
  });
  const [licence, setLicence] = useState('');
  const [error, setError] = useState('');
  const { busy, run } = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const addPhoto = async () => {
    const file = await pickFile('image/*,application/pdf');
    if (!file) return;
    try {
      setLicence(await fileToDataUrl(file));
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const submit = (e: Event) => {
    e.preventDefault();
    setError('');
    if (!cleanPhone(f.phone)) return setError('Enter a 10-digit mobile number');
    if (f.gstin && !validGstin(f.gstin)) return setError('GSTIN is not valid. Check it once.');
    void run(async () => {
      try {
        await post('/api/register', { ...f, licence: licence || undefined });
        await refreshSession();
        go('/', true);
      } catch (err) {
        setError((err as Error).message);
        window.scrollTo(0, 0);
      }
    });
  };
  return (
    <div class="app no-tabs">
      <TopBar title="Create an account" sub={pub?.business.name} backTo="/" />
      <form class="page" onSubmit={submit}>
        {error ? <div class="error">{error}</div> : null}
        <div class="card stack">
          <Select label="You are a" value={f.kind} onChange={set('kind')} options={Object.entries(KINDS) as [string, string][]} />
          <Field label={f.kind === 'doctor' ? 'Clinic or doctor name' : 'Shop / firm name'} value={f.firm} onChange={set('firm')} />
          <Field label="Your name" value={f.contact} onChange={set('contact')} autocomplete="name" />
          <Field label="Mobile number" type="tel" inputMode="numeric" value={f.phone} onChange={set('phone')} autocomplete="tel" />
          <Field label="Password" hint="at least 6 characters" type="password" value={f.password} onChange={set('password')} autocomplete="new-password" />
        </div>
        <div class="card stack">
          <Area label="Address" value={f.address} onChange={set('address')} rows={2} />
          <div class="grid2">
            <Field label="City" value={f.city} onChange={set('city')} />
            <Field label="PIN code" inputMode="numeric" value={f.pincode} onChange={set('pincode')} maxLength={6} />
          </div>
          <Select label="State" value={f.state_code} onChange={set('state_code')} options={stateOptions} />
        </div>
        <div class="card stack">
          <Field label="Drug licence number" hint={f.kind === 'chemist' ? 'needed' : 'if you have one'} value={f.dl_no} onChange={set('dl_no')} placeholder="20B/21B numbers" />
          {f.kind !== 'chemist' ? <Field label="Registration number" value={f.reg_no} onChange={set('reg_no')} /> : null}
          <Field label="GSTIN" hint="if registered" value={f.gstin} onChange={(v) => set('gstin')(v.toUpperCase())} maxLength={15} />
          <div class="field">
            <span>Licence photo <span class="hint">· helps the shop approve you faster</span></span>
            {licence ? (
              <div class="row">
                {licence.startsWith('data:image') ? <img src={licence} alt="Licence" style="width:80px;height:80px;object-fit:cover;border-radius:10px" /> : <Icon name="file" />}
                <button type="button" class="btn small outline" onClick={() => setLicence('')}>Remove</button>
              </div>
            ) : (
              <button type="button" class="btn ghost" onClick={addPhoto}><Icon name="camera" /> Add photo</button>
            )}
          </div>
        </div>
        <button class="btn block" disabled={busy}>{busy ? 'Sending…' : 'Create account'}</button>
        <p class="tiny muted center">The shop will check your details before you can see rates and order.</p>
      </form>
    </div>
  );
}

function Setup({ pub }: { pub: PublicInfo }) {
  const [f, setF] = useState({ code: '', name: '', shop: '', phone: '', password: '', state_code: '', city: '' });
  const [error, setError] = useState('');
  const { busy, run } = useAction();
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const submit = (e: Event) => {
    e.preventDefault();
    setError('');
    void run(async () => {
      try {
        await post('/api/setup', f);
        await refreshSession();
        go('/settings', true);
        toast('Welcome! Fill in your business details.');
      } catch (err) {
        setError((err as Error).message);
      }
    });
  };
  return (
    <form class="auth" onSubmit={submit}>
      <Brand name="MediOrder" sub="Set up your wholesale shop" />
      {!pub.setupPossible ? <div class="note warn">The server has no setup code yet. Ask the person who installed the app.</div> : null}
      <div class="card stack">
        {error ? <div class="error">{error}</div> : null}
        <Field label="Setup code" hint="from the person who installed the app" value={f.code} onChange={set('code')} autocomplete="off" />
        <Field label="Business name" value={f.shop} onChange={set('shop')} placeholder="e.g. Shiv Medical Agencies" />
        <Field label="Your name" value={f.name} onChange={set('name')} />
        <Field label="Your mobile number" type="tel" inputMode="numeric" value={f.phone} onChange={set('phone')} />
        <Field label="Password" hint="at least 6 characters" type="password" value={f.password} onChange={set('password')} autocomplete="new-password" />
        <div class="grid2">
          <Field label="City" value={f.city} onChange={set('city')} />
          <Select label="State" value={f.state_code} onChange={set('state_code')} options={stateOptions} />
        </div>
        <button class="btn block" disabled={busy || !pub.setupPossible}>{busy ? 'Setting up…' : 'Start'}</button>
      </div>
    </form>
  );
}

export function ChangePassword({ forced, onDone }: { forced?: boolean; onDone?: () => void }) {
  const [old, setOld] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  const { busy, run } = useAction();
  const submit = (e: Event) => {
    e.preventDefault();
    setError('');
    void run(async () => {
      try {
        await post('/api/me/password', { old, new: next });
        toast('Password changed');
        await refreshSession();
        onDone?.();
      } catch (err) {
        setError((err as Error).message);
      }
    });
  };
  return (
    <form class={forced ? 'auth' : 'stack'} onSubmit={submit}>
      {forced ? <Brand name="Set your own password" sub="The shop gave you a temporary one" /> : null}
      <div class="card stack">
        {error ? <div class="error">{error}</div> : null}
        <Field label={forced ? 'Temporary password' : 'Old password'} type="password" value={old} onChange={setOld} autocomplete="current-password" />
        <Field label="New password" hint="at least 6 characters" type="password" value={next} onChange={setNext} autocomplete="new-password" />
        <button class="btn block" disabled={busy}>Save password</button>
        {forced ? <button type="button" class="btn outline block" onClick={() => signOut()}>Sign out</button> : null}
      </div>
    </form>
  );
}

export async function signOut() {
  await post('/api/logout').catch(() => undefined);
  localStorage.removeItem('mo-cart');
  signedOut();
  await refreshSession();
  go('/', true);
}

/** A customer whose account the shop hasn't approved (or has blocked). */
export function Waiting() {
  const s = useSession();
  const cu = s.customer!;
  const b = s.business ?? s.pub?.business;
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState({ contact: cu.contact, email: cu.email, address: cu.address, city: cu.city, pincode: cu.pincode });
  const [licence, setLicence] = useState('');
  const { busy, run } = useAction();
  const text: Record<string, [string, string]> = {
    pending: ['Waiting for approval', 'The shop is checking your details. You can see rates and order once they approve your account.'],
    rejected: ['Account not approved', 'The shop could not approve this account. Call them to know more.'],
    blocked: ['Account on hold', 'Ordering is stopped for now. Please call the shop.'],
  };
  const [title, sub] = text[cu.status] ?? text.pending;
  const save = () => run(async () => {
    await put('/api/me/profile', { ...f, licence: licence || undefined });
    await refreshSession();
    setEdit(false);
  }, 'Details sent to the shop');
  return (
    <div class="auth">
      <Brand name={cu.firm} sub={b?.name ?? ''} />
      <div class="card stack">
        <div class="row"><Icon name="clock" /><h2>{title}</h2></div>
        <p class="muted">{sub}</p>
        {b?.phone ? (
          <div class="btn-row">
            <a class="btn outline" href={telLink(b.phone)}><Icon name="phone" /> Call</a>
            <a class="btn wa" href={waLink(b.whatsapp || b.phone, `Hello, I have made an account on the app for ${cu.firm}. Please approve it.`)} target="_blank" rel="noopener"><Icon name="chat" /> WhatsApp</a>
          </div>
        ) : null}
        <button class="btn ghost" onClick={() => refreshSession()}>Check again</button>
      </div>
      {cu.status === 'pending' ? (
        edit ? (
          <div class="card stack">
            <Field label="Your name" value={f.contact} onChange={(v) => setF({ ...f, contact: v })} />
            <Area label="Address" value={f.address} onChange={(v) => setF({ ...f, address: v })} rows={2} />
            <div class="grid2">
              <Field label="City" value={f.city} onChange={(v) => setF({ ...f, city: v })} />
              <Field label="PIN code" value={f.pincode} onChange={(v) => setF({ ...f, pincode: v })} />
            </div>
            <button class="btn ghost" onClick={async () => {
              const file = await pickFile('image/*,application/pdf');
              if (file) setLicence(await fileToDataUrl(file).catch((e) => (toast(e.message, true), '')));
            }}><Icon name="camera" /> {licence ? 'Licence photo added' : cu.license_file ? 'Change licence photo' : 'Add licence photo'}</button>
            <button class="btn" disabled={busy} onClick={save}>Save</button>
          </div>
        ) : (
          <button class="btn outline" onClick={() => setEdit(true)}>Change my details</button>
        )
      ) : null}
      <button class="btn outline" onClick={() => signOut()}><Icon name="logout" /> Sign out</button>
    </div>
  );
}
