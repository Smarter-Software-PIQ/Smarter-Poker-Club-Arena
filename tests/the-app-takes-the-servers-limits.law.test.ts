/**
 * LAW: THE APP TAKES THE SERVER'S LIMITS (2026-12-31).
 *
 * Earn Diamonds failed to load for every player because the page refused a
 * daily limit above 150, a number somebody had typed into the app, after the
 * server's limits became 300 and 600. A page may check that an answer is a
 * whole number, is not negative and agrees with itself; it may not decide how
 * high the server is allowed to set its own limit.
 *
 * 1. NUMBERS. scripts/ci/typed-server-limits.mjs reads every file in src/ and
 *    finds a comparison that decides whether an answer is accepted and holds a
 *    typed number against a server field (`v.daily_cap > 150`,
 *    `data.rows.length > 26`, `[5, 10, 25].includes(p.spins)`).
 *    TO FIX ONE: take the server's number. TO KEEP ONE, because it is
 *    arithmetic, a wire format or the app's own request, write above it
 *        // server-limit-ok: why this number cannot be changed on the server
 *    Contract versions, a percentage of 100 and 0 or 1 are never reported.
 *
 * 2. NAMES. Where the app knows a server's list of names by heart, that list is
 *    compared here with the newest migration. The promo follow-up list added
 *    'expiring', its most urgent reason, on the day it was written, and the app
 *    dropped every one of those players for a week without a word.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { typedServerLimits } from '../scripts/ci/typed-server-limits.mjs';
import { newestFunctionText } from './helpers/newestFunctionText';
import { migrationsMentioning } from './helpers/migrationCorpus';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const names = (text: string) => [...text.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

describe('numbers', () => {
  it('no page refuses an answer because of a number typed into the app', () => {
    const files = execFileSync('git', ['ls-files', '--', 'src/*.ts', 'src/*.tsx'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\n')
      .filter((f) => f && !/(\.(test|spec|d)\.tsx?|__tests__\/.*)$/.test(f));
    expect(files.length).toBeGreaterThan(1000);
    const found = files.flatMap((f) => typedServerLimits(f, read(f)));
    expect(
      found.map((f) => `${f.file}:${f.line} ${f.text}`),
      "take the server's number, or write // server-limit-ok: why, above it"
    ).toEqual([]);
  }, 120_000);

  const reported = (body: string) => typedServerLimits('x.ts', body).map((f) => f.text);

  it('finds what took Earn Diamonds down, and its relatives', () => {
    expect(
      reported(`function read(v: any) {
        if (!v || !Number.isInteger(v.daily_cap) || v.daily_cap < 0 || v.daily_cap > 150 ||
          (v.referral_diamonds !== null && v.referral_diamonds !== 500))
          throw new Error('Earn Diamonds Could Not Be Loaded');
        if (v.rows.length > 26 || ![5, 10, 25].includes(v.spins)) return null;
        return v;
      }`)
    ).toEqual([
      'v.daily_cap > 150',
      'v.referral_diamonds !== 500',
      'v.rows.length > 26',
      '[5, 10, 25].includes(v.spins)',
    ]);
    expect(
      reported(`const MOST = 150;
        const ok = (v: any) => { return typeof v.daily_cap === 'number' && v.daily_cap <= MOST; };`)
    ).toEqual(['v.daily_cap <= MOST']);
    // Read into a name of its own first, and compared on the next line.
    expect(
      reported(`function read(v: any) {
        const freezes = readCount(v.freezes, 'freezes');
        const spent = v.spent;
        if (freezes > 3) return invalid('freezes');
        if (spent !== (v.again ? 0 : 5000)) return invalid('spent');
      }`)
    ).toEqual(['freezes > 3', 'spent !== (v.again ? 0 : 5000)']);
  });

  it('leaves alone what is not a limit, and what says why it stays', () => {
    expect(
      reported(`function read(v: any) {
        if (v.contract_version !== 2 || v.win_percent > 100 || v.daily_cap < 0) throw new Error('x');
        // server-limit-ok: a 16-row board has 17 slots.
        if (v.multipliers_cents.length !== 17) throw new Error('x');
        if (v.hands_played > 100) show(v);
        return v.big_blind === 2 ? 'small' : 'big';
      }`)
    ).toEqual([]);
    // A bare escape explains nothing and excuses nothing.
    expect(
      reported(`function read(v: any) {
        // server-limit-ok: fine
        if (v.daily_cap > 150) throw new Error('x');
      }`)
    ).toHaveLength(1);
  });
});

/** The last CHECK any migration put on a column, as the names it allows. */
function allowed(table: string, column: string): string[] {
  let found: string[] = [];
  const head = new RegExp(
    `^\\s*(?:CREATE TABLE(?: IF NOT EXISTS)?|ALTER TABLE(?: ONLY| IF EXISTS)*) (?:public\\.)?"?${table}"?\\b`,
    'i'
  );
  const check = new RegExp(
    `CHECK \\(+\\s*(?:\\w+ IS NULL OR )?\\(?${column}(?:::text)?\\s*(?:IN\\s*\\(|=\\s*ANY\\s*\\(+ARRAY\\[)([^)\\]]+)`,
    'gi'
  );
  for (const file of migrationsMentioning(table))
    for (const statement of file.sql.replace(/--[^\n]*/g, '').split(';')) {
      if (!head.test(statement)) continue;
      for (const m of statement.matchAll(check)) found = names(m[1]);
    }
  return found;
}
/** Names a database function's newest text writes, by the pattern around them. */
const written = (fn: string, pattern: RegExp) => [
  ...new Set(
    [...newestFunctionText(fn).matchAll(pattern)].flatMap((m) =>
      names(m[1].includes("'") ? m[1] : `'${m[1]}'`)
    )
  ),
];
/** The list as the app spells it. */
function known(file: string, constant: string): string[] {
  const m = new RegExp(
    `const ${constant}\\b[^=]*= (?:new Set(?:<[^(]*>)?\\()?\\[([^\\]]*)\\]`
  ).exec(read(file));
  return m ? names(m[1]) : [];
}

const LISTS: [what: string, app: string[], server: () => string[]][] = [
  [
    'why an agent should follow up with a player',
    known('src/services/PromoFollowUpService.ts', 'KINDS'),
    () => written('fn_ca_promo_follow_up_rows', /array_position\(ARRAY\[([^\]]+)\], r\.kind/g),
  ],
  [
    'unplayed game notices',
    known('src/services/UnplayedGameService.ts', 'KINDS'),
    () => allowed('diamond_spins_unplayed_settlements', 'kind'),
  ],
  [
    'heads up rematch answers',
    known('src/services/headsUpRematch.ts', 'KNOWN'),
    () =>
      written(
        'fn_ca_heads_up_rematch_core',
        /(?:jsonb_build_object\(\s*'status',|v_status\s*:=)\s*'([a-z_]+)'/g
      ),
  ],
  [
    'private match states',
    known('src/lib/privateMatchWait.ts', 'STATES'),
    () =>
      written('fn_private_match_refund_promise', /v_state := CASE([\s\S]*?)END;/g).filter(
        (s) => s !== 'closed'
      ),
  ],
  [
    'VIP states',
    known('src/services/vipEntitlement.ts', 'STATES'),
    () => [
      ...written('fn_vip_entitlement', /RETURN QUERY SELECT '([a-z]+)'::text/g),
      ...written('fn_vip_entitlement', /THEN '([a-z]+)' ELSE '[a-z]+' END,/g),
    ],
  ],
  [
    'credit invoice statuses',
    known('src/services/CreditService.ts', 'INVOICE_STATUSES'),
    () => allowed('credit_invoices', 'status'),
  ],
  [
    'settlement statement statuses',
    known('src/utils/settlementHistory.ts', 'SETTLEMENT_STATUSES'),
    () => allowed('settlement_invoices', 'status'),
  ],
  [
    'dispute statuses',
    known('src/services/DisputeService.ts', 'DISPUTE_STATUSES'),
    () => allowed('disputes', 'status'),
  ],
  [
    'dispute targets',
    known('src/services/DisputeService.ts', 'DISPUTE_TARGETS'),
    () => allowed('disputes', 'target_type'),
  ],
  [
    'drift incident statuses',
    known('src/services/DriftIncidentService.ts', 'INCIDENT_STATUSES'),
    () => allowed('ca_drift_incidents', 'status'),
  ],
  [
    'drift incident severities',
    known('src/services/DriftIncidentService.ts', 'INCIDENT_SEVERITIES'),
    () => allowed('ca_drift_incidents', 'severity'),
  ],
  [
    'drift repair statuses',
    known('src/services/DriftIncidentService.ts', 'AUTO_REPAIR_STATUSES'),
    () => allowed('ca_drift_incidents', 'auto_repair_status'),
  ],
  [
    'leaderboard program metrics',
    known('src/services/LeaderboardService.ts', 'HISTORY_METRICS'),
    () => allowed('leaderboard_reward_program_versions', 'payout_metric'),
  ],
  [
    'leaderboard program plans',
    known('src/services/LeaderboardService.ts', 'HISTORY_PLAN_KEYS'),
    () => allowed('leaderboard_reward_program_versions', 'suggestion_key'),
  ],
];

describe('names', () => {
  it.each(LISTS)('the app knows every name of: %s', (_what, app, server) => {
    const sent = server();
    expect(sent.length, 'the names are still found in the migrations').toBeGreaterThan(1);
    expect(app.length, 'the list is still found in the app').toBeGreaterThan(1);
    expect(
      sent.filter((name) => !app.includes(name)),
      'sent by the database and refused by the app'
    ).toEqual([]);
  });
});
