/**
 * LAW (determ21, PLO lead-21, 2026-12-17): a worker memory hydrated from the shared own-history cache after a worker
 * restart decides exactly as one hydrated from a fresh database read of the same window, with opponent memory ON,
 * whether ownPublicHistoryIsAsOfItsRead is off (packet stamped at delivery) or on (stamped with the read instant).
 *
 * Why: Wave 7B (#13477) put a 15-minute process-wide cache in front of this decision input, and the repository's
 * flag-off check replays decisions with opponent memory off and never restarts a worker or hydrates a memory, so a
 * change to what a new worker memory hydrates from could not show up in it (determ21 BARS.md B2;
 * docs/horse-root-causes.d/a-cache-in-front-of-a-horse-decision-input-hid-its-read-time.md).
 *
 * How: each run is a REAL client and worker runtime (HorseLogic, HorseMind and the observer reads) started cold, as a
 * restarted worker is; its loader hands the same 32-hand window and reports how it was served. Runs: fresh read, and
 * a shared-cache hit read earlier, each with the option off and on. Every run makes the same decision and reads the
 * same opponent counts; with the option on the hit's packet carries the read instant, off the delivery time.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HorseDecisionWorkerRequest } from './protocol.js';
import { LiveHorseDecisionWorkerClient, type WorkerLike } from './client.js';
import { buildHorseDecisionKey } from './protocol.js';
import { captureHorseHandJournalContext } from '../HorseDecisionHandBinding.js';
import { horseObserverReadContextFromRequest } from '../HorseObserverReadContext.js';
import { HorseLogic } from '../HorseLogic.js';
import { HorseMind } from '../HorseMind.js';
import { setOwnPublicHistoryAsOfReadForTest } from './ownPublicHistoryAsOfReadSwitch.js';
import type { HorseOwnHistoryServed } from './ownPublicHistoryProvenance.js';
import {
  workerHarness,
  requestAt,
  heroId,
  opponentId,
  tableId,
} from '../../testing/horseRegression/plan/fixture.js';

const NOW = Date.UTC(2026, 11, 11, 18, 0, 0);
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => {
  setOwnPublicHistoryAsOfReadForTest(false);
  vi.restoreAllMocks();
});

interface Outcome {
  action: string;
  amount: number | null;
  hands: number;
  folds: number;
  availableAtMs: number | null;
}

async function coldRun(served: 'fresh' | 'shared_cache', asOfRead: boolean): Promise<Outcome> {
  setOwnPublicHistoryAsOfReadForTest(asOfRead);
  const reads: Array<{ hands: number; folds: number }> = [];
  class LocalWorker extends EventEmitter implements WorkerLike {
    readonly sent: HorseDecisionWorkerRequest[] = [];
    readonly h = workerHarness(
      {
        decide: (...args) => {
          const decision = HorseLogic.decide(...args);
          reads.push({
            hands: HorseMind.getStats(opponentId)?.hands ?? 0,
            folds: HorseMind.getStats(opponentId)?.folds ?? 0,
          });
          return decision;
        },
      },
      (m) => queueMicrotask(() => this.emit('message', structuredClone(m)))
    );
    postMessage(m: HorseDecisionWorkerRequest) {
      this.sent.push(structuredClone(m));
      this.h.runtime.receive(structuredClone(m));
    }
    async terminate() {
      await this.h.close();
      return 0;
    }
  }
  const worker = new LocalWorker();
  const t = NOW - 1000;
  const first = requestAt(1, tableId, 1000100);
  first.gameState.actionHistory!.forEach((a, i) => {
    a.timestamp = t + i;
  });
  first.handJournalContext = captureHorseHandJournalContext(first.gameState.actionHistory!);
  first.decisionTimeMs = NOW + 100;
  first.decisionKey = buildHorseDecisionKey(first);
  const context = horseObserverReadContextFromRequest(first)!;
  const hands = Array.from({ length: 32 }, (_, i) => ({
    handId: `66666666-6666-4666-8666-${String(i + 1).padStart(12, '0')}`,
    tableId,
    handNumber: 1000060 + i,
    observerId: heroId,
    observerSeat: 1,
    position: 'BTN',
    playersDealt: 2,
    variant: 'nlh',
    format: 'cash',
    playedAtMs: t - 1000 + i * 10,
    bigBlind: 2,
    actions: [
      {
        seat: 1,
        userId: heroId,
        action: 'raise',
        amount: 6,
        stage: 'preflop',
        timestamp: t - 1005 + i * 10,
        isFullRaise: true,
      },
      {
        seat: 2,
        userId: opponentId,
        action: i < 16 ? 'fold' : 'call',
        amount: i < 16 ? 0 : 6,
        stage: 'preflop',
        timestamp: t - 1004 + i * 10,
      },
    ],
    results: [
      { user_id: heroId, net: 2 },
      { user_id: opponentId, net: -2 },
    ],
  }));
  const window = { version: 1, source: 'original_dealt_public_v1', context, capped: false, hands };
  // A shared-cache hit was read before this worker started (after the window's last hand); a fresh read, now.
  const readAtMs = served === 'fresh' ? NOW : t - 500;
  const client = new LiveHorseDecisionWorkerClient({
    workerFactory: () => worker,
    ownPublicHistory: async (_ctx, _report, report) => {
      report?.({ source: served, readAtMs, ownHandsSinceRead: 0 } satisfies HorseOwnHistoryServed);
      return structuredClone(window);
    },
    jobTimeoutMs: 5000,
  });
  try {
    await worker.h.runtime.start();
    await client.ready();
    await client.decideFast(first);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const next = requestAt(3, tableId, 1000101);
    next.gameState.actionHistory!.forEach((a, i) => {
      a.timestamp = t + 100 + i;
    });
    next.handJournalContext = captureHorseHandJournalContext(next.gameState.actionHistory!);
    next.decisionTimeMs = NOW + 200;
    next.decisionKey = buildHorseDecisionKey(next);
    const result = await client.decideFast(next);
    const sentPacket = worker.sent
      .filter((m) => m.type === 'DECIDE_FAST')
      .map((m) => (m as { ownPublicHistory?: { availableAtMs: number } }).ownPublicHistory)
      .find((p) => p !== undefined);
    return {
      action: result.decision.action,
      amount: result.decision.amount ?? null,
      hands: reads.at(-1)!.hands,
      folds: reads.at(-1)!.folds,
      availableAtMs: sentPacket?.availableAtMs ?? null,
    };
  } finally {
    await client.stop();
    await worker.h.close();
    HorseMind.reset();
  }
}

it('a shared-cache hydration after a restart decides as a fresh read of the same window, option off and on (B2)', async () => {
  const fresh = await coldRun('fresh', false);
  const hitOff = await coldRun('shared_cache', false);
  const hitOn = await coldRun('shared_cache', true);
  const freshOn = await coldRun('fresh', true);
  // memory is really on: the hydrated window reached the decision
  expect(fresh.hands).toBe(33);
  expect(fresh.folds).toBe(16);
  for (const run of [hitOff, hitOn, freshOn]) {
    expect({ action: run.action, amount: run.amount, hands: run.hands, folds: run.folds }).toEqual({
      action: fresh.action,
      amount: fresh.amount,
      hands: fresh.hands,
      folds: fresh.folds,
    });
  }
  // the stamp: delivery time when off, the read instant when on
  expect(hitOff.availableAtMs).toBe(NOW);
  expect(hitOn.availableAtMs).toBe(NOW - 1000 - 500);
  expect(freshOn.availableAtMs).toBe(NOW);
});
