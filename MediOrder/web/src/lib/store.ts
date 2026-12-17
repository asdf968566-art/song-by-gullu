// The signed-in person, their shop (for customers) and the business details, shared by every page.
import { useEffect, useState } from 'preact/hooks';
import { api, whenSignedOut } from './api';

export type Role = 'owner' | 'staff' | 'delivery' | 'customer';

export interface User {
  id: number;
  role: Role;
  name: string;
  phone: string;
  must_change: number;
  status: string;
  customer_id: number | null;
  customer_status: string | null;
}

export interface Customer {
  id: number;
  firm: string;
  kind: string;
  contact: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  state_code: string;
  pincode: string;
  gstin: string;
  dl_no: string;
  dl_expiry: string;
  reg_no: string;
  license_file: number | null;
  status: string;
  credit_limit: number;
  credit_days: number;
  discount: number;
  opening_balance: number;
  notes: string;
}

export interface Business {
  name: string;
  address: string;
  city: string;
  state_code: string;
  pincode: string;
  phone: string;
  whatsapp: string;
  email: string;
  gstin: string;
  dl_no: string;
  fssai: string;
  upi_id: string;
  upi_name: string;
  bank_name: string;
  bank_account: string;
  bank_ifsc: string;
  bank_branch: string;
  invoice_prefix: string;
  credit_prefix: string;
  terms: string;
  min_order: number;
  min_expiry_months: number;
  show_stock_qty: boolean;
  delivery_note: string;
  default_credit_days: number;
  logo_file: number | null;
}

export interface PublicInfo {
  setupDone: boolean;
  setupPossible: boolean;
  business: Pick<Business, 'name' | 'phone' | 'whatsapp' | 'city' | 'logo_file' | 'delivery_note'>;
  vapidKey: string;
}

export interface Session {
  loading: boolean;
  user: User | null;
  customer: Customer | null;
  business: Business | null;
  unread: number;
  pub: PublicInfo | null;
  offline: boolean;
}

let state: Session = { loading: true, user: null, customer: null, business: null, unread: 0, pub: null, offline: false };
const listeners = new Set<() => void>();

function set(next: Partial<Session>) {
  state = { ...state, ...next };
  try {
    if (state.user) localStorage.setItem('mo-session', JSON.stringify({ user: state.user, customer: state.customer, business: state.business }));
  } catch {
    /* storage full */
  }
  listeners.forEach((l) => l());
}

export function session(): Session {
  return state;
}

export function useSession(): Session {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  return state;
}

/** Loads who is signed in. Without internet it keeps the last known session so orders and bills stay readable. */
export async function refreshSession(): Promise<void> {
  try {
    const [me, pub] = await Promise.all([api('/api/me'), api<PublicInfo>('/api/public')]);
    if (!me.user) localStorage.removeItem('mo-session');
    set({ loading: false, offline: false, pub, user: me.user, customer: me.customer ?? null, business: me.business ?? null, unread: me.unread ?? 0 });
  } catch {
    let saved: Partial<Session> = {};
    try {
      saved = JSON.parse(localStorage.getItem('mo-session') || '{}');
    } catch {
      saved = {};
    }
    set({ loading: false, offline: true, ...saved });
  }
}

export function setUnread(n: number) {
  set({ unread: n });
}

export function signedOut() {
  localStorage.removeItem('mo-session');
  set({ user: null, customer: null, business: null, unread: 0 });
}

whenSignedOut(() => {
  if (state.user) {
    signedOut();
    void refreshSession();
  }
});

export const isShop = (u: User | null) => !!u && (u.role === 'owner' || u.role === 'staff');
