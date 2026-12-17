// Small display helpers shared by the pages.
import { ORDER_STATUS, rupees } from '../../../src/shared/calc';

export { rupees };

export function dateLabel(d: string): string {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function timeLabel(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const yest = new Date(today.getTime() - 86400_000).toDateString() === d.toDateString();
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return `Today, ${time}`;
  if (yest) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${time}`;
}

export const statusLabel = (s: string) => ORDER_STATUS[s] ?? s;

export function statusTone(s: string): string {
  return ({ placed: 'warn', confirmed: 'info', packed: 'info', out: 'primary', delivered: 'ok', cancelled: 'danger' } as Record<string, string>)[s] ?? '';
}

/** "₹1,250.00" without the paise when they are zero, for big numbers on cards. */
export function money(paise: number): string {
  const r = rupees(paise);
  return r.endsWith('.00') ? r.slice(0, -3) : r;
}

/** Paise to the text people type in a rupee box ("1250.5"). */
export function rupeeInput(paise: number): string {
  if (!paise) return '';
  const v = paise / 100;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

export function waLink(phone: string, text: string): string {
  const digits = phone.replace(/\D/g, '');
  const to = digits.length === 10 ? '91' + digits : digits;
  return `https://wa.me/${to}?text=${encodeURIComponent(text)}`;
}

export function telLink(phone: string): string {
  return 'tel:' + phone.replace(/[^\d+]/g, '');
}

export function upiLink(upi: string, name: string, paise: number, note: string): string {
  const p = new URLSearchParams({ pa: upi, pn: name, cu: 'INR', tn: note });
  if (paise > 0) p.set('am', (paise / 100).toFixed(2));
  return 'upi://pay?' + p.toString().replace(/\+/g, '%20');
}

export function plural(n: number, one: string, many = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function todayIso(): string {
  return new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
}
