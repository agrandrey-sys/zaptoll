-- Upstream data cache (SEC company list, SEC filer profiles). Safe to empty at any time.
CREATE TABLE IF NOT EXISTS cache_entries (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
