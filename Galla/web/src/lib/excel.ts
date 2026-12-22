// Excel in and out: the shop's item / customer lists from old records, and reports for the accountant.

/** Column names people use in their sheets → our field names. */
const ITEM_COLS: Record<string, string[]> = {
  name: ['name', 'item', 'item name', 'product', 'product name', 'description', 'particulars'],
  code: ['code', 'barcode', 'bar code', 'item code', 'sku', 'ean'],
  category: ['category', 'group', 'type', 'department'],
  unit: ['unit', 'uom', 'units'],
  price: ['price', 'sale price', 'selling price', 'rate', 'sale rate', 'sp'],
  mrp: ['mrp', 'm.r.p', 'm.r.p.'],
  cost: ['cost', 'purchase price', 'purchase rate', 'pur rate', 'cost price', 'cp', 'p.rate'],
  gst: ['gst', 'gst%', 'gst %', 'tax', 'tax%', 'gst rate'],
  hsn: ['hsn', 'hsn code', 'hsn/sac', 'sac'],
  opening: ['stock', 'qty', 'quantity', 'opening stock', 'closing stock', 'balance qty'],
  lowAt: ['low stock', 'reorder', 'reorder level', 'min stock', 'minimum stock'],
};

const CUSTOMER_COLS: Record<string, string[]> = {
  name: ['name', 'customer', 'party', 'party name', 'customer name', 'account name'],
  phone: ['phone', 'mobile', 'mobile no', 'phone no', 'contact', 'contact no', 'whatsapp'],
  address: ['address', 'addr', 'city', 'village'],
  gstin: ['gstin', 'gst no', 'gst number', 'gst'],
  opening: ['balance', 'due', 'udhaar', 'opening', 'opening balance', 'outstanding', 'amount'],
};

function norm(s: unknown): string {
  return String(s ?? '').toLowerCase().replace(/[_\s]+/g, ' ').replace(/[^a-z0-9%./ ]/g, '').trim();
}

/** Reads the first sheet of an .xlsx (or a .csv) into objects with our field names. */
export async function readSheetRows(file: File, kind: 'items' | 'customers'): Promise<Record<string, unknown>[]> {
  let grid: unknown[][];
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') grid = parseCsv(await file.text());
  else {
    const { readSheet } = await import('read-excel-file/browser');
    grid = (await readSheet(file)) as unknown[][];
  }
  const map = kind === 'items' ? ITEM_COLS : CUSTOMER_COLS;
  let headerAt = 0;
  let fields: (string | null)[] = [];
  for (let i = 0; i < Math.min(10, grid.length); i++) {
    const f = grid[i].map((cell) => {
      const n = norm(cell);
      for (const [field, names] of Object.entries(map)) if (names.includes(n) || n === field.toLowerCase()) return field;
      return null;
    });
    if (f.filter(Boolean).length >= 2) {
      headerAt = i;
      fields = f;
      break;
    }
  }
  if (!fields.length) throw new Error(kind === 'items'
    ? 'Could not find the column names. The first row should have names like Name, Barcode, Price, Stock.'
    : 'Could not find the column names. The first row should have names like Name, Phone, Balance.');
  const rows: Record<string, unknown>[] = [];
  for (let i = headerAt + 1; i < grid.length; i++) {
    const r: Record<string, unknown> = { _row: i + 1 };
    let any = false;
    grid[i].forEach((cell, j) => {
      const f = fields[j];
      if (!f || cell == null || cell === '') return;
      r[f] = typeof cell === 'number' ? cell : String(cell).trim();
      any = true;
    });
    if (any && r.name) rows.push(r);
  }
  return rows;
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

export interface Sheet<T> { name: string; rows: T[]; cols: Col<T>[] }

/** Makes an .xlsx file from rows (each sheet its own row type). Money columns (paise) are written in rupees. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function toXlsx(sheets: Sheet<any>[]): Promise<Blob> {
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
export async function itemTemplate(): Promise<Blob> {
  const cols = ['Name', 'Barcode', 'Category', 'Unit', 'Sale price', 'MRP', 'Purchase price', 'GST %', 'HSN', 'Stock', 'Low stock'];
  const sample = ['Tata Salt 1kg', '8901058000290', 'Grocery', 'pcs', 28, 28, 24, 0, '2501', 40, 10];
  return toXlsx([{ name: 'Items', rows: [sample], cols: cols.map((t, i) => ({ title: t, value: (r: (string | number)[]) => r[i] })) }]);
}

export async function customerTemplate(): Promise<Blob> {
  const cols = ['Name', 'Phone', 'Address', 'GSTIN', 'Balance'];
  const sample = ['Ramesh Kumar', '9812345678', 'Ward 4, Main Bazaar', '', 1250];
  return toXlsx([{ name: 'Customers', rows: [sample], cols: cols.map((t, i) => ({ title: t, value: (r: (string | number)[]) => r[i] })) }]);
}
