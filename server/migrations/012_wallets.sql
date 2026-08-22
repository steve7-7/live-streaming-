CREATE TABLE IF NOT EXISTS wallets (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  lifetime_received INTEGER NOT NULL DEFAULT 0 CHECK (lifetime_received >= 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  counterparty_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  stream_id TEXT REFERENCES streams(id) ON DELETE SET NULL,
  gift_event_id TEXT REFERENCES gift_events(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  description TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS wallet_ledger_user_created_idx ON wallet_ledger(user_id, created_at);

ALTER TABLE gift_events ADD COLUMN coin_cost INTEGER NOT NULL DEFAULT 0;
ALTER TABLE gift_events ADD COLUMN recipient_id TEXT;

INSERT OR IGNORE INTO wallets (user_id, balance)
SELECT id, CASE WHEN id = 'me' THEN 2500 ELSE 750 END FROM users;
