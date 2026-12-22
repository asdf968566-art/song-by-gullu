// The small printed bill (58 mm = 32 letters a line, 80 mm = 48) as lines, and as ESC/POS bytes for thermal printers.
import { qtyText, rupees } from './calc';
import { modeName } from './books';
import type { Bill, Return, Settings } from './types';

export interface RLine {
  text: string;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
  big?: boolean;
}

export interface ReceiptOpts {
  width: number; // letters a line
  balance?: number; // the customer's khata after this bill
  upiLink?: string; // printed as a QR code
}

const amt = (p: number) => rupees(p, false);

function lr(left: string, right: string, w: number): string {
  const space = w - left.length - right.length;
  if (space >= 1) return left + ' '.repeat(space) + right;
  return left.slice(0, Math.max(0, w - right.length - 1)) + ' ' + right;
}

function wrap(text: string, w: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) line = word;
      else if ((line + ' ' + word).length <= w) line += ' ' + word;
      else {
        out.push(line);
        line = word;
      }
      while (line.length > w) {
        out.push(line.slice(0, w));
        line = line.slice(w);
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export function billTitle(s: Settings): string {
  if (s.gstMode === 'regular') return 'TAX INVOICE';
  if (s.gstMode === 'composition') return 'BILL OF SUPPLY';
  return 'BILL';
}

function dateTime(x: { date: string; time: number }): string {
  const d = x.date.split('-').reverse().join('-');
  const t = new Date(x.time + 5.5 * 3600_000).toISOString().slice(11, 16);
  return `${d} ${t}`;
}

export function receiptLines(x: Bill | Return, s: Settings, o: ReceiptOpts): RLine[] {
  const w = o.width;
  const dash = '-'.repeat(w);
  const out: RLine[] = [];
  const isReturn = x.kind === 'return';
  out.push({ text: s.name || 'My Shop', align: 'center', bold: true, big: true });
  for (const l of wrap(s.address, w)) out.push({ text: l, align: 'center' });
  const contact = [s.phone ? 'Ph: ' + s.phone : '', s.gstin && s.gstMode !== 'none' ? 'GSTIN: ' + s.gstin : ''].filter(Boolean);
  for (const l of wrap(contact.join('  '), w)) out.push({ text: l, align: 'center' });
  out.push({ text: dash });
  out.push({ text: isReturn ? 'CREDIT NOTE (RETURN)' : billTitle(s), align: 'center', bold: true });
  out.push({ text: lr(`${isReturn ? 'No' : 'Bill'}: ${x.no}`, dateTime(x), w) });
  if (isReturn) out.push({ text: `Against bill: ${x.billNo}` });
  if (x.party) {
    const b = x as Bill;
    out.push({ text: `To: ${x.party}${!isReturn && b.phone ? ' ' + b.phone : ''}`.slice(0, w * 2) });
    if (!isReturn && b.gstin) out.push({ text: `GSTIN: ${b.gstin}` });
  }
  out.push({ text: dash });
  out.push({ text: lr('Item', 'Amount', w), bold: true });
  for (const l of x.lines) {
    for (const t of wrap(l.name, w)) out.push({ text: t });
    const left = `  ${qtyText(l.qty)} ${l.unit} x ${amt(l.price)}`;
    const value = Math.round(l.qty * l.price) - (l.disc || 0);
    out.push({ text: lr(left, amt(value), w) });
    if (l.disc) out.push({ text: `  (less ${amt(l.disc)})` });
    if (s.showMrp && l.mrp && l.mrp > l.price) out.push({ text: `  MRP ${amt(l.mrp)}` });
  }
  out.push({ text: dash });
  const t = x.totals;
  out.push({ text: lr(`Items: ${t.items}  Qty: ${qtyText(t.qty)}`, '', w) });
  const lineValue = x.lines.reduce((a, l) => a + Math.round(l.qty * l.price) - (l.disc || 0), 0);
  out.push({ text: lr('Subtotal', amt(lineValue), w) });
  const billDisc = !isReturn ? (x as Bill).billDisc : 0;
  if (billDisc) out.push({ text: lr('Discount', '-' + amt(billDisc), w) });
  if (s.gstMode === 'regular' && t.tax) {
    const incl = x.lines.every((l) => l.taxIncl);
    if (!incl) out.push({ text: lr('Taxable', amt(t.taxable), w) });
    if (t.igst) out.push({ text: lr(incl ? 'IGST (incl.)' : 'IGST', amt(t.igst), w) });
    else {
      out.push({ text: lr(incl ? 'CGST (incl.)' : 'CGST', amt(t.cgst), w) });
      out.push({ text: lr(incl ? 'SGST (incl.)' : 'SGST', amt(t.sgst), w) });
    }
  }
  if (t.roundOff) out.push({ text: lr('Round off', amt(t.roundOff), w) });
  out.push({ text: lr('TOTAL', 'Rs ' + amt(t.total), Math.floor(w / 2)), bold: true, big: true });
  if (!isReturn) {
    const b = x as Bill;
    for (const p of b.pays) if (p.amount) out.push({ text: lr(`Paid (${modeName(p.mode)})`, amt(p.amount), w) });
    const cash = b.pays.find((p) => p.mode === 'cash')?.amount ?? 0;
    if (b.given && b.given > cash) {
      out.push({ text: lr('Cash given', amt(b.given), w) });
      out.push({ text: lr('Change', amt(b.given - cash), w), bold: true });
    }
    if (b.credit) out.push({ text: lr('Udhaar (on khata)', amt(b.credit), w), bold: true });
  } else {
    const r = x as Return;
    for (const p of r.refund) if (p.amount) out.push({ text: lr(`Refund (${modeName(p.mode)})`, amt(p.amount), w) });
    if (r.toKhata) out.push({ text: lr('Taken off khata', amt(r.toKhata), w) });
  }
  if (o.balance) out.push({ text: lr('Khata balance', amt(o.balance), w), bold: true });
  if (s.gstMode === 'composition') {
    out.push({ text: dash });
    for (const l of wrap('Composition taxable person, not eligible to collect tax on supplies', w)) out.push({ text: l, align: 'center' });
  }
  out.push({ text: dash });
  if (o.upiLink) out.push({ text: 'Scan to pay with any UPI app', align: 'center' });
  for (const l of wrap(s.footer, w)) out.push({ text: l, align: 'center' });
  return out;
}

// ---- ESC/POS ----

const ESC = 0x1b, GS = 0x1d;

/** Letters a cheap printer can print: anything else becomes '?', and the rupee sign "Rs". */
export function asciiOnly(s: string): string {
  return s.replace(/₹/g, 'Rs').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7e]/g, '?');
}

export function escpos(lines: RLine[], o: { qr?: string; cut?: boolean; feed?: number } = {}): Uint8Array {
  const out: number[] = [ESC, 0x40, ESC, 0x74, 0x00]; // reset, code page 437
  const enc = new TextEncoder();
  for (const l of lines) {
    out.push(ESC, 0x61, l.align === 'center' ? 1 : l.align === 'right' ? 2 : 0);
    out.push(ESC, 0x45, l.bold ? 1 : 0);
    out.push(GS, 0x21, l.big ? 0x11 : 0x00);
    out.push(...enc.encode(asciiOnly(l.text)), 0x0a);
  }
  out.push(GS, 0x21, 0, ESC, 0x45, 0);
  if (o.qr) {
    const data = enc.encode(o.qr);
    const len = data.length + 3;
    out.push(ESC, 0x61, 1);
    out.push(GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0x00); // model 2
    out.push(GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, 0x06); // dot size
    out.push(GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31); // error correction M
    out.push(GS, 0x28, 0x6b, len & 0xff, len >> 8, 0x31, 0x50, 0x30, ...data); // store
    out.push(GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30); // print
    out.push(0x0a, ESC, 0x61, 0);
  }
  for (let i = 0; i < (o.feed ?? 4); i++) out.push(0x0a);
  if (o.cut) out.push(GS, 0x56, 0x42, 0x00);
  return new Uint8Array(out);
}

/** A 1-bit picture (width multiple of 8, rows of bytes) as ESC/POS raster bytes: prints any script (Hindi too). */
export function escposRaster(bits: Uint8Array, widthPx: number, heightPx: number, o: { cut?: boolean; feed?: number } = {}): Uint8Array {
  const bytesWide = widthPx / 8;
  const out: number[] = [ESC, 0x40];
  // Send in bands of 255 rows: some printers' buffers are small.
  for (let y = 0; y < heightPx; y += 255) {
    const h = Math.min(255, heightPx - y);
    out.push(GS, 0x76, 0x30, 0x00, bytesWide & 0xff, bytesWide >> 8, h & 0xff, h >> 8);
    const part = bits.subarray(y * bytesWide, (y + h) * bytesWide);
    for (let i = 0; i < part.length; i++) out.push(part[i]);
  }
  for (let i = 0; i < (o.feed ?? 4); i++) out.push(0x0a);
  if (o.cut) out.push(GS, 0x56, 0x42, 0x00);
  return new Uint8Array(out);
}

/** Plain text of a bill for WhatsApp / SMS. */
export function billText(x: Bill, s: Settings, balance?: number, upiLink?: string): string {
  const lines = [`*${s.name || 'Bill'}*`, `Bill ${x.no} · ${x.date.split('-').reverse().join('-')}`, ''];
  for (const l of x.lines) {
    const value = Math.round(l.qty * l.price) - (l.disc || 0);
    lines.push(`${l.name} — ${qtyText(l.qty)} ${l.unit} × ${rupees(l.price)} = ${rupees(value)}`);
  }
  lines.push('');
  if (x.billDisc) lines.push(`Discount: -${rupees(x.billDisc)}`);
  if (x.totals.tax && s.gstMode === 'regular') lines.push(`GST: ${rupees(x.totals.tax)}`);
  lines.push(`*Total: ${rupees(x.totals.total)}*`);
  const got = x.pays.reduce((a, p) => a + p.amount, 0);
  if (got) lines.push(`Paid: ${rupees(got)}`);
  if (x.credit) lines.push(`Udhaar: ${rupees(x.credit)}`);
  if (balance) lines.push(`Your khata balance: ${rupees(balance)}`);
  if (upiLink && (x.credit || balance)) lines.push('', `Pay by UPI: ${upiLink}`);
  if (s.footer) lines.push('', s.footer);
  return lines.join('\n');
}
