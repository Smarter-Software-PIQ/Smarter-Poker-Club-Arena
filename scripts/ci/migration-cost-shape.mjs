/**
 * A MIGRATION THAT CANNOT FINISH INSIDE THE INSTALL BUDGET DOES NOT MERGE
 * (2026-11-07; hardened 2026-11-19, 2026-11-26 after incident 37a45c05, and
 * 2026-11-27 after PR #12217 / run 46054847104).
 *
 * apply-recorded-migration.mjs runs an ordinary migration under
 * transaction_timeout = TRANSACTION_BUDGET_SECONDS + 4 (12 s). Migrations that
 * pass every correctness check in CI's empty PostgreSQL can still die on
 * production under that 12 s budget (or abort on cold I/O), leaving a merged
 * file uninstalled (`MergedMigrationNotInstalled`) and blocking every engine
 * release behind it (O7):
 *
 *   2026-11-07  20261107133350 (#9860)  idempotency_key LIKE 'union_close:...:%'
 *               on chip_ledger: 41,340 ms for two rows (full scan of 25.9M rows).
 *   2026-11-19  20261119083000 (incident dc479141, run 44503916790) called
 *               fn_sp_daily_metrics_compute (238-264 s on production) in its
 *               probe; applier killed it at 10 s.
 *   2026-11-26  20261126203947 (#12129, incident 37a45c05, alert 449405, run
 *               45903772035) set SET LOCAL statement_timeout = '30s' inside a
 *               12 s ordinary transaction, ran an inline 24 h rake_records +
 *               bbj_contributions scan alongside two calls to bbj_drift_since
 *               (10.7-10.9 s cold on production), and gated on a 5,000 ms
 *               clock_timestamp() wall-clock assertion. Killed by FATAL 25P04
 *               at 12,156 ms, paging MergedMigrationNotInstalled and blocking
 *               the 19:00 CST engine cutover until revert #12154.
 *   2026-11-26  20261126195422 (#12120, run 45903604551) read
 *               v_spin_reserve_health inside DO $post$ with a 5,000 ms
 *               clock_timestamp() assertion and SET LOCAL statement_timeout =
 *               '20s'; cold cache took 6,229 ms and refused the install.
 *   2026-11-27  20261127172908 (#12217, run 46054847104) defined zero-arg
 *               public.fn_ca_free_buy_funding_watch() with SET statement_timeout
 *               TO '60s', then executed PERFORM public.fn_ca_free_buy_funding_watch()
 *               inside DO $probe$ under SET LOCAL statement_timeout = '8s'.
 *               Killed by ERROR 57014 at 9,952 ms, leaving a merged migration
 *               uninstalled on main and blocking cutover candidates above it.
 *
 * This is the merge-time question the applier also asks, so the two cannot
 * disagree (the same arrangement as migration-transaction-shape.mjs). It is a
 * floor, not a proof of cost: the timed, rolled-back production rehearsal is
 * still each author's job. Applies to migrations from COST_CHECKED_FROM on;
 * files already merged before it are not re-judged.
 */
import {
  DEFAULT_INSTALL_BUDGET_MS,
  declaredInstallBudgetSeconds,
} from './migration-install-budget.mjs';
import { declaresMaintenanceWindow } from './maintenance-window-migrations.mjs';

/** Migrations at or after this version must pass migrationCostRisks. */
export const COST_CHECKED_FROM = '20261107200000';

/**
 * Migrations at or after this version (and synthetic non-dated test files)
 * must not declare SET [LOCAL] statement_timeout above the applier's real
 * transaction budget (12 s for undeclared ordinary files, or the file's
 * declared offline budget). Historical already-installed files before this
 * version are not re-judged.
 */
export const STATEMENT_TIMEOUT_CHECKED_FROM = '20261127020000';

/**
 * Migrations at or after this version (and synthetic non-dated test files)
 * must not define CREATE FUNCTION/PROCEDURE/VIEW bodies containing correlated
 * scalar aggregate subqueries over multi-million-row hot tables (the O(N*M)
 * pattern behind bbj_drift_since #12129 and pre-fix v_spin_reserve_health).
 */
export const CORRELATED_HOT_SUBQUERY_CHECKED_FROM = '20261127020000';

/**
 * Production tables exceeding ~30M rows (or high-cardinality ledgers/presence
 * tables) where unbounded Cartesian joins, unfiltered full scans, or unindexed
 * leading-wildcard / regex predicates blow the install and runtime budgets.
 */
export const THIRTY_MILLION_ROW_TABLES = Object.freeze([
  'hand_history',
  'chip_ledger',
  'cash_hand_provenance_receipts',
  'hand_seat_presence',
  'chip_transactions',
]);

/**
 * Migrations at or after this version (and synthetic non-dated test files)
 * must pass unboundedThirtyMillionTableQueries across install-time SQL,
 * @live-proof assertions, and routine/view definitions.
 */
export const THIRTY_MILLION_CARDINALITY_CHECKED_FROM = '20261230000000';

/** Multi-million-row hot tables where correlated scalar aggregate subqueries blow the budget. */
export const HOT_QUERY_TABLES = Object.freeze([
  'bbj_contributions',
  'rake_records',
  'chip_ledger',
  'hand_history',
  'hand_histories',
  'spin_reserve_ledger',
  'cash_hand_provenance_receipts',
  'hand_seat_presence',
  'chip_transactions',
]);

/**
 * Frozen historical exceptions (already installed in production before this
 * guard existed). Closed set: never add a new filename here. Using a closed
 * historical set instead of a future version cutoff guarantees open PRs with
 * older reserved timestamps (e.g. #12141) are still caught.
 */
const GRANDFATHERED_WALL_CLOCK_AND_VIEW_PROOFS = new Set([
  '20261108215333_horses_are_refunded_exactly_as_humans.sql',
  '20261109024332_the_horse_back_refund_picks_its_charges_before_it_reads_the_.sql',
  '20261109234320_prove_all_original_posthand_pending_escrow_completions.sql',
  '20261110023653_admit_single_full_wallet_spins_and_guarantee_earned_payouts.sql',
  '20261118163436_owner_pauses_free_buy_starts_until_the_hand_delay_is_fixed.sql',
  '20261119120000_a_roster_edge_reads_only_its_own_rake.sql',
  '20261119174500_lightning_wait_is_judged_against_the_pool_that_could_end_it.sql',
  '20261126195422_the_spin_reserve_gauge_reads_each_table_once.sql',
]);

/**
 * Frozen historical exceptions already merged to main before the 2026-11-27
 * unbounded watcher / high-timeout install-call guard existed. Closed set:
 * never add a new filename here. Using a closed set instead of a future
 * version cutoff ensures open PRs with older reserved timestamps are still
 * caught before merge.
 */
const GRANDFATHERED_UNBOUNDED_WATCHER_PROBES = new Set([
  '20261109151859_net_guarantee_promo_conservation_and_settled_tournament_aler.sql',
  '20261109212210_freebuy_rebuy_cutoff_and_rebuild_storm_resolution.sql',
  '20261110000927_freebuy_watch_jsonb_array_length_and_audit_resolution.sql',
  '20261110021359_tourney_self_healing_and_freebuy_guard_hardening.sql',
  '20261119052955_an_unintended_delay_between_hands_pages_within_minutes.sql',
  '20261119171234_the_drill_chooses_its_club_and_weekly_failures_are_heard.sql',
  '20261119173000_a_recovered_job_stops_paging_on_its_old_failures.sql',
  '20261119180500_sustained_hand_delay_alerts_and_cadence_grading.sql',
  '20261119180800_harden_rake_lock_timeout_cron_watch_and_drill.sql',
  '20261119183127_the_drill_skips_protected_clubs_proven_jobs_clear.sql',
  '20261119234116_the_3_am_check_says_whether_the_4_am_cutover_will_ship.sql',
  '20261120000047_player_felt_latency_is_recorded_hourly.sql',
  '20261120001649_cron_watch_reads_proof_and_drill_skips_delete_triggers.sql',
  '20261120034809_a_hand_delay_pages_through_the_owner_page_route.sql',
  '20261120222900_harden_drill_trigger_body_and_watch_pass_proof.sql',
  '20261121000757_the_hand_delay_alert_names_where_the_delay_comes_from.sql',
  '20261121175912_horse_option_shadow_scoreboard_in_the_daily_digest.sql',
  '20261122145848_cutover_readiness_classification_resolution_and_cron_recover.sql',
  '20261123083752_a_refunded_entry_notifies_the_player_and_successor_grants_st.sql',
  '20261125163000_orphaned_checks_scope_and_sms_registry_scrub.sql',
]);

/**
 * Tables of a million rows or more, measured on production 2026-12-24
 * (pg_class.reltuples): calling a function once per row of one of these cannot
 * finish inside the install budget.
 */
export const PER_ROW_CALL_TABLES = Object.freeze([
  'tables', // 1,152,352
  'tournaments', // 1,007,205
  'table_seats', // 3,340,633
  'tournament_players', // 3,328,720
  'hand_history', // 2,960,846
  'hand_atomic_commits', // 3,270,296
  'chip_transactions', // 3,382,012
  'chip_ledger', // 33,025,082
  'cash_hand_provenance_receipts',
  'hand_seat_presence',
  'rake_records', // 11,157,959
  'bbj_contributions', // 6,551,376
]);

/**
 * Files merged with a clock-limited install loop before that rule existed.
 * Closed set: never add a new filename here.
 */
const GRANDFATHERED_CLOCK_LIMITED_LOOPS = new Set([
  '20261110023653_admit_single_full_wallet_spins_and_guarantee_earned_payouts.sql',
  '20261115020406_a_function_that_calls_a_missing_signature_is_refused_at_comm.sql',
  '20261223044500_engine_alert_twins_owner_notif_parity_and_cron_balance.sql',
  '20261224043100_primetime_phase7_breaks_f06_lane_alert_twins_bounty_hold.sql',
]);

const baseName = (file) => String(file).split('/').pop();
const versionOf = (file) => {
  const m = /^(\d{14})_/.exec(baseName(file));
  return m ? m[1] : null;
};

/**
 * Strip SQL line (-- ...) and nested block (/* ... *\/) comments while leaving
 * single-quoted and dollar-quoted string literals intact.
 */
function stripComments(sql) {
  const s = String(sql);
  let out = '';
  let i = 0;
  let blockDepth = 0;
  while (i < s.length) {
    if (blockDepth > 0) {
      if (s[i] === '/' && s[i + 1] === '*') {
        blockDepth += 1;
        out += '  ';
        i += 2;
      } else if (s[i] === '*' && s[i + 1] === '/') {
        blockDepth -= 1;
        out += '  ';
        i += 2;
      } else {
        out += s[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    if (s[i] === "'") {
      out += s[i++];
      while (i < s.length) {
        out += s[i];
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            out += s[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (s[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(s.slice(i));
      if (m) {
        const tag = m[0];
        const close = s.indexOf(tag, i + tag.length);
        if (close >= 0) {
          out += s.slice(i, close + tag.length);
          i = close + tag.length;
          continue;
        }
      }
    }
    if (s[i] === '-' && s[i + 1] === '-') {
      while (i < s.length && s[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '*') {
      blockDepth = 1;
      out += '  ';
      i += 2;
      continue;
    }
    out += s[i++];
  }
  return out;
}

/**
 * Scan forward from `pos` to the next top-level semicolon (skipping single-
 * quoted and dollar-quoted literals). Returns the index right after `;`, or
 * `text.length` if none is found.
 */
function skipToStatementEnd(text, pos) {
  let i = pos;
  while (i < text.length) {
    if (text[i] === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (text[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(text.slice(i));
      if (m) {
        const tag = m[0];
        const close = text.indexOf(tag, i + tag.length);
        if (close >= 0) {
          i = close + tag.length;
          continue;
        }
      }
    }
    if (text[i] === ';') return i + 1;
    i += 1;
  }
  return text.length;
}

/**
 * Skip a CREATE [OR REPLACE] FUNCTION/PROCEDURE statement cleanly without ever
 * crossing its terminating semicolon into a following DO block. Handles
 * dollar-quoted bodies (`AS $tag$...$tag$`), single-quoted bodies (`AS '...'`),
 * and SQL-standard `BEGIN ATOMIC ... END;` bodies.
 */
function skipRoutineDefinition(text, start) {
  let i = start;
  let atomicDepth = 0;
  while (i < text.length) {
    if (text[i] === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (text[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(text.slice(i));
      if (m) {
        const tag = m[0];
        const close = text.indexOf(tag, i + tag.length);
        if (close >= 0) {
          i = close + tag.length;
          continue;
        }
      }
    }
    if (/[A-Za-z_]/.test(text[i])) {
      const prev = i > 0 ? text[i - 1] : ' ';
      if (!/[A-Za-z_0-9$]/.test(prev)) {
        const rest = text.slice(i);
        const atomic = /^BEGIN\s+ATOMIC\b/i.exec(rest);
        if (atomic) {
          atomicDepth += 1;
          i += atomic[0].length;
          continue;
        }
        if (atomicDepth > 0) {
          const endKw = /^END\b/i.exec(rest);
          if (endKw) {
            atomicDepth -= 1;
            i += endKw[0].length;
            continue;
          }
        }
      }
    }
    if (text[i] === ';' && atomicDepth === 0) return i + 1;
    i += 1;
  }
  return text.length;
}

/**
 * Strip comments and nested dollar-quoted string literals inside a DO block
 * body (where the outer tag is `outerTag`), leaving executable PL/pgSQL and
 * single-quoted literals intact.
 */
function stripDoBodyInnerDollarQuotes(body, outerTag) {
  const s = stripComments(body);
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] === "'") {
      out += s[i++];
      while (i < s.length) {
        out += s[i];
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            out += s[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (s[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(s.slice(i));
      if (m && m[0] !== outerTag) {
        const tag = m[0];
        const close = s.indexOf(tag, i + tag.length);
        if (close >= 0) {
          out += "''";
          i = close + tag.length;
          continue;
        }
      }
    }
    out += s[i++];
  }
  return out;
}

/**
 * Executable SQL statements at install time, with comments, CREATE FUNCTION /
 * PROCEDURE definitions, CREATE VIEW definitions, and nested dollar-quoted
 * string literals removed, while keeping single-quoted literals intact (so
 * statement_timeout values and chip_ledger LIKE literals remain readable).
 * Also returns each DO block's body separately for block-scoped checks.
 */
function extractInstallExecutable(sql) {
  const text = stripComments(sql);
  let out = '';
  const doBlocks = [];
  let i = 0;
  while (i < text.length) {
    // Preserve single-quoted string literals at top level.
    if (text[i] === "'") {
      out += text[i++];
      while (i < text.length) {
        out += text[i];
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            out += text[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    // Check statement-level CREATE FUNCTION/PROCEDURE/VIEW or DO blocks.
    if (/[A-Za-z_]/.test(text[i]) && (i === 0 || !/[A-Za-z_0-9$."]/.test(text[i - 1]))) {
      const rest = text.slice(i);
      const routine = /^create\s+(?:or\s+replace\s+)?(?:function|procedure)\b/i.exec(rest);
      if (routine) {
        i = skipRoutineDefinition(text, i);
        out += ' ; ';
        continue;
      }
      const view =
        /^create\s+(?:or\s+replace\s+)?(?:(?:temp|temporary)\s+)?(?:recursive\s+)?view\b/i.exec(
          rest
        );
      if (view) {
        i = skipToStatementEnd(text, i);
        out += ' ; ';
        continue;
      }
      const doMatch = /^do\b(?:\s+language\s+[a-z_0-9"']+)?\s*(\$[A-Za-z_0-9]*\$)/i.exec(rest);
      if (doMatch) {
        const tag = doMatch[1];
        const bodyStart = i + doMatch[0].length;
        const bodyEnd = text.indexOf(tag, bodyStart);
        if (bodyEnd >= 0) {
          const cleaned = stripDoBodyInnerDollarQuotes(text.slice(bodyStart, bodyEnd), tag);
          // Capture any immediately preceding `-- @probe-for: ...` annotation
          // from the original SQL (stripComments preserves offsets 1:1).
          const beforeLine = String(sql).slice(Math.max(0, i - 240), i);
          const probeHeader =
            /--[ \t]*@probe-for:[ \t]*([^\n]+)\n[ \t]*$/i.exec(beforeLine)?.[1]?.trim() ?? null;
          doBlocks.push({ body: cleaned, probeFor: probeHeader });
          out += ' DO ' + cleaned + ' ';
          i = bodyEnd + tag.length;
          continue;
        }
      }
      const doSingle = /^do\b(?:\s+language\s+[a-z_0-9"']+)?\s*'/i.exec(rest);
      if (doSingle) {
        let j = i + doSingle[0].length;
        let rawBody = '';
        while (j < text.length) {
          if (text[j] === "'") {
            if (text[j + 1] === "'") {
              rawBody += "'";
              j += 2;
              continue;
            }
            j += 1;
            break;
          }
          rawBody += text[j++];
        }
        const cleaned = stripComments(rawBody);
        const beforeLine = String(sql).slice(Math.max(0, i - 240), i);
        const probeHeader =
          /--[ \t]*@probe-for:[ \t]*([^\n]+)\n[ \t]*$/i.exec(beforeLine)?.[1]?.trim() ?? null;
        doBlocks.push({ body: cleaned, probeFor: probeHeader });
        out += ' DO ' + cleaned + ' ';
        i = j;
        continue;
      }
    }
    // Non-DO dollar-quoted literal at top level (e.g. a string argument): blank it.
    if (text[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(text.slice(i));
      if (m) {
        const tag = m[0];
        const close = text.indexOf(tag, i + tag.length);
        if (close >= 0) {
          out += "''";
          i = close + tag.length;
          continue;
        }
      }
    }
    out += text[i++];
  }
  return { withStrings: out, doBlocks };
}

/**
 * Every `idempotency_key [NOT] [I]LIKE '<literal>%' ...` whose statement reads
 * chip_ledger. The statement is the text between the surrounding semicolons,
 * so a LIKE on another table's key in the same file is not mistaken for one.
 */
function ledgerPrefixScans(text) {
  const found = [];
  const re = /idempotency_key\s+(?:NOT\s+)?I?LIKE\s+('(?:[^']|'')*%[^']*'|[^\s;)]+)/gi;
  let m;
  while ((m = re.exec(text))) {
    const start = text.lastIndexOf(';', m.index) + 1;
    const endIdx = text.indexOf(';', m.index);
    const stmt = text.slice(start, endIdx === -1 ? text.length : endIdx);
    if (/\bchip_ledger\b/i.test(stmt)) found.push(m[0].replace(/\s+/g, ' ').slice(0, 120));
  }
  return found;
}

/**
 * @param {string} file the migration file name
 * @param {string} sql  the whole file
 * @returns {string[]} one reason per risk found; empty means none of the known
 *   budget killers is present
 */
export function migrationCostRisks(file, sql) {
  const reasons = [];
  const base = baseName(file);
  const grandfatheredProof = GRANDFATHERED_WALL_CLOCK_AND_VIEW_PROOFS.has(base);
  const grandfatheredWatcherProbe = GRANDFATHERED_UNBOUNDED_WATCHER_PROBES.has(base);

  for (const hit of ledgerPrefixScans(stripComments(sql))) {
    reasons.push(
      `${file}: ${hit} reads chip_ledger by a LIKE prefix - a full scan of the 25.9M-row ledger (41 s on 2026-11-07) that the 12 s install budget kills. Name the keys and use = or = ANY(...).`
    );
  }
  // A live-proof is a comment the merged-migration checker runs on production
  // (60 s cap); it is held to the same rule.
  for (const line of String(sql)
    .split('\n')
    .filter((l) => l.startsWith('-- @live-proof:'))) {
    for (const hit of ledgerPrefixScans(line.slice('-- @live-proof:'.length))) {
      reasons.push(
        `${file}: @live-proof ${hit} reads chip_ledger by a LIKE prefix - name the keys and use = or = ANY(...).`
      );
    }
  }
  const cataloguedOverBudget = new Set();
  for (const [fn, why] of overBudgetCalls(sql)) {
    if (grandfatheredWatcherProbe && fn === 'public.fn_ca_free_buy_funding_watch') {
      continue;
    }
    cataloguedOverBudget.add(fn);
    reasons.push(
      `${file}: calls ${fn}(...) at install time (a probe, a DO block or a top-level statement), and ${why} - ` +
        'at or past the ~12 s install budget, so the applier is killed by transaction/statement timeout. Prove the changed ' +
        'statement directly and name the function with -- @probe-exempt (scripts/ci/migration-function-probes.mjs).'
    );
  }
  if (!grandfatheredWatcherProbe) {
    for (const hit of unboundedInstallTimeFunctionCalls(file, sql, cataloguedOverBudget)) {
      reasons.push(`${file}: ${hit}`);
    }
  }
  if (!grandfatheredProof) {
    for (const [rel, why] of overBudgetRelationReads(sql)) {
      reasons.push(
        `${file}: queries ${rel} at install time (a DO block or top-level statement), and ${why} - ` +
          'cold cache I/O during install risks tripping the 12 s ordinary transaction budget or refusing the migration. ' +
          'Verify definition/shape/privileges in the install transaction and measure live read latency out-of-band.'
      );
    }
    for (const gate of wallClockLatencyGates(sql)) {
      reasons.push(
        `${file}: aborts the install transaction on wall-clock duration (${gate}) - ` +
          'empty CI databases always pass in ~1 ms while cold production cache or concurrent load trips the gate and leaves a merged migration uninstalled (incidents 37a45c05 / run 45903604551). ' +
          'Log duration with RAISE NOTICE or prove the plan/index shape instead of RAISE EXCEPTION on wall-clock ms.'
      );
    }
  }
  for (const scan of wideLiveTableScans(sql)) {
    reasons.push(
      `${file}: scans ${scan} over a time window at install time (outside CREATE FUNCTION/VIEW) - ` +
        'multi-million-row live tables cannot be range-scanned cold inside the 12 s ordinary transaction budget (incident 37a45c05, run 45903772035). ' +
        'Prove equivalence read-only before merge, or use a point-key lookup.'
    );
  }
  for (const [table, fn] of perRowInstallCalls(sql)) {
    reasons.push(
      `${file}: calls ${fn}(...) once per row of public.${table} at install time - ` +
        'the table holds a million rows or more, and a LIMIT or EXISTS outside the filter does not stop the scan when no row matches ' +
        '(2026-12-18, 20261218170931 refused twice with 57014 and held every later migration). ' +
        'Pick a few rows first: FROM (SELECT x.id FROM ... LIMIT 20) t WHERE fn(t.id).'
    );
  }
  if (!GRANDFATHERED_CLOCK_LIMITED_LOOPS.has(base)) {
    for (const loop of clockLimitedInstallLoops(sql)) {
      reasons.push(
        `${file}: limits an install-time loop by the clock (${loop}) - the clock is read only between passes, ` +
          'so one slow pass outlasts the statement timeout and the whole file is refused ' +
          '(2026-12-24, 20261224043100, a 4.5 s limit that ran past 8 s and held every later migration). ' +
          'Write the repair as one statement that finds its rows by key, and time that statement read-only on production before merge.'
      );
    }
  }
  for (const problem of overBudgetStatementTimeouts(file, sql)) {
    reasons.push(`${file}: ${problem}`);
  }
  for (const hit of correlatedHotTableSubqueries(file, sql)) {
    reasons.push(`${file}: ${hit}`);
  }
  for (const hit of operationalAlertTriggerDoubleIngest(file, sql)) {
    reasons.push(`${file}: ${hit}`);
  }
  for (const hit of unboundedThirtyMillionTableQueries(file, sql)) {
    reasons.push(`${file}: ${hit}`);
  }
  return reasons;
}

/**
 * FUNCTIONS MEASURED AT OR OVER THE INSTALL BUDGET (2026-11-19, 2026-11-26, 2026-11-27).
 *
 * Calling any of these at install time (a probe, a DO block, or a top-level
 * statement) risks killing the ordinary 12 s install transaction on cold
 * production data, causing MergedMigrationNotInstalled and blocking every
 * engine release behind it (O7).
 *
 * The executable text excludes comments, string literals, CREATE VIEW bodies,
 * and CREATE FUNCTION/PROCEDURE definitions - redefining, granting, revoking,
 * altering, or commenting on these functions is allowed; calling them at
 * install time is refused. Each entry names its measurement.
 */
export const OVER_BUDGET_FUNCTIONS = Object.freeze({
  'public.fn_sp_daily_metrics_compute':
    'production measured 238-264 s per call on 2026-11-19 (cron sp-daily-metrics-snapshot)',
  'public.fn_sp_daily_metrics_snapshot':
    'it runs public.fn_sp_daily_metrics_compute (238-264 s per call on production, 2026-11-19)',
  'public.bbj_drift_since':
    'production measured 10.7 s old / 10.9 s new cold on 2026-11-26 (run 45903772035 killed by FATAL 25P04 at 12,156 ms; incident 37a45c05)',
  'public.fn_tournament_money_conservation':
    'production measured 8.3-24.9 s cold on 2026-11-26 (docs/changelog/2026-11-26-statement-timeouts-lane.md)',
  'public.fn_bbj_reconcile': 'production measured ~18 s across chip_ledger legs for BBJ pools',
  'public.fn_bbj_reconcile_all':
    'it calls public.fn_bbj_reconcile across all BBJ pools (~18 s+ on production)',
  'public.fn_bbj_promo_bank_check':
    'production measured 5.3-25 s across 6M+ bbj_contributions rows (20261022062934)',
  'public.fn_ca_free_buy_funding_watch':
    'production timed out at 9,952 ms (ERROR 57014) inside DO $probe$ on 2026-11-27 (run 46054847104, PR #12217); zero-arg 14-day multi-table cron watcher',
});

/**
 * VIEWS MEASURED AT OR NEAR THE INSTALL BUDGET ON COLD PRODUCTION CACHE
 * (2026-11-26, run 45903604551).
 */
export const OVER_BUDGET_RELATIONS = Object.freeze({
  'public.v_spin_reserve_health':
    'production measured >90 s old / 6,229 ms cold new on 2026-11-26 (run 45903604551 refused P0001 on cold install read)',
});

/**
 * Multi-million-row live tables that must never be range-scanned by created_at
 * inside an ordinary migration's install-time SQL (DO block or top-level query).
 */
const WIDE_SCAN_TABLES = Object.freeze([
  'rake_records',
  'bbj_contributions',
  'hand_history',
  'hand_histories',
]);

/**
 * The text an install executes: no comments, no string literals, no function
 * or view definitions, and no nested non-DO dollar-quoted string literals.
 */
export function installExecutedText(sql) {
  const { withStrings } = extractInstallExecutable(sql);
  return withStrings.replace(/'(?:[^']|'')*'/g, "''");
}

/** [qualified name, why] for each over-budget function the install would call. */
export function overBudgetCalls(sql) {
  const text = installExecutedText(sql);
  const found = [];
  for (const [fn, why] of Object.entries(OVER_BUDGET_FUNCTIONS)) {
    const [schema, name] = fn.split('.');
    const qualified = new RegExp(
      `(?:\\b${schema}\\s*\\.\\s*|(?<![.\\w"]))"?${name}"?\\s*\\(`,
      'gi'
    );
    let m;
    while ((m = qualified.exec(text))) {
      // GRANT/REVOKE/ALTER/DROP/COMMENT ON FUNCTION|PROCEDURE|ROUTINE names
      // the signature without executing it.
      if (/\b(?:function|procedure|routine)\s+(?:if\s+exists\s+)?$/i.test(text.slice(0, m.index))) {
        continue;
      }
      found.push([fn, why]);
      break;
    }
  }
  return found;
}

/** [qualified name, why] for each over-budget view/relation queried at install time. */
export function overBudgetRelationReads(sql) {
  const text = installExecutedText(sql);
  const found = [];
  for (const [rel, why] of Object.entries(OVER_BUDGET_RELATIONS)) {
    const [schema, name] = rel.split('.');
    const re = new RegExp(
      `\\b(?:from|join)\\s+(?:only\\s+)?(?:\\b${schema}\\s*\\.\\s*|(?<![.\\w"]))"?${name}"?(?![\\w"])`,
      'i'
    );
    if (re.test(text)) found.push([rel, why]);
  }
  return found;
}

/**
 * [table, function] for each install-time query that filters a million-row
 * table by calling a project function on its rows, with nothing else to bound
 * them. Allowed: any comparison on one of the table's own columns (IS NULL, IS
 * NOT NULL, <> and NOT LIKE do not count), live seats (left_at IS NULL is a small partial
 * index), and a derived table that picks its rows first.
 */
export function perRowInstallCalls(sql) {
  const found = [];
  for (const statement of installExecutedText(sql).split(';')) {
    const from = new RegExp(
      `\\b(?:from|join)\\s+(?:only\\s+)?(?:public\\s*\\.\\s*)?(${PER_ROW_CALL_TABLES.join('|')})\\s+(?:as\\s+)?([a-z_]\\w*)\\b`,
      'gi'
    );
    let m;
    while ((m = from.exec(statement))) {
      const [, table, alias] = m;
      const rest = statement.slice(m.index);
      if (/\bleft_at\s+is\s+null\b/i.test(rest)) continue;
      const cmp = '\\s*(?:=|>|<(?!>)|~|\\b(?:in|like|between)\\b)';
      const column = `\\b${alias}\\s*\\.\\s*\\w+`;
      const cleaned = `(?:\\b(?:upper|lower|btrim|coalesce)\\s*\\(\\s*)+${column}(?:\\s*,\\s*'')?(?:\\s*\\))+`;
      const bounded = new RegExp(`(?:${column}|${cleaned})${cmp}`, 'i');
      if (bounded.test(rest)) continue;
      const call = new RegExp(
        `\\b(?:where|and|or|on)\\s+(?:not\\s+)?\\(*\\s*((?:public|smarter_private)\\s*\\.\\s*\\w+)\\s*\\(\\s*${alias}\\s*\\.`,
        'i'
      ).exec(rest);
      if (call) found.push([table.toLowerCase(), call[1].replace(/\s+/g, '')]);
    }
  }
  return found;
}

/** Each install-time loop whose only stop on a slow pass is a clock read between passes. */
export function clockLimitedInstallLoops(sql) {
  const text = installExecutedText(sql);
  const found = [];
  for (const re of [
    /\bwhile\b[^;]*?\bloop\b/gi,
    /\bexit\s+when\b[^;]*/gi,
    /\bif\b[^;]*?\bthen\s+exit\b/gi,
  ]) {
    for (const [hit] of text.matchAll(re)) {
      if (/\b(?:clock_timestamp|statement_timestamp|timeofday)\s*\(/i.test(hit)) {
        found.push(hit.replace(/\s+/g, ' ').trim().slice(0, 90));
      }
    }
  }
  return found;
}

/**
 * Detect install-time wall-clock latency gates (`clock_timestamp()` /
 * `statement_timestamp()` elapsed duration feeding a `RAISE EXCEPTION` in the
 * same DO block). Returns short descriptions of each hit.
 */
export function wallClockLatencyGates(sql) {
  const { doBlocks } = extractInstallExecutable(sql);
  const found = [];
  const elapsedExpr =
    /\b(?:clock_timestamp|statement_timestamp)\s*\(\s*\)\s*-\s*(?!interval\b)[a-z_][a-z0-9_]*|\bage\s*\(\s*(?:clock_timestamp|statement_timestamp)\s*\(\s*\)\s*,/i;
  for (const { body: rawBlock, probeFor } of doBlocks) {
    // tests/the-union-sweep-proves-its-budget-before-commit.law.test.ts
    // explicitly mandates a timed whole-sweep probe for fn_union_integrity_sweep.
    if (probeFor && /^public\.fn_union_integrity_sweep(?:_all)?\b/i.test(probeFor)) continue;
    const block = rawBlock.replace(/'(?:[^']|'')*'/g, "''");
    if (!elapsedExpr.test(block)) continue;
    // Direct inline check: IF ... (clock_timestamp() - v_t0) ... > ... THEN RAISE EXCEPTION
    if (
      /\bif\b[^;]*\b(?:clock_timestamp|statement_timestamp)\s*\(\s*\)\s*-\s*(?!interval\b)[a-z_][a-z0-9_]*[^;]*\bthen\s+raise\s+exception\b/i.test(
        block
      )
    ) {
      found.push('IF ... clock_timestamp() - ... THEN RAISE EXCEPTION');
      continue;
    }
    // Variable-assigned elapsed check:
    //   v_ms := extract(epoch FROM clock_timestamp() - v_t0) * 1000;
    //   IF v_ms > 5000 THEN RAISE EXCEPTION ...
    const assignedVars = new Set();
    for (const m of block.matchAll(
      /\b([a-z_][a-z0-9_]*)\s*(?::=|=)[^;]*\b(?:clock_timestamp|statement_timestamp)\s*\(\s*\)\s*-\s*(?!interval\b)[a-z_][a-z0-9_]*/gi
    )) {
      assignedVars.add(m[1].toLowerCase());
    }
    for (const m of block.matchAll(/\binto\s+(?:strict\s+)?([a-z_][a-z0-9_]*)\b/gi)) {
      const before = block.slice(Math.max(0, block.lastIndexOf(';', m.index) + 1), m.index);
      if (elapsedExpr.test(before)) assignedVars.add(m[1].toLowerCase());
    }
    for (const v of assignedVars) {
      const gate = new RegExp(
        `\\bif\\b[^;]*\\b${v}\\b[^;]*(?:>|>=)[^;]*\\bthen\\s+raise\\s+exception\\b`,
        'i'
      );
      if (gate.test(block)) {
        found.push(`IF ${v} > ... THEN RAISE EXCEPTION (measured via clock_timestamp())`);
        break;
      }
    }
  }
  return found;
}

/**
 * Detect install-time time-window scans on multi-million-row live tables
 * (`rake_records`, `bbj_contributions`, `hand_histories`) outside CREATE
 * FUNCTION/VIEW definitions.
 */
export function wideLiveTableScans(sql) {
  const text = installExecutedText(sql);
  const found = [];
  const tablePattern = new RegExp(
    `\\b(?:from|join)\\s+(?:only\\s+)?(?:public\\s*\\.\\s*)?"?(${WIDE_SCAN_TABLES.join('|')})"?(?![\\w"])`,
    'i'
  );
  const timeWindow =
    /\bcreated_at\s*(?:>=?|between)\b|\b(?:now|clock_timestamp|current_timestamp)\s*\(\s*\)\s*-\s*interval\b/i;
  const pointKey =
    /\b(?:[\w"]+\s*\.\s*)?(?:id|hand_id)\s*=\s*(?:''|[0-9]+|v_[a-z0-9_]+|p_[a-z0-9_]+)\b/i;
  for (const stmt of text.split(';')) {
    const tm = tablePattern.exec(stmt);
    if (!tm) continue;
    if (timeWindow.test(stmt) && !pointKey.test(stmt)) {
      found.push(`public.${tm[1].toLowerCase()}`);
    }
  }
  return [...new Set(found)];
}

/**
 * Parse a PostgreSQL duration literal (e.g. '30s', '5000ms', '2min', '0') to
 * milliseconds, or NaN if unparseable.
 */
function parseDurationMs(raw) {
  const m = /^\s*'?\s*(\d+(?:\.\d+)?)\s*(ms|s|min|h|d)?\s*'?\s*$/i.exec(String(raw));
  if (!m) return NaN;
  const unit = (m[2] || 'ms').toLowerCase();
  const scale = { ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000 }[unit];
  return Number(m[1]) * scale;
}

/**
 * Ordinary migrations run under transaction_timeout = 12 s (or an admitted
 * offline -- @install-budget-seconds: up to 60 s). Setting SET LOCAL
 * statement_timeout (or set_config('statement_timeout', ...)) above that cap
 * hides the real budget from authors and turns clean statement cancellations
 * (57014) into abrupt connection kills (FATAL 25P04). Enforced from
 * STATEMENT_TIMEOUT_CHECKED_FROM on (and for synthetic non-dated test names).
 */
export function overBudgetStatementTimeouts(file, sql) {
  const ver = versionOf(file);
  if (ver !== null && ver < STATEMENT_TIMEOUT_CHECKED_FROM) return [];
  if (declaresMaintenanceWindow(sql)) return [];
  let budgetMs = DEFAULT_INSTALL_BUDGET_MS;
  try {
    const declared = declaredInstallBudgetSeconds(sql);
    if (declared !== null) budgetMs = declared * 1000;
  } catch {
    // Malformed budget declarations are refused by migration-install-budget.mjs.
    return [];
  }
  const { withStrings } = extractInstallExecutable(sql);
  // Replace every single-quoted literal with a placeholder token so SQL inside
  // cron.schedule('...', 'SET statement_timeout = ...') is never scanned as
  // top-level DDL, while keeping the literal's decoded value addressable.
  const strings = [];
  const tokenized = withStrings.replace(/'((?:[^']|'')*)'/g, (_m, inner) => {
    const idx = strings.length;
    strings.push(inner.replace(/''/g, "'"));
    return `__STR_${idx}__`;
  });
  const resolveVal = (token) => {
    const m = /^__STR_(\d+)__$/.exec(token.trim());
    return m ? strings[Number(m[1])] : token.trim();
  };
  const problems = [];
  const checkValue = (rawDisplay, valStr) => {
    if (/^default$/i.test(valStr.trim())) return;
    const ms = parseDurationMs(valStr);
    if (Number.isFinite(ms) && (ms === 0 || ms > budgetMs)) {
      problems.push(
        `sets statement_timeout = ${rawDisplay} (${ms === 0 ? 'disabled' : `${ms / 1000} s`}) inside an ordinary migration whose applier transaction_timeout is ${budgetMs / 1000} s - ` +
          `keep SET LOCAL statement_timeout <= '${budgetMs / 1000}s' (e.g. '8s' or '10s') so a slow statement cancels cleanly (57014) before the applier kills the connection (FATAL 25P04, incident 37a45c05).`
      );
    }
  };
  for (const stmt of tokenized.split(';')) {
    // Function/procedure/role/database-level SET statement_timeout is runtime
    // config, not an install-time session timeout.
    if (/^\s*alter\s+(?:function|procedure|role|user|database)\b/i.test(stmt)) continue;
    for (const m of stmt.matchAll(
      /\bset\s+(?:(?:local|session)\s+)?statement_timeout\s*(?:=|to)\s*(__STR_\d+__|[^\s;]+(?:\s+[a-z]+)?)/gi
    )) {
      const val = resolveVal(m[1]);
      checkValue(`'${val}'`, val);
    }
    for (const m of stmt.matchAll(/\bset_config\s*\(\s*(__STR_\d+__)\s*,\s*(__STR_\d+__)\s*,/gi)) {
      if (resolveVal(m[1]).trim().toLowerCase() === 'statement_timeout') {
        const val = resolveVal(m[2]);
        checkValue(`'${val}'`, val);
      }
    }
  }
  return problems;
}

const SQL_ALIAS_STOP_WORDS = new Set([
  'where',
  'join',
  'left',
  'right',
  'inner',
  'outer',
  'cross',
  'full',
  'natural',
  'group',
  'order',
  'limit',
  'offset',
  'having',
  'on',
  'using',
  'union',
  'except',
  'intersect',
  'set',
  'for',
  'window',
  'fetch',
]);

const BUILTIN_QUALIFIERS = new Set([
  'public',
  'smarter_private',
  'pg_catalog',
  'auth',
  'extensions',
  'new',
  'old',
]);

/**
 * Extract every CREATE [OR REPLACE] FUNCTION, PROCEDURE, and VIEW definition
 * from `sql` (with comments stripped), returning `{ kind, name, body }`.
 * Shared by correlatedHotTableSubqueries and scripts/ci/explain-migration-queries.mjs.
 */
export function extractRoutineAndViewDefinitions(sql) {
  const text = stripComments(sql);
  const defs = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (text[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(text.slice(i));
      if (m) {
        const close = text.indexOf(m[0], i + m[0].length);
        if (close >= 0) {
          i = close + m[0].length;
          continue;
        }
      }
    }
    if (/[A-Za-z_]/.test(text[i]) && (i === 0 || !/[A-Za-z_0-9$."]/.test(text[i - 1]))) {
      const rest = text.slice(i);
      const routine =
        /^create\s+(?:or\s+replace\s+)?(function|procedure)\s+([a-z_][a-z0-9_."]*)/i.exec(rest);
      if (routine) {
        const end = skipRoutineDefinition(text, i);
        const stmt = text.slice(i, end);
        // Extract the dollar-quoted body (if present) and strip inner comments.
        const bodyMatch = /\bas\s+(\$[A-Za-z_0-9]*\$)([\s\S]*?)\1/i.exec(stmt);
        const body = bodyMatch ? stripComments(bodyMatch[2]) : stmt;
        defs.push({ kind: routine[1].toLowerCase(), name: routine[2].replace(/"/g, ''), body });
        i = end;
        continue;
      }
      const view =
        /^create\s+(?:or\s+replace\s+)?(?:(?:temp|temporary)\s+)?(?:recursive\s+)?view\s+([a-z_][a-z0-9_."]*)\s*(?:\([^)]*\))?\s+as\b/i.exec(
          rest
        );
      if (view) {
        const end = skipToStatementEnd(text, i);
        const body = text
          .slice(i + view[0].length, end)
          .replace(/;\s*$/, '')
          .trim();
        defs.push({ kind: 'view', name: view[1].replace(/"/g, ''), body });
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return defs;
}

/**
 * Find correlated scalar aggregate subqueries over multi-million-row hot tables
 * inside CREATE [OR REPLACE] FUNCTION / PROCEDURE / VIEW definitions.
 *
 * Pattern caught:
 *   (SELECT COALESCE(SUM(...), 0) FROM public.bbj_contributions bc
 *     WHERE bc.pool_id = p.id AND bc.created_at >= ...)
 * Exempts unique/primary-key point lookups (`id =`, `idempotency_key =`, `hand_id =`)
 * and non-scalar subqueries (`EXISTS`, `IN`, `FROM (SELECT ...)`, `WITH ... AS (...)`).
 */
export function correlatedHotTableSubqueries(file, sql) {
  const ver = versionOf(file);
  if (ver !== null && ver < CORRELATED_HOT_SUBQUERY_CHECKED_FROM) return [];
  const hotSet = new Set(HOT_QUERY_TABLES);
  const findings = [];
  const seen = new Set();

  for (const def of extractRoutineAndViewDefinitions(sql)) {
    const body = def.body;
    const re = /\(\s*select\b/gi;
    let m;
    while ((m = re.exec(body))) {
      const before = body.slice(Math.max(0, m.index - 48), m.index);
      if (
        /(?:\b(?:exists|in|any|some|all|from|join|lateral|as|union|intersect|except|return\s+query)\s*)$/i.test(
          before
        )
      ) {
        continue;
      }
      // Scan to matching closing paren, skipping single-quoted literals.
      let depth = 0;
      let j = m.index;
      let inStr = false;
      while (j < body.length) {
        const ch = body[j];
        if (inStr) {
          if (ch === "'" && body[j + 1] === "'") {
            j += 2;
            continue;
          }
          if (ch === "'") inStr = false;
          j += 1;
          continue;
        }
        if (ch === "'") {
          inStr = true;
          j += 1;
          continue;
        }
        if (ch === '(') depth += 1;
        else if (ch === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
        j += 1;
      }
      if (depth !== 0) continue;
      const sub = body.slice(m.index + 1, j);
      if (!/\b(?:sum|count|avg|min|max|array_agg|jsonb_agg)\s*\(/i.test(sub)) continue;
      const fromMatch =
        /\bfrom\s+(?:only\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?(?:\s+(?:as\s+)?([a-z_][a-z0-9_]*))?/i.exec(
          sub
        );
      if (!fromMatch) continue;
      const primaryTable = fromMatch[1].toLowerCase();
      if (!hotSet.has(primaryTable)) continue;

      const wIdx = sub.search(/\bwhere\b/i);
      if (wIdx < 0) continue;
      const wherePart = sub.slice(wIdx);
      // Point-key unique/PK equality lookup is O(1) per row.
      if (/\b(?:[a-z_][a-z0-9_]*\.)?(?:id|idempotency_key|hand_id)\s*=/i.test(wherePart)) {
        continue;
      }

      const innerAliases = new Set(BUILTIN_QUALIFIERS);
      for (const fm of sub.matchAll(
        /\b(?:from|join)\s+(?:only\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?(?:\s+(?:as\s+)?([a-z_][a-z0-9_]*))?/gi
      )) {
        innerAliases.add(fm[1].toLowerCase());
        const al = fm[2]?.toLowerCase();
        if (al && !SQL_ALIAS_STOP_WORDS.has(al)) innerAliases.add(al);
      }

      // Remove single-quoted literals before inspecting alias.column references.
      const whereNoStrings = wherePart.replace(/'(?:[^']|'')*'/g, "''");
      const outerRefs = [
        ...new Set(
          [...whereNoStrings.matchAll(/\b([a-z_][a-z0-9_]*)\.[a-z_][a-z0-9_]*/gi)]
            .map((r) => r[1].toLowerCase())
            .filter((a) => !innerAliases.has(a))
        ),
      ];
      if (outerRefs.length === 0) continue;

      const key = `${def.name}|${primaryTable}|${outerRefs.join(',')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(
        `defines ${def.kind} ${def.name} with a correlated scalar aggregate subquery over hot table ${primaryTable} (correlating on outer alias ${outerRefs.join(', ')}) - ` +
          're-scanning a multi-million-row table per outer row blows the install/runtime budget (incident 37a45c05 / #12129). ' +
          'Pre-aggregate in a single-pass GROUP BY CTE or LEFT JOIN and verify the plan with `node scripts/ci/explain-migration-queries.mjs`.'
      );
    }
  }
  return findings;
}

const WATCHER_SWEEP_NAME_RE =
  /(?:^|_)(?:watch|watcher|scan|scanner|sweep|sweeper|prune|pruner|reconcile|reconciler|digest|backfill)(?:$|_)/i;

const LIVE_CLOCK_EXPR_RE =
  /\b(?:now|clock_timestamp|transaction_timestamp|statement_timestamp)\s*\(\s*\)|\b(?:current_timestamp|current_date|localtimestamp|localtime)\b/i;

/** Read balanced `(...)` starting at `openIdx` (skipping single-quoted strings). */
function readBalancedParens(text, openIdx) {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return { inner: text.slice(openIdx + 1, i), after: i + 1 };
    }
    i += 1;
  }
  return null;
}

/** Split comma-separated SQL call arguments at parenthesis depth 0. */
function splitTopLevelArgs(argStr) {
  const parts = [];
  let depth = 0;
  let cur = '';
  let i = 0;
  while (i < argStr.length) {
    const ch = argStr[i];
    if (ch === "'") {
      cur += ch;
      i += 1;
      while (i < argStr.length) {
        cur += argStr[i];
        if (argStr[i] === "'") {
          if (argStr[i + 1] === "'") {
            cur += argStr[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
    i += 1;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/**
 * Strip the body literal of a CREATE FUNCTION/PROCEDURE statement so only DDL
 * configuration clauses (`SET statement_timeout TO ...`) are inspected.
 */
function routineHeaderAndTrailer(stmt) {
  const dollarAs = /\bas\s+(\$[A-Za-z_0-9]*\$)/i.exec(stmt);
  if (dollarAs) {
    const tag = dollarAs[1];
    const bodyStart = dollarAs.index + dollarAs[0].length;
    const bodyEnd = stmt.indexOf(tag, bodyStart);
    if (bodyEnd >= 0) {
      return `${stmt.slice(0, dollarAs.index)} ${stmt.slice(bodyEnd + tag.length)}`;
    }
  }
  const singleAs = /\bas\s+'/i.exec(stmt);
  if (singleAs) {
    let j = singleAs.index + singleAs[0].length;
    while (j < stmt.length) {
      if (stmt[j] === "'") {
        if (stmt[j + 1] === "'") {
          j += 2;
          continue;
        }
        return `${stmt.slice(0, singleAs.index)} ${stmt.slice(j + 1)}`;
      }
      j += 1;
    }
  }
  const atomicAt = stmt.search(/\bbegin\s+atomic\b/i);
  return atomicAt >= 0 ? stmt.slice(0, atomicAt) : stmt;
}

/**
 * Collect functions/procedures defined or altered in `sql` whose own DDL
 * configuration sets `statement_timeout` above `budgetMs` (or disables it with 0).
 */
function routineDeclaredTimeouts(sql, budgetMs) {
  const text = stripComments(sql);
  const found = new Map();
  const record = (schema, name, attrs) => {
    const re = /\bset\s+statement_timeout\s*(?:=|\bto\b)\s*('(?:[^']|'')*'|[^\s;]+)/gi;
    let m;
    while ((m = re.exec(attrs))) {
      const raw = m[1].trim();
      const unquoted = raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1) : raw;
      if (/^default$/i.test(unquoted.trim())) continue;
      const ms = parseDurationMs(unquoted);
      if (Number.isFinite(ms) && (ms === 0 || ms > budgetMs)) {
        const key = `${(schema || 'public').toLowerCase()}.${name.toLowerCase()}`;
        const prev = found.get(key);
        if (!prev || ms === 0 || (prev.ms !== 0 && ms > prev.ms)) {
          found.set(key, { raw: `'${unquoted}'`, ms });
        }
      }
    }
  };

  let i = 0;
  while (i < text.length) {
    if (text[i] === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (text[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(text.slice(i));
      if (m) {
        const close = text.indexOf(m[0], i + m[0].length);
        if (close >= 0) {
          i = close + m[0].length;
          continue;
        }
      }
    }
    if (/[A-Za-z_]/.test(text[i]) && (i === 0 || !/[A-Za-z_0-9$."]/.test(text[i - 1]))) {
      const rest = text.slice(i);
      const createMatch =
        /^create\s+(?:or\s+replace\s+)?(?:function|procedure)\s+(?:("?)([a-z_][a-z0-9_]*)\1\s*\.\s*)?("?)([a-z_][a-z0-9_]*)\3\s*\(/i.exec(
          rest
        );
      if (createMatch) {
        const end = skipRoutineDefinition(text, i);
        record(createMatch[2], createMatch[4], routineHeaderAndTrailer(text.slice(i, end)));
        i = end;
        continue;
      }
      const alterMatch =
        /^alter\s+(?:function|procedure|routine)\s+(?:("?)([a-z_][a-z0-9_]*)\1\s*\.\s*)?("?)([a-z_][a-z0-9_]*)\3\b/i.exec(
          rest
        );
      if (alterMatch) {
        const end = skipToStatementEnd(text, i);
        record(alterMatch[2], alterMatch[4], text.slice(i, end));
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return found;
}

/** True when `matchIndex` sits inside a DDL signature (GRANT/REVOKE/ALTER/DROP/COMMENT/TRIGGER). */
function isDdlSignatureContext(text, matchIndex) {
  const stmtStart = text.lastIndexOf(';', matchIndex) + 1;
  const stmtBefore = text.slice(stmtStart, matchIndex);
  if (
    /^\s*(?:grant|revoke|alter|drop|comment\s+on|create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger)\b/i.test(
      stmtBefore
    )
  ) {
    return true;
  }
  if (/\b(?:function|procedure|routine)\s+(?:if\s+exists\s+)?$/i.test(stmtBefore)) return true;
  return false;
}

/**
 * True only when a live clock expression is shifted strictly into the future
 * (e.g. `clock_timestamp() + interval '1 day'`, `current_date + 7`), never a
 * negative lookback (`+ interval '-14 days'`, `+ (-1)`) or zero shift
 * (`+ interval '0 seconds'`, `+ 0`).
 */
function isPositiveFutureClockShift(arg, strings) {
  const m =
    /\b(?:(?:now|clock_timestamp|transaction_timestamp|statement_timestamp)\s*\(\s*\)|current_timestamp|current_date|localtimestamp|localtime)\s*\+\s*([\s\S]+)/i.exec(
      arg
    );
  if (!m) return false;
  const rhs = m[1].trim();
  // Reject any trailing subtraction or negative factor (e.g. `+ interval '1 day' * -14` or `- interval '30 days'`).
  if (/(?:^|[\s(*])-\s*(?:\d|\(|interval\b|make_interval\b)/i.test(rhs)) return false;
  const intervalTok =
    /^(?:interval\s+)?__STR_(\d+)__(?:\s*::\s*[a-z0-9_.\s"]+)*(?:\s*\*\s*\(?\s*([+]?\d+(?:\.\d+)?)\s*\)?)?(?:\s*::\s*[a-z0-9_.\s"]+)*\s*$/i.exec(
      rhs
    );
  if (intervalTok) {
    if (intervalTok[2] !== undefined && Number(intervalTok[2]) <= 0) return false;
    const val = (strings[Number(intervalTok[1])] ?? '').trim();
    if (!val || /(?:^|[\s,])-\s*\d|\bago\b/i.test(val)) return false;
    const nums = [...val.matchAll(/\d+(?:\.\d+)?/g)].map((n) => Number(n[0]));
    return nums.length > 0 && nums.some((n) => n > 0);
  }
  const numMatch = /^\(?\s*([+-]?\d+(?:\.\d+)?)\s*\)?(?:\s*::\s*[a-z0-9_.\s"]+)*\s*$/i.exec(rhs);
  if (numMatch) {
    return Number(numMatch[1]) > 0;
  }
  const numInterval =
    /^\(?\s*([+-]?\d+(?:\.\d+)?)\s*\)?\s*\*\s*(?:interval\s+)?__STR_(\d+)__(?:\s*::\s*[a-z0-9_.\s"]+)*\s*$/i.exec(
      rhs
    );
  if (numInterval) {
    if (Number(numInterval[1]) <= 0) return false;
    const val = (strings[Number(numInterval[2])] ?? '').trim();
    if (!val || /(?:^|[\s,])-\s*\d|\bago\b/i.test(val)) return false;
    const nums = [...val.matchAll(/\d+(?:\.\d+)?/g)].map((n) => Number(n[0]));
    return nums.length > 0 && nums.some((n) => n > 0);
  }
  const makeInterval = /^make_interval\s*\(([^)]+)\)(?:\s*::\s*[a-z0-9_.\s"]+)*\s*$/i.exec(rhs);
  if (makeInterval) {
    const body = makeInterval[1];
    if (/-\s*\d/.test(body)) return false;
    const nums = [...body.matchAll(/\d+(?:\.\d+)?/g)].map((n) => Number(n[0]));
    return nums.length > 0 && nums.some((n) => n > 0);
  }
  return false;
}

const NULL_OR_DEFAULT_ARG_RE =
  /^(?:[a-z_][a-z0-9_]*\s*(?:=>|:=)\s*)?(?:null|default)(?:\s*::\s*[a-z0-9_.\s[\]"]+)*$/i;

/**
 * Describe why an install-time call's arguments are unbounded against live
 * production data, or return null when the call passes a bounded/empty fixture.
 */
function unboundedCallReason(rawArgs, strings = []) {
  const trimmed = rawArgs.trim();
  if (trimmed === '') return 'zero arguments () (runs full live default scope)';
  const args = splitTopLevelArgs(trimmed);
  if (args.length > 0 && args.every((a) => NULL_OR_DEFAULT_ARG_RE.test(a))) {
    return 'NULL/DEFAULT-only arguments (falls back to full live default scope)';
  }
  for (const arg of args) {
    if (LIVE_CLOCK_EXPR_RE.test(arg) && !isPositiveFutureClockShift(arg, strings)) {
      return 'a live current/lookback clock argument (reads live production window)';
    }
  }
  return null;
}

/**
 * Refuse install-time calls (in DO $probe$, DO blocks, or top-level SQL) that
 * execute an unbounded live pass of either:
 *   1. any function/procedure whose own CREATE/ALTER in this file declares
 *      `SET statement_timeout` above the migration's install budget (12 s
 *      ordinary, or declared offline budget; '0' counts as over-budget), or
 *   2. any background watcher/scan/sweep/prune/reconcile/digest/backfill
 *      routine in `public` or `smarter_private` (even when defined in an
 *      earlier migration or rewritten via anchored edit).
 *
 * Bounded empty-window probes (e.g. `clock_timestamp() + interval '1 day'`,
 * `'1970-01-01'::timestamptz`, `0`, `36500`, `LIMIT 1`, or synthetic UUIDs)
 * remain allowed. Unboundable zero-arg cron watchers should instead use
 * `-- @probe-exempt: schema.fn <reason>` (scripts/ci/migration-function-probes.mjs).
 */
export function unboundedInstallTimeFunctionCalls(file, sql, alreadyReported = new Set()) {
  let budgetMs = DEFAULT_INSTALL_BUDGET_MS;
  try {
    const declared = declaredInstallBudgetSeconds(sql);
    if (declared !== null) budgetMs = declared * 1000;
  } catch {
    return [];
  }

  const highTimeouts = routineDeclaredTimeouts(sql, budgetMs);
  const { withStrings } = extractInstallExecutable(sql);
  // Preserve single-quoted literal values in placeholders so negative/zero
  // interval shifts (`now() + interval '-14 days'`) are caught without
  // matching SQL inside string literals like `cron.schedule('...', '...')`.
  const strings = [];
  const exec = withStrings.replace(/'((?:[^']|'')*)'/g, (_m, inner) => {
    const idx = strings.length;
    strings.push(inner.replace(/''/g, "'"));
    return `__STR_${idx}__`;
  });
  const callRe = /(?:(?:"?([a-z_][a-z0-9_]*)"?\s*\.\s*)|(?<![.\w"]))"?([a-z_][a-z0-9_]*)"?\s*\(/gi;
  const findings = [];
  const seen = new Set(alreadyReported);
  let m;
  while ((m = callRe.exec(exec))) {
    if (isDdlSignatureContext(exec, m.index)) continue;
    const parenIdx = m.index + m[0].length - 1;
    const balanced = readBalancedParens(exec, parenIdx);
    if (!balanced) continue;

    const explicitSchema = m[1] ? m[1].toLowerCase() : null;
    const schema = explicitSchema || 'public';
    const name = m[2].toLowerCase();
    const qn = `${schema}.${name}`;

    const timeoutSpec = highTimeouts.get(qn) ?? null;
    const isWatcherSchema =
      explicitSchema === 'public' ||
      explicitSchema === 'smarter_private' ||
      (explicitSchema === null && (name.startsWith('fn_') || name.startsWith('ca_')));
    const isWatcherName = WATCHER_SWEEP_NAME_RE.test(name) && isWatcherSchema;
    if (!timeoutSpec && !isWatcherName) continue;

    const whyUnbounded = unboundedCallReason(balanced.inner, strings);
    if (!whyUnbounded) continue;
    if (seen.has(qn)) continue;
    seen.add(qn);

    if (timeoutSpec) {
      const desc = timeoutSpec.ms === 0 ? 'disabled' : `${timeoutSpec.ms / 1000} s`;
      findings.push(
        `calls ${qn}(...) at install time with ${whyUnbounded}, while its own definition declares SET statement_timeout = ${timeoutSpec.raw} (${desc} > ${budgetMs / 1000} s install budget) - ` +
          'executing an over-budget routine without an empty/bounded fixture risks killing the install transaction on production (PR #12217 / run 46054847104). ' +
          `Pass a provably empty fixture argument (e.g. clock_timestamp() + interval '1 day', '1970-01-01'::timestamptz, 0, or LIMIT 1) or exempt it with -- @probe-exempt: ${qn} <reason >= 20 chars> (scripts/ci/migration-function-probes.mjs).`
      );
    } else {
      findings.push(
        `calls background watcher/sweep routine ${qn}(...) at install time with ${whyUnbounded} - ` +
          `running a live multi-table cron watcher/sweep inside a ${budgetMs / 1000} s migration transaction risks timing out cold on production (PR #12217 / run 46054847104). ` +
          `Pass a provably empty fixture argument or exempt it with -- @probe-exempt: ${qn} <reason >= 20 chars> (scripts/ci/migration-function-probes.mjs).`
      );
    }
  }
  return findings;
}

/**
 * Migrations at or after this version (and synthetic non-dated test files)
 * must not insert into `public.operational_alert_events` AND directly call
 * `reliability_ingest_alert(...)` in the same install-time block (PR #12325 /
 * run 46134399527 / incident 37a45c05 alert 450013).
 */
export const ALERT_TRIGGER_DOUBLE_INGEST_CHECKED_FROM = '20261128170000';

/**
 * Refuse install-time SQL (DO $probe$ or top-level statements) that BOTH
 * inserts into `public.operational_alert_events` AND directly invokes
 * `reliability_ingest_alert(...)`. Production's AFTER INSERT trigger on
 * `operational_alert_events` already ingests `(id, delivery_count, status)`
 * into `smarter_private.reliability_observations`, so the subsequent direct
 * `reliability_ingest_alert(...)` call hits `ON CONFLICT DO NOTHING` and
 * returns NULL (PR #12325 / run 46134399527 / incident 37a45c05).
 */
export function operationalAlertTriggerDoubleIngest(file, sql) {
  const version = versionOf(file);
  if (version !== null && version < ALERT_TRIGGER_DOUBLE_INGEST_CHECKED_FROM) return [];
  const text = installExecutedText(sql);
  const insertsAlertEvent =
    /\binsert\s+into\s+(?:(?:"?public"?\s*\.\s*)?"?operational_alert_events"?)\b/i.test(text);
  if (!insertsAlertEvent) return [];

  const ingestRe =
    /(?:(?:"?smarter_private"?\s*\.\s*)|(?<![.\w"]))"?reliability_ingest_alert"?\s*\(/gi;
  let m;
  while ((m = ingestRe.exec(text))) {
    if (isDdlSignatureContext(text, m.index)) continue;
    return [
      'install-time SQL both inserts into public.operational_alert_events and calls smarter_private.reliability_ingest_alert(...) - ' +
        "production's AFTER INSERT trigger on operational_alert_events already ingests (id, delivery_count, status) into reliability_observations, " +
        'causing the direct reliability_ingest_alert(...) call to hit ON CONFLICT DO NOTHING and return NULL (PR #12325 / run 46134399527 / incident 37a45c05). ' +
        'Call smarter_private.reliability_ingest_alert(...) directly with a synthetic negative id and isolated context.scope_id instead.',
    ];
  }
  return [];
}

const THIRTY_MILLION_TABLE_SET = new Set(THIRTY_MILLION_ROW_TABLES);

const THIRTY_MILLION_INDEXED_KEYS = Object.freeze([
  'id',
  'hand_id',
  'table_id',
  'club_id',
  'tournament_id',
  'user_id',
  'from_user_id',
  'to_user_id',
  'from_entity_id',
  'to_entity_id',
  'idempotency_key',
  'op_id',
]);

const THIRTY_MILLION_KEY_RE_SRC = THIRTY_MILLION_INDEXED_KEYS.join('|');

const DDL_ARM_PREFIX_RE =
  /^\s*(?:create|alter|drop|grant|revoke|comment|analyze|vacuum|lock|truncate|reindex|cluster|security\s+label|begin|commit|rollback|set|reset|do\b|declare\b|end\b|raise\b|return\b(?!\s+query\b)|if\b|elsif\b|else\b|exception\b)/i;

function tokenizeLiterals(rawSql) {
  const cleaned = stripComments(rawSql);
  const strings = [];
  let out = '';
  let i = 0;
  while (i < cleaned.length) {
    if (cleaned[i] === "'") {
      let j = i + 1;
      let inner = '';
      while (j < cleaned.length) {
        if (cleaned[j] === "'") {
          if (cleaned[j + 1] === "'") {
            inner += "'";
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        inner += cleaned[j++];
      }
      const idx = strings.push(inner) - 1;
      out += `__STR_${idx}__`;
      i = j;
      continue;
    }
    if (cleaned[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(cleaned.slice(i));
      if (m) {
        const close = cleaned.indexOf(m[0], i + m[0].length);
        if (close >= 0) {
          const inner = cleaned.slice(i + m[0].length, close);
          const idx = strings.push(inner) - 1;
          out += `__STR_${idx}__`;
          i = close + m[0].length;
          continue;
        }
      }
    }
    out += cleaned[i++];
  }
  return { tokenized: out, strings };
}

/**
 * Recursively extract subquery scopes `(SELECT ...)` / `(WITH ...)` so outer
 * WHERE/LIMIT clauses never mask inner unbounded subqueries, while recording
 * whether the subquery is directly guarded by `EXISTS (...)`.
 */
function collectDecomposedQueryScopes(tokenized, isExists = false, out = []) {
  let collapsed = '';
  let i = 0;
  while (i < tokenized.length) {
    if (tokenized[i] === '(') {
      let depth = 1;
      let j = i + 1;
      while (j < tokenized.length && depth > 0) {
        if (tokenized[j] === '(') depth += 1;
        else if (tokenized[j] === ')') depth -= 1;
        j += 1;
      }
      if (depth === 0) {
        const inner = tokenized.slice(i + 1, j - 1);
        const before = collapsed.slice(Math.max(0, collapsed.length - 40));
        const subIsExists = /\bexists\s*$/i.test(before);
        if (/^\s*(?:select|with)\b/i.test(inner)) {
          collectDecomposedQueryScopes(inner, subIsExists, out);
          collapsed += '(__SUBQ__)';
        } else {
          const innerCollapsed = collectDecomposedQueryScopes(inner, false, out);
          collapsed += `(${innerCollapsed})`;
        }
        i = j;
        continue;
      }
    }
    collapsed += tokenized[i++];
  }
  for (const stmt of collapsed.split(';')) {
    // Strip leading `RETURN QUERY` or `IF` / `PERFORM` wrappers so query arms are inspectable.
    let norm = stmt.trim();
    if (!norm) continue;
    norm = norm.replace(/^\s*return\s+query\s+/i, '');
    // Split set-operation arms at depth 0 (`UNION [ALL]`, `INTERSECT`, `EXCEPT`).
    for (const arm of splitTopLevelKeyword(norm, /\b(?:union(?:\s+all)?|intersect|except)\b/gi)) {
      const trimmed = arm.trim();
      if (trimmed) out.push({ text: trimmed, isExists });
    }
  }
  return collapsed;
}

function splitTopLevelKeyword(text, keywordRe) {
  const parts = [];
  let depth = 0;
  let last = 0;
  const re = new RegExp(
    keywordRe.source,
    keywordRe.flags.includes('g') ? keywordRe.flags : `${keywordRe.flags}g`
  );
  const parenDepthAt = (pos) => {
    let d = 0;
    for (let k = 0; k < pos; k += 1) {
      if (text[k] === '(') d += 1;
      else if (text[k] === ')') d = Math.max(0, d - 1);
    }
    return d;
  };
  let m;
  while ((m = re.exec(text))) {
    if (parenDepthAt(m.index) === 0) {
      parts.push(text.slice(last, m.index));
      last = m.index + m[0].length;
    }
  }
  parts.push(text.slice(last));
  return parts;
}

const RELATION_STOP_ALIASES = new Set([
  ...SQL_ALIAS_STOP_WORDS,
  'only',
  'returning',
  'values',
  'into',
  'as',
]);

function extractThirtyMillionBindings(arm) {
  const bindings = [];
  const allRelations = [];
  const relRe =
    /\b(from|(?:(?:inner|left|right|full|cross)\s+(?:outer\s+)?)?join|update|delete\s+from)\s+(lateral\s+)?(?:only\s+)?(?:(?:"?([a-z_][a-z0-9_]*)"?)\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?(?!\s*\()(?:\s+(?:as\s+)?([a-z_][a-z0-9_]*))?/gi;
  let m;
  while ((m = relRe.exec(arm))) {
    const kw = m[1].replace(/\s+/g, ' ').toLowerCase();
    const isLateral = Boolean(m[2]);
    const schema = m[3] ? m[3].toLowerCase() : null;
    const table = m[4].toLowerCase();
    const rawAlias = m[5] ? m[5].toLowerCase() : null;
    const alias = rawAlias && !RELATION_STOP_ALIASES.has(rawAlias) ? rawAlias : null;
    const entry = {
      kw,
      isLateral,
      schema,
      table,
      alias,
      index: m.index,
      end: m.index + m[0].length,
    };
    allRelations.push(entry);
    if ((schema === null || schema === 'public') && THIRTY_MILLION_TABLE_SET.has(table)) {
      bindings.push(entry);
    }
  }
  // Also check comma-joined relations inside FROM clause (`FROM a, public.chip_ledger l`).
  const fromClauseMatch =
    /\bfrom\s+([\s\S]+?)(?=\b(?:where|group\s+by|having|window|order\s+by|limit|offset|fetch|for\s+(?:update|share|no\s+key|key\s+share)|returning)\b|$)/i.exec(
      arm
    );
  if (fromClauseMatch && fromClauseMatch[1].includes(',')) {
    const items = splitTopLevelKeyword(
      fromClauseMatch[1].split(
        /\b(?:inner|left|right|full|cross|natural)?\s*(?:outer\s+)?join\b/i
      )[0],
      /,/g
    );
    items.slice(1).forEach((piece) => {
      const cm =
        /^\s*(?:only\s+)?(?:(?:"?([a-z_][a-z0-9_]*)"?)\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?(?!\s*\()(?:\s+(?:as\s+)?([a-z_][a-z0-9_]*))?/i.exec(
          piece
        );
      if (!cm) return;
      const schema = cm[1] ? cm[1].toLowerCase() : null;
      const table = cm[2].toLowerCase();
      const rawAlias = cm[3] ? cm[3].toLowerCase() : null;
      const alias = rawAlias && !RELATION_STOP_ALIASES.has(rawAlias) ? rawAlias : null;
      const entry = {
        kw: 'comma_from',
        isLateral: false,
        schema,
        table,
        alias,
        index: fromClauseMatch.index,
        end: fromClauseMatch.index + fromClauseMatch[0].length,
      };
      allRelations.push(entry);
      if ((schema === null || schema === 'public') && THIRTY_MILLION_TABLE_SET.has(table)) {
        bindings.push(entry);
      }
    });
  }
  return { bindings, allRelations };
}

function hasLeadingWildcardOrRegexOnBinding(predicate, binding, allRelations, strings) {
  const nonThirtyAliases = new Set(
    allRelations
      .filter(
        (r) =>
          !((r.schema === null || r.schema === 'public') && THIRTY_MILLION_TABLE_SET.has(r.table))
      )
      .flatMap((r) => [r.table, ...(r.alias ? [r.alias] : [])])
  );

  // 1. Leading-wildcard [I]LIKE '__STR_k__' where strings[k] starts with '%'
  const likeRe =
    /(?:([a-z_][a-z0-9_]*)\s*\.\s*[a-z_][a-z0-9_]*|[a-z_][a-z0-9_]*|\))\s*(?:::\s*[a-z0-9_[\]]+\s*)*(?:not\s+)?i?like\s+__STR_(\d+)__/gi;
  let m;
  while ((m = likeRe.exec(predicate))) {
    const qual = m[1] ? m[1].toLowerCase() : null;
    if (qual && nonThirtyAliases.has(qual) && qual !== binding.alias && qual !== binding.table) {
      continue;
    }
    const lit = strings[Number(m[2])] ?? '';
    if (lit.startsWith('%')) return `leading-wildcard LIKE/ILIKE ('${lit.slice(0, 24)}')`;
  }

  // 2. Regex operator `~` / `~*` / `!~` / `!~*`
  const regexRe =
    /(?:([a-z_][a-z0-9_]*)\s*\.\s*[a-z_][a-z0-9_]*|[a-z_][a-z0-9_]*|\))\s*(?:::\s*[a-z0-9_[\]]+\s*)*(?:!\s*)?~\*?(?![=~])\s*(?:__STR_\d+__|[a-z_(])/gi;
  while ((m = regexRe.exec(predicate))) {
    const qual = m[1] ? m[1].toLowerCase() : null;
    if (qual && nonThirtyAliases.has(qual) && qual !== binding.alias && qual !== binding.table) {
      continue;
    }
    return 'regex match (~ / ~*)';
  }
  return null;
}

function branchHasIndexedKeyEquality(branch, binding) {
  const names = [binding.table, ...(binding.alias ? [binding.alias] : [])].map((n) =>
    n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  );
  const qualSrc = `(?:(?:${names.join('|')})\\s*\\.\\s*|(?<![.\\w"]))`;
  const lhsEqRe = new RegExp(
    `${qualSrc}"?(${THIRTY_MILLION_KEY_RE_SRC})"?\\s*(?:::\\s*[a-z0-9_[\\]]+\\s*)*=\\s*(?!=)([^;,)]+)`,
    'gi'
  );
  let m;
  while ((m = lhsEqRe.exec(branch))) {
    const key = m[1].toLowerCase();
    const rhs = m[2].trim();
    // Reject self-tautology `id = id` or `l.id = l.id`.
    if (new RegExp(`^(?:(?:${names.join('|')})\\s*\\.\\s*)?"?${key}"?\\b`, 'i').test(rhs)) {
      continue;
    }
    return true;
  }
  const rhsEqRe = new RegExp(
    `([^=<>!;,(]+)(?<![<>!])=\\s*${qualSrc}"?(${THIRTY_MILLION_KEY_RE_SRC})"?\\b`,
    'gi'
  );
  while ((m = rhsEqRe.exec(branch))) {
    const lhs = m[1].trim();
    const key = m[2].toLowerCase();
    if (!lhs || new RegExp(`(?:^|\\.)"?${key}"?\\s*$`, 'i').test(lhs)) continue;
    return true;
  }
  const inRe = new RegExp(
    `${qualSrc}"?(${THIRTY_MILLION_KEY_RE_SRC})"?\\s*(?:::\\s*[a-z0-9_[\\]]+\\s*)*\\bin\\s*\\(`,
    'i'
  );
  return inRe.test(branch);
}

/**
 * Enforce 30M+-row table cardinality safeguards from
 * THIRTY_MILLION_CARDINALITY_CHECKED_FROM on (and for synthetic test names):
 *   1. Non-lateral CROSS JOIN or JOIN ... ON true / ON 1=1 on any 30M+ table.
 *   2. Unfiltered SELECT / UPDATE / DELETE on any 30M+ table with no WHERE
 *      clause, no equi-JOIN, and no LIMIT (exempting EXISTS (SELECT 1 ...) and DDL).
 *   3. Leading-wildcard [I]LIKE '%...' or regex ~ / ~* on a 30M+ table without
 *      an indexed key equality in the same WHERE scope.
 */
export function unboundedThirtyMillionTableQueries(file, sql) {
  const ver = versionOf(file);
  if (ver !== null && ver < THIRTY_MILLION_CARDINALITY_CHECKED_FROM) return [];

  const { withStrings, doBlocks } = extractInstallExecutable(sql);
  const regions = [
    { label: 'install-time SQL', text: withStrings },
    ...doBlocks.map((b) => ({ label: 'DO block', text: b.body })),
    ...extractRoutineAndViewDefinitions(sql).map((d) => ({
      label: `${d.kind} ${d.name}`,
      text: d.body,
    })),
    ...String(sql)
      .split('\n')
      .filter((line) => line.startsWith('-- @live-proof:'))
      .map((line) => ({ label: '@live-proof', text: line.slice('-- @live-proof:'.length) })),
  ];

  const findings = [];
  const seen = new Set();
  const report = (key, message) => {
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(message);
  };

  for (const region of regions) {
    const { tokenized, strings } = tokenizeLiterals(region.text);
    const scopes = [];
    collectDecomposedQueryScopes(tokenized, false, scopes);

    for (const { text: arm, isExists } of scopes) {
      if (DDL_ARM_PREFIX_RE.test(arm)) continue;
      const { bindings, allRelations } = extractThirtyMillionBindings(arm);
      if (bindings.length === 0) continue;

      const whereMatch =
        /\bwhere\s+([\s\S]+?)(?=\b(?:group\s+by|having|window|order\s+by|limit|offset|fetch\s+(?:first|next)|for\s+(?:update|no\s+key\s+update|share|key\s+share)|returning)\b|$)/i.exec(
          arm
        );
      const whereClause = whereMatch ? whereMatch[1].trim() : '';
      const hasNonTautologyWhere =
        Boolean(whereClause) && !/^\(*\s*(?:true|1\s*=\s*1)\s*\)*$/i.test(whereClause);
      const hasLimit =
        /\blimit\s+(?!null\b|all\b)\S+/i.test(arm) || /\bfetch\s+(?:first|next)\b/i.test(arm);

      for (const binding of bindings) {
        const tbl = binding.table;

        // 1. Non-lateral CROSS JOIN or JOIN ... ON true / ON 1=1
        const directCrossJoin = binding.kw === 'cross join' && !binding.isLateral;
        const afterBinding = arm.slice(binding.end);
        const leadingCrossJoinOut =
          binding.kw === 'from' &&
          /^\s*cross\s+join\s+(?!lateral\b)(?:only\s+)?(?:"?[a-z_][a-z0-9_]*"?\s*\.\s*)?"?[a-z_][a-z0-9_]*"?(?!\s*\()/i.test(
            afterBinding
          );
        const onTautologyToThis =
          binding.kw.endsWith('join') &&
          !binding.isLateral &&
          /^\s*on\s+\(*\s*(?:true|1\s*=\s*1)\s*\)*\s*(?:$|\b(?:where|join|left|right|inner|full|cross|group|order|limit|offset|fetch|having|for|returning)\b)/i.test(
            afterBinding
          );
        const onTautologyFromThis =
          binding.kw === 'from' &&
          /^\s*(?:(?:inner|left|right|full)\s+(?:outer\s+)?)?join\s+(?!lateral\b)(?:only\s+)?(?:"?[a-z_][a-z0-9_]*"?\s*\.\s*)?"?[a-z_][a-z0-9_]*"?(?:\s+(?:as\s+)?[a-z_][a-z0-9_]*)?\s+on\s+\(*\s*(?:true|1\s*=\s*1)\s*\)*\s*(?:$|\b(?:where|join|left|right|inner|full|cross|group|order|limit|offset|fetch|having|for|returning)\b)/i.test(
            afterBinding
          );
        const unconditionalCommaJoin =
          (binding.kw === 'comma_from' ||
            (binding.kw === 'from' && allRelations.some((r) => r.kw === 'comma_from'))) &&
          !hasNonTautologyWhere;

        if (
          directCrossJoin ||
          leadingCrossJoinOut ||
          onTautologyToThis ||
          onTautologyFromThis ||
          unconditionalCommaJoin
        ) {
          report(
            `cross|${tbl}`,
            `runs a non-lateral CROSS JOIN or JOIN ... ON true/1=1 on 30M+-row table public.${tbl} (${region.label}) - ` +
              'Cartesian joins on 30M+-row tables blow the install and runtime budgets. Join on an indexed equality key or use LATERAL on a bounded rowset.'
          );
          continue;
        }

        // 2. Unfiltered SELECT / UPDATE / DELETE without WHERE, equi-JOIN, or LIMIT
        const isDmlOrSelect = /^\s*(?:select|perform|update|delete)\b/i.test(arm);
        if (isDmlOrSelect && !(isExists && /^\s*select\b/i.test(arm))) {
          const hasEquiJoin =
            allRelations.some(
              (r) => r.kw.endsWith('join') && r.kw !== 'cross join' && !r.isLateral
            ) &&
            /\bjoin\b(?!\s+lateral\b)[\s\S]*?(?:\bon\s+(?![\s(]*(?:true|1\s*=\s*1)\b)[^;]*?(?<![<>!])=(?!=)|\busing\s*\()/i.test(
              arm
            );
          if (!hasNonTautologyWhere && !hasEquiJoin && !hasLimit) {
            report(
              `unfiltered|${tbl}`,
              `runs an unfiltered SELECT/UPDATE/DELETE on 30M+-row table public.${tbl} (${region.label}) with no WHERE clause, no equi-JOIN, and no LIMIT - ` +
                'full-table scans/mutations on 30M+-row tables exceed the 12 s install budget. Bound by an indexed key in WHERE, an equi-JOIN, or an explicit LIMIT.'
            );
          }
        }

        // 3. Leading-wildcard [I]LIKE '%...' or regex ~ / ~* without indexed key equality in same WHERE scope
        const joinOnMatch = binding.kw.endsWith('join')
          ? /^\s*on\s+([\s\S]+?)(?=\b(?:where|(?:inner|left|right|full|cross)\s+(?:outer\s+)?join|join|group\s+by|having|order\s+by|limit|offset|fetch|for|returning)\b|$)/i.exec(
              afterBinding
            )
          : null;
        const predicatesToCheck = [
          ...(whereClause ? [whereClause] : []),
          ...(joinOnMatch ? [joinOnMatch[1].trim()] : []),
        ];
        for (const pred of predicatesToCheck) {
          for (const branch of splitTopLevelKeyword(pred, /\bor\b/gi)) {
            const patternHit = hasLeadingWildcardOrRegexOnBinding(
              branch,
              binding,
              allRelations,
              strings
            );
            if (!patternHit) continue;
            if (!branchHasIndexedKeyEquality(branch, binding)) {
              report(
                `pattern|${tbl}|${patternHit}`,
                `uses ${patternHit} on 30M+-row table public.${tbl} (${region.label}) without an indexed key equality (${THIRTY_MILLION_INDEXED_KEYS.join(', ')}) in the same WHERE scope - ` +
                  'unindexed pattern scans across 30M+ rows time out in production. Constrain the same WHERE scope with an indexed key equality (= or IN).'
              );
            }
          }
        }
      }
    }
  }

  return findings;
}

/** True when this file is judged by migrationCostRisks. */
export const isCostChecked = (file) => String(file).slice(0, 14) >= COST_CHECKED_FROM;
