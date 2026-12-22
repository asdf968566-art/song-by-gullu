// Printing a bill: as a picture (for WhatsApp or picture printing), on a Bluetooth thermal printer (Chrome, BLE printers),
// through the RawBT app (any Bluetooth / USB printer on Android), or with the phone's normal print (A4 / any printer).
import qrcode from 'qrcode-generator';
import { escpos, escposRaster, receiptLines, type RLine } from '../../../src/shared/receipt';
import type { Bill, Return, Settings } from '../../../src/shared/types';
import { upiLink } from './format';

export type PrintWay = 'system' | 'bluetooth' | 'rawbt';

export interface PrinterPrefs {
  way: PrintWay;
  picture: boolean; // print as a picture: Hindi names and ₹ print right, a bit slower
  cut: boolean;
  feed: number;
  deviceName: string;
}

const PREFS = 'galla-printer';

export function printerPrefs(): PrinterPrefs {
  try {
    return { way: 'system', picture: true, cut: false, feed: 3, deviceName: '', ...JSON.parse(localStorage.getItem(PREFS) || '{}') };
  } catch {
    return { way: 'system', picture: true, cut: false, feed: 3, deviceName: '' };
  }
}

export function setPrinterPrefs(p: Partial<PrinterPrefs>) {
  localStorage.setItem(PREFS, JSON.stringify({ ...printerPrefs(), ...p }));
}

export const widthChars = (paper: string) => (paper === '80' ? 48 : 32);
export const widthPx = (paper: string) => (paper === '80' ? 576 : 384);

export function billUpi(x: Bill | Return, s: Settings, balance = 0): string {
  if (!s.upi || x.kind !== 'bill') return '';
  const due = Math.max(x.credit, balance);
  return upiLink(s.upi, s.name, due > 0 ? due : x.totals.total, `Bill ${x.no}`);
}

export function linesFor(x: Bill | Return, s: Settings, balance = 0, width = widthChars(s.paper)): RLine[] {
  return receiptLines(x, s, { width, balance, upiLink: billUpi(x, s, balance) });
}

// ---- picture of the bill ----

function qrCanvas(text: string, size: number): HTMLCanvasElement {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const cell = Math.max(2, Math.floor(size / (n + 4)));
  const c = document.createElement('canvas');
  c.width = c.height = cell * (n + 4);
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) if (q.isDark(r, col)) g.fillRect((col + 2) * cell, (r + 2) * cell, cell, cell);
  return c;
}

/** Draws the bill lines on a canvas `px` wide (384 = 58 mm, 576 = 80 mm), black on white. */
export function receiptCanvas(lines: RLine[], chars: number, px: number, qr?: string): HTMLCanvasElement {
  const font = Math.floor((px / chars) * 1.62);
  const lineH = Math.round(font * 1.32);
  const pad = 6;
  const qrSize = qr ? Math.min(px - 40, 260) : 0;
  let h = pad * 2 + qrSize + (qr ? 10 : 0);
  for (const l of lines) h += l.big ? lineH * 2 : lineH;
  const c = document.createElement('canvas');
  c.width = px;
  c.height = Math.ceil(h);
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  g.textBaseline = 'top';
  let y = pad;
  let qrDone = !qr;
  for (const l of lines) {
    if (!qrDone && l.text.startsWith('Scan to pay')) {
      // QR goes just above "Scan to pay".
      g.drawImage(qrCanvas(qr!, qrSize), (px - qrSize) / 2, y, qrSize, qrSize);
      y += qrSize + 6;
      qrDone = true;
    }
    const size = l.big ? font * 2 : font;
    g.font = `${l.bold || l.big ? '700' : '400'} ${size}px "Noto Sans Mono", "DejaVu Sans Mono", monospace`;
    const x = l.align === 'center' ? px / 2 : l.align === 'right' ? px - pad : pad;
    g.textAlign = l.align === 'center' ? 'center' : l.align === 'right' ? 'right' : 'left';
    // Long text (e.g. a Hindi name in a wider font) is squeezed to fit the paper.
    g.fillText(l.text, x, y + (l.big ? lineH * 0.15 : 0), px - pad * 2);
    y += l.big ? lineH * 2 : lineH;
  }
  if (!qrDone) g.drawImage(qrCanvas(qr!, qrSize), (px - qrSize) / 2, y, qrSize, qrSize);
  return c;
}

export async function receiptPng(x: Bill | Return, s: Settings, balance = 0): Promise<Blob> {
  const c = receiptCanvas(linesFor(x, s, balance, 40), 40, 640, billUpi(x, s, balance) || undefined);
  return await new Promise<Blob>((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('Could not make the picture'))), 'image/png'));
}

/** Canvas → 1 bit a dot, rows of bytes (what ESC/POS raster wants). */
function toBits(c: HTMLCanvasElement): { bits: Uint8Array; w: number; h: number } {
  const w = Math.ceil(c.width / 8) * 8;
  const h = c.height;
  const data = c.getContext('2d')!.getImageData(0, 0, c.width, h).data;
  const bits = new Uint8Array((w / 8) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (lum < 150) bits[y * (w / 8) + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return { bits, w, h };
}

export function thermalBytes(x: Bill | Return, s: Settings, balance = 0, p = printerPrefs()): Uint8Array {
  const chars = widthChars(s.paper);
  const lines = linesFor(x, s, balance, chars);
  const qr = billUpi(x, s, balance) || undefined;
  if (p.picture) {
    const { bits, w, h } = toBits(receiptCanvas(lines, chars, widthPx(s.paper), qr));
    return escposRaster(bits, w, h, { cut: p.cut, feed: p.feed });
  }
  return escpos(lines, { qr, cut: p.cut, feed: p.feed });
}

// ---- Bluetooth (BLE) thermal printers, Chrome on Android / computers ----

const SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '0000fee7-0000-1000-8000-00805f9b34fb',
];

type BtChar = { writeValueWithoutResponse?: (b: BufferSource) => Promise<void>; writeValue: (b: BufferSource) => Promise<void>; properties: { write: boolean; writeWithoutResponse: boolean } };
let btChar: BtChar | null = null;

export const bluetoothSupported = () => 'bluetooth' in navigator;

async function findWritable(server: any): Promise<BtChar> {
  for (const svc of await server.getPrimaryServices()) {
    for (const ch of await svc.getCharacteristics()) {
      if (ch.properties.write || ch.properties.writeWithoutResponse) return ch as BtChar;
    }
  }
  throw new Error('This printer did not offer a way to print');
}

export async function connectBluetooth(): Promise<string> {
  const bt = (navigator as any).bluetooth;
  if (!bt) throw new Error('Bluetooth printing needs Chrome on Android or a computer');
  const device = await bt.requestDevice({ acceptAllDevices: true, optionalServices: SERVICES });
  const server = await device.gatt.connect();
  btChar = await findWritable(server);
  device.addEventListener('gattserverdisconnected', () => (btChar = null));
  setPrinterPrefs({ way: 'bluetooth', deviceName: device.name || 'Printer' });
  return device.name || 'Printer';
}

async function sendBluetooth(bytes: Uint8Array) {
  if (!btChar) {
    // Chrome may remember the printer from before.
    const bt = (navigator as any).bluetooth;
    const known = bt?.getDevices ? await bt.getDevices() : [];
    const want = printerPrefs().deviceName;
    const d = known.find((k: any) => k.name === want) ?? known[0];
    if (d) {
      const server = await d.gatt.connect();
      btChar = await findWritable(server);
    } else await connectBluetooth();
  }
  const ch = btChar!;
  const size = 180;
  for (let i = 0; i < bytes.length; i += size) {
    const part = bytes.slice(i, i + size);
    if (ch.properties.writeWithoutResponse && ch.writeValueWithoutResponse) {
      await ch.writeValueWithoutResponse(part);
      await new Promise((r) => setTimeout(r, 12));
    } else await ch.writeValue(part);
  }
}

// ---- RawBT (Android app that prints to any Bluetooth / USB / Wi-Fi printer) ----

function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function rawbtLink(bytes: Uint8Array): string {
  return `intent:base64,${b64(bytes)}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
}

// ---- the phone's own print (A4 / any printer / "Save as PDF") ----

function systemPrint(x: Bill | Return, s: Settings, balance: number) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  const thermal = s.paper !== 'a4';
  const chars = thermal ? widthChars(s.paper) : 48;
  const c = receiptCanvas(linesFor(x, s, balance, chars), chars, thermal ? widthPx(s.paper) * 2 : 1100, billUpi(x, s, balance) || undefined);
  const img = c.toDataURL('image/png');
  const pageW = s.paper === '80' ? '80mm' : s.paper === '58' ? '58mm' : '210mm';
  doc.open();
  doc.write(`<!doctype html><html><head><title>${x.no}</title><style>
    @page { size: ${thermal ? pageW + ' auto' : 'A4'}; margin: ${thermal ? '0' : '12mm'}; }
    html, body { margin: 0; padding: 0; background: #fff; }
    img { width: ${thermal ? pageW : '120mm'}; display: block; margin: 0 auto; }
  </style></head><body><img src="${img}"></body></html>`);
  doc.close();
  const go = () => {
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  const im = doc.querySelector('img')!;
  if (im.complete) setTimeout(go, 50);
  else im.onload = () => setTimeout(go, 50);
}

/** Prints with the way chosen in Settings → Printer. */
export async function printBill(x: Bill | Return, s: Settings, balance = 0, way?: PrintWay): Promise<void> {
  const p = printerPrefs();
  const w = way ?? p.way;
  if (w === 'system' || s.paper === 'a4') return systemPrint(x, s, balance);
  const bytes = thermalBytes(x, s, balance, p);
  if (w === 'bluetooth') return sendBluetooth(bytes);
  location.href = rawbtLink(bytes);
}

export async function testPrint(s: Settings) {
  const fake: Bill = {
    id: 'test', kind: 'bill', updatedAt: 0, no: 'TEST-1', series: 'A', n: 1, date: new Date().toISOString().slice(0, 10), time: Date.now(),
    customerId: '', party: '', phone: '', gstin: '', state: '', billDisc: 0, interstate: false, given: 0, note: '', credit: 0,
    lines: [{ itemId: '', name: 'Test print / टेस्ट प्रिंट', unit: 'pcs', qty: 1, price: 100, taxIncl: true, gst: 0, disc: 0, hsn: '', cost: 0 }],
    totals: { items: 1, qty: 1, gross: 100, discount: 0, taxable: 100, cgst: 0, sgst: 0, igst: 0, tax: 0, roundOff: 0, total: 100 },
    pays: [{ mode: 'cash', amount: 100 }],
  };
  await printBill(fake, { ...s, upi: '' });
}
