// GST bill and credit note as PDF (A4), made on the phone. Loaded only when needed.
import { amountInWords, expiryLabel, rupees, STATES } from '../../../src/shared/calc';
import type { Business } from './store';
import { dateLabel } from './format';

const r = (p: number) => rupees(p, false);

export interface InvoiceData {
  no: string;
  date: string;
  due_date: string;
  interstate: number;
  gross: number;
  discount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  round_off: number;
  total: number;
  status: string;
  party: { firm: string; address: string; city: string; state_code: string; pincode: string; gstin: string; dl_no: string; reg_no: string; phone: string };
  lines: { name: string; pack: string; hsn: string; batch: string; expiry: string; mrp: number; qty: number; free: number; rate: number; disc: number; gst: number; taxable: number; tax: number; amount: number }[];
  business: Business;
}

async function lib() {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  return { jsPDF, autoTable };
}

function header(doc: import('jspdf').jsPDF, b: Business, title: string, right: string[]) {
  const W = doc.internal.pageSize.getWidth();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(b.name || 'MediOrder', 12, 16);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const lines = [
    [b.address, [b.city, b.pincode].filter(Boolean).join(' - '), b.state_code ? STATES[b.state_code] : ''].filter(Boolean).join(', '),
    [b.phone ? `Phone: ${b.phone}` : '', b.email].filter(Boolean).join('   '),
    [b.gstin ? `GSTIN: ${b.gstin}` : '', b.dl_no ? `D.L. No.: ${b.dl_no}` : '', b.fssai ? `FSSAI: ${b.fssai}` : ''].filter(Boolean).join('   '),
  ].filter(Boolean);
  let y = 21;
  for (const l of lines) {
    for (const part of doc.splitTextToSize(l, 120) as string[]) {
      doc.text(part, 12, y);
      y += 4;
    }
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(title, W - 12, 16, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  right.forEach((t, i) => doc.text(t, W - 12, 22 + i * 4.6, { align: 'right' }));
  y = Math.max(y, 22 + right.length * 4.6) + 1;
  doc.setDrawColor(190);
  doc.line(12, y, W - 12, y);
  return y + 5;
}

function party(doc: import('jspdf').jsPDF, p: InvoiceData['party'], y: number, label = 'Bill to') {
  doc.setFontSize(8);
  doc.setTextColor(110);
  doc.text(label.toUpperCase(), 12, y);
  doc.setTextColor(0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(p.firm, 12, y + 5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const lines = [
    [p.address, [p.city, p.pincode].filter(Boolean).join(' - ')].filter(Boolean).join(', '),
    [p.state_code ? `State: ${STATES[p.state_code] ?? ''} (${p.state_code})` : '', p.phone ? `Phone: ${p.phone}` : ''].filter(Boolean).join('   '),
    [p.gstin ? `GSTIN: ${p.gstin}` : 'Unregistered (no GSTIN)', p.dl_no ? `D.L. No.: ${p.dl_no}` : '', p.reg_no ? `Reg. No.: ${p.reg_no}` : ''].filter(Boolean).join('   '),
  ].filter(Boolean);
  let yy = y + 9.5;
  for (const l of lines) {
    for (const part of doc.splitTextToSize(l, 186) as string[]) {
      doc.text(part, 12, yy);
      yy += 4;
    }
  }
  return yy + 2;
}

function footer(doc: import('jspdf').jsPDF, b: Business, y: number) {
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  if (y > H - 48) {
    doc.addPage();
    y = 16;
  }
  doc.setFontSize(8);
  const bank = [
    b.bank_name ? `Bank: ${b.bank_name}${b.bank_branch ? ', ' + b.bank_branch : ''}` : '',
    b.bank_account ? `A/c: ${b.bank_account}${b.bank_ifsc ? '   IFSC: ' + b.bank_ifsc : ''}` : '',
    b.upi_id ? `UPI: ${b.upi_id}` : '',
  ].filter(Boolean);
  let yy = y;
  if (bank.length) {
    doc.setFont('helvetica', 'bold');
    doc.text('Payment details', 12, yy);
    doc.setFont('helvetica', 'normal');
    bank.forEach((l, i) => doc.text(l, 12, yy + 4 + i * 4));
    yy += 6 + bank.length * 4;
  }
  if (b.terms) {
    doc.setFont('helvetica', 'bold');
    doc.text('Terms', 12, yy);
    doc.setFont('helvetica', 'normal');
    const t = doc.splitTextToSize(b.terms, 120) as string[];
    t.forEach((l, i) => doc.text(l, 12, yy + 4 + i * 3.8));
    yy += 6 + t.length * 3.8;
  }
  doc.setFont('helvetica', 'bold');
  doc.text(`For ${b.name}`, W - 12, y, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.text('Authorised signatory', W - 12, y + 18, { align: 'right' });
  doc.setFontSize(7);
  doc.setTextColor(140);
  doc.text('Made with MediOrder', W / 2, H - 6, { align: 'center' });
  doc.setTextColor(0);
}

export async function invoicePdf(inv: InvoiceData): Promise<Blob> {
  const { jsPDF, autoTable } = await lib();
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const cancelled = inv.status === 'cancelled';
  let y = header(doc, inv.business, cancelled ? 'TAX INVOICE (CANCELLED)' : 'TAX INVOICE', [
    `Bill No.: ${inv.no}`,
    `Date: ${dateLabel(inv.date)}`,
    `Due date: ${dateLabel(inv.due_date)}`,
    inv.interstate ? 'Supply: Inter-state (IGST)' : 'Supply: Within state (CGST + SGST)',
  ]);
  y = party(doc, inv.party, y);
  autoTable(doc, {
    startY: y,
    margin: { left: 12, right: 12 },
    head: [['#', 'Medicine', 'Pack', 'HSN', 'Batch', 'Exp.', 'MRP', 'Qty', 'Free', 'Rate', 'Disc%', 'GST%', 'Amount']],
    body: inv.lines.map((l, i) => [
      i + 1, l.name, l.pack, l.hsn, l.batch, expiryLabel(l.expiry), r(l.mrp), l.qty, l.free || '', r(l.rate),
      l.disc ? String(l.disc) : '', String(l.gst), r(l.taxable + l.tax),
    ]),
    styles: { fontSize: 7.6, cellPadding: 1.4, lineColor: [215, 215, 215], lineWidth: 0.1 },
    headStyles: { fillColor: [13, 124, 102], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { halign: 'right', cellWidth: 6 }, 1: { cellWidth: 'auto' }, 6: { halign: 'right' }, 7: { halign: 'right' }, 8: { halign: 'right' },
      9: { halign: 'right' }, 10: { halign: 'right' }, 11: { halign: 'right' }, 12: { halign: 'right', fontStyle: 'bold' },
    },
  });
  y = ((doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY) + 5;

  // GST by rate on the left, totals on the right.
  const rates = new Map<number, { taxable: number; tax: number }>();
  for (const l of inv.lines) {
    const t = rates.get(l.gst) ?? { taxable: 0, tax: 0 };
    t.taxable += l.taxable;
    t.tax += l.tax;
    rates.set(l.gst, t);
  }
  autoTable(doc, {
    startY: y,
    margin: { left: 12, right: W / 2 + 4 },
    head: inv.interstate ? [['GST%', 'Taxable', 'IGST']] : [['GST%', 'Taxable', 'CGST', 'SGST']],
    body: [...rates.entries()].sort((a, b) => a[0] - b[0]).map(([g, t]) => {
      const c = Math.round(t.tax / 2);
      return inv.interstate ? [String(g), r(t.taxable), r(t.tax)] : [String(g), r(t.taxable), r(c), r(t.tax - c)];
    }),
    styles: { fontSize: 7.6, cellPadding: 1.2, halign: 'right' },
    headStyles: { fillColor: [235, 240, 238], textColor: 40 },
  });
  const leftEnd = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  const rows: [string, string][] = [
    ['Gross', r(inv.gross)],
    ...(inv.discount ? [['Discount', '- ' + r(inv.discount)] as [string, string]] : []),
    ['Taxable value', r(inv.taxable)],
    ...(inv.interstate ? [['IGST', r(inv.igst)] as [string, string]] : [['CGST', r(inv.cgst)] as [string, string], ['SGST', r(inv.sgst)] as [string, string]]),
    ...(inv.round_off ? [['Round off', r(inv.round_off)] as [string, string]] : []),
  ];
  doc.setFontSize(8.5);
  let ty = y + 2;
  for (const [k, v] of rows) {
    doc.text(k, W / 2 + 10, ty);
    doc.text(v, W - 12, ty, { align: 'right' });
    ty += 4.6;
  }
  doc.setFillColor(227, 243, 238);
  doc.rect(W / 2 + 6, ty - 3.6, W / 2 - 18, 7, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Total', W / 2 + 10, ty + 1.2);
  doc.text('Rs. ' + r(inv.total), W - 12, ty + 1.2, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  y = Math.max(leftEnd, ty + 4) + 5;
  doc.setFontSize(8.5);
  doc.text(doc.splitTextToSize(amountInWords(inv.total), W - 24) as string[], 12, y);
  footer(doc, inv.business, y + 9);
  return doc.output('blob');
}

export interface CreditData {
  credit_no: string;
  credit_date: string;
  reason: string;
  interstate: number;
  taxable: number;
  tax: number;
  total: number;
  firm: string;
  gstin: string;
  address: string;
  city: string;
  state_code: string;
  dl_no: string;
  lines: { name: string; batch: string; expiry: string; qty: number; rate: number; gst: number }[];
  business: Business;
}

export async function creditNotePdf(cn: CreditData): Promise<Blob> {
  const { jsPDF, autoTable } = await lib();
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  let y = header(doc, cn.business, 'CREDIT NOTE', [`No.: ${cn.credit_no}`, `Date: ${dateLabel(cn.credit_date)}`, `Reason: ${cn.reason}`]);
  y = party(doc, { firm: cn.firm, address: cn.address, city: cn.city, state_code: cn.state_code, pincode: '', gstin: cn.gstin, dl_no: cn.dl_no, reg_no: '', phone: '' }, y, 'Credit to');
  autoTable(doc, {
    startY: y,
    margin: { left: 12, right: 12 },
    head: [['#', 'Medicine', 'Batch', 'Exp.', 'Qty', 'Rate', 'GST%', 'Value']],
    body: cn.lines.filter((l) => l.qty > 0).map((l, i) => [i + 1, l.name, l.batch, expiryLabel(l.expiry), l.qty, r(l.rate), String(l.gst), r(l.qty * l.rate)]),
    styles: { fontSize: 8, cellPadding: 1.4 },
    headStyles: { fillColor: [13, 124, 102], textColor: 255 },
    columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' } },
  });
  y = ((doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY) + 6;
  doc.setFontSize(9);
  const rows: [string, string][] = [['Taxable value', r(cn.taxable)], [cn.interstate ? 'IGST' : 'CGST + SGST', r(cn.tax)], ['Credit (rounded)', 'Rs. ' + r(cn.total)]];
  for (const [k, v] of rows) {
    doc.text(k, W / 2 + 10, y);
    doc.text(v, W - 12, y, { align: 'right' });
    y += 5;
  }
  doc.text(doc.splitTextToSize(amountInWords(cn.total), W - 24) as string[], 12, y + 3);
  footer(doc, cn.business, y + 12);
  return doc.output('blob');
}
