// Every piece of shop data is a record: { id, kind, updatedAt, deleted?, ...fields }.
// Phones keep all records and sync them through the server; stock and balances are worked out from them.
// Money is in paise (integers). Quantities can have decimals (1.25 kg). Dates are 'YYYY-MM-DD' (India time).

export const KINDS = ['settings', 'item', 'customer', 'supplier', 'bill', 'return', 'payment', 'purchase', 'expense', 'stockadj'] as const;
export type Kind = (typeof KINDS)[number];

/** Kinds only the owner may change. */
export const OWNER_KINDS: readonly Kind[] = ['settings'];
/** Kinds that can be cancelled (stock and money go back); only the owner may cancel. */
export const CANCELLABLE: readonly Kind[] = ['bill', 'return', 'purchase', 'payment', 'expense'];

export interface Base {
  id: string;
  kind: Kind;
  updatedAt: number;
  deleted?: boolean;
  /** Who made it (name) and on which phone (bill series letter). */
  by?: string;
}

export type GstMode = 'none' | 'regular' | 'composition';
export type Paper = '58' | '80' | 'a4';
export type PayMode = 'cash' | 'upi' | 'card' | 'bank' | 'other';

export interface Settings extends Base {
  kind: 'settings';
  name: string;
  address: string;
  phone: string;
  email: string;
  gstin: string;
  state: string; // 2-digit state code
  gstMode: GstMode;
  upi: string;
  prefix: string; // before the bill number, e.g. "RK/"
  footer: string; // thank-you line / terms on bills
  paper: Paper;
  taxIncl: boolean; // new items: price includes GST
  roundOff: boolean;
  showMrp: boolean;
  lowStock: number; // default "running low" level for new items
  categories: string[];
  expenseCategories: string[];
}

export interface Item extends Base {
  kind: 'item';
  name: string;
  code: string; // barcode / short code
  category: string;
  unit: string; // pcs, kg, g, l, ml, box, dozen, pack, m, pair
  price: number; // sale price per unit (paise)
  mrp: number;
  cost: number; // purchase price per unit (paise), for profit
  gst: number; // %
  hsn: string;
  taxIncl: boolean; // price includes GST
  opening: number; // stock when added
  lowAt: number;
  noStock?: boolean; // services and loose items: no stock count
}

export interface Customer extends Base {
  kind: 'customer';
  name: string;
  phone: string;
  address: string;
  gstin: string;
  state: string;
  opening: number; // money they owed when added (paise)
  limit: number; // credit limit (0 = none)
  note: string;
}

export interface Supplier extends Base {
  kind: 'supplier';
  name: string;
  phone: string;
  address: string;
  gstin: string;
  opening: number; // money the shop owed them when added
  note: string;
}

export interface Line {
  itemId: string; // '' for a loose item typed on the bill
  name: string;
  unit: string;
  qty: number;
  price: number; // per unit as typed (paise), with or without GST as taxIncl says
  taxIncl: boolean;
  gst: number;
  disc: number; // discount on this line (paise)
  hsn: string;
  cost: number; // purchase price per unit when sold (for profit)
  mrp?: number;
}

export interface Totals {
  items: number;
  qty: number;
  gross: number; // before discounts, as typed
  discount: number; // line + bill discounts
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  tax: number;
  roundOff: number;
  total: number;
}

export interface Pay {
  mode: PayMode;
  amount: number;
}

export interface Bill extends Base {
  kind: 'bill';
  no: string; // printed number, e.g. "RK/A-12"
  series: string;
  n: number;
  date: string;
  time: number;
  customerId: string;
  party: string; // customer name on the bill ('' = walk-in)
  phone: string;
  gstin: string;
  state: string; // place of supply
  lines: Line[];
  billDisc: number;
  interstate: boolean;
  totals: Totals;
  pays: Pay[];
  credit: number; // added to the customer's khata (udhaar)
  given: number; // cash handed over (for change)
  note: string;
  cancelled?: boolean;
}

export interface Return extends Base {
  kind: 'return';
  no: string;
  series: string;
  n: number;
  date: string;
  time: number;
  billId: string;
  billNo: string;
  customerId: string;
  party: string;
  lines: Line[];
  interstate: boolean;
  totals: Totals;
  refund: Pay[]; // money given back
  toKhata: number; // taken off the customer's khata
  restock: boolean;
  reason: string;
  cancelled?: boolean;
}

export interface Payment extends Base {
  kind: 'payment';
  party: 'customer' | 'supplier';
  partyId: string;
  date: string;
  time: number;
  amount: number; // customer: money received; supplier: money paid
  mode: PayMode;
  note: string;
  cancelled?: boolean;
}

export interface PurchaseLine {
  itemId: string;
  name: string;
  unit: string;
  qty: number;
  cost: number; // per unit, without GST
  gst: number;
}

export interface Purchase extends Base {
  kind: 'purchase';
  supplierId: string;
  supplier: string;
  billNo: string;
  date: string;
  time: number;
  lines: PurchaseLine[];
  taxable: number;
  tax: number;
  other: number; // freight / other charges
  total: number;
  paid: number;
  mode: PayMode;
  credit: number; // added to what the shop owes the supplier
  updateCost: boolean;
  note: string;
  cancelled?: boolean;
}

export interface Expense extends Base {
  kind: 'expense';
  date: string;
  time: number;
  category: string;
  amount: number;
  mode: PayMode;
  note: string;
  cancelled?: boolean;
}

export interface StockAdj extends Base {
  kind: 'stockadj';
  itemId: string;
  date: string;
  time: number;
  qty: number; // + adds, − removes
  reason: string;
  note: string;
}

export type AnyRecord = Settings | Item | Customer | Supplier | Bill | Return | Payment | Purchase | Expense | StockAdj;

export const PAY_MODES: [PayMode, string][] = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank', 'Bank'], ['other', 'Other']];
export const UNITS = ['pcs', 'kg', 'g', 'l', 'ml', 'pack', 'box', 'dozen', 'm', 'pair', 'set', 'bottle', 'plate', 'hr'];
export const GST_RATES = [0, 5, 18, 40, 0.25, 3, 12, 28];
export const DEFAULT_CATEGORIES = ['Grocery', 'Snacks', 'Drinks', 'Dairy', 'Personal care', 'Household', 'Stationery', 'Other'];
export const DEFAULT_EXPENSES = ['Rent', 'Electricity', 'Salary', 'Transport', 'Tea / food', 'Repairs', 'Phone / internet', 'Other'];
export const ADJ_REASONS: [string, string][] = [['count', 'Stock count'], ['damage', 'Damaged'], ['expired', 'Expired'], ['lost', 'Lost / stolen'], ['own', 'Used in shop'], ['other', 'Other']];
