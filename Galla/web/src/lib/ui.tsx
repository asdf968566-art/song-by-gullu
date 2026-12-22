// Shared building blocks: icons, top bar, tab bar, sheets, toasts, form fields, loading.
import type { ComponentChildren, JSX } from 'preact';
import { render } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { api } from './api';
import { back } from './router';

// ---- icons (24 px line icons) ----

const PATHS: Record<string, string> = {
  back: 'M15 18l-6-6 6-6',
  next: 'M9 6l6 6-6 6',
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3',
  cart: 'M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.6L21 8H6.2M10 20.5a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1zM17 20.5a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1z',
  box: 'M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8',
  bill: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3zM9 8h6M9 12h6M9 16h3',
  book: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5zM4 19a2 2 0 0 0 2 2h13',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M22 21a7 7 0 0 0-4-6.3',
  bell: 'M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  x: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5 9-10',
  pill: 'M10.5 20.5a5 5 0 0 1-7-7l10-10a5 5 0 0 1 7 7l-10 10zM8.5 8.5l7 7',
  truck: 'M2 6h12v10H2zM14 10h4l3 3v3h-7M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  phone: 'M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z',
  chat: 'M21 12a8 8 0 0 1-11.8 7L3 21l2-6.2A8 8 0 1 1 21 12z',
  camera: 'M4 7h3l2-3h6l2 3h3v13H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  upload: 'M12 16V4M6 10l6-6 6 6M4 20h16',
  download: 'M12 4v12M6 10l6 6 6-6M4 20h16',
  share: 'M12 3v13M7 8l5-5 5 5M5 12v8h14v-8',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3.6 15 1.6 1.6 0 0 0 2 14H2a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 3.6 9a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 9 3.6V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z',
  money: 'M3 6h18v12H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 9v.01M18 15v.01',
  undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-4',
  tag: 'M3 3h8l10 10-8 8L3 11V3zM7.5 7.5v.01',
  more: 'M12 6v.01M12 12v.01M12 18v.01',
  logout: 'M15 4h4v16h-4M10 17l5-5-5-5M15 12H3',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
  repeat: 'M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5',
  alert: 'M12 3l10 18H2L12 3zM12 10v4M12 17v.01',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 11v6M12 7v.01',
  map: 'M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12zM12 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6v.01M3 12v.01M3 18v.01',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
  qr: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM18 18h3v3h-3zM14 20h2M20 14v2',
  store: 'M3 9l2-5h14l2 5M3 9h18v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0V9M5 13v8h14v-8M10 21v-5h4v5',
  file: 'M6 2h9l5 5v15H6zM14 2v6h6',
  printer: 'M6 9V3h12v6M6 18H4v-7h16v7h-2M7 14h10v7H7z',
  scan: 'M3 7V4h3M18 4h3v3M21 17v3h-3M6 20H3v-3M7 8v8M10 8v8M13 8v8M17 8v8',
  wallet: 'M3 7h16v12H3zM3 7l12-4v4M16 13h.01',
  cloud: 'M7 18a5 5 0 0 1-.5-10 6 6 0 0 1 11.5 2 4 4 0 0 1 0 8H7z',
  'cloud-off': 'M3 3l18 18M8 8a5 5 0 0 0-1.5 10H17M18 10a4 4 0 0 1 2.6 7',
  receipt: 'M5 3h14v18l-2.5-1.5L14 21l-2-1.5L10 21l-2.5-1.5L5 21V3zM9 8h6M9 12h6M9 16h4',
  percent: 'M19 5L5 19M7 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  bluetooth: 'M7 7l10 10-5 5V2l5 5L7 17',
  keypad: 'M5 4h3v3H5zM10.5 4h3v3h-3zM16 4h3v3h-3zM5 10.5h3v3H5zM10.5 10.5h3v3h-3zM16 10.5h3v3h-3zM5 17h3v3H5zM10.5 17h3v3h-3zM16 17h3v3h-3z',
  pause: 'M8 5v14M16 5v14',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
};

export function Icon({ name, size = 22, stroke = 1.8, class: cls }: { name: keyof typeof PATHS | string; size?: number; stroke?: number; class?: string }) {
  return (
    <svg class={cls} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={stroke}
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? PATHS.info} />
    </svg>
  );
}

// ---- page frame ----

export function TopBar({ title, sub, backTo, actions }: { title: string; sub?: string; backTo?: string | true; actions?: ComponentChildren }) {
  return (
    <header class="topbar">
      {backTo ? (
        <button aria-label="Back" onClick={() => back(typeof backTo === 'string' ? backTo : '/')}>
          <Icon name="back" />
        </button>
      ) : null}
      <div class="grow">
        <h1>{title}</h1>
        {sub ? <div class="sub ellipsis">{sub}</div> : null}
      </div>
      {actions}
    </header>
  );
}

export interface Tab {
  path: string;
  label: string;
  icon: string;
  badge?: number;
  match?: (path: string) => boolean;
}

export function TabBar({ tabs, path }: { tabs: Tab[]; path: string }) {
  return (
    <nav class="tabbar">
      <div class="tabbar-inner">
        {tabs.map((t) => {
          const on = t.match ? t.match(path) : t.path === '/' ? path === '/' : path === t.path || path.startsWith(t.path + '/');
          return (
            <button key={t.path} class={'tab' + (on ? ' on' : '')} onClick={() => (location.hash = '#' + t.path)} aria-label={t.label}>
              <Icon name={t.icon} size={23} stroke={on ? 2.2 : 1.8} />
              <span>{t.label}</span>
              {t.badge ? <span class="dot">{t.badge > 99 ? '99+' : t.badge}</span> : null}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

// ---- states ----

export const Spinner = () => <div class="spinner" role="status" aria-label="Loading" />;

export function Empty({ icon = 'box', title, children }: { icon?: string; title: string; children?: ComponentChildren }) {
  return (
    <div class="empty">
      <Icon name={icon} size={44} stroke={1.4} />
      <div class="bold">{title}</div>
      {children ? <div class="small" style="margin-top:6px">{children}</div> : null}
    </div>
  );
}

export function ErrorBox({ error, retry }: { error: string; retry?: () => void }) {
  return (
    <div class="error row between">
      <span>{error}</span>
      {retry ? <button class="btn small outline" onClick={retry}>Try again</button> : null}
    </div>
  );
}

/** Loads data for a page: { data, error, loading, reload }. Keeps the old data while reloading the same address,
 *  but never shows data from another address (another tab, report or order). */
export function useLoad<T = any>(path: string | null, deps: unknown[] = []) {
  const [got, setGot] = useState<{ path: string | null; data: T | null }>({ path: null, data: null });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    setLoading(true);
    try {
      const d = await api<T>(path);
      if (n === seq.current) {
        setGot({ path, data: d });
        setError('');
      }
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [path, ...deps]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const setData = useCallback((d: T | null | ((old: T | null) => T | null)) => {
    setGot((g) => ({ path, data: typeof d === 'function' ? (d as (old: T | null) => T | null)(g.path === path ? g.data : null) : d }));
  }, [path]);
  const same = got.path === path;
  return { data: same ? got.data : null, error, loading: loading || (!!path && !same), reload, setData };
}

/** Wraps a button action: shows its error as a toast and blocks double taps. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (f: () => Promise<unknown>, okText?: string) => {
    if (busy) return false;
    setBusy(true);
    try {
      await f();
      if (okText) toast(okText);
      return true;
    } catch (e) {
      toast((e as Error).message, true);
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy]);
  return { busy, run };
}

// ---- toast ----

let toastTimer = 0;
export function toast(text: string, bad = false) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.className = 'toast' + (bad ? ' bad' : '');
  el.textContent = text;
  el.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el!.style.display = 'none';
  }, bad ? 4500 : 2600);
}

// ---- bottom sheet ----

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', key);
      document.body.style.overflow = '';
    };
  }, [onClose]);
  return (
    <div class="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet" role="dialog" aria-label={title}>
        <div class="grab" />
        <div class="sheet-head">
          <h2>{title}</h2>
          <button class="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** A yes / no question in a sheet. Resolves true when confirmed. */
export function ask(title: string, text: string, yes = 'Yes', danger = false, input?: { label: string; required?: boolean }): Promise<false | string> {
  return new Promise((done) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const close = (v: false | string) => {
      render(null, host);
      host.remove();
      done(v);
    };
    function Ask() {
      const [val, setVal] = useState('');
      return (
        <Sheet title={title} onClose={() => close(false)}>
          <div class="stack">
            {text ? <p class="muted">{text}</p> : null}
            {input ? (
              <label class="field">
                <span>{input.label}</span>
                <input class="input" value={val} onInput={(e) => setVal((e.target as HTMLInputElement).value)} autofocus />
              </label>
            ) : null}
            <div class="btn-row">
              <button class="btn outline" onClick={() => close(false)}>Cancel</button>
              <button class={'btn' + (danger ? ' danger' : '')} disabled={!!input?.required && !val.trim()} onClick={() => close(val.trim() || 'yes')}>
                {yes}
              </button>
            </div>
          </div>
        </Sheet>
      );
    }
    render(<Ask />, host);
  });
}

// ---- form fields ----

type InputProps = Omit<JSX.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'label'>;

export function Field({ label, hint, value, onChange, ...rest }: InputProps & { label: string; hint?: string; value: string | number; onChange: (v: string) => void }) {
  return (
    <label class="field">
      <span>{label}{hint ? <span class="hint"> · {hint}</span> : null}</span>
      <input class="input" value={value} onInput={(e) => onChange((e.target as HTMLInputElement).value)} {...rest} />
    </label>
  );
}

export function Area({ label, value, onChange, rows = 3, placeholder }: { label: string; value: string; onChange: (v: string) => void; rows?: number; placeholder?: string }) {
  return (
    <label class="field">
      <span>{label}</span>
      <textarea class="input" rows={rows} value={value} placeholder={placeholder} onInput={(e) => onChange((e.target as HTMLTextAreaElement).value)} />
    </label>
  );
}

export function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label class="field">
      <span>{label}</span>
      <select class="input" value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

export function Toggle({ label, sub, checked, onChange }: { label: string; sub?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="switch">
      <span>
        <div>{label}</div>
        {sub ? <div class="tiny muted">{sub}</div> : null}
      </span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
    </label>
  );
}

export function Stepper({ value, min = 0, step = 1, onChange, label }: { value: number; min?: number; step?: number; onChange: (v: number) => void; label?: string }) {
  return (
    <div class="stepper">
      <button aria-label={`Less ${label ?? ''}`} onClick={() => onChange(Math.max(min, value - step))}>−</button>
      <input type="number" inputMode="numeric" aria-label={`Quantity ${label ?? ''}`} value={value}
        onChange={(e) => onChange(Math.max(min, Math.round(Number((e.target as HTMLInputElement).value) || 0)))} />
      <button aria-label={`More ${label ?? ''}`} onClick={() => onChange(value + step)}>+</button>
    </div>
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div class="seg" role="tablist">
      {options.map(([v, l]) => (
        <button key={v} role="tab" aria-selected={v === value} class={v === value ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

export function Chips<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div class="chips">
      {options.map(([v, l]) => (
        <button key={v} class={'chip' + (v === value ? ' on' : '')} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

export function Badge({ tone = '', children }: { tone?: string; children: ComponentChildren }) {
  return <span class={'badge ' + tone}>{children}</span>;
}

/** Copies text; falls back to a prompt on old browsers. */
export async function copy(text: string, what = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(what);
  } catch {
    window.prompt('Copy this:', text);
  }
}

/** Shares text through the phone's share sheet, or copies it. */
export async function shareText(text: string, title = '') {
  if (navigator.share) {
    try {
      await navigator.share({ text, title });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  await copy(text);
}

/** Shares or downloads a file (bill PDF, Excel report). */
export async function shareFile(blob: Blob, name: string, title = '') {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function SearchBox({ value, onChange, placeholder, autofocus }: { value: string; onChange: (v: string) => void; placeholder: string; autofocus?: boolean }) {
  return (
    <div class="search">
      <Icon name="search" size={20} />
      <input class="input" type="search" value={value} placeholder={placeholder} autofocus={autofocus} aria-label={placeholder}
        onInput={(e) => onChange((e.target as HTMLInputElement).value)} />
    </div>
  );
}
