-- token_verdict track record (1.5.0). No API key ids or wallet addresses of payers are stored:
-- payer_hash is a one-way hash used only to count unique payers.
CREATE TABLE IF NOT EXISTS verdicts (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  chain TEXT NOT NULL,
  address TEXT NOT NULL,
  kind TEXT NOT NULL,
  grade TEXT NOT NULL,
  score INTEGER NOT NULL,
  confidence TEXT,
  reasons_json TEXT,
  price_usd REAL,
  liquidity_usd REAL,
  pair_address TEXT,
  pair_chain TEXT,
  pair_liquidity_usd REAL,
  channel TEXT NOT NULL DEFAULT 'credits',
  payer_hash TEXT,
  cached INTEGER NOT NULL DEFAULT 0,
  outcome_24h_json TEXT,
  checked_24h_at INTEGER,
  outcome_7d_json TEXT,
  checked_7d_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_verdicts_created ON verdicts (created_at);
CREATE INDEX IF NOT EXISTS idx_verdicts_due24 ON verdicts (checked_24h_at, created_at);
CREATE INDEX IF NOT EXISTS idx_verdicts_due7 ON verdicts (checked_7d_at, created_at);

CREATE TABLE IF NOT EXISTS x402_payments (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  network TEXT NOT NULL,
  asset TEXT NOT NULL,
  amount_atomic TEXT NOT NULL,
  transaction_sig TEXT,
  payer_hash TEXT,
  resource TEXT NOT NULL,
  verdict_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_x402_created ON x402_payments (created_at);
