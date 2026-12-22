// A4 bill (GST tax invoice / bill of supply / plain bill), credit note and khata statement as PDF. Loaded only when needed.
import { amountInWords, qtyText, rupees, STATES } from '../../../src/shared/calc';
import { billTitle } from '../../../src/shared/receipt';
import type { Entry } from '../../../src/shared/books';
import type { Bill, Customer, Return, Settings, Supplier } from '../../../src/shared/types';
import { dateLabel } from './format';

const r = (p: number) => rupees(p, false);
type Doc = import('jspdf').jsPDF;

async function lib() {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  return { jsPDF, autoTable };
}

/** jsPDF's built-in fonts have no Hindi letters: those become '?'. */
const latin = (s: string) => (s || '').replace(/₹/g, 'Rs.').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
const lastY = (doc: Doc) => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

function header(doc: Doc, s: Settings, title: string, right: string[]): number {
  const W = doc.internal.pageSize.getWidth();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(latin(s.name || 'My Shop'), 12, 16);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const lines = [
    s.address,
    [s.phone ? `Phone: ${s.phone}` : '', s.email].filter(Boolean).join('   '),
    [s.gstin && s.gstMode !== 'none' ? `GSTIN: ${s.gstin}` : '', s.state ? `State: ${STATES[s.state] ?? ''} (${s.state})` : ''].filter(Boolean).join('   '),
  ].filter(Boolean);
  let y = 21;
  for (const l of lines) for (const part of doc.splitTextToSize(latin(l), 120) as string[]) {
    doc.text(part, 12, y);
    y += 4;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(title, W - 12, 16, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  right.forEach((t, i) => doc.text(latin(t), W - 12, 22 + i * 4.6, { align: 'right' }));
  y = Math.max(y, 22 + right.length * 4.6) + 1;
  doc.setDrawColor(190);
  doc.line(12, y, W - 12, y);
  return y + 5;
}

function partyBlock(doc: Doc, label: string, lines: string[], y: number): number {
  doc.setFontSize(8);
  doc.setTextColor(110);
  doc.text(label.toUpperCase(), 12, y);
  doc.setTextColor(0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(latin(lines[0]), 12, y + 5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  let yy = y + 9.5;
  for (const l of lines.slice(1).filter(Boolean)) {
    doc.text(latin(l), 12, yy);
    yy += 4;
  }
  return yy + 2;
}

function signature(doc: Doc, s: Settings, y: number) {
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  if (y > H - 40) {
    doc.addPage();
    y = 16;
  }
  doc.setFontSize(8);
  if (s.upi) doc.text(`UPI: ${s.upi}`, 12, y);
  if (s.footer) doc.text(doc.splitTextToSize(latin(s.footer), 120) as string[], 12, y + (s.upi ? 5 : 0));
  doc.setFont('helvetica', 'bold');
  doc.text(latin(`For ${s.name}`), W - 12, y, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.text('Authorised signatory', W - 12, y + 16, { align: 'right' });
  doc.setFontSize(7);
  doc.setTextColor(140);
  doc.text('Made with Galla', W / 2, H - 6, { align: 'center' });
  doc.setTextColor(0);
}

export async function billPdf(x: Bill | Return, s: Settings, balance = 0): Promise<Blob> {
  const { jsPDF, autoTable } = await lib();
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const isReturn = x.kind === 'return';
  const gst = s.gstMode === 'regular';
  const bill = x as Bill;
  const title = (isReturn ? 'CREDIT NOTE' : billTitle(s)) + (x.cancelled ? ' (CANCELLED)' : '');
  let y = header(doc, s, title, [
    `${isReturn ? 'Credit note' : 'Bill'} No.: ${x.no}`,
    `Date: ${dateLabel(x.date)}`,
    ...(isReturn ? [`Against bill: ${(x as Return).billNo}`] : []),
    ...(gst ? [x.interstate ? 'Supply: Inter-state (IGST)' : 'Supply: Within state (CGST + SGST)'] : []),
  ]);
  if (x.party) {
    y = partyBlock(doc, isReturn ? 'Credit to' : 'Bill to', [
      x.party,
      !isReturn ? bill.phone && `Phone: ${bill.phone}` : '',
      !isReturn && bill.gstin ? `GSTIN: ${bill.gstin}` : '',
      !isReturn && bill.state && gst ? `Place of supply: ${STATES[bill.state] ?? ''} (${bill.state})` : '',
    ].filter(Boolean) as string[], y);
  }
  const head = gst ? ['#', 'Item', 'HSN', 'Qty', 'Rate', 'Disc.', 'GST%', 'Amount'] : ['#', 'Item', 'Qty', 'Rate', 'Disc.', 'Amount'];
  autoTable(doc, {
    startY: y,
    margin: { left: 12, right: 12 },
    head: [head],
    body: x.lines.map((l, i) => {
      const value = Math.round(l.qty * l.price) - (l.disc || 0);
      const base = [String(i + 1), latin(l.name)];
      const qty = `${qtyText(l.qty)} ${l.unit}`;
      return gst
        ? [...base, l.hsn, qty, r(l.price) + (l.taxIncl ? '*' : ''), l.disc ? r(l.disc) : '', String(l.gst), r(value)]
        : [...base, qty, r(l.price), l.disc ? r(l.disc) : '', r(value)];
    }),
    styles: { fontSize: 8, cellPadding: 1.5, lineColor: [215, 215, 215], lineWidth: 0.1 },
    headStyles: { fillColor: [47, 63, 196], textColor: 255, fontStyle: 'bold' },
    columnStyles: gst
      ? { 0: { halign: 'right', cellWidth: 7 }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right', fontStyle: 'bold' } }
      : { 0: { halign: 'right', cellWidth: 7 }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right', fontStyle: 'bold' } },
  });
  y = lastY(doc) + 5;
  const t = x.totals;
  const rows: [string, string][] = [];
  const lineValue = x.lines.reduce((a, l) => a + Math.round(l.qty * l.price) - (l.disc || 0), 0);
  rows.push(['Subtotal', r(lineValue)]);
  if (!isReturn && bill.billDisc) rows.push(['Discount', '- ' + r(bill.billDisc)]);
  if (gst) {
    rows.push(['Taxable value', r(t.taxable)]);
    if (x.interstate) rows.push(['IGST', r(t.igst)]);
    else rows.push(['CGST', r(t.cgst)], ['SGST', r(t.sgst)]);
  }
  if (t.roundOff) rows.push(['Round off', r(t.roundOff)]);
  doc.setFontSize(8.5);
  let ty = y + 2;
  for (const [k, v] of rows) {
    doc.text(k, W / 2 + 10, ty);
    doc.text(v, W - 12, ty, { align: 'right' });
    ty += 4.6;
  }
  doc.setFillColor(232, 234, 253);
  doc.rect(W / 2 + 6, ty - 3.6, W / 2 - 18, 7, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Total', W / 2 + 10, ty + 1.2);
  doc.text('Rs. ' + r(t.total), W - 12, ty + 1.2, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  ty += 8;
  doc.setFontSize(8.5);
  const pays = isReturn ? (x as Return).refund : bill.pays;
  for (const p of pays) if (p.amount) {
    doc.text(`${isReturn ? 'Refund' : 'Paid'} (${p.mode.toUpperCase()})`, W / 2 + 10, ty);
    doc.text(r(p.amount), W - 12, ty, { align: 'right' });
    ty += 4.6;
  }
  const credit = isReturn ? (x as Return).toKhata : bill.credit;
  if (credit) {
    doc.text(isReturn ? 'Taken off khata' : 'Udhaar (on khata)', W / 2 + 10, ty);
    doc.text(r(credit), W - 12, ty, { align: 'right' });
    ty += 4.6;
  }
  if (balance) {
    doc.setFont('helvetica', 'bold');
    doc.text('Khata balance', W / 2 + 10, ty);
    doc.text(r(balance), W - 12, ty, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    ty += 4.6;
  }
  let ly = y + 2;
  doc.text(doc.splitTextToSize(amountInWords(t.total), W / 2 - 10) as string[], 12, ly);
  ly += 9;
  if (gst && x.lines.some((l) => l.taxIncl)) {
    doc.setFontSize(7.5);
    doc.text('* rate includes GST', 12, ly);
    ly += 5;
  }
  if (s.gstMode === 'composition') {
    doc.setFontSize(7.5);
    doc.text(doc.splitTextToSize('Composition taxable person, not eligible to collect tax on supplies.', W / 2 - 10) as string[], 12, ly);
    ly += 8;
  }
  signature(doc, s, Math.max(ty, ly) + 8);
  return doc.output('blob');
}

export async function statementPdf(s: Settings, p: Customer | Supplier, entries: Entry[], balance: number): Promise<Blob> {
  const { jsPDF, autoTable } = await lib();
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  let y = header(doc, s, 'KHATA STATEMENT', [`Date: ${dateLabel(today)}`, `Balance: Rs. ${r(balance)}`]);
  y = partyBlock(doc, p.kind === 'customer' ? 'Customer' : 'Supplier', [p.name, p.phone && `Phone: ${p.phone}`, p.address].filter(Boolean) as string[], y);
  const plusName = p.kind === 'customer' ? 'Udhaar' : 'Bought on credit';
  const minusName = p.kind === 'customer' ? 'Received' : 'Paid';
  autoTable(doc, {
    startY: y,
    margin: { left: 12, right: 12 },
    head: [['Date', 'Entry', 'Note', plusName, minusName, 'Balance']],
    body: [...entries].reverse().map((e) => [e.date ? dateLabel(e.date) : '', latin(e.what), latin(e.ref), e.plus ? r(e.plus) : '', e.minus ? r(e.minus) : '', r(e.balance)]),
    styles: { fontSize: 8, cellPadding: 1.5 },
    headStyles: { fillColor: [47, 63, 196], textColor: 255 },
    columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right', fontStyle: 'bold' } },
  });
  const W = doc.internal.pageSize.getWidth();
  y = lastY(doc) + 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(balance >= 0 ? (p.kind === 'customer' ? 'Amount due' : 'Amount we owe') : 'Advance', 12, y);
  doc.text('Rs. ' + r(Math.abs(balance)), W - 12, y, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  signature(doc, s, y + 10);
  return doc.output('blob');
}
