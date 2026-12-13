/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  EVERY LIGHTNING LEGALITY REFUSAL IS CLASSIFIED (Wave 1, 2026-12-13)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Mechanical exhaustiveness law over the newest definition of
 * `public.fn_lightning_player_legality`:
 *
 * Every `WHEN ... THEN '<CODE>'` arm in its `CASE` block MUST belong to
 * strictly one of three audited disjoint sets:
 *
 *   1. TRANSIENT_OR_BOUNDED — structural, cluster-wide, in-hand, cashout, or
 *      already-departed states that either self-resolve quickly or legitimately
 *      end dealing.
 *   2. BLIND_OFF_EXEMPT — non-compliance gates that MUST allow a confirmed
 *      blind-off (`fn_lightning_hands_owed(f.pool_session_id, true) > 0`) to
 *      finish its Hit-and-Run / Big Win obligation. Every arm in this set is
 *      mechanically asserted to carry a `fn_lightning_hands_owed` guard.
 *   3. TERMINAL_WITH_WAIVER — compliance gates (`RG_EXCLUDED`, `RESTRICTED`)
 *      that MUST keep refusing deals AND MUST be handled + waived on the
 *      record by BOTH `fn_lightning_reap_expired_disconnects` and
 *      `fn_lightning_blind_off_waive` (plus `fn_cash_session_set_blind_off`
 *      and Classic Cash `fn_cash_session_evaluate`).
 *
 * Any future PR that introduces a new refusal code without classifying and
 * wiring its blind-off or waiver behavior fails CI immediately.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyChangedPaths } from '../scripts/ci/classify-ci-changes.mjs';
import { migrationFiles, migrationNames } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const ALL_MIGRATIONS = migrationFiles(migrationNames());

const WAVE1_VERSION = '20261213053925';
const WAVE1_PATH =
  'supabase/migrations/20261213053925_lightning_legality_blind_off_alerts_and_lobby_status.sql';
const WAVE1_SQL = read(WAVE1_PATH);

function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    if (sql[i] === "'") {
      out += sql[i++];
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            out += sql[i + 1];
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
    if (sql[i] === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      continue;
    }
    if (sql[i] === '/' && sql[i + 1] === '*') {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          if (sql[i] === '\n') out += '\n';
          i += 1;
        }
      }
      continue;
    }
    out += sql[i++];
  }
  return out;
}

function applyAnchoredPatches(
  sql: string,
  qualifiedName: string,
  currentBody: string,
  fileName: string
): { body: string; applied: boolean } {
  const clean = stripSqlComments(sql);
  const escaped = qualifiedName.replace('.', '\\.');
  const doRe = /DO\s+\$([a-zA-Z0-9_]*)\$([\s\S]*?)\$\1\$\s*;/gi;
  const sigRe = new RegExp(`'${escaped}\\s*\\([^']*\\)'\\s*::\\s*regprocedure`, 'i');
  const bareSigRe = new RegExp(`'${escaped}\\s*\\([^']*\\)'`, 'i');
  let body = currentBody;
  let applied = false;

  for (const match of clean.matchAll(doRe)) {
    const block = match[2];
    const touchesTarget = sigRe.test(block) || bareSigRe.test(block);
    if (!touchesTarget || !/\bpg_get_functiondef\b/i.test(block) || !/\bEXECUTE\b/i.test(block)) {
      continue;
    }
    // Distinguish a real in-place rewrite of this target from a read-only md5(pg_get_functiondef(...))
    // pin inside a DO block that rewrites a different function.
    const withoutMd5Pins = block.replace(
      /\bmd5\s*\(\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*[^)]*\)\s*\)/gi,
      ''
    );
    if (!sigRe.test(withoutMd5Pins) && !bareSigRe.test(withoutMd5Pins)) {
      continue;
    }

    const olds = new Map<string, string>();
    const news = new Map<string, string>();
    const varRe =
      /\b(v_(?:old|new|o\d+|n\d+))\s+(?:constant\s+)?text\s*:=\s*\$([a-zA-Z0-9_]*)\$([\s\S]*?)\$\2\$\s*;/gi;
    for (const vm of block.matchAll(varRe)) {
      const name = vm[1].toLowerCase();
      const val = vm[3];
      if (name === 'v_old') olds.set('', val);
      else if (name === 'v_new') news.set('', val);
      else if (name.startsWith('v_o')) olds.set(name.slice(3), val);
      else if (name.startsWith('v_n')) news.set(name.slice(3), val);
    }

    let appliedInBlock = false;
    for (const [key, oldText] of olds.entries()) {
      const newText = news.get(key);
      if (newText === undefined) continue;
      if (!body.includes(oldText)) {
        throw new Error(
          `Anchored patch for ${qualifiedName} in ${fileName} (key=${key || 'default'}) did not match reconstructed body`
        );
      }
      body = body.replace(oldText, newText);
      applied = true;
      appliedInBlock = true;
    }

    if (!appliedInBlock) {
      throw new Error(
        `Unrecognized DO in-place patch touching ${qualifiedName} in ${fileName}: fail-closed (update anchored patch parser or use CREATE OR REPLACE FUNCTION)`
      );
    }
  }
  return { body, applied };
}

const WAVE1_PREIMAGES_SQL = read('scripts/qualification/lightning-blind-off/wave1-preimages.sql');

function latestFunctionBody(qualifiedName: string): { file: string; body: string } {
  const escaped = qualifiedName.replace('.', '\\.');
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${escaped}\\s*\\([\\s\\S]*?\\bAS\\s+\\$([a-zA-Z0-9_]*)\\$([\\s\\S]*?)\\$\\1\\$`,
    'gi'
  );
  // First locate the latest migration containing CREATE [OR REPLACE] FUNCTION for this target
  // (comment-stripped so commented-out definitions never spoof or mis-anchor the search).
  let lastCreateIdx = -1;
  let found: { file: string; body: string } | null = null;
  let tailAfterCreate = '';
  for (let i = 0; i < ALL_MIGRATIONS.length; i += 1) {
    const m = ALL_MIGRATIONS[i];
    const cleanSql = stripSqlComments(m.sql);
    for (const match of cleanSql.matchAll(re)) {
      lastCreateIdx = i;
      found = { file: m.name, body: match[2] };
      tailAfterCreate = cleanSql.slice((match.index ?? 0) + match[0].length);
    }
  }
  if (!found || lastCreateIdx < 0) {
    throw new Error(`No CREATE FUNCTION definition found for ${qualifiedName}`);
  }
  // If the last full CREATE FUNCTION predates Wave 1 and Wave 1's MD5-verified pre-image snapshot
  // carries this function (e.g. fn_cash_game_lobby, patched in-place by Wave 1), seed from that
  // verified pre-image and strictly apply every migration >= WAVE1_VERSION fail-closed.
  const latestCreateVersion = found.file.slice(0, 14);
  if (latestCreateVersion < WAVE1_VERSION) {
    const cleanPreimages = stripSqlComments(WAVE1_PREIMAGES_SQL);
    let preimageBody: string | null = null;
    for (const match of cleanPreimages.matchAll(re)) {
      preimageBody = match[2];
    }
    if (preimageBody !== null) {
      found = { file: 'wave1-preimages.sql', body: preimageBody };
      const wave1Idx = ALL_MIGRATIONS.findIndex((m) => m.name.slice(0, 14) >= WAVE1_VERSION);
      if (wave1Idx >= 0) {
        for (let i = wave1Idx; i < ALL_MIGRATIONS.length; i += 1) {
          const m = ALL_MIGRATIONS[i];
          const patched = applyAnchoredPatches(m.sql, qualifiedName, found.body, m.name);
          if (patched.applied) {
            found = { file: m.name, body: patched.body };
          }
        }
      }
      return found;
    }
  }
  // Apply any anchored DO patch in the tail of that file and every subsequent migration, failing closed on unrecognized patches.
  const sameFilePatch = applyAnchoredPatches(
    tailAfterCreate,
    qualifiedName,
    found.body,
    found.file
  );
  if (sameFilePatch.applied) {
    found = { file: found.file, body: sameFilePatch.body };
  }
  for (let i = lastCreateIdx + 1; i < ALL_MIGRATIONS.length; i += 1) {
    const m = ALL_MIGRATIONS[i];
    const patched = applyAnchoredPatches(m.sql, qualifiedName, found.body, m.name);
    if (patched.applied) {
      found = { file: m.name, body: patched.body };
    }
  }
  return found;
}

const TRANSIENT_OR_BOUNDED = new Set([
  'CLUSTER_NOT_LIGHTNING',
  'CLUSTER_FROZEN',
  'LIGHTNING_DISABLED',
  'PLATFORM_FROZEN',
  'WRONG_EPOCH',
  'SESSION_CLOSED',
  'POOL_SESSION_NOT_ACTIVE',
  'CASHOUT_PENDING',
  'ANCHOR_LEFT',
  'TOP_UP_PENDING',
  'NO_STACK',
  'ALREADY_RESERVED',
  'IN_HAND',
  'SLOT_NOT_OPEN',
]);

const BLIND_OFF_EXEMPT = new Set([
  'SITTING_OUT',
  'DISCONNECTED',
  'CASH_HOURLY_CAP_DRAIN',
  'LIGHTNING_JOINS_DISABLED',
  'STOP_REQUESTED',
  'MULTI_TABLE_LIMIT',
]);

const TERMINAL_WITH_WAIVER = new Set(['RESTRICTED', 'RG_EXCLUDED']);

interface ParsedCaseArm {
  condition: string;
  code: string;
}

function parseLegalityCaseArms(body: string): ParsedCaseArm[] {
  const clean = stripSqlComments(body);
  const cteStart = clean.search(/\bc\s+AS\s+MATERIALIZED\s*\(/i);
  expect(cteStart, 'c AS MATERIALIZED CTE missing').toBeGreaterThan(-1);
  const caseRel = clean.slice(cteStart).search(/\bCASE\b/i);
  expect(caseRel, 'CASE block inside c CTE missing').toBeGreaterThan(-1);
  const caseStart = cteStart + caseRel;
  const caseEndRel = clean.slice(caseStart).search(/\bEND\s+AS\s+code\b/i);
  expect(caseEndRel, 'END AS code missing').toBeGreaterThan(0);
  const caseEnd = caseStart + caseEndRel;
  const caseBlock = clean.slice(caseStart + 'CASE'.length, caseEnd);

  // Reject nested CASE expressions inside the legality refusal CASE block.
  expect(caseBlock, 'nested CASE inside legality refusal CASE block is forbidden').not.toMatch(
    /\bCASE\b/i
  );

  // Reject any non-NULL ELSE fallback that could emit an unclassified code.
  const elseMatches = [...caseBlock.matchAll(/\bELSE\b\s+([^\s;,)]+)/gi)];
  for (const em of elseMatches) {
    expect(em[1].toUpperCase(), `legality CASE ELSE clause must be NULL, got ${em[1]}`).toBe(
      'NULL'
    );
  }

  const arms: ParsedCaseArm[] = [];
  const armRe = /\bWHEN\s+([\s\S]*?)\s+THEN\s+'([^']*)'/gi;
  for (const m of caseBlock.matchAll(armRe)) {
    const code = m[2];
    expect(code, `legality refusal code '${code}' must be uppercase [A-Z0-9_]+`).toMatch(
      /^[A-Z0-9_]+$/
    );
    arms.push({ condition: m[1].trim(), code });
  }
  const totalWhenCount = (caseBlock.match(/\bWHEN\b/gi) ?? []).length;
  expect(
    arms.length,
    'every WHEN arm in legality CASE block must emit a single-quoted refusal code literal'
  ).toBe(totalWhenCount);
  return arms;
}

describe('Every Lightning legality refusal code is exhaustively classified and wired', () => {
  it('the three classification sets are strictly disjoint', () => {
    for (const c of TRANSIENT_OR_BOUNDED) {
      expect(
        BLIND_OFF_EXEMPT.has(c),
        `${c} in both TRANSIENT_OR_BOUNDED and BLIND_OFF_EXEMPT`
      ).toBe(false);
      expect(
        TERMINAL_WITH_WAIVER.has(c),
        `${c} in both TRANSIENT_OR_BOUNDED and TERMINAL_WITH_WAIVER`
      ).toBe(false);
    }
    for (const c of BLIND_OFF_EXEMPT) {
      expect(
        TERMINAL_WITH_WAIVER.has(c),
        `${c} in both BLIND_OFF_EXEMPT and TERMINAL_WITH_WAIVER`
      ).toBe(false);
    }
  });

  it('every WHEN ... THEN refusal code in the latest fn_lightning_player_legality belongs to one audited set', () => {
    const latest = latestFunctionBody('public.fn_lightning_player_legality');
    const arms = parseLegalityCaseArms(latest.body);
    expect(arms.length, `${latest.file} parsed zero CASE arms`).toBeGreaterThanOrEqual(22);

    const parsedCodes = new Set(arms.map((a) => a.code));
    const expectedAll = new Set([
      ...TRANSIENT_OR_BOUNDED,
      ...BLIND_OFF_EXEMPT,
      ...TERMINAL_WITH_WAIVER,
    ]);

    const unclassified = [...parsedCodes].filter((c) => !expectedAll.has(c));
    expect(
      unclassified,
      `${latest.file} introduced unclassified legality refusal code(s): ${unclassified.join(', ')}`
    ).toEqual([]);

    const obsolete = [...expectedAll].filter((c) => !parsedCodes.has(c));
    expect(
      obsolete,
      `${latest.file} dropped expected legality refusal code(s): ${obsolete.join(', ')}`
    ).toEqual([]);
  });

  it('every BLIND_OFF_EXEMPT refusal arm mechanically carries a fn_lightning_hands_owed guard', () => {
    const latest = latestFunctionBody('public.fn_lightning_player_legality');
    const arms = parseLegalityCaseArms(latest.body);

    for (const code of BLIND_OFF_EXEMPT) {
      const matching = arms.filter((a) => a.code === code);
      expect(matching.length, `${latest.file} missing arm for ${code}`).toBeGreaterThan(0);
      for (const arm of matching) {
        expect(
          arm.condition,
          `${latest.file} BLIND_OFF_EXEMPT arm ${code} must guard on fn_lightning_hands_owed`
        ).toMatch(/fn_lightning_hands_owed\s*\(\s*f\.pool_session_id\s*,\s*true\s*\)/i);
      }
    }

    // Secondary ANCHOR_LEFT & POOL_SESSION_NOT_ACTIVE arms must not override a transient sit-out blind-off.
    const secondaryAnchor = arms.filter((a) => a.code === 'ANCHOR_LEFT')[1];
    expect(secondaryAnchor?.condition).toMatch(/fn_lightning_hands_owed/i);
    const secondaryPoolState = arms.filter((a) => a.code === 'POOL_SESSION_NOT_ACTIVE')[1];
    expect(secondaryPoolState?.condition).toMatch(/fn_lightning_hands_owed/i);
  });

  it('every TERMINAL_WITH_WAIVER code (RG_EXCLUDED, RESTRICTED) is handled and waived across reaper, waive, set_blind_off, pool_enter, and Classic evaluate', () => {
    const reaper = latestFunctionBody('public.fn_lightning_reap_expired_disconnects');
    const reaperCode = stripSqlComments(reaper.body);
    const waive = latestFunctionBody('public.fn_lightning_blind_off_waive');
    const waiveCode = stripSqlComments(waive.body);
    const setBlindOff = latestFunctionBody('public.fn_cash_session_set_blind_off');
    const setBlindOffCode = stripSqlComments(setBlindOff.body);
    const poolEnter = latestFunctionBody('public.fn_lightning_pool_enter');
    const poolEnterCode = stripSqlComments(poolEnter.body);
    const evaluate = latestFunctionBody('public.fn_cash_session_evaluate');
    const evaluateCode = stripSqlComments(evaluate.body);

    const waiverChecks: Record<
      string,
      { reason: string; predicateRe: RegExp; enforcedRe?: RegExp }
    > = {
      RG_EXCLUDED: {
        reason: 'rg_limit',
        predicateRe: /fn_rg_require_not_excluded/i,
      },
      RESTRICTED: {
        reason: 'restricted',
        predicateRe: /fn_ca_player_restricted/i,
        enforcedRe: /restrictions_enforced/i,
      },
    };

    for (const code of TERMINAL_WITH_WAIVER) {
      const spec = waiverChecks[code];
      expect(spec, `Missing waiver spec for ${code}`).toBeTruthy();

      // Reaper detects, waives via fn_lightning_blind_off_waive, and exits with exact reason.
      expect(reaperCode, `${reaper.file} reaper must check ${code}`).toMatch(spec.predicateRe);
      if (spec.enforcedRe) {
        expect(reaperCode, `${reaper.file} reaper must gate ${code}`).toMatch(spec.enforcedRe);
      }
      expect(reaperCode, `${reaper.file} reaper must waive ${code}`).toContain(
        'fn_lightning_blind_off_waive'
      );
      expect(reaperCode, `${reaper.file} reaper must record '${spec.reason}'`).toContain(
        `'${spec.reason}'`
      );

      // fn_lightning_blind_off_waive self-enforces predicate and allows unconfirmed waiver for reason.
      expect(waiveCode, `${waive.file} waive must accept '${spec.reason}'`).toContain(
        `p_reason = '${spec.reason}'`
      );
      expect(waiveCode, `${waive.file} waive must self-enforce ${code}`).toMatch(spec.predicateRe);
      if (spec.enforcedRe) {
        expect(waiveCode, `${waive.file} waive must check restrictions_enforced`).toMatch(
          spec.enforcedRe
        );
      }

      // fn_lightning_pool_enter refuses entry on both compliance gates.
      expect(poolEnterCode, `${poolEnter.file} pool_enter must check ${code}`).toMatch(
        spec.predicateRe
      );
      if (spec.enforcedRe) {
        expect(poolEnterCode, `${poolEnter.file} pool_enter must gate ${code}`).toMatch(
          spec.enforcedRe
        );
      }

      // fn_cash_session_set_blind_off waives both on Lightning anchors and Classic Cash.
      expect(setBlindOffCode, `${setBlindOff.file} set_blind_off must check ${code}`).toMatch(
        spec.predicateRe
      );
      expect(
        setBlindOffCode,
        `${setBlindOff.file} set_blind_off must waive '${spec.reason}'`
      ).toContain(`'${spec.reason}'`);

      // fn_cash_session_evaluate waives both on non-Lightning Classic Cash / Must Move tables.
      expect(evaluateCode, `${evaluate.file} evaluate must check ${code}`).toMatch(
        spec.predicateRe
      );
      expect(evaluateCode, `${evaluate.file} evaluate must record '${spec.reason}'`).toContain(
        `'${spec.reason}'`
      );
    }

    // fn_lightning_pool_enter allows confirmed hr_blind_off re-entry when joins are disabled
    // ONLY when hands_remaining > 0.
    expect(poolEnterCode).toMatch(/NOT\s+public\.fn_lightning_joins_enabled\s*\(/i);
    expect(poolEnterCode).toMatch(/hr_blind_off/i);
    expect(poolEnterCode).toContain('fn_cash_leave_check');

    // fn_lightning_blind_off_waive strictly self-enforces compliance reasons (no cs.hr_blind_off bypass)
    // and guards cash_cluster_events when cluster_id IS NULL.
    expect(waiveCode).not.toContain('cs.hr_blind_off');
    expect(waiveCode).toMatch(/IF\s+v_cluster_id\s+IS\s+NOT\s+NULL\s+THEN/i);

    // Uncharged top-up intents are cancelled BEFORE UPDATE public.cash_player_session
    // in both doors to preserve strict canonical lock order:
    //   tables -> table_seats -> lightning_pool_session -> lightning_top_up_intents -> cash_player_session
    const setCancelIdx = setBlindOffCode.indexOf(
      "smarter_private.lightning_top_up_finish(p_table_id, p_user_id, 'blind_off')"
    );
    const setUpdateIdx = setBlindOffCode.indexOf('UPDATE public.cash_player_session');
    expect(setCancelIdx).toBeGreaterThan(-1);
    expect(setCancelIdx).toBeLessThan(setUpdateIdx);

    const reapCancelIdx = reaperCode.indexOf(
      "smarter_private.lightning_top_up_finish(v_seat.table_id, s.player_id, 'blind_off')"
    );
    const reapUpdateIdx = reaperCode.indexOf('UPDATE public.cash_player_session');
    expect(reapCancelIdx).toBeGreaterThan(-1);
    expect(reapCancelIdx).toBeLessThan(reapUpdateIdx);

    // fn_cash_session_evaluate preserves stay_last_tick_at during blind-off when no new hand settled.
    expect(evaluateCode).toContain('stay_last_tick_at = v_tick_at');
  });
});

describe('Wave 1 migration invariants (20261213053925): atomicity, observation-only alerts, lobby, and PG 17 proof', () => {
  it('is a single bounded atomic transaction with zero horse branches, all 10 pre/post MD5 pins, and inline probes', () => {
    const clean = stripSqlComments(WAVE1_SQL);
    expect(clean.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(clean.match(/^COMMIT;$/gm)?.length).toBe(1);
    expect(clean).toContain("SET LOCAL lock_timeout = '1s';");
    expect(clean).toContain("SET LOCAL statement_timeout = '5s';");
    expect(clean).not.toMatch(/\b(is_horse|horse_id|is_bot)\b/i);

    for (const pre of [
      '198c1735d891e5cc4afb018a35552f5c',
      'a43e5ca5a39f8dd452eee32b0c4b9c57',
      '8a45171bf7d64797cef0f063535b52d7',
      '96e362dbbb5438ce3052af94a2e18fb5',
      'f2093cab9c8d670f0235db6795b3d43c',
      '9a4f520e526e798228b67e504071107b',
      '4b3dca348ecb107fedb9f135b1930d23',
      'a97048c61ac5b3ee356b48d5466be554',
      'bc1d6fdf30e82e7fce70748c1a42144d',
      '5b8e95d8dbf24968f89e4e82136d31ec',
    ]) {
      expect(WAVE1_SQL, `missing pre-image ${pre}`).toContain(pre);
    }

    for (const post of [
      '840a4181ddadc3e12be82c5768f79780',
      '1c9ad5a5905372a8807f7ce8d7ae8885',
      'c8f783c6f1a0fd2cf63cdd87880dc0ff',
      'ce08ecdc5514e572819999d98823fc1d',
      '36ca8468c5ee55c623861f6e54f02365',
      '9076ac41b24afb562ce4f17074f32331',
      '40e87bbe416879987558db61ae9bc22f',
      'c7739019f40ed86358ff4b4c60b7231e',
      'cc9429ddf1ce4d9c79f5fca5ce3df039',
      'a75d5fa328a88ca04c906075919962cb',
    ]) {
      expect(WAVE1_SQL, `missing post-image ${post}`).toContain(post);
    }

    for (const fn of [
      'public.fn_lightning_player_legality',
      'public.fn_lightning_form_hand',
      'public.fn_lightning_instance_begin_dealing',
      'public.fn_lightning_pool_enter',
      'public.fn_lightning_blind_off_waive',
      'public.fn_lightning_reap_expired_disconnects',
      'public.fn_cash_session_set_blind_off',
      'public.fn_cash_session_evaluate',
      'public.fn_cash_game_lobby',
    ]) {
      const idx = WAVE1_SQL.indexOf(`-- @probe-for: ${fn}`);
      expect(idx, `missing @probe-for for ${fn}`).toBeGreaterThan(-1);
      expect(idx).toBeLessThan(WAVE1_SQL.indexOf('COMMIT;'));
    }
    const sweepExempt = WAVE1_SQL.indexOf('-- @probe-exempt: public.fn_lightning_alert_sweep');
    expect(sweepExempt).toBeGreaterThan(-1);
    expect(sweepExempt).toBeLessThan(WAVE1_SQL.indexOf('COMMIT;'));
  });

  it('fn_lightning_alert_sweep adds all 3 observation-only checks and never mutates seats, sessions, or clusters', () => {
    const sweep = latestFunctionBody('public.fn_lightning_alert_sweep');
    const code = stripSqlComments(sweep.body);
    for (const check of ['stranded_anchor_seat', 'stalled_blind_off', 'stuck_leave_pending']) {
      expect(code, `${sweep.file} missing alert check ${check}`).toContain(`'${check}'`);
    }
    expect(code).not.toMatch(/max\s*\(\s*ps\.updated_at\s*\)/i);
    // Observation-only: zero writes to table_seats, cash_player_session, lightning_pool_session,
    // lightning_pool_slot, or cash_games (only financial_alerts, sweep state, and latency prune).
    expect(code).not.toMatch(
      /\b(?:UPDATE|DELETE\s+FROM|INSERT\s+INTO)\s+(?:public\.)?(?:table_seats|cash_player_session|lightning_pool_session|lightning_pool_slot|cash_games|tables|seat_departure_requests)\b/i
    );
  });

  it('fn_cash_game_lobby enriches seats with occupancy_id, leave_pending, hr_blind_off (gated on remaining > 0), hr_hands_remaining, and game club_id/union_id via single-row LATERAL join', () => {
    const lobby = latestFunctionBody('public.fn_cash_game_lobby');
    const lobbyCode = stripSqlComments(lobby.body);
    expect(lobbyCode, `${lobby.file} missing occupancy_id`).toContain(
      "'occupancy_id', ts.occupancy_id"
    );
    expect(lobbyCode, `${lobby.file} missing leave_pending`).toContain(
      "'leave_pending', coalesce(ts.leave_pending, false)"
    );
    expect(lobbyCode, `${lobby.file} missing hr_blind_off gated on hands_remaining > 0`).toMatch(
      /'hr_blind_off',\s*\(\s*coalesce\(cps\.hr_blind_off,\s*false\)\s+AND\s+coalesce\(cps\.hands_remaining,\s*0\)\s*>\s*0\s*\)/i
    );
    expect(lobbyCode, `${lobby.file} missing hr_hands_remaining`).toContain("'hr_hands_remaining'");
    expect(lobbyCode, `${lobby.file} missing game club_id/union_id`).toContain(
      "'club_id', g.club_id, 'union_id', g.union_id"
    );
    expect(lobbyCode, `${lobby.file} missing LEFT JOIN LATERAL`).toContain('LEFT JOIN LATERAL');
    expect(lobbyCode, `${lobby.file} missing LIMIT 1`).toContain('LIMIT 1');
    expect(WAVE1_SQL).toContain('CASH_GAME_LOBBY_SECURITY_METADATA_CHANGED');
  });

  it('native PG 17 qualification harnesses (SQL + Engine E2E) prove Wave 1 and CI classifier admits required jobs', () => {
    const harness = read('scripts/qualify-lightning-blind-off.mjs');
    expect(harness).toContain(WAVE1_VERSION);
    expect(harness).toContain('wave1-proof.sql');
    expect(harness).toContain('LIGHTNING_WAVE1_PREIMAGE_DRIFTED');
    expect(harness).toContain('WAVE1_L1_REAPER_VS_SET_BLIND_OFF_NO_DEADLOCK_PASS');
    expect(harness).toContain('WAVE1_L2_REAPER_BATCH_PLAYER_ID_ORDER_NO_DEADLOCK_PASS');
    expect(harness).toContain('WAVE1_L3_REAPER_VS_TOPUP_INTENT_NO_DEADLOCK_PASS');
    expect(harness).toContain('WAVE1_L3B_SET_BLIND_OFF_VS_TOPUP_INTENT_NO_DEADLOCK_PASS');

    const e2eHarness = read('scripts/qualify-lightning-engine-e2e.mjs');
    expect(e2eHarness).toContain(WAVE1_VERSION);
    expect(e2eHarness).toContain('wave1-schema.sql');
    expect(e2eHarness).toContain('wave1-preimages.sql');
    expect(e2eHarness).toContain('@live-proof:');

    for (const p of [
      'scripts/qualify-lightning-blind-off.mjs',
      'scripts/qualify-lightning-engine-e2e.mjs',
      'scripts/qualification/lightning-blind-off/wave1-proof.sql',
    ]) {
      const flags = classifyChangedPaths([p]);
      expect(flags.server, `${p} must admit server/accounting CI`).toBe(true);
      expect(flags.tests, `${p} must admit tests CI`).toBe(true);
    }
    expect(classifyChangedPaths(['scripts/ci/check-migration-preimage-collisions.mjs']).tests).toBe(
      true
    );

    const proof = read('scripts/qualification/lightning-blind-off/wave1-proof.sql');
    for (const id of ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9']) {
      expect(proof).toContain(`${id} STRAND REPRODUCED`);
      expect(proof).toContain(`${id} COMPLETES`);
    }
    expect(proof).toContain(
      'W10 exact ACLs and SECURITY DEFINER posture preserved on all 10 functions'
    );
  });

  it('parser self-tests: fails closed on unrecognized DO patch, nested CASE, non-NULL ELSE, and lowercase code', () => {
    expect(() =>
      applyAnchoredPatches(
        `DO $bad$ DECLARE s text; BEGIN s := pg_get_functiondef('public.fn_lightning_player_legality(uuid,timestamptz,uuid[],jsonb)'::regprocedure); EXECUTE replace(s, 'x', 'y'); END $bad$;`,
        'public.fn_lightning_player_legality',
        'BEGIN END;',
        'synthetic.sql'
      )
    ).toThrow(/Unrecognized DO in-place patch/);

    expect(() =>
      parseLegalityCaseArms(`
        WITH c AS MATERIALIZED (
          SELECT CASE
            WHEN true THEN CASE WHEN false THEN 'A' ELSE 'B' END
          END AS code
        ) SELECT 1;
      `)
    ).toThrow();

    expect(() =>
      parseLegalityCaseArms(`
        WITH c AS MATERIALIZED (
          SELECT CASE
            WHEN true THEN 'DISCONNECTED'
            ELSE 'UNCLASSIFIED'
          END AS code
        ) SELECT 1;
      `)
    ).toThrow();

    expect(() =>
      parseLegalityCaseArms(`
        WITH c AS MATERIALIZED (
          SELECT CASE
            WHEN true THEN 'lowercase_code'
          END AS code
        ) SELECT 1;
      `)
    ).toThrow();
  });
});
