-- Free homepage demo: per-day counters (visitor hash, tool, all). Safe to empty at any time.
CREATE TABLE IF NOT EXISTS demo_usage (
  day TEXT NOT NULL,
  scope TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, scope)
);
