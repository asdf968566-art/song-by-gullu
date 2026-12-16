-- MediOrder: medicine wholesale ordering, billing, stock and accounts.
-- Money is kept in paise (integers). Dates are 'YYYY-MM-DD' text, times are unix milliseconds.

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  firm TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'chemist',          -- chemist, hospital, clinic, doctor
  contact TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state_code TEXT NOT NULL DEFAULT '',            -- GST state code, e.g. '06' Haryana
  pincode TEXT NOT NULL DEFAULT '',
  gstin TEXT NOT NULL DEFAULT '',
  dl_no TEXT NOT NULL DEFAULT '',                 -- drug licence numbers (20B/21B)
  dl_expiry TEXT NOT NULL DEFAULT '',
  reg_no TEXT NOT NULL DEFAULT '',                -- doctor / hospital registration
  license_file INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',         -- pending, approved, blocked, rejected
  credit_limit INTEGER NOT NULL DEFAULT 0,        -- 0 = no limit
  credit_days INTEGER NOT NULL DEFAULT 30,
  discount REAL NOT NULL DEFAULT 0,               -- extra % off the rate
  opening_balance INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX customers_phone ON customers(phone);
CREATE INDEX customers_status ON customers(status);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff', 'delivery', 'customer')),
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',          -- active, blocked
  customer_id INTEGER REFERENCES customers(id),
  created_at INTEGER NOT NULL,
  last_login INTEGER
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE login_attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, since INTEGER NOT NULL);

CREATE TABLE files (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,                             -- licence, product, list, logo, payment
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  user_id INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  salt TEXT NOT NULL DEFAULT '',
  pack TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  hsn TEXT NOT NULL DEFAULT '',
  gst REAL NOT NULL DEFAULT 5,
  mrp INTEGER NOT NULL DEFAULT 0,
  rate INTEGER NOT NULL DEFAULT 0,                -- selling rate without GST (PTR)
  scheme_buy INTEGER NOT NULL DEFAULT 0,          -- 10 + 1: buy 10
  scheme_free INTEGER NOT NULL DEFAULT 0,         --          get 1 free
  min_qty INTEGER NOT NULL DEFAULT 1,
  schedule TEXT NOT NULL DEFAULT '',              -- H, H1, X, G, OTC
  rack TEXT NOT NULL DEFAULT '',
  reorder_level INTEGER NOT NULL DEFAULT 0,
  image_file INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  stock INTEGER NOT NULL DEFAULT 0,               -- sum of batches that haven't expired (kept by the server)
  tracked INTEGER NOT NULL DEFAULT 0,             -- 1 once the product has any batch
  ukey TEXT NOT NULL UNIQUE,                      -- name|pack|company, lower-case, for imports
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL                     -- any change, stock too: phones fetch only what changed
);
CREATE INDEX products_updated ON products(updated_at);
CREATE INDEX products_salt ON products(salt);

CREATE TABLE batches (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  batch TEXT NOT NULL,
  expiry TEXT NOT NULL DEFAULT '',                -- 'YYYY-MM', '' = not known
  mrp INTEGER NOT NULL DEFAULT 0,
  cost INTEGER NOT NULL DEFAULT 0,                -- purchase rate
  qty INTEGER NOT NULL DEFAULT 0 CHECK (qty >= 0),
  created_at INTEGER NOT NULL,
  UNIQUE (product_id, batch)
);
CREATE INDEX batches_expiry ON batches(expiry);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'placed',          -- placed, confirmed, packed, out, delivered, cancelled
  note TEXT NOT NULL DEFAULT '',
  list_file INTEGER,
  pickup INTEGER NOT NULL DEFAULT 0,
  estimate INTEGER NOT NULL DEFAULT 0,
  over_limit INTEGER NOT NULL DEFAULT 0,
  invoice_id INTEGER,
  delivery_user INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX orders_customer ON orders(customer_id);
CREATE INDEX orders_status ON orders(status);
CREATE INDEX orders_delivery ON orders(delivery_user, status);

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  pack TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL,
  free INTEGER NOT NULL DEFAULT 0,
  rate INTEGER NOT NULL
);
CREATE INDEX order_items_order ON order_items(order_id);

CREATE TABLE invoices (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  no TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  order_id INTEGER,
  date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  interstate INTEGER NOT NULL DEFAULT 0,
  gross INTEGER NOT NULL,                         -- qty x rate before discount
  discount INTEGER NOT NULL,
  taxable INTEGER NOT NULL,
  cgst INTEGER NOT NULL,
  sgst INTEGER NOT NULL,
  igst INTEGER NOT NULL,
  round_off INTEGER NOT NULL,
  total INTEGER NOT NULL,
  party TEXT NOT NULL,                            -- JSON copy of the customer's details on the bill
  status TEXT NOT NULL DEFAULT 'active',          -- active, cancelled
  user_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX invoices_customer ON invoices(customer_id);
CREATE INDEX invoices_date ON invoices(date);

CREATE TABLE invoice_items (
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  product_id INTEGER NOT NULL,
  batch_id INTEGER,
  name TEXT NOT NULL,
  pack TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  hsn TEXT NOT NULL DEFAULT '',
  batch TEXT NOT NULL DEFAULT '',
  expiry TEXT NOT NULL DEFAULT '',
  mrp INTEGER NOT NULL DEFAULT 0,
  qty INTEGER NOT NULL,
  free INTEGER NOT NULL DEFAULT 0,
  rate INTEGER NOT NULL,
  disc REAL NOT NULL DEFAULT 0,
  taxable INTEGER NOT NULL,
  gst REAL NOT NULL,
  tax INTEGER NOT NULL,
  amount INTEGER NOT NULL
);
CREATE INDEX invoice_items_invoice ON invoice_items(invoice_id);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  amount INTEGER NOT NULL,
  mode TEXT NOT NULL DEFAULT 'cash',              -- cash, upi, cheque, bank, other
  ref TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',       -- confirmed, claimed (customer says paid), rejected
  note TEXT NOT NULL DEFAULT '',
  proof_file INTEGER,
  user_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX payments_customer ON payments(customer_id);
CREATE INDEX payments_status ON payments(status);

CREATE TABLE returns (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  status TEXT NOT NULL DEFAULT 'requested',       -- requested, approved, rejected
  reason TEXT NOT NULL DEFAULT 'expiry',          -- expiry, breakage, wrong, other
  note TEXT NOT NULL DEFAULT '',
  credit_no TEXT UNIQUE,
  credit_date TEXT,
  interstate INTEGER NOT NULL DEFAULT 0,
  taxable INTEGER NOT NULL DEFAULT 0,
  tax INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  reply TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX returns_customer ON returns(customer_id);

CREATE TABLE return_items (
  id INTEGER PRIMARY KEY,
  return_id INTEGER NOT NULL REFERENCES returns(id),
  product_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  batch TEXT NOT NULL DEFAULT '',
  expiry TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL,
  rate INTEGER NOT NULL DEFAULT 0,
  gst REAL NOT NULL DEFAULT 0,
  restock INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX return_items_return ON return_items(return_id);

CREATE TABLE purchases (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  supplier TEXT NOT NULL,
  bill_no TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  user_id INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE purchase_items (
  id INTEGER PRIMARY KEY,
  purchase_id INTEGER NOT NULL REFERENCES purchases(id),
  product_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  batch TEXT NOT NULL,
  expiry TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL,
  free INTEGER NOT NULL DEFAULT 0,
  cost INTEGER NOT NULL DEFAULT 0,
  mrp INTEGER NOT NULL DEFAULT 0,
  gst REAL NOT NULL DEFAULT 0
);
CREATE INDEX purchase_items_purchase ON purchase_items(purchase_id);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX notifications_user ON notifications(user_id, read);

CREATE TABLE push_subs (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE offers (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  product_id INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
