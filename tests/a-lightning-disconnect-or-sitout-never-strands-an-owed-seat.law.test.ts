/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  A LIGHTNING DISCONNECT OR SIT-OUT NEVER STRANDS AN OWED SEAT (2026-12-12)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Forensic incident (solrac719, PLO4 0.25/0.50 Lightning Games, 2026-12-12):
 * Four interlocking defects stranded a human player with 74.86 on Seat 1 for
 * hours with 1,183 consecutive `needs confirmation - 10 hands owed in profit`
 * retries:
 *
 *   1. `ServerTableEngineDealing.standUpPlayersWhosePoolSessionEnded()` called
 *      `leaveTable` without `confirmHandCount: true`, hitting the interactive
 *      Hit-and-Run confirmation gate in an infinite 30s loop.
 *   2. `fn_lightning_reap_expired_disconnects` passed `p_confirmed_only = true`
 *      for expired disconnects and `rg_refused`, closing the pool session on
 *      expired disconnects instead of entering blind-off, and skipping
 *      `fn_lightning_blind_off_waive` (which itself required `cs.hr_blind_off`)
 *      on unconfirmed RG-excluded sessions.
 *   3. No runtime path stamped `disconnected_at` for an absent anchor player
 *      who never had a Lightning room socket drop `1 -> 0` (must_move ->
 *      Lightning conversion, pre-subscribe close, room-then-anchor close, or
 *      transient RPC drop), stranding them unstamped until engine restart.
 *   4. A sat-out Lightning anchor seat owing Hit-and-Run hands deadlocked on
 *      sit-out eviction because neither `holdLockedLeave` nor
 *      `fn_cash_session_set_blind_off` cleared `is_sitting_out`, and
 *      `evictExpiredSitOuts` read stale `seated.stack`.
 *
 * This cross-layer law pins all four invariants across engine + SQL + later
 * migrations so none can regress silently.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyChangedPaths } from '../scripts/ci/classify-ci-changes.mjs';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const MIGRATION_VERSION = '20261212214541';
const MIGRATION_PATH =
  'supabase/migrations/20261212214541_lightning_disconnect_reaper_and_blind_off_complete_owed_seat.sql';
const SQL = read(MIGRATION_PATH);
const BASE = read('server/src/engine/ServerTableEngineBase.ts');
const DEALING = read('server/src/engine/ServerTableEngineDealing.ts');
const SEATING = read('server/src/engine/ServerTableEngineSeating.ts');
const GAMESERVER = read('server/src/GameServer.ts');
const REGISTRY = read('server/src/lightning/LightningRegistry.ts');

describe('Fix 1: non-interactive Lightning anchor stand-up confirms Hit-and-Run blind-off', () => {
  it('standUpPlayersWhosePoolSessionEnded passes confirmHandCount: true and never forced: true', () => {
    const start = DEALING.indexOf('protected override async standUpPlayersWhosePoolSessionEnded(');
    expect(start).toBeGreaterThan(-1);
    const body = DEALING.slice(start, DEALING.indexOf('\n  }\n', start) + 4);
    expect(body).toContain('await this.leaveTable(player.user_id, {');
    expect(body).toContain('confirmHandCount: true');
    expect(body).not.toMatch(/forced:\s*true/);
    expect(body).not.toMatch(/is_?[Hh]orse/);
  });
});

describe('Fix 2: disconnect reaper and RG waiver never strand unconfirmed owed sessions', () => {
  it('20261212214541 checks all owed hands, transitions expired disconnects to blind-off, and allows rg_limit waivers', () => {
    expect(SQL).toContain('v_owed := public.fn_lightning_hands_owed(s.id, false);');
    expect(SQL).toContain('SET hr_blind_off = true');
    expect(SQL).toContain('PERFORM public.fn_lightning_pool_slot_open(s.id, p_now);');
    expect(SQL).toContain('ORDER BY batch.player_id, batch.id');
    expect(SQL).toContain("p_reason = 'rg_limit'");
    expect(SQL).toContain(
      "(public.fn_rg_require_not_excluded(p_player_id) ->> 'ok')::boolean IS DISTINCT FROM true"
    );
    expect(SQL).not.toMatch(/is_horse|is_bot/i);
    expect(SQL.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(SQL.match(/^COMMIT;$/gm)?.length).toBe(1);
    expect(SQL).toContain("SET LOCAL lock_timeout = '1s';");
    expect(SQL).toContain("SET LOCAL statement_timeout = '5s';");
  });

  it('pins all four production pre-images, post-images, @live-proof, and inline @probe-for blocks', () => {
    for (const pre of [
      'b67cfe644e7b263135dadc90d37e2d03',
      'f9a7f27112b3ff85eb4ed9e390184e1f',
      'b77ea955a7a7051e8dc66bcfc21412ea',
      '0922d5637131d513b9699a40ab60e68d',
    ]) {
      expect(SQL).toContain(pre);
    }
    for (const post of [
      '9a4f520e526e798228b67e504071107b',
      'f2093cab9c8d670f0235db6795b3d43c',
      '4b3dca348ecb107fedb9f135b1930d23',
      'a9b2dff015562f77a0cc470427b032f3',
    ]) {
      expect(SQL).toContain(post);
    }
    for (const fn of [
      'public.fn_lightning_blind_off_waive',
      'public.fn_lightning_reap_expired_disconnects',
      'public.fn_cash_session_set_blind_off',
      'public.fn_lightning_request_room_departure',
    ]) {
      const idx = SQL.indexOf(`-- @probe-for: ${fn}`);
      expect(idx, `missing @probe-for for ${fn}`).toBeGreaterThan(-1);
      expect(idx).toBeLessThan(SQL.indexOf('COMMIT;'));
    }
  });

  it('no later migration reverts fn_lightning_reap_expired_disconnects to confirmed-only or drops rg_limit waiver (including DO patches)', () => {
    const stripComments = (raw: string) =>
      raw.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const later = readdirSync(join(root, 'supabase/migrations'))
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) > MIGRATION_VERSION)
      .sort();
    for (const file of later) {
      const body = stripComments(read(`supabase/migrations/${file}`));
      if (
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_lightning_reap_expired_disconnects\s*\(/i.test(
          body
        )
      ) {
        expect(body, `${file} reverted reaper to confirmed-only`).not.toContain(
          's.stop_requested_at IS NULL OR coalesce(s.rg_refused, false)'
        );
        expect(body, `${file} must check fn_lightning_hands_owed(..., false)`).toContain(
          'fn_lightning_hands_owed(s.id, false)'
        );
      } else {
        for (const m of body.matchAll(/DO\s+\$([a-zA-Z0-9_]*)\$([\s\S]*?)\$\1\$\s*;/gi)) {
          const blk = m[2].replace(
            /\bmd5\s*\(\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*[^)]*\)\s*\)/gi,
            ''
          );
          if (
            /'public\.fn_lightning_reap_expired_disconnects\s*\(/i.test(blk) &&
            /\bpg_get_functiondef\b/i.test(blk) &&
            /\bEXECUTE\b/i.test(blk)
          ) {
            throw new Error(
              `${file} patches fn_lightning_reap_expired_disconnects via DO block; use CREATE OR REPLACE FUNCTION so this law can audit it`
            );
          }
        }
      }
      if (
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_lightning_blind_off_waive\s*\(/i.test(
          body
        )
      ) {
        expect(body, `${file} dropped rg_limit waiver for unconfirmed sessions`).toContain(
          "p_reason = 'rg_limit'"
        );
      } else {
        for (const m of body.matchAll(/DO\s+\$([a-zA-Z0-9_]*)\$([\s\S]*?)\$\1\$\s*;/gi)) {
          const blk = m[2].replace(
            /\bmd5\s*\(\s*(?:pg_catalog\s*\.\s*)?pg_get_functiondef\s*\(\s*[^)]*\)\s*\)/gi,
            ''
          );
          if (
            /'public\.fn_lightning_blind_off_waive\s*\(/i.test(blk) &&
            /\bpg_get_functiondef\b/i.test(blk) &&
            /\bEXECUTE\b/i.test(blk)
          ) {
            throw new Error(
              `${file} patches fn_lightning_blind_off_waive via DO block; use CREATE OR REPLACE FUNCTION so this law can audit it`
            );
          }
        }
      }
    }
  });
});

describe('Fix 3: parked anchors report absent players without a Lightning room socket', () => {
  it('passWhileDealingHalted invokes absence reporting, GameServer wires/unwires it, and registry fails closed', () => {
    const pass = BASE.slice(
      BASE.indexOf('protected async passWhileDealingHalted('),
      BASE.indexOf('protected async completeQueuedLeavesWhileHalted(')
    );
    expect(pass.indexOf('await this.reportAbsentLightningPlayersWithoutSocket();')).toBeGreaterThan(
      pass.indexOf('await this.reportHorsesTheEngineHeartbeatKeepsHere();')
    );
    expect(pass.indexOf('await this.reportAbsentLightningPlayersWithoutSocket();')).toBeLessThan(
      pass.indexOf('await this.standUpPlayersWhosePoolSessionEnded();')
    );
    expect(GAMESERVER).toContain('setLightningAnchorAbsenceSink({');
    expect(GAMESERVER).toContain('setLightningAnchorAbsenceSink(null);');
    expect(REGISTRY).toContain('isPlayerConnectedAnywhere(');
    expect(REGISTRY).toContain('engineAnchorPlayerAbsent(');
  });
});

describe('Fix 4: sat-out Lightning seats owing Hit-and-Run hands clear sit-out in canonical lock order', () => {
  it('engine clears in-memory sit-out in holdLockedLeave & restoreBlindOffFromSessions and reads handCountStack on eviction', () => {
    const held = SEATING.slice(
      SEATING.indexOf('protected holdLockedLeave('),
      SEATING.indexOf('protected handCountConfirmationRequired(')
    );
    expect(held).toContain('this.disconnectEngine.sitBack(this.tableId, userId)');
    expect(held).toContain('seat.is_sitting_out = false');

    const restore = BASE.slice(
      BASE.indexOf('protected restoreBlindOffFromSessions('),
      BASE.indexOf('protected async releaseLeavesHeldByClock(')
    );
    expect(restore).toContain('this.disconnectEngine.sitBack(this.tableId, p.user_id)');
    expect(restore).toContain('this.syncLightningBlindOffToDb(p.user_id, p.occupancy_id)');
    expect(restore).toContain('this.lightningBlindOffDbSyncPending');

    const evictStart = BASE.indexOf('protected async evictExpiredSitOuts(');
    const evictEnd = BASE.indexOf('\n  protected ', evictStart + 1);
    const evict = BASE.slice(evictStart, evictEnd > evictStart ? evictEnd : evictStart + 16000);
    expect(evict).toContain('this.handCountStack(userId, seated.stack)');
  });

  it('SQL clears is_sitting_out under tables -> table_seats lock order and room departure is idempotent', () => {
    const setOff = SQL.slice(
      SQL.indexOf('CREATE OR REPLACE FUNCTION public.fn_cash_session_set_blind_off('),
      SQL.indexOf('CREATE OR REPLACE FUNCTION public.fn_lightning_request_room_departure(')
    );
    expect(
      setOff.indexOf('PERFORM 1 FROM public.tables WHERE id = p_table_id FOR NO KEY UPDATE;')
    ).toBeGreaterThan(-1);
    expect(
      setOff.indexOf('PERFORM 1 FROM public.tables WHERE id = p_table_id FOR NO KEY UPDATE;')
    ).toBeLessThan(setOff.indexOf('FOR UPDATE OF ts'));
    expect(setOff.indexOf('FROM public.lightning_pool_session ps')).toBeGreaterThan(
      setOff.indexOf('FOR UPDATE OF ts')
    );
    expect(setOff.indexOf('FROM public.lightning_pool_session ps')).toBeLessThan(
      setOff.indexOf('UPDATE public.cash_player_session')
    );
    expect(setOff).toContain("SET is_sitting_out = false, status = 'active'");

    const depart = SQL.slice(
      SQL.indexOf('CREATE OR REPLACE FUNCTION public.fn_lightning_request_room_departure('),
      SQL.indexOf('DO $post_images$')
    );
    expect(
      depart.indexOf('PERFORM 1 FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE;')
    ).toBeGreaterThan(-1);
    expect(
      depart.indexOf('PERFORM 1 FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE;')
    ).toBeLessThan(depart.indexOf('FOR UPDATE OF ts'));
    expect(depart).toContain('AND cs.hr_blind_off');
  });

  it('native Postgres qualification proves D1, D3, D4, D6 and 2-connection lock-order L1/L2', () => {
    const harness = read('scripts/qualify-lightning-blind-off.mjs');
    expect(harness).toContain('disconnect-and-sitout-owed.sql');
    expect(harness).toContain('20261212214541');
    expect(harness).toContain('L1_REAPER_VS_SET_BLIND_OFF_NO_DEADLOCK_PASS');
    expect(harness).toContain('L2_REAPER_BATCH_PLAYER_ID_ORDER_NO_DEADLOCK_PASS');
    const proof = read('scripts/qualification/lightning-blind-off/disconnect-and-sitout-owed.sql');
    for (const id of ['D1', 'D3', 'D4', 'D6']) {
      expect(proof).toContain(`${id} STRAND REPRODUCED`);
      expect(proof).toContain(`${id} COMPLETES`);
    }
    for (const p of [
      'scripts/qualify-lightning-blind-off.mjs',
      'scripts/qualify-lightning-engine-e2e.mjs',
      'scripts/qualification/lightning-blind-off/disconnect-and-sitout-owed.sql',
    ]) {
      const flags = classifyChangedPaths([p]);
      expect(flags.server, `${p} must admit server/accounting CI`).toBe(true);
      expect(flags.tests, `${p} must admit tests CI`).toBe(true);
    }
  });
});
