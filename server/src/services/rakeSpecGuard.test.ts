/**
 * The rake spec guard (Chip Accounting Standard R7, 2026-09-02) under Dan's
 * risk ruling: a mismatch ALERTS ONCE PER BOOT and never blocks dealing.
 *
 * Pins:
 *   - match: no alert, state says the two agree;
 *   - mismatch: one CRITICAL `RakeSpec.drift` with both checksums and both
 *     canonical texts; a second tick of the SAME mismatch files nothing; a
 *     tick that finds a DIFFERENT database checksum still files nothing
 *     (once per boot, not once per checksum); the drift state is published;
 *   - resolved: an info `RakeSpec.drift_resolved` when the two agree again;
 *   - a match closes every open `RakeSpec.drift` row, including one filed by the
 *     engine this process replaced at a cutover; a mismatch never closes one;
 *   - unavailable: a warning, and the previous verdict is kept;
 *   - nothing here exposes a "blocked" flag and nothing in the engine reads
 *     one - the only import of the drift state is /health in GameServer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const mockRaiseAlert = vi.fn(async () => undefined);
vi.mock('./financialAlerts.js', () => ({
  raiseFinancialAlert: (...args: unknown[]) => mockRaiseAlert(...(args as [])),
}));
vi.mock('./errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('./supabase.js', () => ({ supabase: { rpc: vi.fn() } }));

const guard = await import('./rakeSpecGuard.js');
const spec = await import('../config/rakeSpec.js');

type Rpc = (fn: string) => Promise<{ data: unknown; error: unknown }>;
const clientReturning = (checksum: unknown, canonical = 'db-canonical'): { rpc: Rpc } => ({
  rpc: async (fn: string) => {
    if (fn === 'fn_rake_spec_checksum') return { data: checksum, error: null };
    if (fn === 'fn_rake_spec_canonical') return { data: canonical, error: null };
    return { data: null, error: new Error(`unexpected rpc ${fn}`) };
  },
});
const failingClient: { rpc: Rpc } = {
  rpc: async () => ({ data: null, error: new Error('PGRST002 schema cache reload') }),
};

const OTHER = 'ffffffffffffffffffffffffffffffff';
const THIRD = '00000000000000000000000000000000';

beforeEach(() => {
  mockRaiseAlert.mockClear();
  guard.resetRakeSpecGuardForTests();
});

afterEach(async () => {
  await guard.stopRakeSpecGuard();
  vi.useRealTimers();
});

describe('rakeSpecGuard: match', () => {
  it('files no alert and publishes agreement', async () => {
    const v = await guard.verifyRakeSpecAgainstDatabase(clientReturning(spec.rakeSpecChecksum()));
    expect(v).toBe('match');
    expect(mockRaiseAlert).not.toHaveBeenCalled();
    const s = spec.rakeSpecDriftState();
    expect(s.drifted).toBe(false);
    expect(s.databaseChecksum).toBe(spec.rakeSpecChecksum());
    expect(s.compiledChecksum).toBe(spec.rakeSpecChecksum());
  });
});

describe('rakeSpecGuard: mismatch', () => {
  it('files ONE critical RakeSpec.drift with both checksums and both canonical texts', async () => {
    const v = await guard.verifyRakeSpecAgainstDatabase(clientReturning(OTHER, 'the-db-text'));
    expect(v).toBe('mismatch');
    expect(mockRaiseAlert).toHaveBeenCalledTimes(1);
    const [severity, kind, , ctx] = mockRaiseAlert.mock.calls[0] as unknown as [
      string,
      string,
      string,
      Record<string, unknown>,
    ];
    expect(severity).toBe('critical');
    expect(kind).toBe('RakeSpec.drift');
    expect(ctx.compiledChecksum).toBe(spec.rakeSpecChecksum());
    expect(ctx.databaseChecksum).toBe(OTHER);
    expect(ctx.compiledCanonical).toBe(spec.rakeSpecCanonical());
    expect(ctx.databaseCanonical).toBe('the-db-text');
    expect(spec.rakeSpecDriftState().drifted).toBe(true);
    expect(spec.rakeSpecDriftState().detail).toContain('dealing continues');
  });

  it('is deduped once per boot: the same drift and a different drift both file nothing more', async () => {
    await guard.verifyRakeSpecAgainstDatabase(clientReturning(OTHER));
    await guard.verifyRakeSpecAgainstDatabase(clientReturning(OTHER));
    await guard.verifyRakeSpecAgainstDatabase(clientReturning(THIRD));
    expect(mockRaiseAlert).toHaveBeenCalledTimes(1);
    expect(spec.rakeSpecDriftState().databaseChecksum).toBe(THIRD);
  });

  it('files an info RakeSpec.drift_resolved when the two agree again', async () => {
    await guard.verifyRakeSpecAgainstDatabase(clientReturning(OTHER));
    const v = await guard.verifyRakeSpecAgainstDatabase(clientReturning(spec.rakeSpecChecksum()));
    expect(v).toBe('match');
    const kinds = mockRaiseAlert.mock.calls.map((c) => (c as unknown as [string, string])[1]);
    expect(kinds).toEqual(['RakeSpec.drift', 'RakeSpec.drift_resolved']);
    expect(spec.rakeSpecDriftState().drifted).toBe(false);
  });
});

describe('rakeSpecGuard: unavailable', () => {
  it('warns and keeps the previous verdict', async () => {
    await guard.verifyRakeSpecAgainstDatabase(clientReturning(OTHER));
    const v = await guard.verifyRakeSpecAgainstDatabase(failingClient);
    expect(v).toBe('unavailable');
    const last = mockRaiseAlert.mock.calls.at(-1) as unknown as [string, string];
    expect(last[0]).toBe('warning');
    expect(last[1]).toBe('RakeSpec.checksum_unavailable');
    expect(spec.rakeSpecDriftState().drifted).toBe(true);
    expect(spec.rakeSpecDriftState().databaseChecksum).toBe(OTHER);
  });

  it('a malformed checksum counts as unavailable, not as drift', async () => {
    const v = await guard.verifyRakeSpecAgainstDatabase(clientReturning('not-a-checksum'));
    expect(v).toBe('unavailable');
    expect(spec.rakeSpecDriftState().drifted).toBe(false);
  });
});

describe('rakeSpecGuard: an unreadable tick closes on the next readable one', () => {
  it('resolves open checksum_unavailable rows once the checksum is read again', async () => {
    const { supabase } = (await import('./supabase.js')) as unknown as {
      supabase: Record<string, unknown>;
    };
    const calls: Array<[string, unknown]> = [];
    const chain = {
      update: (v: unknown) => (calls.push(['update', v]), chain),
      eq: (c: string, v: unknown) => {
        calls.push([c, v]);
        // `resolved` is the last filter of each close; the guard issues two.
        return c === 'resolved' ? Promise.resolve({ error: null }) : chain;
      },
    };
    supabase.from = vi.fn(() => chain);
    await guard.verifyRakeSpecAgainstDatabase(failingClient);
    await guard.verifyRakeSpecAgainstDatabase(clientReturning(spec.rakeSpecChecksum()));
    expect(calls).toContainEqual(['source', 'RakeSpec.checksum_unavailable']);
    expect(calls).toContainEqual(['resolved', false]);
    // Closed once; a later matching tick does not ask again.
    (supabase.from as ReturnType<typeof vi.fn>).mockClear();
    await guard.verifyRakeSpecAgainstDatabase(clientReturning(spec.rakeSpecChecksum()));
    expect(supabase.from).not.toHaveBeenCalled();
    delete supabase.from;
  });
});

describe('rakeSpecGuard: a drift closes when a serving engine agrees (2026-12-22)', () => {
  const withAlertTable = async (errors: unknown[] = []) => {
    const { supabase } = (await import('./supabase.js')) as unknown as {
      supabase: Record<string, unknown>;
    };
    const closes: Array<{ source: unknown; values: Record<string, unknown> }> = [];
    supabase.from = vi.fn((table: string) => {
      expect(table).toBe('financial_alerts');
      let values: Record<string, unknown> = {};
      let source: unknown;
      const chain = {
        update: (v: Record<string, unknown>) => ((values = v), chain),
        eq: (column: string, v: unknown) => {
          if (column === 'source') {
            source = v;
            return chain;
          }
          expect([column, v]).toEqual(['resolved', false]);
          closes.push({ source, values });
          return Promise.resolve({
            error: source === 'RakeSpec.drift' ? (errors.shift() ?? null) : null,
          });
        },
      };
      return chain;
    });
    const driftCloses = () => closes.filter((c) => c.source === 'RakeSpec.drift');
    return { driftCloses, restore: () => delete supabase.from };
  };
  const agree = () => guard.verifyRakeSpecAgainstDatabase(clientReturning(spec.rakeSpecChecksum()));

  it('the engine that replaces a drifted one closes its alert on the first match, once', async () => {
    const t = await withAlertTable();
    try {
      // A fresh process: it never saw the drift its predecessor filed.
      expect(await agree()).toBe('match');
      expect(t.driftCloses()).toHaveLength(1);
      expect(t.driftCloses()[0].values.resolved).toBe(true);
      expect(String(t.driftCloses()[0].values.resolution)).toContain(spec.rakeSpecChecksum());
      await agree();
      expect(t.driftCloses()).toHaveLength(1);
    } finally {
      t.restore();
    }
  });

  it('a mismatch or an unreadable tick never closes a drift', async () => {
    const t = await withAlertTable();
    try {
      await guard.verifyRakeSpecAgainstDatabase(clientReturning(OTHER));
      await guard.verifyRakeSpecAgainstDatabase(failingClient);
      expect(t.driftCloses()).toHaveLength(0);
      await agree();
      expect(t.driftCloses()).toHaveLength(1);
      // A drift that returns after a match is closable again.
      await guard.verifyRakeSpecAgainstDatabase(clientReturning(OTHER));
      await agree();
      expect(t.driftCloses()).toHaveLength(2);
    } finally {
      t.restore();
    }
  });

  it('a failed close is asked again on the next matching tick', async () => {
    const t = await withAlertTable([new Error('PGRST002')]);
    try {
      await agree();
      await agree();
      await agree();
      expect(t.driftCloses()).toHaveLength(2);
    } finally {
      t.restore();
    }
  });
});

describe('rakeSpecGuard: it never holds a table (Dan 2026-09-02 risk ruling)', () => {
  const SRC = join(__dirname, '..');
  const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

  it('exposes no blocked flag and the drift state has none', () => {
    expect('isCashDealingBlockedByRakeSpec' in spec).toBe(false);
    expect('blocked' in spec.rakeSpecDriftState()).toBe(false);
  });

  it('the deal loop and the watchdog do not import the drift state', () => {
    for (const file of [
      'engine/ServerTableEngineDealing.ts',
      'engine/ServerTableEngineTurns.ts',
      'engine/ServerTableEngineBase.ts',
      'engine/HandController.ts',
    ]) {
      const text = read(file);
      expect(text, `${file} must not gate dealing on the rake spec`).not.toMatch(
        /rakeSpecDriftState|isCashDealingBlockedByRakeSpec|rake_spec_drift_hold/
      );
    }
    // The only reader is /health.
    expect(read('GameServer.ts')).toContain('rakeSpec: rakeSpecDriftState()');
  });

  it('startRakeSpecGuard resolves on a mismatch instead of throwing', async () => {
    const v = await guard.startRakeSpecGuard(clientReturning(OTHER), 60_000);
    expect(v).toBe('mismatch');
    await guard.stopRakeSpecGuard();
  });

  it('stop joins an interval check before shutdown may release ownership', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0) });
    let calls = 0;
    let finishCheck!: () => void;
    const delayedClient: { rpc: Rpc } = {
      rpc: async () => {
        calls++;
        if (calls === 1) return { data: spec.rakeSpecChecksum(), error: null };
        await new Promise<void>((resolve) => {
          finishCheck = resolve;
        });
        return { data: spec.rakeSpecChecksum(), error: null };
      },
    };

    await guard.startRakeSpecGuard(delayedClient, 10);
    await vi.advanceTimersByTimeAsync(10);
    let stopped = false;
    const stopping = guard.stopRakeSpecGuard().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);

    finishCheck();
    await stopping;
    expect(stopped).toBe(true);
  });
});
