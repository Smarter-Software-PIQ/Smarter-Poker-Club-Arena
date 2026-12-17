import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { buildSync } from 'esbuild';

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { Card, CardRank, CardSuit } from '../../types.js';
import {
  EquityWorkerPool,
  EquityWorkerTimeoutError,
  EquityWorkerUnavailableError,
} from './EquityWorkerPool.js';
import type { EquityWorkerPoolOptions } from './EquityWorkerPool.js';
import { computeEquity } from './equityWorker.js';

const C = (rank: CardRank, suit: CardSuit): Card => ({ rank, suit });

class LoopbackEquityWorker {
  private readonly listeners = new Map<string, Array<(...args: any[]) => void>>();

  constructor() {
    queueMicrotask(() => this.emit('message', { type: 'READY' }));
  }

  on(event: string, listener: (...args: any[]) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  postMessage(message: any): void {
    queueMicrotask(() => {
      try {
        this.emit('message', {
          type: 'EQUITY_RESULT',
          id: message.id,
          equities: computeEquity(
            message.hands,
            message.board,
            message.deadCards,
            message.iters,
            message.opts,
            message.seed
          ),
        });
      } catch (error) {
        this.emit('message', { type: 'ERROR', id: message.id, error: String(error) });
      }
    });
  }

  unref(): void {}
  async terminate(): Promise<number> {
    return 0;
  }
  private emit(event: string, value: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(value);
  }
}

const pool = new EquityWorkerPool({ size: 1, workerFactory: () => new LoopbackEquityWorker() });
beforeAll(async () => {
  await pool.ready();
});
afterAll(async () => {
  await pool.shutdown();
});

describe('EquityWorkerPool.estimateEquity', () => {
  it('AA vs KK preflop ~ 0.82 / 0.18', async () => {
    const hands: Card[][] = [
      [C('A', 'spades'), C('A', 'hearts')],
      [C('K', 'spades'), C('K', 'diamonds')],
    ];
    const eq = await pool.estimateEquity(hands, [], [], 20000);
    expect(eq).toHaveLength(2);
    expect(eq[0]).toBeGreaterThan(0.79);
    expect(eq[0]).toBeLessThan(0.86);
    expect(eq[1]).toBeGreaterThan(0.14);
    expect(eq[1]).toBeLessThan(0.21);
    expect(eq[0] + eq[1]).toBeCloseTo(1, 5);
  });

  it('is deterministic per (seed, inputs)', async () => {
    const hands: Card[][] = [
      [C('A', 'spades'), C('K', 'spades')],
      [C('Q', 'hearts'), C('Q', 'clubs')],
    ];
    const a = await pool.estimateEquity(hands, [], [], 5000, {}, 123);
    const b = await pool.estimateEquity(hands, [], [], 5000, {}, 123);
    expect(a).toEqual(b);
  });

  it('a made hand on a complete board reads 100% (single deterministic eval)', async () => {
    // Hero flopped a set of aces vs KK on a dry, fully dealt board.
    const board: Card[] = [
      C('A', 'clubs'),
      C('7', 'diamonds'),
      C('2', 'hearts'),
      C('9', 'spades'),
      C('3', 'clubs'),
    ];
    const hands: Card[][] = [
      [C('A', 'spades'), C('A', 'hearts')],
      [C('K', 'spades'), C('K', 'diamonds')],
    ];
    const eq = await pool.estimateEquity(hands, board, [], 1000);
    expect(eq[0]).toBeCloseTo(1, 5);
    expect(eq[1]).toBeCloseTo(0, 5);
  });

  it('synchronous computeEquity matches the pool for the AA vs KK matchup', () => {
    const hands: Card[][] = [
      [C('A', 'spades'), C('A', 'hearts')],
      [C('K', 'spades'), C('K', 'diamonds')],
    ];
    const eq = computeEquity(hands, [], [], 20000, {}, 999);
    expect(eq[0]).toBeGreaterThan(0.79);
    expect(eq[0]).toBeLessThan(0.86);
  });
});

interface WorkerScript {
  autoReady?: boolean;
  computeMs?: number;
}

interface PostedOperation {
  id: number;
  type: string;
  seed?: number;
}

/**
 * A worker the test drives by hand on the fake clock: READY when told (or at
 * once, like a boot that succeeds), an answer when told (or a fixed compute
 * time after each dispatch), and an exit when told.
 */
class ScriptedEquityWorker {
  readonly sent: PostedOperation[] = [];
  terminateCalls = 0;
  private readonly listeners = new Map<string, Array<(...args: any[]) => void>>();
  private readonly computing = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly script: WorkerScript = {}) {
    if (script.autoReady) queueMicrotask(() => this.ready());
  }

  on(event: string, listener: (...args: any[]) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  postMessage(message: PostedOperation): void {
    this.sent.push(message);
    if (this.script.computeMs === undefined) return;
    const done = setTimeout(() => {
      this.computing.delete(done);
      this.answer(message.id);
    }, this.script.computeMs);
    this.computing.add(done);
  }

  unref(): void {}

  async terminate(): Promise<number> {
    this.terminateCalls += 1;
    for (const done of this.computing) clearTimeout(done);
    this.computing.clear();
    return 0;
  }

  ready(): void {
    this.emit('message', { type: 'READY' });
  }

  /** Answer a posted operation (the latest by default) with a well-formed result. */
  answer(id = this.sent.at(-1)!.id, memory?: Record<string, unknown>): void {
    const operation = this.sent.find((message) => message.id === id)!;
    if (operation.type === 'INSURANCE_ALL') {
      this.emit('message', {
        type: 'INSURANCE_RESULT',
        id,
        components: [
          { equity: 82, strictLossPct: 18, pushPct: 0, exact: false, runouts: 6000 },
          { equity: 18, strictLossPct: 82, pushPct: 0, exact: false, runouts: 6000 },
        ],
        ...(memory ? { memory } : {}),
      });
    } else {
      this.emit('message', {
        type: 'EQUITY_RESULT',
        id,
        equities: [0.82, 0.18],
        ...(memory ? { memory } : {}),
      });
    }
  }

  fail(error = new Error('worker failed')): void {
    this.emit('error', error);
  }

  exit(code = 1): void {
    this.emit('exit', code);
  }

  private emit(event: string, value: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(value);
  }
}

function scriptedPool(
  options: Omit<EquityWorkerPoolOptions, 'size' | 'workerFactory'>,
  script: WorkerScript = {}
): { pool: EquityWorkerPool; workers: ScriptedEquityWorker[] } {
  const workers: ScriptedEquityWorker[] = [];
  const pool = new EquityWorkerPool({
    size: 1,
    readyTimeoutMs: 1_000,
    ...options,
    workerFactory: () => {
      const worker = new ScriptedEquityWorker(script);
      workers.push(worker);
      return worker;
    },
  });
  return { pool, workers };
}

type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

/** Observe every operation from the moment it is made; inspect it later. */
function outcome(operation: Promise<unknown>): Promise<Outcome> {
  return operation.then(
    (value) => ({ ok: true, value }),
    (error: unknown) => ({ ok: false, error })
  );
}

function timeoutStage(result: Outcome): string | undefined {
  if (result.ok) return undefined;
  expect(result.error).toBeInstanceOf(EquityWorkerTimeoutError);
  return (result.error as EquityWorkerTimeoutError).stage;
}

const HANDS: Card[][] = [
  [C('A', 'spades'), C('A', 'hearts')],
  [C('K', 'spades'), C('K', 'diamonds')],
];

/**
 * 2026-09-11: production's only equity worker was retired because a job had
 * waited in the queue, again and again, until the respawn budget was spent and
 * the pool stayed 'failed' - live equity and all-in insurance gone for the rest
 * of the process. One total caller SLA now sheds work without touching a worker;
 * only a separate dispatch-scoped hard deadline can retire one.
 */
describe('a queue wait never retires an equity worker (2026-09-11)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sheds a burst whose queue deadlines lapse without retiring the worker or spending respawn budget', async () => {
    vi.useFakeTimers();
    const { pool, workers } = scriptedPool({ jobTimeoutMs: 100, respawnBudget: 1 });
    const ready = pool.ready();
    workers[0].ready();
    await ready;

    // Twelve operations arrive at once; the one worker answers each in 30ms.
    const burst = Array.from({ length: 12 }, (_, i) =>
      outcome(pool.estimateEquity(HANDS, [], [], 100, {}, i + 1))
    );
    for (let answered = 0; answered < 3; answered++) {
      await vi.advanceTimersByTimeAsync(30);
      workers[0].answer();
    }
    // t=90: the fourth operation starts with 10ms left in its total caller SLA.
    expect(workers[0].sent).toHaveLength(4);
    // At t=100 the running caller and all queued callers expire. The active
    // worker is preserved, finishes at t=120, and remains available.
    await vi.advanceTimersByTimeAsync(30);
    workers[0].answer();

    const settled = await Promise.all(burst);
    expect(settled.slice(0, 3).map((result) => result.ok)).toEqual([true, true, true]);
    expect(timeoutStage(settled[3])).toBe('execution');
    expect(settled.slice(4).map(timeoutStage)).toEqual(Array(8).fill('queue'));
    // The worker that was busy with somebody else's answer was never touched.
    expect(workers).toHaveLength(1);
    expect(workers[0].terminateCalls).toBe(0);
    expect(workers[0].sent).toHaveLength(4);
    expect(pool.status()).toMatchObject({
      phase: 'ready',
      readyWorkers: 1,
      queueDepth: 0,
      queueExpirations: 8,
      executionTimeouts: 0,
      respawnBudgetRemaining: 1,
      nextRecoveryAt: null,
      lastError: null,
    });

    const next = pool.estimateEquity(HANDS, [], [], 100, {}, 99);
    workers[0].answer();
    await expect(next).resolves.toEqual([0.82, 0.18]);
    await pool.shutdown();
  });

  it('stays up through a sustained surge that used to spend the budget and fail for good', async () => {
    vi.useFakeTimers();
    // Production's shape: one worker, ten respawns, and three seconds of
    // operations arriving three times faster than the worker can answer them.
    const { pool, workers } = scriptedPool(
      { jobTimeoutMs: 100, respawnBudget: 10 },
      { autoReady: true, computeMs: 30 }
    );
    await pool.ready();

    const surge: Array<Promise<Outcome>> = [];
    for (let t = 0; t < 3_000; t += 10) {
      surge.push(outcome(pool.estimateEquity(HANDS, [], [], 100, {}, t + 1)));
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(1_000);
    const settled = await Promise.all(surge);

    expect(pool.status()).toMatchObject({ phase: 'ready', readyWorkers: 1, executionTimeouts: 0 });
    expect(workers).toHaveLength(1);
    expect(workers[0].terminateCalls).toBe(0);
    // The worker answered back to back for the whole surge (3,000ms / 30ms);
    // everything it could not reach in time was shed at the queue.
    const answered = settled.filter((result) => result.ok).length;
    const timedOut = settled.filter((result) => !result.ok);
    expect(answered).toBeGreaterThan(0);
    expect(timedOut.every((result) => timeoutStage(result) !== undefined)).toBe(true);
    expect(pool.status().queueExpirations).toBe(
      timedOut.filter((result) => timeoutStage(result) === 'queue').length
    );
    await pool.shutdown();
  });

  it('retires only a hard hang, cools down after exhaustion, recovers, and clears every timer', async () => {
    vi.useFakeTimers();
    const { pool, workers } = scriptedPool({
      jobTimeoutMs: 100,
      hardJobTimeoutMs: 200,
      respawnBudget: 1,
      recoveryCooldownMs: 500,
      maxRecoveryCooldownMs: 1_000,
    });
    const ready = pool.ready();
    workers[0].ready();
    await ready;

    const firstHang = outcome(pool.estimateInsurance(HANDS, [], 'nlh', false));
    await vi.advanceTimersByTimeAsync(100);
    expect(timeoutStage(await firstHang)).toBe('execution');
    expect(workers[0].terminateCalls).toBe(0);
    expect(pool.status()).toMatchObject({ phase: 'ready', busyWorkers: 1, executionTimeouts: 0 });

    // Only the 200ms dispatch-scoped hard deadline plus one poll turn retires it.
    await vi.advanceTimersByTimeAsync(101);
    expect(workers[0].terminateCalls).toBe(1);
    expect(pool.status()).toMatchObject({
      phase: 'degraded',
      readyWorkers: 0,
      recoveryInFlight: true,
      routingReady: true,
      acceptingWork: false,
      executionTimeouts: 1,
      respawnBudgetRemaining: 0,
      nextRecoveryAt: null,
    });

    await vi.advanceTimersByTimeAsync(250);
    expect(workers).toHaveLength(2);
    workers[1].ready();
    expect(pool.status()).toMatchObject({ phase: 'ready', readyWorkers: 1 });

    // With no successful completion to refill the budget, a second hard hang
    // enters the exhausted cooldown and therefore stops routing.
    const secondHang = outcome(pool.estimateEquity(HANDS, []));
    await vi.advanceTimersByTimeAsync(100);
    expect(timeoutStage(await secondHang)).toBe('execution');
    await vi.advanceTimersByTimeAsync(101);
    expect(workers[1].terminateCalls).toBe(1);
    expect(pool.status()).toMatchObject({
      phase: 'failed',
      readyWorkers: 0,
      recoveryInFlight: false,
      routingReady: false,
      acceptingWork: false,
      executionTimeouts: 2,
      respawnBudgetRemaining: 0,
    });
    expect(pool.status().nextRecoveryAt).not.toBeNull();

    await vi.advanceTimersByTimeAsync(500);
    expect(workers).toHaveLength(3);
    expect(pool.status()).toMatchObject({ recoveryInFlight: true, routingReady: true });
    workers[2].ready();
    const recovered = pool.estimateEquity(HANDS, []);
    workers[2].answer();
    await expect(recovered).resolves.toEqual([0.82, 0.18]);

    await pool.shutdown();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reads an answer that arrived during a main-thread stall before condemning the worker', async () => {
    // Real timers and a real worker: the ordering under test is the event
    // loop's own, which a fake clock does not reproduce.
    const source = `
      const { parentPort } = require('node:worker_threads');
      parentPort.postMessage({ type: 'READY' });
      parentPort.on('message', (message) => {
        parentPort.postMessage({ type: 'EQUITY_RESULT', id: message.id, equities: [0.5, 0.5] });
      });
    `;
    const pool = new EquityWorkerPool({
      size: 1,
      workerFactory: () => new Worker(source, { eval: true }),
      readyTimeoutMs: 5_000,
      jobTimeoutMs: 50,
      hardJobTimeoutMs: 100,
      respawnBudget: 0,
    });
    await pool.ready();
    try {
      // Ask from the check phase, then hold the main thread well past the
      // caller and hard budgets. The worker answers at once, and its answer
      // waits on the port: the next loop turn expires the caller, then reads
      // the answer (poll), then reaches the hard-deadline grace (check).
      let pending!: Promise<number[]>;
      await new Promise<void>((resolve) => {
        setImmediate(() => {
          pending = pool.estimateEquity(HANDS, [], [], 100, {}, 11);
          const until = Date.now() + 400;
          while (Date.now() < until) {
            // The main thread is busy elsewhere, as it was thawing 955 tables.
          }
          resolve();
        });
      });
      await expect(pending).rejects.toThrow('timed out after 50ms');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(pool.status()).toMatchObject({
        phase: 'ready',
        readyWorkers: 1,
        busyWorkers: 0,
        executionTimeouts: 0,
      });
    } finally {
      await pool.shutdown();
    }
  });

  it('keeps insurance ahead of cosmetic equity and sheds the equity that waited too long', async () => {
    vi.useFakeTimers();
    const { pool, workers } = scriptedPool({ jobTimeoutMs: 100, respawnBudget: 0 });
    const ready = pool.ready();
    workers[0].ready();
    await ready;

    const running = outcome(pool.estimateEquity(HANDS, [], [], 100, {}, 1));
    const cosmeticOne = outcome(pool.estimateEquity(HANDS, [], [], 100, {}, 2));
    const cosmeticTwo = outcome(pool.estimateEquity(HANDS, [], [], 100, {}, 3));
    await vi.advanceTimersByTimeAsync(50);
    const insurance = outcome(pool.estimateInsurance(HANDS, [], 'nlh', false));
    await vi.advanceTimersByTimeAsync(10);
    workers[0].answer();
    // t=60: insurance, asked for last, starts ahead of both older cosmetic operations.
    expect(workers[0].sent.map((message) => message.type)).toEqual(['EQUITY', 'INSURANCE_ALL']);
    // t=100 sheds the cosmetic pair; the newer pricing caller still has time.
    await vi.advanceTimersByTimeAsync(60);
    workers[0].answer();

    expect((await running).ok).toBe(true);
    expect((await insurance).ok).toBe(true);
    expect([await cosmeticOne, await cosmeticTwo].map(timeoutStage)).toEqual(['queue', 'queue']);
    expect(workers[0].sent).toHaveLength(2);
    expect(workers[0].terminateCalls).toBe(0);
    expect(pool.status()).toMatchObject({ phase: 'ready', queueExpirations: 2 });
    await pool.shutdown();
  });
});

/**
 * 2026-09-11: a spent respawn budget used to be permanent - nothing ever spawned
 * a worker again until the process restarted. It is a cooldown now.
 */
describe('a spent equity pool recovers on its own (2026-09-11)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('cools down once the respawn budget is spent, then refills it and serves again', async () => {
    vi.useFakeTimers();
    const { pool, workers } = scriptedPool({
      respawnBudget: 1,
      recoveryCooldownMs: 1_000,
      maxRecoveryCooldownMs: 4_000,
    });
    const ready = pool.ready();
    workers[0].ready();
    await ready;

    // The only worker dies, and so does its one respawn: the budget is spent.
    workers[0].exit(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(workers).toHaveLength(2);
    workers[1].exit(1);
    const spentAt = Date.now();
    expect(pool.status()).toMatchObject({ phase: 'failed', readyWorkers: 0 });
    // While it cools down, work is refused at once: never queued, never computed here.
    await expect(pool.estimateEquity(HANDS, [])).rejects.toBeInstanceOf(
      EquityWorkerUnavailableError
    );
    const cooling = pool.status();

    await vi.advanceTimersByTimeAsync(999);
    expect(workers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    // The cooldown is over: the budget is refilled and the pool spawns back to size.
    expect(workers).toHaveLength(3);
    workers[2].ready();
    expect(pool.status()).toMatchObject({
      phase: 'ready',
      readyWorkers: 1,
      recoveries: 1,
      nextRecoveryAt: null,
      respawnBudgetRemaining: 1,
    });
    const priced = pool.estimateInsurance(HANDS, [], 'nlh', false);
    workers[2].answer();
    await expect(priced).resolves.toHaveLength(2);

    // What /health carried while the pool was cooling down.
    expect(cooling).toMatchObject({
      phase: 'failed',
      queueDepth: 0,
      respawnBudgetRemaining: 0,
      nextRecoveryAt: spentAt + 1_000,
      recoveries: 0,
    });
    await pool.shutdown();
  });

  it('doubles the cooldown while recoveries fail and resets it on the first completion', async () => {
    vi.useFakeTimers();
    const { pool, workers } = scriptedPool({
      respawnBudget: 0,
      recoveryCooldownMs: 1_000,
      maxRecoveryCooldownMs: 3_000,
    });
    const ready = pool.ready();
    workers[0].ready();
    await ready;
    const cooldownAfterLosing = (worker: ScriptedEquityWorker): number => {
      worker.exit(1);
      return pool.status().nextRecoveryAt! - Date.now();
    };

    expect(cooldownAfterLosing(workers[0])).toBe(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cooldownAfterLosing(workers[1])).toBe(2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(cooldownAfterLosing(workers[2])).toBe(3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(cooldownAfterLosing(workers[3])).toBe(3_000);
    await vi.advanceTimersByTimeAsync(3_000);

    // This recovery completes an operation, so the next loss starts from the base.
    workers[4].ready();
    const served = pool.estimateEquity(HANDS, [], [], 100, {}, 7);
    workers[4].answer();
    await served;
    expect(cooldownAfterLosing(workers[4])).toBe(1_000);
    expect(pool.status().recoveries).toBe(4);
    await pool.shutdown();
  });

  it('retires a replacement that never authors READY, so a hung boot cannot wedge recovery', async () => {
    vi.useFakeTimers();
    const { pool, workers } = scriptedPool({
      readyTimeoutMs: 200,
      respawnBudget: 1,
      recoveryCooldownMs: 1_000,
    });
    const ready = pool.ready();
    workers[0].ready();
    await ready;

    workers[0].exit(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(workers).toHaveLength(2);
    // The replacement boots and never says READY.
    await vi.advanceTimersByTimeAsync(199);
    expect(workers[1].terminateCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(workers[1].terminateCalls).toBe(1);
    expect(pool.status()).toMatchObject({ phase: 'failed', respawnBudgetRemaining: 0 });
    expect(pool.status().lastError).toContain('did not become ready within 200ms');

    await vi.advanceTimersByTimeAsync(1_000);
    expect(workers).toHaveLength(3);
    workers[2].ready();
    expect(pool.status()).toMatchObject({ phase: 'ready', readyWorkers: 1, recoveries: 1 });
    await pool.shutdown();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop() during the cooldown cancels the recovery and leaves nothing armed', async () => {
    vi.useFakeTimers();
    const { pool, workers } = scriptedPool({ respawnBudget: 0, recoveryCooldownMs: 1_000 });
    const ready = pool.ready();
    workers[0].ready();
    await ready;
    workers[0].exit(1);
    expect(pool.status().nextRecoveryAt).not.toBeNull();
    expect(vi.getTimerCount()).toBe(1);

    await pool.shutdown();
    expect(vi.getTimerCount()).toBe(0);
    expect(pool.status()).toMatchObject({ phase: 'stopped', nextRecoveryAt: null });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(workers).toHaveLength(1);
    expect(pool.status().phase).toBe('stopped');
  });

  it('stop() while a respawn or a replacement boot is pending leaves nothing armed either', async () => {
    vi.useFakeTimers();
    for (const stopAfterMs of [0, 250]) {
      const { pool, workers } = scriptedPool({ respawnBudget: 1 });
      const ready = pool.ready();
      workers[0].ready();
      await ready;
      workers[0].exit(1);
      // 0ms: the respawn is still waiting. 250ms: its replacement is booting
      // under a READY deadline.
      await vi.advanceTimersByTimeAsync(stopAfterMs);
      expect(workers).toHaveLength(stopAfterMs === 0 ? 1 : 2);
      expect(vi.getTimerCount()).toBe(1);

      await pool.shutdown();
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});

describe('retired equity workers retain capacity until termination completes', () => {
  afterEach(() => vi.useRealTimers());

  it.each([-3_600_000, 3_600_000])(
    'keeps the retirement deadline monotonic across a %i ms wall-clock change',
    async (offset) => {
      vi.useFakeTimers({
        toFake: [
          'Date',
          'performance',
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
        ],
      });
      let finish!: (code: number) => void;
      const termination = new Promise<number>((resolve) => {
        finish = resolve;
      });
      const worker = new ScriptedEquityWorker();
      worker.terminate = () => termination;
      const factory = vi.fn(() => worker);
      const bounded = new EquityWorkerPool({ size: 1, readyTimeoutMs: 20, workerFactory: factory });
      const ready = bounded.ready();
      worker.ready();
      await ready;
      worker.fail();
      try {
        vi.setSystemTime(Date.now() + offset);
        expect(bounded.status().routingReady).toBe(true);
        await vi.advanceTimersByTimeAsync(21);
        expect(bounded.status()).toMatchObject({ retiringWorkers: 1, routingReady: false });
        expect(factory).toHaveBeenCalledTimes(1);
      } finally {
        finish(1);
        await bounded.shutdown();
      }
    }
  );

  it('does not create a replacement while a retired worker still owns memory', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    let finishTermination!: (code: number) => void;
    const termination = new Promise<number>((resolve) => {
      finishTermination = resolve;
    });
    const workers: ScriptedEquityWorker[] = [];
    const bounded = new EquityWorkerPool({
      size: 1,
      workerFactory: () => {
        const worker = new ScriptedEquityWorker();
        if (workers.length === 0) worker.terminate = () => termination;
        workers.push(worker);
        return worker;
      },
    });
    const ready = bounded.ready();
    workers[0].ready();
    await ready;
    workers[0].fail();
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(workers).toHaveLength(1);
      expect(bounded.status()).toMatchObject({
        retiringWorkers: 1,
        workerMemory: [null],
        routingReady: true,
        recoveryInFlight: true,
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(bounded.status()).toMatchObject({ retiringWorkers: 1, routingReady: false });
      expect(workers).toHaveLength(1);
      finishTermination(1);
      await vi.advanceTimersByTimeAsync(250);
      expect(workers).toHaveLength(2);
      workers[1].ready();
      expect(bounded.status().readyWorkers).toBe(1);
    } finally {
      finishTermination(1);
      await bounded.shutdown();
    }
  });
});

describe('equity shutdown joins all owned worker terminations', () => {
  afterEach(() => vi.useRealTimers());

  it('joins an already retiring worker and never respawns after shutdown', async () => {
    vi.useFakeTimers();
    const worker = new ScriptedEquityWorker();
    let finish!: (code: number) => void;
    worker.terminate = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        })
    );
    const factory = vi.fn(() => worker);
    const bounded = new EquityWorkerPool({ size: 1, workerFactory: factory });
    const ready = bounded.ready();
    worker.ready();
    await ready;
    worker.fail();
    let stopped = false;
    const stop = bounded.shutdown().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stopped).toBe(false);
    expect(bounded.status().retiringWorkers).toBe(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    finish(1);
    await stop;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(bounded.status()).toMatchObject({ phase: 'stopped', retiringWorkers: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cannot certify a failed termination as stopped on a repeated shutdown', async () => {
    const worker = new ScriptedEquityWorker();
    worker.terminate = vi.fn(async () => {
      throw new Error('termination outcome unknown');
    });
    const bounded = new EquityWorkerPool({ size: 1, workerFactory: () => worker });
    const ready = bounded.ready();
    worker.ready();
    await ready;
    await expect(bounded.shutdown()).rejects.toThrow('termination outcome unknown');
    await expect(bounded.shutdown()).rejects.toThrow('termination outcome unknown');
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(bounded.status()).toMatchObject({ phase: 'stopping', retiringWorkers: 1 });
  });
});

describe('equity queue memory admission', () => {
  afterEach(() => vi.useRealTimers());

  it('bounds a burst before allocating more queued timers and releases capacity on expiry', async () => {
    vi.useFakeTimers();
    const { pool, workers } = scriptedPool({ maxQueuedJobs: 2, jobTimeoutMs: 100 });
    const ready = pool.ready();
    workers[0].ready();
    await ready;
    const jobs = Array.from({ length: 100 }, (_, seed) =>
      outcome(pool.estimateEquity(HANDS, [], [], 100, {}, seed))
    );
    try {
      expect(pool.status().queueDepth).toBe(2);
      expect(vi.getTimerCount()).toBe(4); // active soft+hard, two queued soft
      await vi.advanceTimersByTimeAsync(100);
      expect(pool.status()).toMatchObject({ queueDepth: 0, queuedBytes: 0 });
      workers[0].answer();
      const next = pool.estimateEquity(HANDS, []);
      workers[0].answer();
      await next;
      expect((await Promise.all(jobs)).filter((job) => !job.ok)).toHaveLength(100);
    } finally {
      await pool.shutdown();
    }
  });

  it('admits insurance by shedding queued cosmetic work, never active work', async () => {
    const { pool, workers } = scriptedPool({ maxQueuedJobs: 1 });
    const ready = pool.ready();
    workers[0].ready();
    await ready;
    const active = outcome(pool.estimateEquity(HANDS, []));
    const cosmetic = outcome(pool.estimateEquity(HANDS, []));
    const insurance = pool.estimateInsurance(HANDS, [], 'nlh');
    try {
      expect((await cosmetic).ok).toBe(false);
      expect(workers[0].sent).toHaveLength(1);
      workers[0].answer();
      await active;
      expect(workers[0].sent[1].type).toBe('INSURANCE_ALL');
      workers[0].answer();
      await insurance;
      expect(workers[0].terminateCalls).toBe(0);
      expect(pool.status()).toMatchObject({ queueDepth: 0, queuedBytes: 0 });
    } finally {
      await pool.shutdown();
    }
  });
});

describe('equity queue byte accounting', () => {
  it('enforces bytes independently of count and returns bytes on dispatch and shutdown', async () => {
    const { pool, workers } = scriptedPool({ maxQueuedJobs: 100, maxQueuedBytes: 600 });
    const ready = pool.ready();
    workers[0].ready();
    await ready;
    const active = outcome(pool.estimateEquity(HANDS, [], [], 100, {}, 1));
    const waiting = Array.from({ length: 10 }, () =>
      outcome(pool.estimateEquity(HANDS, [], [], 100, {}, 1))
    );
    const status = pool.status();
    expect(status.queueDepth).toBeGreaterThan(0);
    expect(status.queueDepth).toBeLessThan(10);
    expect(status.queuedBytes).toBeGreaterThan(0);
    expect(status.queuedBytes).toBeLessThanOrEqual(600);
    workers[0].answer();
    await active;
    expect(pool.status().queuedBytes).toBeLessThan(status.queuedBytes);
    await pool.shutdown();
    await Promise.all(waiting);
    expect(pool.status()).toMatchObject({ queuedBytes: 0, queueDepth: 0 });
  });

  it('never displaces admitted insurance when only insurance occupies the queue', async () => {
    const { pool, workers } = scriptedPool({ maxQueuedJobs: 1 });
    const ready = pool.ready();
    workers[0].ready();
    await ready;
    const active = outcome(pool.estimateInsurance(HANDS, [], 'nlh'));
    const first = pool.estimateInsurance(HANDS, [], 'nlh');
    await expect(pool.estimateInsurance(HANDS, [], 'nlh')).rejects.toThrow('capacity exhausted');
    workers[0].answer();
    await active;
    workers[0].answer();
    await first;
    await pool.shutdown();
  });

  it('recycles a worker at an idle boundary after heapUsedBytes exceeds maxWorkerHeapUsedBytes without failing the job or spending respawnBudget (2026-12-15 Wave 3B)', async () => {
    vi.useFakeTimers({ now: 1_760_000_000_000 });
    try {
      const { pool, workers } = scriptedPool({
        maxWorkerHeapUsedBytes: 64 * 1024 * 1024,
        respawnBudget: 3,
      });
      const ready = pool.ready();
      workers[0].ready();
      await ready;

      const job = pool.estimateEquity(HANDS, []);
      workers[0].answer(undefined, {
        source: 'node_v8_heap_statistics',
        threadId: 1,
        shardIndex: 0,
        sampledAtMs: Date.now(),
        heapUsedBytes: 96 * 1024 * 1024,
        heapTotalBytes: 128 * 1024 * 1024,
        heapLimitBytes: 256 * 1024 * 1024,
      });
      expect(await job).toEqual([0.82, 0.18]);
      // Worker terminated and replacement spawned cleanly with intact respawnBudget and null lastError.
      expect(workers[0].terminateCalls).toBe(1);
      await vi.advanceTimersByTimeAsync(250);
      expect(workers).toHaveLength(2);
      workers[1].ready();
      expect(pool.status()).toMatchObject({
        phase: 'ready',
        readyWorkers: 1,
        respawnBudgetRemaining: 3,
        lastError: null,
      });
      await pool.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it('surfaces synchronous workerFactory spawn errors on ready timeout instead of masking them', async () => {
    vi.useFakeTimers({ now: 1_760_000_000_000 });
    try {
      const pool = new EquityWorkerPool({
        size: 1,
        readyTimeoutMs: 200,
        respawnBudget: 0,
        workerFactory: () => {
          throw new Error('Initiated Worker with invalid execArgv flags: --max-semi-space-size=64');
        },
      });
      const ready = pool.ready();
      const caught = ready.catch((err: unknown) => err);
      await vi.advanceTimersByTimeAsync(250);
      const err = await caught;
      expect(err).toBeInstanceOf(EquityWorkerUnavailableError);
      expect((err as Error).message).toContain('did not become ready within 200ms');
      expect((err as Error).message).toContain('--max-semi-space-size=64');
      await pool.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it('boots a real EquityWorkerPool under the exact production server/Dockerfile Node CMD flags (2026-12-15 Backup catch)', async () => {
    const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
    const dockerfile = readFileSync(resolve(serverRoot, 'Dockerfile'), 'utf8');
    const cmdLine = dockerfile
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.startsWith('CMD ['));
    expect(cmdLine).toBeTruthy();
    const cmdTokens = JSON.parse(cmdLine!.slice('CMD '.length)) as string[];
    const nodeFlags = cmdTokens.slice(1, -1);
    expect(nodeFlags).toContain('--max-semi-space-size=64');
    expect(nodeFlags).toContain('--max-old-space-size=12288');

    const workDir = mkdtempSync(join(tmpdir(), 'eq-docker-flags-'));
    try {
      buildSync({
        entryPoints: [
          fileURLToPath(new URL('./EquityWorkerPool.ts', import.meta.url)),
          fileURLToPath(new URL('./equityWorker.ts', import.meta.url)),
        ],
        outdir: workDir,
        bundle: true,
        platform: 'node',
        format: 'esm',
      });
      const bootFile = join(workDir, 'boot.mjs');
      const poolUrl = pathToFileURL(join(workDir, 'EquityWorkerPool.js')).href;
      writeFileSync(
        bootFile,
        [
          `import { EquityWorkerPool } from ${JSON.stringify(poolUrl)};`,
          'const keepAlive = setTimeout(() => {}, 15000);',
          'const pool = new EquityWorkerPool({ size: 1, readyTimeoutMs: 10000 });',
          'try {',
          '  const status = await pool.ready();',
          "  const eq = await pool.estimateEquity([[{ rank: 'A', suit: 'spades' }, { rank: 'A', suit: 'hearts' }], [{ rank: 'K', suit: 'spades' }, { rank: 'K', suit: 'hearts' }]], [], [], 500, {}, 7);",
          '  console.log(JSON.stringify({ phase: status.phase, readyWorkers: status.readyWorkers, eq, lastError: status.lastError }));',
          '} finally {',
          '  clearTimeout(keepAlive);',
          '  await pool.shutdown();',
          '}',
        ].join('\n')
      );

      const execFileAsync = promisify(execFile);
      const { stdout } = await execFileAsync(process.execPath, [...nodeFlags, bootFile], {
        cwd: workDir,
        timeout: 20_000,
      });
      const parsed = JSON.parse(stdout.trim()) as {
        phase: string;
        readyWorkers: number;
        eq: number[];
        lastError: string | null;
      };
      expect(parsed.phase).toBe('ready');
      expect(parsed.readyWorkers).toBe(1);
      expect(parsed.lastError).toBeNull();
      expect(parsed.eq[0]).toBeGreaterThan(0.7);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 25_000);
});
