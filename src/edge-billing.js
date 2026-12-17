import { HttpError } from './errors.js';
import { MAX_BALANCE_CREDITS } from './prices.js';
import { newEdgeApiKey, newEdgeId } from './edge-crypto.js';
import { TERMS_VERSION } from './terms.js';

function isUnique(err) {
  return /UNIQUE constraint failed/i.test(err?.message || '');
}

export function createEdgeBilling(db) {
  async function batch(statements) {
    return db.batch(statements);
  }

  return {
    async createKey({ label, starterCredits, requestId, acceptanceMethod = 'api_key_create' }) {
      const key = await newEdgeApiKey();
      const id = newEdgeId('key');
      const now = new Date().toISOString();
      const ledgerId = newEdgeId('led');
      await batch([
        db.prepare(`
          INSERT INTO api_keys (id, label, key_hash, key_prefix, balance_credits, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).bind(id, label, key.keyHash, key.keyPrefix, starterCredits, now),
        db.prepare(`
          INSERT INTO ledger (
            id, key_id, timestamp, endpoint, method, status, latency_ms,
            credits_charged, balance_after, request_id, entry_type, meta
          ) VALUES (?, ?, ?, '/v1/keys', 'POST', 200, 0, ?, ?, ?, 'grant', ?)
        `).bind(
          ledgerId,
          id,
          now,
          -starterCredits,
          starterCredits,
          requestId,
          JSON.stringify({ starter: true, credits_added: starterCredits }),
        ),
        db.prepare(`
          INSERT OR IGNORE INTO terms_acceptances (id, created_at, terms_version, subject_type, subject_id, method, request_id)
          VALUES (?, ?, ?, 'key', ?, ?, ?)
        `).bind(newEdgeId('tos'), now, TERMS_VERSION, id, acceptanceMethod, requestId),
      ]);
      return {
        api_key: key.raw,
        key_id: id,
        key_prefix: key.keyPrefix,
        label,
        balance_credits: starterCredits,
        created_at: now,
        terms_version: TERMS_VERSION,
        terms_accepted_at: now,
        terms_acceptance_method: acceptanceMethod,
      };
    },

    /** Idempotent per (subject, version, method): the first acceptance time is kept. */
    async recordTermsAcceptance({ subjectType, subjectId, method, requestId }) {
      await db.prepare(`
        INSERT OR IGNORE INTO terms_acceptances (id, created_at, terms_version, subject_type, subject_id, method, request_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).bind(newEdgeId('tos'), new Date().toISOString(), TERMS_VERSION, subjectType, subjectId, method, requestId || null).run();
    },

    async listTermsAcceptances(subjectType, subjectId) {
      const rows = await db.prepare(`
        SELECT terms_version, method, created_at FROM terms_acceptances
        WHERE subject_type = ? AND subject_id = ? ORDER BY created_at
      `).bind(subjectType, subjectId).all();
      return rows.results || [];
    },

    async getKeyByHash(keyHash) {
      return db.prepare(`
        SELECT id, label, key_prefix, key_hash, balance_credits, created_at, last_used_at
        FROM api_keys WHERE key_hash = ?
      `).bind(keyHash).first();
    },

    async listUsage(keyId, limit) {
      const rows = await db.prepare(`
        SELECT id, timestamp, endpoint, method, status, latency_ms, credits_charged,
               balance_after, request_id, entry_type, meta
        FROM ledger WHERE key_id = ?
        ORDER BY timestamp DESC, id DESC
        LIMIT ?
      `).bind(keyId, limit).all();
      return (rows.results || []).map((row) => ({
        ...row,
        meta: row.meta ? JSON.parse(row.meta) : null,
      }));
    },

    async findIdempotency(keyId, idemKey) {
      return db.prepare(`
        SELECT endpoint, request_hash, status, response_json, created_at
        FROM idempotency WHERE key_id = ? AND idem_key = ?
      `).bind(keyId, idemKey).first();
    },

    async charge({ keyId, credits, endpoint, method, requestId }) {
      const now = new Date().toISOString();
      const ledgerId = newEdgeId('led');
      const results = await batch([
        db.prepare(`
          UPDATE api_keys
          SET balance_credits = balance_credits - ?1, last_used_at = ?2
          WHERE id = ?3 AND balance_credits >= ?1
          RETURNING balance_credits
        `).bind(credits, now, keyId),
        db.prepare(`
          INSERT INTO ledger (
            id, key_id, timestamp, endpoint, method, status, latency_ms,
            credits_charged, balance_after, request_id, entry_type, meta
          )
          SELECT ?1, ?2, ?3, ?4, ?5, 102, 0, ?6,
                 (SELECT balance_credits FROM api_keys WHERE id = ?2),
                 ?7, 'usage', NULL
          WHERE changes() > 0
        `).bind(ledgerId, keyId, now, endpoint, method, credits, requestId),
      ]);
      const updated = results[0]?.results?.[0];
      if (!updated) {
        const balance = await db.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').bind(keyId).first();
        await db.prepare(`
          INSERT INTO ledger (
            id, key_id, timestamp, endpoint, method, status, latency_ms,
            credits_charged, balance_after, request_id, entry_type, meta
          ) VALUES (?, ?, ?, ?, ?, 402, 0, 0, ?, ?, 'usage', ?)
        `).bind(
          newEdgeId('led'),
          keyId,
          now,
          endpoint,
          method,
          balance?.balance_credits ?? 0,
          requestId,
          JSON.stringify({ credits_required: credits }),
        ).run();
        return { type: 'insufficient', balance: balance?.balance_credits ?? 0 };
      }
      return { type: 'charged', balance: updated.balance_credits, ledgerId };
    },

    async finalize({ ledgerId, status, latencyMs }) {
      await db.prepare('UPDATE ledger SET status = ?, latency_ms = ? WHERE id = ?')
        .bind(status, latencyMs, ledgerId)
        .run();
    },

    async saveIdempotency({ keyId, idemKey, endpoint, requestHash, status, responseJson }) {
      try {
        await db.prepare(`
          INSERT INTO idempotency (key_id, idem_key, endpoint, request_hash, status, response_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).bind(keyId, idemKey, endpoint, requestHash, status, responseJson, new Date().toISOString()).run();
      } catch (err) {
        if (!isUnique(err)) throw err;
      }
    },

    // Partner hot path: one awaited batch. When an idempotency key is present the
    // batch reads that row first and skips the debit if it was already paid, so a
    // replay does not need a balance. The success ledger update stays on waitUntil.
    async beginPartnerCharge({ keyHash, credits, endpoint, method, requestId, idemKey, requestHash }) {
      const now = new Date().toISOString();
      const ledgerId = newEdgeId('led');
      const statements = [];
      if (idemKey) {
        statements.push(db.prepare(`
          SELECT i.endpoint, i.request_hash, i.status, i.response_json
          FROM idempotency i
          JOIN api_keys k ON k.id = i.key_id
          WHERE k.key_hash = ? AND i.idem_key = ?
        `).bind(keyHash, idemKey));
      }
      const debitSql = idemKey
        ? `
          UPDATE api_keys
          SET balance_credits = balance_credits - ?1, last_used_at = ?2
          WHERE key_hash = ?3 AND balance_credits >= ?1
            AND NOT EXISTS (
              SELECT 1 FROM idempotency i
              JOIN api_keys k ON k.id = i.key_id
              WHERE k.key_hash = ?3 AND i.idem_key = ?4 AND i.status = 200
            )
          RETURNING id, label, key_prefix, key_hash, balance_credits, created_at, last_used_at
        `
        : `
          UPDATE api_keys
          SET balance_credits = balance_credits - ?1, last_used_at = ?2
          WHERE key_hash = ?3 AND balance_credits >= ?1
          RETURNING id, label, key_prefix, key_hash, balance_credits, created_at, last_used_at
        `;
      statements.push(db.prepare(debitSql).bind(...(idemKey ? [credits, now, keyHash, idemKey] : [credits, now, keyHash])));
      statements.push(db.prepare(`
        INSERT INTO ledger (
          id, key_id, timestamp, endpoint, method, status, latency_ms,
          credits_charged, balance_after, request_id, entry_type, meta
        )
        SELECT ?1, id, ?2, ?3, ?4, 102, 0, ?5, balance_credits, ?6, 'usage', NULL
        FROM api_keys
        WHERE key_hash = ?7 AND changes() > 0
      `).bind(ledgerId, now, endpoint, method, credits, requestId, keyHash));
      if (idemKey) {
        statements.push(db.prepare(`
          INSERT INTO idempotency (key_id, idem_key, endpoint, request_hash, status, response_json, created_at)
          SELECT id, ?1, ?2, ?3, 0, '', ?4
          FROM api_keys
          WHERE key_hash = ?5 AND changes() > 0
        `).bind(idemKey, endpoint, requestHash, now, keyHash));
      }
      let results;
      try {
        results = await batch(statements);
      } catch (err) {
        if (idemKey && isUnique(err)) return { type: 'idem_collision' };
        throw err;
      }
      const existing = idemKey ? results[0]?.results?.[0] : null;
      if (existing) {
        if (existing.status === 200 && existing.response_json) {
          if (existing.endpoint !== endpoint || existing.request_hash !== requestHash) return { type: 'idem_conflict', existing };
          return { type: 'replay', existing };
        }
        return { type: 'idem_pending', existing };
      }
      const key = results[idemKey ? 1 : 0]?.results?.[0];
      if (!key) return { type: 'rejected' };
      return { type: 'charged', key, balance: key.balance_credits, ledgerId };
    },

    async explainPartnerRejection({ keyHash, credits, endpoint, method, requestId }) {
      const now = new Date().toISOString();
      const results = await batch([
        db.prepare('SELECT id, balance_credits FROM api_keys WHERE key_hash = ?').bind(keyHash),
        db.prepare(`
          INSERT INTO ledger (
            id, key_id, timestamp, endpoint, method, status, latency_ms,
            credits_charged, balance_after, request_id, entry_type, meta
          )
          SELECT ?1, id, ?2, ?3, ?4, 402, 0, 0, balance_credits, ?5, 'usage', ?6
          FROM api_keys
          WHERE key_hash = ?7 AND balance_credits < ?8
        `).bind(
          newEdgeId('led'),
          now,
          endpoint,
          method,
          requestId,
          JSON.stringify({ credits_required: credits }),
          keyHash,
          credits,
        ),
      ]);
      const row = results[0]?.results?.[0];
      if (!row) return { type: 'unauthorized' };
      return { type: 'insufficient', balance: row.balance_credits };
    },

    async findPartnerIdempotency(keyHash, idemKey) {
      return db.prepare(`
        SELECT i.endpoint, i.request_hash, i.status, i.response_json
        FROM idempotency i
        JOIN api_keys k ON k.id = i.key_id
        WHERE k.key_hash = ? AND i.idem_key = ?
      `).bind(keyHash, idemKey).first();
    },

    async settlePartner({ ledgerId, status, latencyMs, keyId, idemKey, responseJson }) {
      const statements = [
        db.prepare('UPDATE ledger SET status = ?, latency_ms = ? WHERE id = ? AND status = 102')
          .bind(status, latencyMs, ledgerId),
      ];
      if (idemKey && typeof responseJson === 'string') {
        statements.push(db.prepare(`
          UPDATE idempotency
          SET status = ?, response_json = ?
          WHERE key_id = ? AND idem_key = ? AND status = 0
        `).bind(status, responseJson, keyId, idemKey));
      }
      await batch(statements);
    },

    async refund({ keyId, credits, ledgerId, status, latencyMs, meta, idemKey = null }) {
      const statements = [
        db.prepare(`
          UPDATE api_keys SET balance_credits = balance_credits + ?1 WHERE id = ?2
          RETURNING balance_credits
        `).bind(credits, keyId),
        db.prepare(`
          UPDATE ledger
          SET status = ?1, latency_ms = ?2, credits_charged = 0,
              balance_after = (SELECT balance_credits FROM api_keys WHERE id = ?3),
              meta = ?4
          WHERE id = ?5
        `).bind(status, latencyMs, keyId, JSON.stringify(meta), ledgerId),
      ];
      if (idemKey) {
        statements.push(db.prepare('DELETE FROM idempotency WHERE key_id = ? AND idem_key = ?').bind(keyId, idemKey));
      }
      const results = await batch(statements);
      return results[0]?.results?.[0]?.balance_credits;
    },

    async grant({ keyId, provider, externalId, credits, amountUsdCents, endpoint, requestId }) {
      if (!Number.isInteger(credits) || credits < 1) {
        throw new HttpError(400, 'invalid_amount', 'Credit grant must be a positive integer.');
      }
      const existing = await db.prepare(
        'SELECT id, credits FROM payments WHERE provider = ? AND external_id = ?',
      ).bind(provider, externalId).first();
      if (existing) {
        const balance = await db.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').bind(keyId).first();
        return { duplicate: true, credits: existing.credits, balance_credits: balance?.balance_credits ?? null };
      }
      const current = await db.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').bind(keyId).first();
      if (!current) return { unknownKey: true };
      if (current.balance_credits + credits > MAX_BALANCE_CREDITS) {
        throw new HttpError(400, 'balance_cap', 'That top-up would exceed the wallet cap.');
      }
      const now = new Date().toISOString();
      const paymentId = newEdgeId('pay');
      try {
        await batch([
          db.prepare(`
            INSERT INTO payments (id, key_id, provider, external_id, amount_usd_cents, credits, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).bind(paymentId, keyId, provider, externalId, amountUsdCents, credits, now),
          db.prepare('UPDATE api_keys SET balance_credits = balance_credits + ? WHERE id = ?').bind(credits, keyId),
          db.prepare(`
            INSERT INTO ledger (
              id, key_id, timestamp, endpoint, method, status, latency_ms,
              credits_charged, balance_after, request_id, entry_type, meta
            )
            SELECT ?, ?, ?, ?, 'POST', 200, 0, ?,
                   (SELECT balance_credits FROM api_keys WHERE id = ?),
                   ?, 'topup', ?
          `).bind(
            newEdgeId('led'),
            keyId,
            now,
            endpoint,
            -credits,
            keyId,
            requestId,
            JSON.stringify({ provider, payment_id: paymentId, credits_added: credits }),
          ),
          ...(provider === 'usdc' ? [db.prepare(`
            INSERT OR IGNORE INTO terms_acceptances (id, created_at, terms_version, subject_type, subject_id, method, request_id)
            VALUES (?, ?, ?, 'key', ?, 'usdc_deposit', ?)
          `).bind(newEdgeId('tos'), now, TERMS_VERSION, keyId, requestId || null)] : []),
        ]);
      } catch (err) {
        if (isUnique(err)) {
          const balance = await db.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').bind(keyId).first();
          return { duplicate: true, credits, balance_credits: balance?.balance_credits ?? null };
        }
        throw err;
      }
      const balance = await db.prepare('SELECT balance_credits FROM api_keys WHERE id = ?').bind(keyId).first();
      return { duplicate: false, credits, balance_credits: balance.balance_credits, payment_id: paymentId };
    },
  };
}
