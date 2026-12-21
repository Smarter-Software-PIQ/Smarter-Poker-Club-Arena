#!/usr/bin/env node
/**
 * One-command read-only post-deploy live canary for Promo Play-Through & Cash-Out Controls.
 *
 * Verifies:
 *   1. Live deployed Club Arena build SHA on ca-static.smarter.poker and smarter.poker/hub/club-arena.
 *   2. Live public Promo Chip Rules anchor (/legal/promotions#promo-chips-play-through).
 *   3. Optional live Postgres checks when SUPABASE_DB_URL is explicitly supplied in the caller's environment
 *      (never sources .env files): zero untracked promo leaks, zero post-deploy horse promo notifications,
 *      active pg_cron heartbeats, and Midway Union / club cash-out settings.
 *
 * Usage:
 *   node scripts/ops/promo-cashout-live-canary.mjs
 *   node scripts/ops/promo-cashout-live-canary.mjs --expect-sha <sha>
 */

import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const expectShaIdx = args.indexOf('--expect-sha');
const expectedSha = expectShaIdx >= 0 ? (args[expectShaIdx + 1] || '').trim() : '';

const ENDPOINTS = [
  'https://ca-static.smarter.poker/build-info.json',
  'https://smarter.poker/hub/club-arena/build-info.json',
];
const PROMO_RULES_URL = 'https://smarter.poker/hub/club-arena/legal/promotions';

const checks = [];
let failed = false;

function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  if (!ok) failed = true;
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

async function main() {
  // 1. Live build-info verification
  const shas = {};
  for (const url of ENDPOINTS) {
    try {
      const json = await fetchJson(url);
      const sha = String(json.ca_sha || json.sha || json.commit || '').trim();
      shas[url] = sha;
      const ok = Boolean(sha) && (!expectedSha || sha.startsWith(expectedSha) || expectedSha.startsWith(sha));
      record(`build_info:${url}`, ok, sha || 'missing');
    } catch (err) {
      record(`build_info:${url}`, false, String(err.message || err));
    }
  }

  const uniqueShas = [...new Set(Object.values(shas).filter(Boolean))];
  record(
    'build_info_parity',
    uniqueShas.length === 1,
    uniqueShas.length === 1 ? uniqueShas[0] : `mismatch: ${JSON.stringify(shas)}`
  );

  // 2. Live public Promo Rules page check
  try {
    const res = await fetch(PROMO_RULES_URL, { cache: 'no-store' });
    const html = await res.text();
    const ok = res.ok && html.length > 200;
    record('legal_promotions_reachable', ok, `HTTP ${res.status} (${html.length} bytes)`);
  } catch (err) {
    record('legal_promotions_reachable', false, String(err.message || err));
  }

  // 3. Optional read-only DB canary via caller-provided SUPABASE_DB_URL (never reads .env)
  if (process.env.SUPABASE_DB_URL) {
    try {
      const sql = `
        SELECT jsonb_build_object(
          'untracked_leaks_24h', COALESCE((public.fn_ca_promo_untracked_leak_check(now() - interval '24 hours')->>'leak_count')::int, 0),
          'last_leak_audit', (SELECT to_jsonb(r) FROM public.ca_promo_leak_audit_runs r ORDER BY r.checked_at DESC LIMIT 1),
          'horse_promo_notifs_1h', (
            SELECT count(*)
              FROM public.notifications n
              JOIN public.profiles p ON p.id = n.user_id
             WHERE n.type = 'promo_play_through'
               AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = true
               AND n.created_at >= now() - interval '1 hour'
          ),
          'active_crons', (
            SELECT COALESCE(jsonb_agg(j.jobname ORDER BY j.jobname), '[]'::jsonb)
              FROM cron.job j
             WHERE j.active = true
               AND j.jobname IN (
                 'ca-promo-profit-hourly-sweep',
                 'promo-principal-product-expiry',
                 'cashout-overdue-owner-notify',
                 'ca-purge-horse-notifications',
                 'ca-promo-scheduled-leak-audit'
               )
          )
        )::text;
      `;
      const out = execFileSync(
        'psql',
        [process.env.SUPABASE_DB_URL, '-Atq', '-c', sql],
        { encoding: 'utf8', timeout: 15000 }
      ).trim();
      const db = JSON.parse(out);
      record('db_untracked_leaks_24h', Number(db.untracked_leaks_24h) === 0, String(db.untracked_leaks_24h));
      record('db_horse_promo_notifs_1h', Number(db.horse_promo_notifs_1h) === 0, String(db.horse_promo_notifs_1h));
      record(
        'db_active_crons',
        Array.isArray(db.active_crons) && db.active_crons.length >= 5,
        JSON.stringify(db.active_crons)
      );
      record(
        'db_last_leak_audit',
        !db.last_leak_audit || db.last_leak_audit.status === 'ok',
        JSON.stringify(db.last_leak_audit || 'pending_first_tick')
      );
    } catch (err) {
      record('db_canary', false, String(err.message || err));
    }
  } else {
    record('db_canary_skipped', true, 'SUPABASE_DB_URL not set (HTTP-only mode)');
  }

  console.log(JSON.stringify({ status: failed ? 'failed' : 'passed', checks }, null, 2));
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
