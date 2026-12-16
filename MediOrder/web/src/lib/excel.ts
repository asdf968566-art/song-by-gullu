// Excel in and out: medicine / customer lists from the shop's old records, and reports for the accountant.

/** Column names people use in their sheets → our field names. */
const PRODUCT_COLS: Record<string, string[]> = {
  name: ['name', 'medicine', 'item', 'item name', 'product', 'product name', 'medicine name', 'description'],
  company: ['company', 'mfg', 'manufacturer', 'mfr', 'brand', 'make', 'company name'],
  salt: ['salt', 'composition', 'generic', 'molecule', 'content'],
  pack: ['pack', 'packing', 'pack size', 'unit', 'size'],
  category: ['category', 'type', 'group', 'form'],
  hsn: ['hsn', 'hsn code', 'hsn/sac'],
  gst: ['gst', 'gst%', 'gst %', 'tax', 'tax%', 'gst rate'],
  mrp: ['mrp', 'm.r.p', 'm.r.p.'],
  rate: ['rate', 'ptr', 'sale rate', 'selling rate', 'price', 'sale price', 'trade price'],
  scheme: ['scheme', 'deal', 'offer', 'free scheme'],
  min_qty: ['min qty', 'minimum qty', 'moq', 'min order'],
  schedule: ['schedule', 'sch'],
  rack: ['rack', 'location', 'shelf'],
  reorder_level: ['reorder', 'reorder level', 'min stock'],
  batch: ['batch', 'batch no', 'batch number', 'b.no', 'batch no.'],
  expiry: ['expiry', 'exp', 'exp date', 'expiry date', 'exp.'],
  qty: ['qty', 'quantity', 'stock', 'closing stock', 'balance', 'closing qty'],
  cost: ['cost', 'purchase rate', 'pur rate', 'purchase price', 'p.rate'],
};

const CUSTOMER_COLS: Record<string, string[]> = {
  firm: ['firm', 'name', 'party', 'party name', 'customer', 'shop', 'shop name', 'account name'],
  contact: ['contact', 'contact person', 'owner', 'person'],
  phone: ['phone', 'mobile', 'mobile no', 'phone no', 'contact no', 'whatsapp'],
  address: ['address', 'addr'],
  city: ['city', 'town', 'place'],
  state_code: ['state code'],
  pincode: ['pin', 'pincode', 'pin code'],
  gstin: ['gstin', 'gst no', 'gst number', 'gst'],
  dl_no: ['dl', 'dl no', 'drug licence', 'drug license', 'licence', 'license', 'dl number'],
  opening_balance: ['balance', 'opening', 'opening balance', 'outstanding', 'due'],
  credit_limit: ['credit limit', 'limit'],
  credit_days: ['credit days', 'days'],
  kind: ['kind'],
};

function norm(s: unknown): string {
  return String(s ?? '').toLowerCase().replace(/[_\s]+/g, ' ').replace(/[^a-z0-9%./ ]/g, '').trim();
}

/** Reads the first sheet of an .xlsx (or a .csv) into objects with our field names. */
export async function readSheetRows(file: File, kind: 'products' | 'customers'): Promise<{ rows: Record<string, unknown>[]; columns: string[] }> {
  let grid: unknown[][];
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') grid = parseCsv(await file.text());
  else {
    const { readSheet } = await import('read-excel-file/browser');
    grid = (await readSheet(file)) as unknown[][];
  }
  const map = kind === 'products' ? PRODUCT_COLS : CUSTOMER_COLS;
  // The header is the first row (of the first 10) that names at least two known columns.
  let headerAt = 0;
  let fields: (string | null)[] = [];
  for (let i = 0; i < Math.min(10, grid.length); i++) {
    const f = grid[i].map((cell) => {
      const n = norm(cell);
      for (const [field, names] of Object.entries(map)) if (names.includes(n) || n === field) return field;
      return null;
    });
    if (f.filter(Boolean).length >= 2) {
      headerAt = i;
      fields = f;
      break;
    }
  }
  if (!fields.length) throw new Error(kind === 'products'
    ? 'Could not find the column names. The first row should have names like Name, Company, Pack, MRP, Rate.'
    : 'Could not find the column names. The first row should have names like Name, Phone, City, GSTIN.');
  const rows: Record<string, unknown>[] = [];
  for (let i = headerAt + 1; i < grid.length; i++) {
    const r: Record<string, unknown> = { _row: i + 1 };
    let any = false;
    grid[i].forEach((cell, j) => {
      const f = fields[j];
      if (!f || cell == null || cell === '') return;
      r[f] = cell instanceof Date ? cell.toISOString().slice(0, 10) : typeof cell === 'number' ? cell : String(cell).trim();
      any = true;
    });
    if (any && (r.name || r.firm)) rows.push(r);
  }
  return { rows, columns: [...new Set(fields.filter(Boolean) as string[])] };
}

function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      out.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}

export type Col<T> = { title: string; value: (r: T) => string | number | null | undefined; money?: boolean; width?: number };

/** Makes an .xlsx file from rows. Money columns are written in rupees as numbers. */
export async function toXlsx<T>(sheets: { name: string; rows: T[]; cols: Col<T>[] }[]): Promise<Blob> {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const data = sheets.map((s) => ({
    sheet: s.name.slice(0, 31),
    data: [
      s.cols.map((c) => ({ value: c.title, fontWeight: 'bold' as const })),
      ...s.rows.map((r) => s.cols.map((c) => {
        const v = c.value(r);
        if (v == null || v === '') return null;
        if (c.money && typeof v === 'number') return { value: v / 100, type: Number, format: '#,##0.00' };
        return typeof v === 'number' ? { value: v, type: Number } : { value: String(v), type: String };
      })),
    ],
    columns: s.cols.map((c) => ({ width: c.width ?? Math.max(10, Math.min(40, c.title.length + 4)) })),
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return await (writeXlsxFile as any)(data).toBlob();
}

/** A blank sheet with the right columns, so the shop can fill in their list. */
export async function productTemplate(): Promise<Blob> {
  const cols = ['Name', 'Company', 'Salt', 'Pack', 'Category', 'HSN', 'GST', 'MRP', 'Rate', 'Scheme', 'Batch', 'Expiry', 'Qty', 'Cost', 'Rack'];
  const sample = ['Paracip 500', 'Cipla', 'Paracetamol 500mg', '10 tab', 'Tablet', '3004', 5, 30, 21.5, '10+1', 'PC2401', '03/27', 100, 18, 'A1'];
  return toXlsx([{ name: 'Medicines', rows: [sample], cols: cols.map((t, i) => ({ title: t, value: (r: (string | number)[]) => r[i] })) }]);
}

export async function customerTemplate(): Promise<Blob> {
  const cols = ['Name', 'Contact', 'Phone', 'Address', 'City', 'PIN code', 'GSTIN', 'DL No', 'Opening balance', 'Credit limit', 'Credit days'];
  const sample = ['Sharma Medical Store', 'Rakesh Sharma', '9812345678', 'Railway Road', 'Rohtak', '124001', '', '20B-RTK-1234', 12500, 50000, 30];
  return toXlsx([{ name: 'Customers', rows: [sample], cols: cols.map((t, i) => ({ title: t, value: (r: (string | number)[]) => r[i] })) }]);
}
