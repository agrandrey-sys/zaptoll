import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const migrationFiles = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort();

function executeStatement(stmt, sql, args) {
  if (/^\s*(select|with)\b/i.test(sql) || /\breturning\b/i.test(sql)) {
    const results = stmt.all(...args);
    return { success: true, results, meta: { changes: results.length } };
  }
  const info = stmt.run(...args);
  return {
    success: true,
    results: [],
    meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) },
  };
}

export function createMemoryD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const name of migrationFiles) sqlite.exec(readFileSync(path.join(migrationsDir, name), 'utf8'));

  function prepare(sql) {
    const stmt = sqlite.prepare(sql);
    let args = [];
    const api = {
      bind(...values) {
        args = values;
        return api;
      },
      execute() {
        return executeStatement(stmt, sql, args);
      },
      run() {
        return Promise.resolve(api.execute());
      },
      async first() {
        const row = stmt.get(...args);
        return row ?? null;
      },
      async all() {
        return { success: true, results: stmt.all(...args), meta: {} };
      },
    };
    return api;
  }

  return {
    sqlite,
    prepare,
    batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map((statement) => statement.execute());
        sqlite.exec('COMMIT');
        return Promise.resolve(results);
      } catch (err) {
        try { sqlite.exec('ROLLBACK'); } catch { /* not open */ }
        return Promise.reject(err);
      }
    },
    async exec(sql) {
      sqlite.exec(sql);
    },
  };
}
