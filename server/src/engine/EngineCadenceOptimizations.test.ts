import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GameServer } from '../GameServer.js';
import {
  alwaysOnPrometheusLines,
  nextHandCadenceOverBudgetTotal,
  nextHandCadenceStageMs,
} from '../observability/engineInstruments.js';
import { CashBreachLineBudget, reportCashNextHandBreach } from './CashDealGap.js';

const DEALING_SRC = readFileSync(
  fileURLToPath(new URL('./ServerTableEngineDealing.ts', import.meta.url)),
  'utf8'
);
const SETTLEMENT_SRC = readFileSync(
  fileURLToPath(new URL('./ServerTableEngineSettlement.ts', import.meta.url)),
  'utf8'
);

describe('Engine cadence optimizations and Prometheus stage export', () => {
  it('staggers synchronized hourly break resumes deterministically for >= 4 concurrent tournaments', () => {
    expect(GameServer.synchronizedBreakResumeDelayMs(0, 1)).toBe(0);
    expect(GameServer.synchronizedBreakResumeDelayMs(2, 3)).toBe(0);
    expect(GameServer.synchronizedBreakResumeDelayMs(0, 8)).toBe(0);
    expect(GameServer.synchronizedBreakResumeDelayMs(1, 8)).toBe(25);
    expect(GameServer.synchronizedBreakResumeDelayMs(2, 8)).toBe(50);
    expect(GameServer.synchronizedBreakResumeDelayMs(6, 8)).toBe(150);
    expect(GameServer.synchronizedBreakResumeDelayMs(12, 8)).toBe(150);
  });

  it('exports poker_next_hand_cadence_over_budget_total and bounded stage histograms on dealt cadence breaches', () => {
    const beforeTotal = nextHandCadenceOverBudgetTotal.get({ mode: 'tournament' });
    const lines: string[] = [];

    // Excluded / aborted breach must NOT increment the cadence over-budget counter.
    reportCashNextHandBreach(
      {
        tableId: 't-excluded',
        mode: 'tournament',
        outcome: 'aborted',
        excluded: 'balance_park',
        handNumber: 100,
        nextHandNumber: null,
        gapMs: 2800,
        at: 1797900000000,
        stages: { tournament_move_pause: 2800 },
      },
      (line) => lines.push(line),
      new CashBreachLineBudget(10, 60_000)
    );
    expect(nextHandCadenceOverBudgetTotal.get({ mode: 'tournament' })).toBe(beforeTotal);

    // Non-excluded dealt cadence breach increments counter + bounded stage histograms.
    reportCashNextHandBreach(
      {
        tableId: 't-dealt',
        mode: 'tournament',
        outcome: 'dealt',
        counted: true,
        handNumber: 101,
        nextHandNumber: 102,
        gapMs: 1850,
        at: 1797900005000,
        cadence: { restMs: 1500, holdOvershootMs: 0 },
        stages: {
          deal_allocate: 175,
          deal_retain_start: 190,
          some_unbounded_stage_name: 42,
        },
      },
      (line) => lines.push(line),
      new CashBreachLineBudget(10, 60_000)
    );

    expect(nextHandCadenceOverBudgetTotal.get({ mode: 'tournament' })).toBe(beforeTotal + 1);
    const metrics = alwaysOnPrometheusLines().join('\n');
    expect(metrics).toContain('poker_next_hand_cadence_over_budget_total{mode="tournament"}');
    expect(metrics).toContain(
      'poker_next_hand_cadence_stage_ms_count{mode="tournament",stage="deal_allocate"}'
    );
    expect(metrics).toContain(
      'poker_next_hand_cadence_stage_ms_count{mode="tournament",stage="deal_retain_start"}'
    );
    expect(metrics).toContain(
      'poker_next_hand_cadence_stage_ms_count{mode="tournament",stage="other"}'
    );
    expect(metrics).not.toContain('some_unbounded_stage_name');
    expect(nextHandCadenceStageMs).toBeDefined();
  });

  it('pre-warms the hand number when entering tournament_move_pause', () => {
    const movePauseIdx = DEALING_SRC.indexOf("'tournament_move_pause'");
    expect(movePauseIdx).toBeGreaterThan(-1);
    const pauseGateIdx = DEALING_SRC.indexOf('await this.awaitPauseGate()', movePauseIdx);
    expect(pauseGateIdx).toBeGreaterThan(movePauseIdx);
    const slice = DEALING_SRC.slice(movePauseIdx, pauseGateIdx);
    expect(slice).toContain('this.ensurePreparedHandNumber()');
  });

  it('isolates cosmetic horse_table_talk strictly after dealReady in settlement', () => {
    const dealReadyIdx = SETTLEMENT_SRC.indexOf('const dealReady = this.dealWaitsForRecount()');
    const talkIdx = SETTLEMENT_SRC.indexOf("await runStep('horse_table_talk'");
    const sitoutIdx = SETTLEMENT_SRC.indexOf("await runStep('deferred_sitouts'");
    const leaveIdx = SETTLEMENT_SRC.indexOf("await runStep('leave_pending'");
    expect(dealReadyIdx).toBeGreaterThan(-1);
    expect(talkIdx).toBeGreaterThan(dealReadyIdx);
    expect(sitoutIdx).toBeLessThan(dealReadyIdx);
    expect(leaveIdx).toBeLessThan(dealReadyIdx);
  });
});
