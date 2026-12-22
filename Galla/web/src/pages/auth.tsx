// First screen: create a shop (owner) or sign in (owner or staff). After that the app works without internet.
import { useState } from 'preact/hooks';
import { cleanPhone } from '../../../src/shared/calc';
import { EMPTY_SETTINGS } from '../../../src/shared/books';
import { api } from '../lib/api';
import { getBooks, save, startShop, type Session } from '../lib/store';
import { Field, Seg, toast } from '../lib/ui';

export function Auth({ again = false, phone: knownPhone = '' }: { again?: boolean; phone?: string }) {
  const [mode, setMode] = useState<'login' | 'signup'>(again ? 'login' : 'signup');
  const [shop, setShop] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState(knownPhone);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: Event) => {
    e.preventDefault();
    setError('');
    if (!cleanPhone(phone)) return setError('Enter a 10-digit mobile number');
    if (password.length < 6) return setError('Password needs at least 6 characters');
    setBusy(true);
    try {
      const s = mode === 'signup'
        ? await api<Session>('/api/signup', { shop, name, phone, password })
        : await api<Session>('/api/login', { phone, password });
      await startShop(s);
      // A new shop starts with its settings: name and phone on the bill.
      if (s.user.role === 'owner' && !getBooks().settings.updatedAt) {
        await save({ ...EMPTY_SETTINGS, name: s.shop.name, phone: s.user.phone });
      }
      toast(mode === 'signup' ? 'Your shop is ready' : 'Welcome back');
      location.hash = mode === 'signup' ? '#/settings?first=1' : '#/';
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="auth">
      <div class="brand">
        <img src="/icon-192.png" alt="" />
        <div>
          <h1>Galla</h1>
          <div class="muted small">Billing, stock and khata for your shop</div>
        </div>
      </div>
      {again ? <div class="note warn">Sign in again to sync. Nothing on this phone is lost.</div> : null}
      {!again ? (
        <Seg value={mode} onChange={(m) => { setMode(m); setError(''); }} options={[['signup', 'New shop'], ['login', 'Sign in']]} />
      ) : null}
      <form class="card stack" onSubmit={submit}>
        {mode === 'signup' ? (
          <>
            <Field label="Shop name" value={shop} onChange={setShop} placeholder="e.g. Sharma General Store" autocomplete="organization" required />
            <Field label="Your name" value={name} onChange={setName} placeholder="Owner's name" autocomplete="name" required />
          </>
        ) : null}
        <Field label="Mobile number" value={phone} onChange={setPhone} type="tel" inputMode="numeric" autocomplete="tel" placeholder="10 digits" required />
        <Field label="Password" value={password} onChange={setPassword} type="password" autocomplete={mode === 'signup' ? 'new-password' : 'current-password'} placeholder="At least 6 characters" required />
        {error ? <div class="error">{error}</div> : null}
        <button class="btn block" disabled={busy}>{busy ? 'Please wait…' : mode === 'signup' ? 'Create my shop' : 'Sign in'}</button>
        {mode === 'login' ? <p class="tiny muted center">Staff: use the mobile number and password the owner gave you.</p> : null}
      </form>
      <div class="small muted center">Works without internet after the first sign-in. Every phone of the shop stays in sync.</div>
    </div>
  );
}
