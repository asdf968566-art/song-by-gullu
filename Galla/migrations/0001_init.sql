-- Galla: shops, their people, devices and every shop record (items, bills, customers, payments...) as JSON.
-- The app keeps all records on the phone and syncs them here; the server only stores and hands them out.

CREATE TABLE shops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  next_series INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_login INTEGER
);
CREATE INDEX users_shop ON users(shop_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- One row per phone / computer that bills: its letter goes into bill numbers (A-1, B-1...), so two phones
-- billing without internet never make the same number.
CREATE TABLE devices (
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  device_id TEXT NOT NULL,
  series TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  user_id INTEGER,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (shop_id, device_id)
);

-- seq goes up on every change, so a phone asks for "everything after seq N".
CREATE TABLE records (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  UNIQUE (shop_id, id)
);
CREATE INDEX records_shop_seq ON records(shop_id, seq);

CREATE TABLE limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  since INTEGER NOT NULL
);
