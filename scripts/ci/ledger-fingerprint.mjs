#!/usr/bin/env node
/**
 * THE LEDGER'S DAILY FINGERPRINT, KEPT WHERE THE DATABASE CANNOT REACH IT.
 *
 * Threat: someone with database master access (a leaked postgres password or
 * service key, a compromised dashboard session, a bad migration) rewrites
 * chip_ledger history and, with it, everything the database keeps to vouch for
 * it: row_hash, ca_ledger_day_manifests, its restatement log, even the
 * functions that verify them. Every check that runs inside that database then
 * agrees with the forgery. docs/security/LEDGER-FINGERPRINT.md.
 *
 * What this adds to what already exists (it reuses, it does not duplicate):
 *   - the canonical row form is the day manifest's own
 *     (public.fn_ca_ledger_day_manifest: id|amount|from>to|category|epoch|row_hash,
 *     ordered by created_at, id, joined by newlines, sha256), so one definition
 *     of "a ledger row" serves both;
 *   - each row's row_hash is re-derived here with the v1 formula of
 *     public.fn_ca_chip_ledger_enrich / public.fn_ca_verify_ledger_chain, so a
 *     mismatch names the rows whose content no longer matches their own hash;
 *   - but the hashing happens HERE, in the runner, over rows read with a plain
 *     SELECT. No database function is trusted to compute the answer, because a
 *     master can replace a function as easily as a row.
 *   - days are America/Chicago days (the business day), and each line is
 *     CHAINED to the previous one: chain = sha256("v1|" + prev chain + "|" +
 *     day + "|" + rows + "|" + net + "|" + day sha). Dropping, editing or
 *     reordering a line breaks every chain value after it.
 *
 * The store is a JSON-lines file on the dedicated branch `ledger-fingerprints`
 * of this repository, appended by the Schema Integrity Audit's hourly run with
 * the workflow's own token (no new credential). Git owns that history;
 * Supabase cannot write to it.
 *
 *   node scripts/ci/ledger-fingerprint.mjs append --store <file> [--now ISO] [--genesis YYYY-MM-DD]
 *   node scripts/ci/ledger-fingerprint.mjs verify --store <file> [--now ISO] [--days N] [--record-alert]
 *
 * append: fingerprints every settled Chicago day after the last stored one
 *   (a day is settled two hours after its Chicago midnight, so a transaction
 *   still committing at midnight is inside it), at most --max-days per run.
 *   With an empty store it starts at --genesis (default: yesterday, Chicago).
 * verify: re-checks the whole chain of the file, then recomputes from the
 *   journal the newest stored day and N-1 more (a rotation keyed by the hour,
 *   so every stored day is re-read within a few days) and compares. A
 *   mismatch exits 1 and, with --record-alert, records LedgerFingerprintMismatch
 *   (source ledger-fingerprint, warning, addressed to the fleet) in the
 *   Production Alerts inbox; the workflow also opens an issue, because an
 *   attacker who owns the database also owns that inbox.
 *
 * Exit: 0 agreed (or nothing to do), 1 a mismatch, 3 COULD NOT TELL (no
 * DATABASE_URL, a database error, an unreadable store). Never 0 on doubt
 * (CLAUDE.md 10.86).
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TZ = 'America/Chicago';
export const GENESIS_PREV = '0'.repeat(64);
export const SETTLE_HOURS = 2;
const FLEET_TASK_ID = '01a09b86-5ba8-7290-8657-1041f13dd3ca';
const UNKNOWN = 3;
const BATCH = 20000;

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** The chain value of one line: everything the line claims, bound to the line before. */
export function chainOf(prev, day, rows, net, daySha) {
  return sha256(`v1|${prev}|${day}|${rows}|${net}|${daySha}`);
}

/** Every line of a store, checked: JSON, consecutive days, and each chain value. */
export function readStore(text) {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  const out = [];
  const problems = [];
  let prev = GENESIS_PREV;
  let prevDay = null;
  lines.forEach((line, i) => {
    let e;
    try { e = JSON.parse(line); } catch { problems.push(`line ${i + 1} is not JSON`); return; }
    if (e.v !== 1) problems.push(`line ${i + 1} (${e.day}) has version ${e.v}`);
    if (e.prev !== prev) problems.push(`line ${i + 1} (${e.day}) names prev ${e.prev}, the line before it chains to ${prev}`);
    const want = chainOf(e.prev, e.day, e.rows, e.net, e.day_sha256);
    if (e.chain !== want) problems.push(`line ${i + 1} (${e.day}) chain ${e.chain} does not match its own content (${want})`);
    if (prevDay && nextDay(prevDay) !== e.day) problems.push(`line ${i + 1} is ${e.day}, the day after ${prevDay} is ${nextDay(prevDay)}`);
    prev = e.chain;
    prevDay = e.day;
    out.push(e);
  });
  return { entries: out, problems, head: prev };
}

export function nextDay(day) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** The Chicago calendar date of an instant. */
export function chicagoDate(at) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** The v1 row checksum of fn_ca_chip_ledger_enrich / fn_ca_verify_ledger_chain. */
export function rowHashV1(r) {
  return sha256(['v1', r.chain_seq ?? '', r.epoch_id ?? '', r.amount,
    `${r.from_type}:${r.from_entity_id ?? ''}`, `${r.to_type}:${r.to_entity_id ?? ''}`,
    r.category, r.idempotency_key ?? '', r.correlation_id ?? '', r.created_at_text].join('|'));
}

/**
 * One Chicago day of chip_ledger, read with plain SELECTs in pages and hashed
 * here. The canonical line is built by the server's text casts (amount::text,
 * extract(epoch ...)::text) so it is byte-identical to the manifest's form.
 */
export async function fingerprintDay(db, day) {
  const { rows: [b] } = await db.query(
    `SELECT ($1::date)::timestamp AT TIME ZONE '${TZ}' AS f, ($1::date + 1)::timestamp AT TIME ZONE '${TZ}' AS t,
            (($1::date)::timestamp AT TIME ZONE '${TZ}')::text AS ft, (($1::date + 1)::timestamp AT TIME ZONE '${TZ}')::text AS tt`, [day]);
  const hash = createHash('sha256');
  let n = 0;
  let net = 0n; // in cents, exact
  let first = null;
  let last = null;
  const badRows = [];
  let after = null;
  for (;;) {
    const params = [b.f, b.t, BATCH];
    let cond = '';
    // The keyset carries created_at as the server's own text, never a JS Date:
    // a Date keeps milliseconds and would skip or repeat rows inside one.
    if (after) { cond = 'AND (created_at, id) > ($4::timestamptz, $5::uuid)'; params.push(after.created_at_text, after.id); }
    const { rows } = await db.query(
      `SELECT id,
              id::text || '|' || amount::text || '|' || from_type || ':' || COALESCE(from_entity_id::text,'') ||
                '>' || to_type || ':' || COALESCE(to_entity_id::text,'') || '|' || category || '|' ||
                extract(epoch from created_at)::text || '|' || COALESCE(row_hash,'') AS line,
              (amount * 100)::bigint::text AS cents, chain_seq::text AS chain_seq, epoch_id::text AS epoch_id,
              amount::text AS amount, from_type, from_entity_id::text AS from_entity_id, to_type,
              to_entity_id::text AS to_entity_id, category, idempotency_key, correlation_id::text AS correlation_id,
              created_at::text AS created_at_text, row_hash
         FROM public.chip_ledger
        WHERE created_at >= $1 AND created_at < $2 ${cond}
        ORDER BY created_at, id
        LIMIT $3`, params);
    for (const r of rows) {
      hash.update(n === 0 ? r.line : `\n${r.line}`);
      n += 1;
      net += BigInt(r.cents);
      if (r.chain_seq !== null) {
        const s = BigInt(r.chain_seq);
        if (first === null || s < first) first = s;
        if (last === null || s > last) last = s;
        if (r.row_hash !== null && rowHashV1(r) !== r.row_hash && badRows.length < 20) badRows.push({ id: r.id, chain_seq: r.chain_seq });
      }
    }
    if (rows.length < BATCH) break;
    after = rows[rows.length - 1];
  }
  const sign = net < 0n ? '-' : '';
  const abs = net < 0n ? -net : net;
  return {
    day, tz: TZ, from: b.ft, to: b.tt, rows: n,
    net: `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`,
    first_seq: first === null ? null : first.toString(), last_seq: last === null ? null : last.toString(),
    day_sha256: n === 0 ? sha256('') : hash.digest('hex'),
    row_hash_mismatches: badRows,
  };
}

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function connect() {
  if (!process.env.DATABASE_URL) {
    console.error('COULD NOT TELL  DATABASE_URL is missing; an unavailable answer is not a pass');
    process.exit(UNKNOWN);
  }
  let Client;
  try { ({ Client } = createRequire(process.cwd() + '/')('pg')); } catch { ({ Client } = createRequire(import.meta.url)('pg')); }
  const plain = /sslmode=disable/.test(process.env.DATABASE_URL);
  const db = new Client({ connectionString: process.env.DATABASE_URL, ...(plain ? {} : { ssl: { rejectUnauthorized: false } }) });
  await db.connect();
  // Read-only, short statements, and never a lock wait on the journal.
  await db.query("SET default_transaction_read_only = on");
  // created_at::text in the v1 row checksum was written in UTC.
  await db.query("SET TimeZone = 'UTC'");
  await db.query("SET statement_timeout = '20s'");
  await db.query("SET lock_timeout = '1s'");
  return db;
}

async function recordMismatch(db, day, detail) {
  await db.query('SET default_transaction_read_only = off');
  const payload = {
    summary: `The off-site fingerprint of Chicago day ${day} no longer matches chip_ledger: ${detail}`.slice(0, 1000),
    day, detail, runbook: 'docs/security/LEDGER-FINGERPRINT.md',
    target_task_id: FLEET_TASK_ID,
  };
  const { rows: [r] } = await db.query(
    'SELECT public.fn_record_operational_alert($1,$2,$3,$4,$5,$6::jsonb) AS id',
    ['ledger-fingerprint', `fingerprint-mismatch:${day}:${new Date().toISOString().slice(0, 13)}`,
     'LedgerFingerprintMismatch', 'firing', 'warning', JSON.stringify(payload)]);
  console.error(`recorded Production Alerts event ${r.id}`);
}

async function main() {
  const mode = process.argv[2];
  const store = arg('store');
  if (!['append', 'verify'].includes(mode) || !store) {
    console.error('usage: ledger-fingerprint.mjs append|verify --store <file> [--now ISO] [--genesis YYYY-MM-DD] [--days N] [--record-alert]');
    process.exit(2);
  }
  const now = new Date(arg('now') || Date.now());
  const text = existsSync(store) ? readFileSync(store, 'utf8') : '';
  const { entries, problems, head } = readStore(text);
  if (problems.length) {
    console.error('MISMATCH  the off-site store does not chain:');
    for (const p of problems) console.error(`  ${p}`);
    if (mode === 'verify' && process.argv.includes('--record-alert')) {
      const db = await connect();
      try { await recordMismatch(db, entries.at(-1)?.day ?? 'store', problems.join('; ')); } finally { await db.end(); }
    }
    process.exit(1);
  }
  const db = await connect();
  try {
    if (mode === 'append') {
      // The newest day whose Chicago midnight is SETTLE_HOURS behind us.
      const lastSettled = chicagoDate(new Date(now.getTime() - SETTLE_HOURS * 3600e3 - 24 * 3600e3));
      let day = entries.length ? nextDay(entries.at(-1).day) : (arg('genesis') || lastSettled);
      let prev = head;
      const max = Number(arg('max-days', '3'));
      let added = 0;
      while (day <= lastSettled && added < max) {
        const f = await fingerprintDay(db, day);
        const line = { v: 1, ...f, prev, chain: chainOf(prev, f.day, f.rows, f.net, f.day_sha256), anchored_at: now.toISOString() };
        delete line.row_hash_mismatches;
        if (f.row_hash_mismatches.length) console.error(`WARNING  ${day}: ${f.row_hash_mismatches.length} row(s) whose row_hash does not match their content at anchoring time`);
        mkdirSync(dirname(store), { recursive: true });
        appendFileSync(store, JSON.stringify(line) + '\n');
        console.log(`anchored ${day}: ${f.rows} rows, net ${f.net}, ${f.day_sha256.slice(0, 16)}..., chain ${line.chain.slice(0, 16)}...`);
        prev = line.chain;
        day = nextDay(day);
        added += 1;
      }
      if (!added) console.log(`up to date: last anchored ${entries.at(-1)?.day ?? '(none)'}, last settled ${lastSettled}`);
      return 0;
    }
    // verify
    if (!entries.length) { console.log('nothing anchored yet'); return 0; }
    const k = Math.max(1, Number(arg('days', '2')));
    const pick = new Set([entries.length - 1]);
    const rot = Math.floor(now.getTime() / 3600e3);
    for (let i = 1; pick.size < Math.min(k, entries.length) && i < 10 * entries.length + 10; i += 1) pick.add((rot + i * 7919) % entries.length);
    const onlyDay = arg('day');
    const chosen = onlyDay ? entries.filter((e) => e.day === onlyDay) : [...pick].sort((a, b) => a - b).map((i) => entries[i]);
    const bad = [];
    for (const e of chosen) {
      const f = await fingerprintDay(db, e.day);
      const diffs = ['rows', 'net', 'first_seq', 'last_seq', 'day_sha256'].filter((x) => String(f[x]) !== String(e[x]));
      if (diffs.length) {
        const detail = diffs.map((x) => `${x} anchored ${e[x]} now ${f[x]}`).join(', ') +
          (f.row_hash_mismatches.length ? `; rows whose row_hash no longer matches their content: ${f.row_hash_mismatches.map((r) => r.chain_seq).join(', ')}` : '');
        console.error(`MISMATCH  ${e.day}: ${detail}`);
        bad.push({ day: e.day, detail });
      } else {
        console.log(`agreed    ${e.day}: ${f.rows} rows, ${f.day_sha256.slice(0, 16)}...`);
      }
    }
    if (bad.length && process.argv.includes('--record-alert')) {
      for (const b of bad) await recordMismatch(db, b.day, b.detail);
    }
    return bad.length ? 1 : 0;
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => { process.exitCode = code ?? 0; })
    .catch((error) => { console.error(`COULD NOT TELL  ${error.message}`); process.exit(UNKNOWN); });
}
