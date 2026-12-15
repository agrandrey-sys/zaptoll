import { isUniqueError } from './db.js';
import { HttpError } from './errors.js';
import { newApiKey, newId, stableHash } from './ids.js';
import { MAX_BALANCE_CREDITS } from './prices.js';

function rollback(db) {
  try {
    db.exec('ROLLBACK');
  } catch {
    // Not inside a transaction.
  }
}

export function createBilling(db) {
  const insertKey = db.prepare(`
    INSERT INTO api_keys (id, label, key_hash, key_prefix, balance_credits, created_at)
    VALUES (@id, @label, @key_hash, @key_prefix, @balance_credits, @created_at)
  `);
  const insertLedger = db.prepare(`
    INSERT INTO ledger (
      id, key_id, timestamp, endpoint, method, status, latency_ms,
      credits_charged, balance_after, request_id, entry_type, meta
    ) VALUES (
      @id, @key_id, @timestamp, @endpoint, @method, @status, @latency_ms,
      @credits_charged, @balance_after, @request_id, @entry_type, @meta
    )
  `);
  const deduct = db.prepare(`
    UPDATE api_keys
    SET balance_credits = balance_credits - @credits, last_used_at = @now
    WHERE id = @id AND balance_credits >= @credits
    RETURNING balance_credits
  `);
  const add = db.prepare(`
    UPDATE api_keys
    SET balance_credits = balance_credits + @credits
    WHERE id = @id
    RETURNING balance_credits
  `);
  const touch = db.prepare('UPDATE api_keys SET last_used_at = @now WHERE id = @id');
  const getBalance = db.prepare('SELECT balance_credits FROM api_keys WHERE id = @id');
  const getByHash = db.prepare(`
    SELECT id, label, key_prefix, balance_credits, created_at, last_used_at
    FROM api_keys WHERE key_hash = @key_hash
  `);
  const listUsage = db.prepare(`
    SELECT id, timestamp, endpoint, method, status, latency_ms, credits_charged,
           balance_after, request_id, entry_type, meta
    FROM ledger
    WHERE key_id = @key_id
    ORDER BY timestamp DESC, id DESC
    LIMIT @limit
  `);
  const getIdem = db.prepare(`
    SELECT endpoint, request_hash, status, response_json, created_at
    FROM idempotency WHERE key_id = @key_id AND idem_key = @idem_key
  `);
  const insertIdem = db.prepare(`
    INSERT INTO idempotency (key_id, idem_key, endpoint, request_hash, status, response_json, created_at)
    VALUES (@key_id, @idem_key, @endpoint, @request_hash, 0, '', @created_at)
  `);
  const finishIdem = db.prepare(`
    UPDATE idempotency
    SET status = @status, response_json = @response_json
    WHERE key_id = @key_id AND idem_key = @idem_key
  `);
  const deleteIdem = db.prepare('DELETE FROM idempotency WHERE key_id = @key_id AND idem_key = @idem_key');
  const finishLedger = db.prepare(`
    UPDATE ledger SET status = @status, latency_ms = @latency_ms, meta = @meta WHERE id = @id
  `);
  const refundLedger = db.prepare(`
    UPDATE ledger
    SET status = @status, latency_ms = @latency_ms, credits_charged = 0,
        balance_after = @balance_after, meta = @meta
    WHERE id = @id
  `);
  const getPayment = db.prepare('SELECT id, credits FROM payments WHERE provider = @provider AND external_id = @external_id');
  const insertPayment = db.prepare(`
    INSERT INTO payments (id, key_id, provider, external_id, amount_usd_cents, credits, created_at)
    VALUES (@id, @key_id, @provider, @external_id, @amount_usd_cents, @credits, @created_at)
  `);
  const staleLedger = db.prepare(`
    SELECT id, key_id, credits_charged FROM ledger WHERE status = 102 AND timestamp < @cutoff
  `);

  function recoverInflight() {
    const cutoff = new Date(Date.now() - 120_000).toISOString();
    const rows = staleLedger.all({ cutoff });
    for (const row of rows) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const updated = row.credits_charged > 0
          ? add.get({ credits: row.credits_charged, id: row.key_id })
          : getBalance.get({ id: row.key_id });
        refundLedger.run({
          status: 500,
          latency_ms: 0,
          balance_after: updated?.balance_credits ?? 0,
          meta: JSON.stringify({ refunded: true, error: 'interrupted' }),
          id: row.id,
        });
        db.exec('COMMIT');
      } catch (err) {
        rollback(db);
        throw err;
      }
    }
    db.prepare('DELETE FROM idempotency WHERE status = 0 AND created_at < ?').run(cutoff);
  }

  function createKey({ label, starterCredits, requestId }) {
    const key = newApiKey();
    const id = newId('key');
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      insertKey.run({
        id,
        label,
        key_hash: key.keyHash,
        key_prefix: key.keyPrefix,
        balance_credits: starterCredits,
        created_at: now,
      });
      insertLedger.run({
        id: newId('led'),
        key_id: id,
        timestamp: now,
        endpoint: '/v1/keys',
        method: 'POST',
        status: 200,
        latency_ms: 0,
        credits_charged: -starterCredits,
        balance_after: starterCredits,
        request_id: requestId,
        entry_type: 'grant',
        meta: JSON.stringify({ starter: true, credits_added: starterCredits }),
      });
      db.exec('COMMIT');
    } catch (err) {
      rollback(db);
      throw err;
    }
    return {
      api_key: key.raw,
      key_id: id,
      key_prefix: key.keyPrefix,
      label,
      balance_credits: starterCredits,
      created_at: now,
    };
  }

  function grant({ keyId, provider, externalId, credits, amountUsdCents, endpoint, requestId }) {
    if (!Number.isInteger(credits) || credits < 1) {
      throw new HttpError(400, 'invalid_amount', 'Credit grant must be a positive integer.');
    }
    const now = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = getPayment.get({ provider, external_id: externalId });
      if (existing) {
        const balance = getBalance.get({ id: keyId });
        db.exec('COMMIT');
        return { duplicate: true, balance_credits: balance?.balance_credits ?? null, credits: existing.credits };
      }
      const current = getBalance.get({ id: keyId });
      if (!current) {
        db.exec('COMMIT');
        return { unknownKey: true };
      }
      if (current.balance_credits + credits > MAX_BALANCE_CREDITS) {
        rollback(db);
        throw new HttpError(400, 'balance_cap', 'That top-up would exceed the wallet cap.');
      }
      const updated = add.get({ credits, id: keyId });
      const paymentId = newId('pay');
      insertPayment.run({
        id: paymentId,
        key_id: keyId,
        provider,
        external_id: externalId,
        amount_usd_cents: amountUsdCents,
        credits,
        created_at: now,
      });
      insertLedger.run({
        id: newId('led'),
        key_id: keyId,
        timestamp: now,
        endpoint,
        method: 'POST',
        status: 200,
        latency_ms: 0,
        credits_charged: -credits,
        balance_after: updated.balance_credits,
        request_id: requestId,
        entry_type: 'topup',
        meta: JSON.stringify({ provider, payment_id: paymentId, credits_added: credits }),
      });
      db.exec('COMMIT');
      return { duplicate: false, balance_credits: updated.balance_credits, payment_id: paymentId, credits };
    } catch (err) {
      rollback(db);
      if (isUniqueError(err)) {
        const balance = getBalance.get({ id: keyId });
        return { duplicate: true, balance_credits: balance?.balance_credits ?? null, credits };
      }
      throw err;
    }
  }

  async function run({ key, spec, requestId, idempotencyKey, exec }) {
    const started = Date.now();
    const requestHash = stableHash(spec.fingerprint ?? {});
    const now = new Date().toISOString();
    let decision;

    db.exec('BEGIN IMMEDIATE');
    try {
      if (idempotencyKey) {
        const existing = getIdem.get({ key_id: key.id, idem_key: idempotencyKey });
        if (existing) {
          if (existing.endpoint !== spec.endpoint || existing.request_hash !== requestHash) {
            db.exec('COMMIT');
            decision = { type: 'idem_conflict' };
          } else if (existing.status === 0 && Date.now() - Date.parse(existing.created_at) < 60_000) {
            db.exec('COMMIT');
            decision = { type: 'idem_pending' };
          } else if (existing.status === 0) {
            deleteIdem.run({ key_id: key.id, idem_key: idempotencyKey });
          } else {
            db.exec('COMMIT');
            decision = { type: 'replay', existing };
          }
        }
      }

      if (!decision) {
        const updated = deduct.get({ credits: spec.credits, now, id: key.id });
        if (!updated) {
          const balance = getBalance.get({ id: key.id });
          touch.run({ now, id: key.id });
          insertLedger.run({
            id: newId('led'),
            key_id: key.id,
            timestamp: now,
            endpoint: spec.endpoint,
            method: spec.method,
            status: 402,
            latency_ms: Date.now() - started,
            credits_charged: 0,
            balance_after: balance?.balance_credits ?? 0,
            request_id: requestId,
            entry_type: 'usage',
            meta: JSON.stringify({ credits_required: spec.credits }),
          });
          db.exec('COMMIT');
          decision = { type: 'insufficient', balance: balance?.balance_credits ?? 0 };
        } else {
          const ledgerId = newId('led');
          insertLedger.run({
            id: ledgerId,
            key_id: key.id,
            timestamp: now,
            endpoint: spec.endpoint,
            method: spec.method,
            status: 102,
            latency_ms: 0,
            credits_charged: spec.credits,
            balance_after: updated.balance_credits,
            request_id: requestId,
            entry_type: 'usage',
            meta: null,
          });
          if (idempotencyKey) {
            insertIdem.run({
              key_id: key.id,
              idem_key: idempotencyKey,
              endpoint: spec.endpoint,
              request_hash: requestHash,
              created_at: now,
            });
          }
          db.exec('COMMIT');
          decision = { type: 'charged', balance: updated.balance_credits, ledgerId };
        }
      }
    } catch (err) {
      rollback(db);
      if (isUniqueError(err) && idempotencyKey) {
        return {
          status: 409,
          body: {
            error: {
              type: 'invalid_request',
              code: 'idempotency_in_progress',
              message: 'A request with this Idempotency-Key is still running.',
              request_id: requestId,
            },
          },
          headers: { 'x-request-id': requestId },
        };
      }
      throw err;
    }

    if (decision.type === 'replay') {
      const body = JSON.parse(decision.existing.response_json);
      return {
        status: decision.existing.status,
        body,
        headers: {
          'x-idempotent-replay': 'true',
          'x-credits-charged': String(body.credits_charged ?? 0),
          'x-credits-balance': String(body.balance_credits ?? ''),
          'x-request-id': requestId,
        },
      };
    }
    if (decision.type === 'idem_conflict') {
      throw new HttpError(409, 'idempotency_conflict', 'Idempotency-Key was already used for a different request.');
    }
    if (decision.type === 'idem_pending') {
      throw new HttpError(409, 'idempotency_in_progress', 'A request with this Idempotency-Key is still running.');
    }
    if (decision.type === 'insufficient') {
      throw new HttpError(402, 'insufficient_credits', `This call costs ${spec.credits} credits. Balance is ${decision.balance}.`, {
        credits_required: spec.credits,
        balance_credits: decision.balance,
        credits_charged: 0,
        topup: '/v1/billing/stripe/checkout',
      });
    }

    try {
      const produced = await exec();
      if (!produced || typeof produced !== 'object' || Array.isArray(produced)) {
        throw new HttpError(500, 'internal', 'Tool returned an invalid payload.', { refund: true });
      }
      const latency = Date.now() - started;
      const payload = {
        ...produced,
        credits_charged: spec.credits,
        balance_credits: decision.balance,
        balance_usd: (decision.balance / 1000).toFixed(3),
        latency_ms: latency,
        request_id: requestId,
      };
      const responseJson = JSON.stringify(payload);
      db.exec('BEGIN IMMEDIATE');
      try {
        finishLedger.run({ status: 200, latency_ms: latency, meta: null, id: decision.ledgerId });
        if (idempotencyKey) {
          finishIdem.run({
            status: 200,
            response_json: responseJson,
            key_id: key.id,
            idem_key: idempotencyKey,
          });
        }
        db.exec('COMMIT');
      } catch (err) {
        rollback(db);
        throw err;
      }
      return {
        status: 200,
        body: payload,
        headers: {
          'x-credits-charged': String(spec.credits),
          'x-credits-balance': String(decision.balance),
          'x-request-id': requestId,
        },
      };
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const refundable = err instanceof HttpError ? err.refund === true : true;
      const latency = Date.now() - started;
      if (refundable) {
        let balance = decision.balance + spec.credits;
        db.exec('BEGIN IMMEDIATE');
        try {
          const updated = add.get({ credits: spec.credits, id: key.id });
          balance = updated.balance_credits;
          refundLedger.run({
            status,
            latency_ms: latency,
            balance_after: balance,
            meta: JSON.stringify({ refunded: true, error: err instanceof HttpError ? err.code : 'internal' }),
            id: decision.ledgerId,
          });
          if (idempotencyKey) deleteIdem.run({ key_id: key.id, idem_key: idempotencyKey });
          db.exec('COMMIT');
        } catch (refundErr) {
          rollback(db);
          throw refundErr;
        }
        if (err instanceof HttpError) {
          err.extra = { ...err.extra, credits_charged: 0, balance_credits: balance };
          throw err;
        }
        throw new HttpError(500, 'internal', 'The call failed and credits were refunded.', {
          credits_charged: 0,
          balance_credits: balance,
        });
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        finishLedger.run({
          status,
          latency_ms: latency,
          meta: JSON.stringify({ error: err instanceof HttpError ? err.code : 'internal' }),
          id: decision.ledgerId,
        });
        if (idempotencyKey) deleteIdem.run({ key_id: key.id, idem_key: idempotencyKey });
        db.exec('COMMIT');
      } catch (finishErr) {
        rollback(db);
        throw finishErr;
      }
      throw err;
    }
  }

  recoverInflight();

  return {
    createKey,
    grant,
    run,
    recoverInflight,
    getKeyByHash(keyHash) {
      return getByHash.get({ key_hash: keyHash }) ?? null;
    },
    listUsage(keyId, limit) {
      return listUsage.all({ key_id: keyId, limit }).map((row) => ({
        ...row,
        meta: row.meta ? JSON.parse(row.meta) : null,
      }));
    },
  };
}
