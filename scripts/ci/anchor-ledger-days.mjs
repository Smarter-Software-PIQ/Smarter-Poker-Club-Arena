#!/usr/bin/env node
/**
 * ANCHOR THE LEDGER DAY MANIFESTS OUTSIDE THE DATABASE.
 *
 * `ca_ledger_day_manifests` holds one row per day: row_count, first_seq,
 * last_seq, net_amount and a sha256 over that day's journal. It is a good
 * attestation and it is stored in the same database as the journal it hashes,
 * so it proves nothing to anybody who does not already trust that database
 * (roadmap 9.2).
 *
 * This generates each day's expected line in the current checkout and compares
 * it with `docs/attestation/chip-ledger-days.tsv`, which lives in git - a
 * different owner, content-addressed history, and a record Supabase cannot
 * rewrite. In CI the checkout is disposable: source never changes remotely.
 *
 * THE POINT IS THE COMPARISON, NOT THE COPY. A day already anchored is never
 * rewritten. If the database now reports a different sha for a day this file
 * already carries, one of two things is true:
 *
 *   - a restatement row explains it (sanctioned maintenance changed that day
 *     and said so): a NEW line is appended carrying the new value, and the old
 *     line stays exactly where it is;
 *   - nothing explains it: the script FAILS. That is the alarm, and it is the
 *     only reason this file exists.
 *
 * Run by .github/workflows/schema-manifest-refresh.yml on its existing audit
 * schedules. A new or restated line makes the read-only audit fail until a
 * reviewed source change records it; the workflow never commits or pushes.
 */
import { readFileSync, appendFileSync } from 'node:fs';
import { compareDays } from './ledger-day-comparison.mjs';
import { supabaseServerHeaders } from './supabase-auth-headers.mjs';

const FILE = 'docs/attestation/chip-ledger-days.tsv';
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('[anchor] SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.');
  process.exit(2);
}

// Exit 1 means one thing: a recorded day changed. A dropped connection left
// uncaught also exits 1, and the alert store would be told the ledger changed.
function unreadable(error) {
  console.error(`[anchor] the database could not be read: ${error.message}`);
  process.exit(2);
}

async function rest(path) {
  const res = await fetch(`${url}/rest/v1/${path}`, {
    headers: supabaseServerHeaders(key, {
      Accept: 'application/json',
      // Ask for the exact total so a truncated page cannot pass as the whole.
      Prefer: 'count=exact',
    }),
  }).catch(unreadable);
  // Never coerce an unreadable answer into an empty one (CLAUDE.md 10.86).
  if (!res.ok) {
    console.error(
      `[anchor] ${path} returned HTTP ${res.status} - refusing to treat that as "no rows".`
    );
    process.exit(2);
  }
  const rows = await res.json().catch(unreadable);
  // PostgREST caps one response at max-rows (1,000 here). One line a day,
  // that is under three years - after which every later day would silently
  // never be anchored while this script kept reporting "up to date". Found by
  // the deep dive over phase 6 (2026-09-07). Content-Range is "0-N/total";
  // if total is more than we were given, we did not read the whole table.
  const range = res.headers.get('content-range') || '';
  const total = Number(/^(?:0-\d+|\*)\/(\d+)$/.exec(range)?.[1]);
  if (!Number.isSafeInteger(total)) {
    console.error(
      `[anchor] ${path}: no exact count in Content-Range ("${range}") - refusing to guess whether the answer is complete.`
    );
    process.exit(2);
  }
  if (
    !Array.isArray(rows) ||
    rows.length !== total ||
    range !== (total ? `0-${total - 1}/${total}` : '*/0')
  ) {
    console.error(
      `[anchor] ${path}: ${rows?.length} of ${total} rows returned - the response was truncated. Page it before trusting it.`
    );
    process.exit(2);
  }
  return rows;
}

const days = await rest(
  'ca_ledger_day_manifests?select=day,row_count,first_seq,last_seq,net_amount,sha256&order=day.asc'
);
const restatements = await rest(
  'ca_ledger_day_manifest_restatements?select=day,old_sha256,old_row_count,new_sha256,new_row_count,reason&order=restated_at.asc'
);

let added, unexplained;
try {
  ({ added, unexplained } = compareDays(readFileSync(FILE, 'utf8'), days, restatements));
} catch (error) {
  unreadable(error);
}

if (unexplained.length > 0) {
  console.error(
    '[anchor] A DAY THAT IS ALREADY ANCHORED NOW HASHES DIFFERENTLY, IS MISSING OR HAS DIFFERENT METADATA.'
  );
  for (const reason of unexplained) console.error('  ' + reason);
  console.error('  Inspect ca_ledger_mutation_log and ca_ledger_day_manifest_restatements.');
  console.error('  Verify source coverage and the journal independently. Do not "fix" this file.');
  process.exit(1);
}

if (added.length === 0) {
  console.log(`[anchor] up to date: ${days.length} day(s) anchored, nothing new.`);
  process.exit(0);
}

try {
  appendFileSync(FILE, added.join('\n') + '\n');
} catch (error) {
  unreadable(error);
}
console.log(`[anchor] anchored ${added.length} new line(s):`);
for (const a of added) console.log('  ' + a.split('\t').slice(0, 2).join('  ') + ' rows');
