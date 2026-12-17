-- Terms acceptance log (additive). One row per subject, terms version and method.
-- subject_type 'key' uses the api_keys id. subject_type 'x402_payer' uses a
-- one-way hash of the payer address, never the address itself.
CREATE TABLE IF NOT EXISTS terms_acceptances (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  terms_version TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  method TEXT NOT NULL,
  request_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_terms_acceptances_once
  ON terms_acceptances (subject_type, subject_id, terms_version, method);
