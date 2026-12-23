/**
 * LAW - LIGHTNING PRIME TIME PEAK, DST-SAFE TAPER, AFK GUARD, ALERTS & LOBBY
 * HARDENING (2026-12-21).
 *
 * Pins every root-cause source fix in Track A so none can silently regress:
 *  1. fn_lightning_config parses & emits alert_latency_wait_min_pool (was dead);
 *     both .50/1.00 clusters set 22 to silence 18-player pool noise without
 *     blinding server legs.
 *  2. Evening peak 17:00-23:00 -> 22 players (<= 24 thin-pool cap) on .50/1.00.
 *  3. DST Fall-Back safe taper clock (real UTC epoch elapsed, never resets at
 *     second 01:00 AM CST).
 *  4. AFK sitting-out human guard in fn_cash_cluster_human_demand and
 *     fn_ca_horse_lightning_pool_room.
 *  5. Human-demand ring expansion in must_move/pending_on (mid-taper re-boost &
 *     on-demand dormant stakes) in fn_ca_lightning_pool_needs_ring.
 *  6. Alert run dedupe (no 6x empty sent=0 spam), optional 5 PM peak alert slot,
 *     and direct deep-linking (/lightning/<id>?join=1 or /clubs/<id>?lightning=1).
 *  7. Taper-aware scoreboard & read-only person_rake reporting (Law 10.5 intact).
 *  8. Client off-hours banner opt-in, 5 PM peak toggle, ?lightning=1 focus,
 *     live-Lightning-first recommended sort (stakes sorts untouched), and
 *     1-tap sibling cross-pool quick-add (Spec Rule 725 intact).
 *
 * docs/changelog/2026-12-21-lightning-prime-time-peak-dst-afk-alerts-and-scoreboard.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const rpc = vi.fn();
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import {
  parsePrimeTimeState,
  primeTimeOffHoursNextStart,
} from '../src/lightning/lightningPrimeTime';
import { LightningPrimeTimeBanner } from '../src/components/lobby/LightningPrimeTimeBanner';
import { cashBoardComparator, type CashBoardRow } from '../src/components/lobby/cashBoardOrder';
import LightningMySessions from '../src/components/lightning/LightningMySessions';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const MIG1_NAME = '20261221174128_lightning_config_peak_afk_and_ring_expansion.sql';
const MIG2_NAME = '20261221174229_lightning_prime_time_dst_alerts_and_scoreboard.sql';
const WAVE2_MIG1_NAME =
  '20261222003641_lightning_wave2_peak24_wait_pool_taper_health_and_rake_backf.sql';
const WAVE2_MIG2_NAME = '20261222003742_lightning_wave2_state_alert_dedupe_and_lobby_telemetry.sql';
const WAVE3_MIG_NAME = '20261222061318_lightning_wave3_audit_fixes_and_crons.sql';
const WAVE4_MIG_NAME = '20261222204500_lightning_wave4_audit_hardening.sql';
const MIG1 = readFileSync(join(ROOT, 'supabase/migrations', MIG1_NAME), 'utf8');
const MIG2 = readFileSync(join(ROOT, 'supabase/migrations', MIG2_NAME), 'utf8');
const MIG = `${MIG1}\n${MIG2}`;
const CODE = MIG.replace(/--[^\n]*/g, '');
const CSS = readFileSync(join(ROOT, 'src/components/lobby/LightningPrimeTimeBanner.css'), 'utf8');

function newestBody(fn: string): { name: string; body: string } {
  const marker = `CREATE OR REPLACE FUNCTION public.${fn}(`;
  const all = migrationCorpus().filter((m) => m.sql.includes(marker));
  const m = all[all.length - 1];
  const start = m.sql.lastIndexOf(marker);
  const end = m.sql.indexOf('$function$;', start);
  return { name: m.name, body: m.sql.slice(start, end).replace(/--[^\n]*/g, '') };
}

afterEach(() => {
  cleanup();
  rpc.mockReset();
  vi.useRealTimers();
});

describe('Track A SQL source fixes & hardening invariants', () => {
  it('wires alert_latency_wait_min_pool in fn_lightning_config and sets 22 on both .50/1.00 clusters', () => {
    expect(CODE).toContain("'alert_latency_wait_min_pool'");
    expect(CODE).toContain("'{lightning,alert_latency_wait_min_pool}'");
    expect(CODE).toContain("'22'::jsonb");
  });

  it('sets evening peak 17:00-23:00 -> 22 (<= 24) on both .50/1.00 Prime Time rows', () => {
    expect(CODE).toContain("peak_starts_local = '17:00'");
    expect(CODE).toContain("peak_ends_local = '23:00'");
    expect(CODE).toContain('peak_target_players = 22');
  });

  it('anchors taper elapsed time to real UTC epoch (DST Fall-Back safe)', () => {
    const state = newestBody('fn_lightning_prime_time_state');
    expect([MIG2_NAME, WAVE2_MIG2_NAME, WAVE3_MIG_NAME]).toContain(state.name);
    expect(state.body).toContain('AS end_ts');
    expect(state.body).toContain('extract(epoch FROM (p_at - d.end_ts)) AS taper_s');
    expect(state.body).toContain('ts.taper_s >= 0.0');
    expect(state.body).not.toMatch(/is_horse|horse_id/);
  });

  it('guards against sitting-out AFK humans in demand and pool room while keeping open pool sessions active', () => {
    const demand = newestBody('fn_cash_cluster_human_demand');
    expect([MIG1_NAME, WAVE4_MIG_NAME]).toContain(demand.name);
    expect(demand.body).toContain('AND NOT coalesce(s.is_sitting_out, false)');
    expect(demand.body).toContain('coalesce(s.is_sitting_out, false) IS TRUE');

    const room = newestBody('fn_ca_horse_lightning_pool_room');
    expect([MIG1_NAME, WAVE4_MIG_NAME]).toContain(room.name);
    expect(room.body).toContain('NOT coalesce(s.is_sitting_out, false)');
    expect(room.body).toContain('FROM public.lightning_pool_session ps');
    expect(room.body).toContain('WHERE NOT horse AND active_seat');
  });

  it('allows must_move/pending_on ring expansion when an active playing human is seated', () => {
    const needs = newestBody('fn_ca_lightning_pool_needs_ring');
    expect(needs.name).toBe(MIG1_NAME);
    expect(needs.body).toContain('r.humans > 0 AND r.players < r.target');
  });

  it('deduplicates empty sent=0 alert runs, adds 5 PM evening slot, and deep-links alerts', () => {
    const due = newestBody('fn_lightning_prime_time_alert_due');
    expect(due.name).toBe(MIG2_NAME);
    expect(due.body).toContain('r.peak_starts_local IS NOT NULL');
    expect(due.body).toContain("'evening'");

    const send = newestBody('fn_lightning_prime_time_alert_send');
    expect([MIG2_NAME, WAVE2_MIG2_NAME, WAVE3_MIG_NAME]).toContain(send.name);
    expect(send.body).toContain("'already_sent'");
    expect(send.body).toContain("'/hub/club-arena/lightning/' || v_single_game_id || '?join=1'");
    expect(send.body).toContain("'/hub/club-arena/clubs/' || c.club_id::text || '?lightning=1'");
    expect(send.body).not.toMatch(/is_horse|horse_id/);
  });

  it('adds read-only person_rake, taper hour, and scoreboard while obeying Law 10.5', () => {
    const rollup = newestBody('fn_cash_lightning_experience_rollup');
    expect([MIG2_NAME, WAVE2_MIG1_NAME]).toContain(rollup.name);
    expect(rollup.body).toContain('person_rake = x.p_rake');

    const report = newestBody('fn_lightning_prime_time_evening_report');
    expect([MIG2_NAME, WAVE3_MIG_NAME, WAVE4_MIG_NAME]).toContain(report.name);
    expect(report.body).toContain("'person_rake'");
    expect(report.body).toContain("'scoreboard'");
    expect(report.body).toContain("'taper'");
    expect(report.body).not.toMatch(/is_horse|horse_id/);
  });

  it('pins all 11 pre-images, avoids hot-table DDL, and keeps fixed-instant @live-proof', () => {
    for (const sql of [MIG1, MIG2]) {
      const first = sql.split('\n')[0];
      expect(first.startsWith('-- @live-proof:')).toBe(true);
      expect(first).not.toMatch(/clock_timestamp|now\(\)/);
    }
    expect(MIG.match(/IS DISTINCT FROM '[0-9a-f]{32}'/g)?.length).toBe(11);
    expect(CODE).not.toMatch(
      /\b(ALTER TABLE public\.(cash_games|tables|table_seats)|LOCK TABLE|CREATE TRIGGER|REFERENCES\s+public\.)/i
    );
  });
});

describe('Track A Client UX & Binding Design Laws', () => {
  const OFF_HOURS_NOW = Date.parse('2026-12-21T13:00:00Z'); // 07:00 AM CST

  it('renders off-hours schedule strip with morning & 5 PM alert opt-ins when next_starts_at is present', async () => {
    vi.useFakeTimers({ now: OFF_HOURS_NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    rpc.mockResolvedValueOnce({
      data: {
        in_window: false,
        games: [],
        ends_at: null,
        next_starts_at: '2026-12-21T16:00:00+00:00', // 10:00 AM CST
        alerts: true,
        evening_alerts: false,
      },
      error: null,
    });
    rpc.mockResolvedValueOnce({ data: { evening_alerts: true }, error: null });

    const parsed = parsePrimeTimeState({
      in_window: false,
      games: [],
      next_starts_at: '2026-12-21T16:00:00+00:00',
      alerts: true,
      evening_alerts: false,
    });
    expect(primeTimeOffHoursNextStart(parsed, OFF_HOURS_NOW)).toBe(
      Date.parse('2026-12-21T16:00:00+00:00')
    );

    render(
      <LightningPrimeTimeBanner clubId="11111111-1111-4111-8111-111111111111" onJoin={vi.fn()} />
    );
    await act(async () => {
      await Promise.resolve();
    });
    const strip = screen.getByTestId('lightning-prime-time-offhours');
    expect(strip.textContent).toContain('Opens At 10:00 AM Central');

    const eveBtn = screen.getByTestId('lightning-prime-time-evening-alerts');
    expect(eveBtn.textContent).toBe('5 PM Peak Alert: Off');
    await act(async () => {
      fireEvent.click(eveBtn);
      await Promise.resolve();
    });
    expect(rpc).toHaveBeenCalledWith('fn_set_lightning_prime_time_evening_alerts', {
      p_enabled: true,
    });
    expect(eveBtn.textContent).toBe('5 PM Peak Alert: On');
  });

  it('obeys zero :hover rule in LightningPrimeTimeBanner.css', () => {
    expect(CSS.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/:hover\b/);
  });

  it('pins live Lightning pools first in recommended sort ONLY, leaving stakes sorts untouched', () => {
    const rows: CashBoardRow[] = [
      {
        name: 'NLH 1/2 Classic',
        game_variant: 'nlh',
        big_blind: 2,
        current_players: 6,
        cluster_mode: 'must_move',
      },
      {
        name: 'PLO4 .5/1 Lightning',
        game_variant: 'plo4',
        big_blind: 1,
        current_players: 18,
        cluster_mode: 'lightning',
      },
      {
        name: 'NLH .5/1 Lightning',
        game_variant: 'nlh',
        big_blind: 1,
        current_players: 18,
        cluster_mode: 'lightning',
      },
      {
        name: 'FLH 2/4',
        game_variant: 'flh',
        big_blind: 2,
        current_players: 6,
        cluster_mode: 'must_move',
      },
    ];
    expect([...rows].sort(cashBoardComparator('recommended', 'ALL')).map((r) => r.name)).toEqual([
      'NLH .5/1 Lightning',
      'PLO4 .5/1 Lightning',
      'NLH 1/2 Classic',
      'FLH 2/4',
    ]);
    // Stakes High To Low stays strictly price -> canonical variant (Dan 2026-10-23)
    expect([...rows].sort(cashBoardComparator('stakes_high', 'ALL')).map((r) => r.name)).toEqual([
      'NLH 1/2 Classic',
      'NLH .5/1 Lightning',
      'PLO4 .5/1 Lightning',
      'FLH 2/4',
    ]);
  });

  it('offers 1-tap sibling cross-pool quick-add within multi-table limit (Spec Rule 725)', () => {
    const onOpenCluster = vi.fn();
    render(
      <LightningMySessions
        rows={[
          {
            poolSessionId: 'ps-1',
            clusterId: 'g-nlh',
            name: 'NLH .50/1 Lightning',
            stakes: '.50/1',
            stack: 100,
            hands: 12,
            state: 'active',
          } as any,
        ]}
        currentClusterId="g-nlh"
        limit={4}
        lastPlayed={null}
        siblingPools={[
          { gameId: 'g-nlh', label: 'NLH .50/1 Lightning', players: 18, liveTables: 3 },
          { gameId: 'g-plo4', label: 'PLO4 .50/1 Lightning', players: 18, liveTables: 3 },
        ]}
        onViewGame={vi.fn()}
        onOpenCluster={onOpenCluster}
      />
    );
    const btn = screen.getByTestId('lightning-sibling-join');
    fireEvent.click(btn);
    expect(onOpenCluster).toHaveBeenCalledWith('g-plo4');
  });
});
