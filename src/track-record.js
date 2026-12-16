/**
 * Public aggregate of token_verdict outcomes. Every logged token grade is counted.
 * Nothing is dropped to improve a rate. Wallet checks stay outside the grade table.
 */

export const TRACK_RECORD_PATH = '/token-verdict-track-record';
export const TRACK_RECORD_JSON = '/v1/crypto/token-verdict/track-record';
export const THIN_SAMPLE = 30;
const DAY = 86400000;
const GRADES = ['A', 'B', 'C', 'D', 'F'];

const GRADE_SQL = `SELECT grade,
  COUNT(*) AS logged,
  SUM(CASE WHEN created_at <= ? THEN 1 ELSE 0 END) AS due_24h,
  SUM(CASE WHEN created_at <= ? THEN 1 ELSE 0 END) AS due_7d,
  SUM(CASE WHEN checked_24h_at IS NOT NULL THEN 1 ELSE 0 END) AS checked_24h,
  SUM(CASE WHEN checked_7d_at IS NOT NULL THEN 1 ELSE 0 END) AS checked_7d,
  SUM(CASE WHEN json_extract(outcome_24h_json, '$.status') = 'checked' THEN 1 ELSE 0 END) AS scored_24h,
  SUM(CASE WHEN json_extract(outcome_7d_json, '$.status') = 'checked' THEN 1 ELSE 0 END) AS scored_7d,
  SUM(CASE WHEN json_extract(outcome_24h_json, '$.status') = 'no_market' THEN 1 ELSE 0 END) AS no_market_24h,
  SUM(CASE WHEN json_extract(outcome_7d_json, '$.status') = 'no_market' THEN 1 ELSE 0 END) AS no_market_7d,
  SUM(CASE WHEN json_extract(outcome_24h_json, '$.status') = 'pair_missing' THEN 1 ELSE 0 END) AS pair_missing_24h,
  SUM(CASE WHEN json_extract(outcome_7d_json, '$.status') = 'pair_missing' THEN 1 ELSE 0 END) AS pair_missing_7d,
  SUM(CASE WHEN json_extract(outcome_24h_json, '$.rugged') = 1 THEN 1 ELSE 0 END) AS rugged_24h,
  SUM(CASE WHEN json_extract(outcome_7d_json, '$.rugged') = 1 THEN 1 ELSE 0 END) AS rugged_7d,
  AVG(CASE WHEN json_extract(outcome_24h_json, '$.status') = 'checked' THEN json_extract(outcome_24h_json, '$.price_change_pct') END) AS avg_price_change_24h,
  AVG(CASE WHEN json_extract(outcome_7d_json, '$.status') = 'checked' THEN json_extract(outcome_7d_json, '$.price_change_pct') END) AS avg_price_change_7d
  FROM verdicts WHERE kind = 'token' GROUP BY grade`;

function n(value) {
  const x = Number(value);
  return Number.isFinite(x) ? x : 0;
}

function avg(value) {
  if (value == null || value === '') return null;
  const x = Number(value);
  return Number.isFinite(x) ? Math.round(x * 10) / 10 : null;
}

function rate(rugged, scored) {
  if (!scored) return null;
  return Math.round((rugged / scored) * 1000) / 10;
}

function windowFor(row, which) {
  const due = n(row['due_' + which]);
  const checked = n(row['checked_' + which]);
  const scored = n(row['scored_' + which]);
  const rugged = n(row['rugged_' + which]);
  const logged = n(row.logged);
  return {
    due,
    checked,
    not_yet_due: Math.max(0, logged - due),
    awaiting_check: Math.max(0, due - checked),
    scored,
    no_market: n(row['no_market_' + which]),
    pair_missing: n(row['pair_missing_' + which]),
    rugged,
    not_rugged: Math.max(0, scored - rugged),
    rugged_rate_pct: rate(rugged, scored),
    avg_price_change_pct: avg(row['avg_price_change_' + which]),
  };
}

function emptyGrade(grade) {
  const blank = { logged: 0, due_24h: 0, due_7d: 0, checked_24h: 0, checked_7d: 0, scored_24h: 0, scored_7d: 0, no_market_24h: 0, no_market_7d: 0, pair_missing_24h: 0, pair_missing_7d: 0, rugged_24h: 0, rugged_7d: 0, avg_price_change_24h: null, avg_price_change_7d: null };
  return { grade, logged: 0, window_24h: windowFor(blank, '24h'), window_7d: windowFor(blank, '7d') };
}

function sumGrades(grades, which, field) {
  return grades.reduce((total, row) => total + n(row[which][field]), 0);
}

function caveats(scored24, scored7, logged) {
  const lines = [
    'A rugged flag means the token price or the pool liquidity was down 90% or more versus the figures stored with that verdict. It is not proof of a scam, and a token that was not flagged can still be a bad trade.',
    'A pool that is no longer listed on DexScreener is pair_missing. That is reported on its own and is not counted as rugged.',
    'Verdicts with no price or pool at the time (no_market), including wallet checks, are not scored as rugged and are not scored as a pass.',
    'Verdicts that are not old enough yet, or whose check has not run, are waiting. They are not treated as successes or failures.',
    'Each paid call is its own row, including a repeat check of a token graded in the last minute. Rows are not deduplicated and not filtered by grade.',
    'The average price change covers scored checks only. no_market and pair_missing rows are left out of that average, and the counts above say how many.',
    'This is a record of these automated checks. It is not financial advice and not a promise that a grade predicts a price.',
  ];
  if (!logged) lines.unshift('No verdicts have been logged yet, so there is no track record to read.');
  else if (scored24 < THIN_SAMPLE) lines.unshift('The 24-hour sample is thin: ' + scored24 + ' scored check' + (scored24 === 1 ? '' : 's') + '. A rate at this size is not a track record to rely on.');
  if (logged && scored7 < THIN_SAMPLE) lines.push('The 7-day sample is thin: ' + scored7 + ' scored check' + (scored7 === 1 ? '' : 's') + '.');
  return lines;
}

function unavailable(nowMs, note) {
  return {
    object: 'token_verdict_track_record',
    available: false,
    as_of: new Date(nowMs).toISOString(),
    note,
    totals: null,
    by_grade: [],
    sample: null,
    caveats: ['The track record could not be read. This response does not substitute a zero or any other number.'],
  };
}

/** Aggregate every token verdict. `db` is D1 or the in-memory test double. */
export async function verdictTrackRecord(db, nowMs = Date.now()) {
  if (!db?.prepare) return unavailable(nowMs, 'Track record storage is not available.');
  try {
    const totals = await db.prepare("SELECT COUNT(*) AS logged, SUM(CASE WHEN kind = 'token' THEN 1 ELSE 0 END) AS token_verdicts, SUM(CASE WHEN kind != 'token' THEN 1 ELSE 0 END) AS other_verdicts FROM verdicts").first();
    const grouped = (await db.prepare(GRADE_SQL).bind(nowMs - DAY, nowMs - 7 * DAY).all()).results || [];
    const byGrade = new Map(grouped.map((row) => [row.grade, row]));
    const grades = GRADES.map((grade) => {
      const row = byGrade.get(grade);
      if (!row) return emptyGrade(grade);
      return { grade, logged: n(row.logged), window_24h: windowFor(row, '24h'), window_7d: windowFor(row, '7d') };
    });
    const scored24 = sumGrades(grades, 'window_24h', 'scored');
    const scored7 = sumGrades(grades, 'window_7d', 'scored');
    const logged = n(totals?.logged);
    return {
      object: 'token_verdict_track_record',
      available: true,
      as_of: new Date(nowMs).toISOString(),
      definition: {
        rugged: 'Price or pool liquidity down 90% or more versus the figures stored with the verdict.',
        pair_missing: 'The pool is no longer listed on DexScreener. Counted separately. Not counted as rugged.',
        no_market: 'The verdict had no price or pool to compare. Not counted as rugged or as a pass.',
        scored: 'A follow-up check ran and compared price and liquidity (status checked).',
        population: 'Every logged token verdict, grades A, B, C, D and F. Grades with no rows are shown as zeros. Wallet and other non-token checks are counted in other_verdicts only.',
      },
      totals: {
        logged,
        token_verdicts: n(totals?.token_verdicts),
        other_verdicts: n(totals?.other_verdicts),
        scored_24h: scored24,
        scored_7d: scored7,
        rugged_24h: sumGrades(grades, 'window_24h', 'rugged'),
        rugged_7d: sumGrades(grades, 'window_7d', 'rugged'),
        pair_missing_24h: sumGrades(grades, 'window_24h', 'pair_missing'),
        no_market_24h: sumGrades(grades, 'window_24h', 'no_market'),
      },
      by_grade: grades,
      sample: {
        minimum_for_a_rate: THIN_SAMPLE,
        scored_24h: scored24,
        scored_7d: scored7,
        thin_24h: scored24 < THIN_SAMPLE,
        thin_7d: scored7 < THIN_SAMPLE,
      },
      caveats: caveats(scored24, scored7, logged),
    };
  } catch {
    return unavailable(nowMs, 'The track record could not be read.');
  }
}

let cache = { at: 0, db: null, value: null };
export function resetTrackRecordCache() { cache = { at: 0, db: null, value: null }; }

/** Same aggregate, reused for five minutes so a public page does not query D1 on every hit. */
export async function cachedVerdictTrackRecord(db, nowMs = Date.now()) {
  if (cache.value && cache.db === db && nowMs - cache.at < 300_000) return cache.value;
  const value = await verdictTrackRecord(db, nowMs);
  cache = { at: nowMs, db, value };
  return value;
}
