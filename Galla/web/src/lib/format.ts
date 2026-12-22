// Small display helpers shared by the pages.
import { istToday, money, qtyText, rupees, rupeeInput, toPaise } from '../../../src/shared/calc';

export { money, qtyText, rupees, rupeeInput, toPaise };

export function dateLabel(d: string): string {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function shortDate(d: string): string {
  if (!d) return '';
  const t = todayIso();
  if (d === t) return 'Today';
  const [y, m, day] = d.split('-').map(Number);
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (d.slice(0, 4) !== t.slice(0, 4)) opts.year = '2-digit';
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-IN', opts);
}

export function timeOf(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

export function timeLabel(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const today = new Date();
  const yest = new Date(today.getTime() - 86400_000);
  const time = timeOf(ms);
  if (d.toDateString() === today.toDateString()) return `Today, ${time}`;
  if (d.toDateString() === yest.toDateString()) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${time}`;
}

export const todayIso = () => istToday();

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

/** A number typed in a quantity box ("1.5", "2") → number, NaN if not one. */
export function toQty(text: string): number {
  const t = String(text).replace(/,/g, '').trim();
  if (!t) return NaN;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : NaN;
}
