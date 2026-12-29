/**
 * OPPONENT-HUD-FIX-1 (PLO-OWNER lead-3, 2026-11-21; AUDIT-C-HUD.md items 3, 4, 5, 6, 9, 10): each test fails on the
 * provider as the list train shipped it (3f481eba8ffc) and passes with the fix.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from '../engine/BrainTelemetry.js';
import {
  HUD_READY_DEADLINE_MS,
  OpponentHudStore,
  persistOpponentHudBeforeExit,
  setOpponentHudStoreForTest,
  warmOpponentHudSeats,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import {
  applyHudHand,
  applyHudHandToProfiles,
  emptyHudProfile,
  handRecordFromRow,
  HUD_STORE_FAMILIES,
  type HudHandRecord,
  type OpponentHudProfile,
} from '../engine/opponentHud/OpponentHudProfile.js';
import {
  HUD_BACKFILL_DEFAULT_CONCURRENCY,
  HUD_BACKFILL_MAX_UUID,
  HUD_BACKFILL_PAGE_LIMIT,
  HUD_BACKFILL_ZERO_UUID,
  SharedBackfillPacer,
  buildBackfillTimeWindows,
  isTransientBackfillError,
  pageAllOpponentHudHands,
  pageAllOpponentHudHandsConcurrent,
  planOpponentHudBackfill,
  withTransientBackfillRetry,
} from '../engine/opponentHud/OpponentHudBackfillPlan.js';
import {
  depositTournamentMovePresence,
  hasTournamentMovePresence,
  resetTournamentMovePresence,
} from '../engine/SeatMovePresence.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
const HOUR = 3600_000;
function row(id: number, a: number, b: number, at: number) {
  return {
    id: H(id),
    created_at: new Date(at).toISOString(),
    game_variant: 'plo5',
    tournament_id: null,
    big_blind: 2,
    button_seat: 1,
    players: [
      { seat: 1, userId: U(a), stack: 400 },
      { seat: 2, userId: U(b), stack: 400 },
    ],
    actions: [
      { seat: 1, userId: U(a), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(b), stage: 'preflop', action: 'bb', amount: 2 },
      { seat: 1, userId: U(a), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 2, userId: U(b), stage: 'preflop', action: 'fold', amount: 0 },
    ],
    community_cards: [],
    showdown: [],
    winners: [{ userId: U(a), amount: 8 }],
  };
}
function lifetime(user: number, n: number): HudStoredRow {
  const p = emptyHudProfile(U(user), 'plo5');
  for (let i = 0; i < n; i++)
    applyHudHand(
      p,
      handRecordFromRow(row(10_000 + i, user, 99, T0 - 86_400_000 + i * 1000)) as HudHandRecord
    );
  return {
    user_id: U(user),
    family: 'plo5',
    version: 1,
    hands: p.hands,
    wm_ms: p.wm,
    rev: 1,
    profile: p,
  };
}
const flush = async (n = 30) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

type Deps = OpponentHudStoreDeps & {
  tick(ms: number): void;
  stored: Map<string, HudStoredRow>;
  timers: { at: number; fn: () => void }[];
  alerts: [string, boolean][];
  hands: ReturnType<typeof row>[];
  runTimers(): void;
};
function deps(syncMs: number | null, opts: { readFails?: number; pageFails?: number } = {}): Deps {
  let now = T0;
  let readFails = opts.readFails ?? 0;
  let pageFails = opts.pageFails ?? 0;
  const stored = new Map<string, HudStoredRow>();
  stored.set('plo5|*', {
    user_id: '*',
    family: 'plo5',
    version: 1,
    hands: 0,
    wm_ms: syncMs ?? T0 - 400 * HOUR,
    profile: { family: {}, stakes: {} },
  });
  const d: Deps = {
    stored,
    timers: [],
    alerts: [],
    hands: [],
    async read(ids, family) {
      if (ids.some((u) => u !== '*' && u !== '#sync') && readFails > 0) {
        readFails -= 1;
        now += 2_000; // the 2-second timeout elapsed
        throw new Error('timeout');
      }
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [structuredClone(r)] : [];
      });
    },
    async recent() {
      return [...stored.values()].map((r) => structuredClone(r));
    },
    async upsert(rows) {
      const refused: string[] = [];
      for (const r of rows as (HudStoredRow & { base_rev?: number })[]) {
        const k = `${r.family}|${r.user_id}`;
        const cur = stored.get(k);
        const special = r.user_id === '*' || r.user_id === '#sync';
        if (!special && (r.base_rev ?? -1) !== (cur?.rev ?? 0)) refused.push(k);
        else stored.set(k, { ...structuredClone(r), rev: (cur?.rev ?? 0) + 1 });
      }
      return refused;
    },
    async handsPage(afterAt, afterId) {
      if (pageFails > 0) {
        pageFails -= 1;
        throw new Error('page timeout');
      }
      return d.hands
        .filter((h) => h.created_at > afterAt || (h.created_at === afterAt && h.id > afterId))
        .map((h) => structuredClone(h));
    },
    alert(name, firing) {
      d.alerts.push([name, firing]);
    },
    now: () => now,
    sleep: async () => undefined,
    schedule(ms, fn) {
      d.timers.push({ at: now + ms, fn });
    },
    tick(ms) {
      now += ms;
    },
    runTimers() {
      const due = d.timers.filter((t) => t.at <= now);
      d.timers = d.timers.filter((t) => t.at > now);
      for (const t of due) t.fn();
    },
  };
  return d;
}
async function armed(d: Deps): Promise<OpponentHudStore> {
  const s = new OpponentHudStore(d);
  s.setArmed(true);
  for (let i = 0; i < 40 && !s.lastActivation; i++) await flush(2);
  await flush();
  return s;
}

describe('OPPONENT-HUD-FIX-1 item 2 (AUDIT-C 4): a slow read cannot push readiness past 15 seconds', () => {
  for (const timeouts of [1, 3]) {
    it(`${timeouts} consecutive 2-second timeout(s), then success: ready inside ${HUD_READY_DEADLINE_MS} ms`, async () => {
      const d = deps(T0 - 60_000, { readFails: timeouts });
      d.stored.set(`plo5|${U(1)}`, lifetime(1, 5));
      d.recent = async () => []; // nothing prewarmed: the seat event is what loads him
      const s = await armed(d);
      const askedAt = d.now();
      s.warm([U(1)], 'plo5', 'sit');
      let readyAt: number | null = null;
      for (let t = 0; t <= 20_000 && readyAt === null; t += 250) {
        await flush(4);
        if (s.ready(U(1), 'plo5')) readyAt = d.now() - askedAt;
        d.tick(250);
        d.runTimers();
        // the decisions at the table keep asking, as in production
        if (t % 1000 === 0)
          s.packetFor({
            family: 'plo5',
            cash: true,
            heroId: U(9),
            opponentIds: [U(1)],
            street: 'preflop',
            atMs: d.now(),
          });
      }
      expect(readyAt).not.toBeNull();
      expect(readyAt!).toBeLessThan(HUD_READY_DEADLINE_MS);
      expect(s.profile(U(1), 'plo5')!.hands).toBe(5);
    });
  }
});

describe('OPPONENT-HUD-FIX-1 item 5 (AUDIT-C 9/10): the sync point never moves past an uncounted gap', () => {
  it('no sync point within 48 hours: profiles are saved, #sync is held and alerted until the backfill writes one', async () => {
    const d = deps(null);
    d.stored.set(`plo5|${U(1)}`, lifetime(1, 5));
    d.hands.push(row(1, 1, 2, T0 - HOUR));
    const s = await armed(d);
    expect(s.lastActivation).toMatchObject({ capped: true });
    expect(d.alerts).toContainEqual(['OpponentHudSyncHeld', true]);
    expect(d.stored.get(`plo5|${U(1)}`)!.hands).toBe(6); // the catch-up hand is saved, once
    expect(d.stored.has('plo5|#sync')).toBe(false);
    s.onAcceptedHand(row(2, 1, 2, T0 + 1000));
    await s.persist();
    expect(d.stored.get(`plo5|${U(1)}`)!.hands).toBe(7);
    expect(d.stored.has('plo5|#sync')).toBe(false);
    // still no backfill: the alert tick changes nothing
    s.tickAlerts();
    await flush();
    expect(d.stored.has('plo5|#sync')).toBe(false);
    // the backfill ran (its population row carries its last hand as the sync point)
    d.stored.get('plo5|*')!.wm_ms = T0 + 1000;
    s.tickAlerts();
    await flush(60);
    expect(d.alerts).toContainEqual(['OpponentHudSyncHeld', false]);
    s.onAcceptedHand(row(3, 1, 2, T0 + 3000));
    await s.persist();
    expect(d.stored.has('plo5|#sync')).toBe(true);
    expect(d.stored.get(`plo5|${U(1)}`)!.hands).toBe(8);
  });

  it('a switch-on catch-up whose page failed holds the sync point and is re-run; then the sync point moves', async () => {
    const d = deps(T0 - 60_000, { pageFails: 1 });
    d.stored.set(`plo5|${U(1)}`, lifetime(1, 5));
    d.hands.push(row(1, 1, 2, T0 - 30_000));
    const s = await armed(d);
    s.onAcceptedHand(row(2, 1, 2, T0 + 1000));
    await s.persist();
    expect(d.stored.get(`plo5|${U(1)}`)!.hands).toBe(6); // the live hand; the failed page's hand is not yet in
    expect(d.stored.has('plo5|#sync')).toBe(false);
    s.tickAlerts(); // the pending activation re-runs
    await flush(60);
    expect(d.stored.get(`plo5|${U(1)}`)!.hands).toBe(7);
    expect(d.stored.has('plo5|#sync')).toBe(true);
  });
});

describe('OPPONENT-HUD-FIX-1 item 1 (AUDIT-C 3): save on graceful stop and cutover', () => {
  it('the graceful-stop hook waits for a save in flight, then saves the hands it did not carry', async () => {
    const d = deps(T0 - 60_000);
    d.stored.set(`plo5|${U(1)}`, lifetime(1, 5));
    const s = await armed(d);
    s.warm([U(1)], 'plo5', 'sit');
    await flush();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const upsert = d.upsert;
    d.upsert = async (rows, sig) => {
      await gate;
      return upsert(rows, sig);
    };
    s.onAcceptedHand(row(1, 1, 2, T0 + 1000));
    const inFlight = s.persist();
    s.onAcceptedHand(row(2, 1, 2, T0 + 2000)); // settled while the save runs
    setOpponentHudStoreForTest(s);
    try {
      const exit = persistOpponentHudBeforeExit();
      release();
      await inFlight;
      await exit;
    } finally {
      setOpponentHudStoreForTest(null);
    }
    expect(d.stored.get(`plo5|${U(1)}`)!.hands).toBe(7);
  });

  it('off: the graceful-stop hook makes no database statement', async () => {
    const d = deps(T0 - 60_000);
    let statements = 0;
    d.read = async () => (statements++, []);
    d.upsert = async () => (statements++, []);
    const s = new OpponentHudStore(d);
    setOpponentHudStoreForTest(s);
    try {
      await persistOpponentHudBeforeExit();
    } finally {
      setOpponentHudStoreForTest(null);
    }
    expect(statements).toBe(0);
  });

  it('index.ts saves the store after every dealer has drained and before the process exits', () => {
    const src = readFileSync(fileURLToPath(new URL('../index.ts', import.meta.url)), 'utf8');
    const body = src.slice(src.indexOf('async function performShutdown'));
    const drained = body.indexOf('await gameServer.stop();');
    const saved = body.indexOf('await persistOpponentHudBeforeExit();');
    const exit = body.indexOf('process.exit(shutdownMustFail ? 1 : 0)');
    expect(drained).toBeGreaterThan(0);
    expect(saved).toBeGreaterThan(drained);
    expect(exit).toBeGreaterThan(saved);
  });
});

describe('OPPONENT-HUD-FIX-1 item 3 (AUDIT-C 5): the boot and move triggers are produced', () => {
  it("switching on (engine boot or cutover) prewarms recent profiles, measured as the 'boot' trigger", async () => {
    enableBrainTelemetry();
    drainFires();
    const d = deps(T0 - 60_000);
    d.stored.set(`plo5|${U(1)}`, lifetime(1, 5));
    const s = await armed(d);
    expect(s.ready(U(1), 'plo5')).toBe(true);
    const fires = drainFires().map((f) => f.feature);
    expect(fires).toContain('opponent_hud_event_boot');
    expect(fires.some((f) => f.startsWith('opponent_hud_ready_boot_ms_'))).toBe(true);
  });

  it("a table-move arrival is the 'move' trigger (tournament moves are seen before they are claimed)", async () => {
    enableBrainTelemetry();
    drainFires();
    const d = deps(T0 - 60_000);
    const s = await armed(d);
    setOpponentHudStoreForTest(s);
    try {
      warmOpponentHudSeats([U(3)], 'plo5', true, 'move');
      await flush();
    } finally {
      setOpponentHudStoreForTest(null);
    }
    const fires = drainFires().map((f) => f.feature);
    expect(fires).toContain('opponent_hud_event_move');
    expect(fires.some((f) => f.startsWith('opponent_hud_ready_move_ms_'))).toBe(true);
    resetTournamentMovePresence();
    depositTournamentMovePresence(U(3), 'table-b', {
      requestId: 'r1',
      fromTableId: 'table-a',
      fsm: {} as never,
    });
    expect(hasTournamentMovePresence(U(3), 'table-b')).toBe(true);
    expect(hasTournamentMovePresence(U(3), 'table-a')).toBe(false);
    resetTournamentMovePresence();
  });
});

describe('OPPONENT-HUD-FIX-1 item 4 (AUDIT-C 6/10): the backfill starts at hand one and never wipes history', () => {
  const p = (user: string, hands: number) => ({ user, family: 'plo5', hands });
  const first = Date.parse('2026-07-22T00:00:00Z');
  it('a window starting after the first retained PLO hand is refused', () => {
    const plan = planOpponentHudBackfill({
      profiles: [p('a', 3)],
      storedHands: new Map(),
      sinceMs: Date.parse('2026-10-01T00:00:00Z'),
      firstRetainedMs: first,
    });
    expect(plan.ok).toBe(false);
    expect(plan.write).toEqual([]);
  });
  it('a stored row holding more hands than the rebuild read is kept, and no flag overrides that', () => {
    const plan = planOpponentHudBackfill({
      profiles: [p('a', 3), p('b', 9)],
      storedHands: new Map([
        ['plo5|a', 10],
        ['plo5|b', 4],
      ]),
      sinceMs: first,
      firstRetainedMs: first,
    });
    expect(plan.ok).toBe(true);
    expect(plan.kept.map((x) => x.user)).toEqual(['a']);
    expect(plan.write.map((x) => x.user)).toEqual(['b']);
    const forced = planOpponentHudBackfill({
      profiles: [p('a', 3)],
      storedHands: new Map([['plo5|a', 10]]),
      sinceMs: first,
      firstRetainedMs: first,
      forceRequested: true,
    });
    expect(forced.ok).toBe(false);
    expect(forced.write).toEqual([]);
  });
  it('a rebuild built without the by-situation sections never replaces a row that holds them (2026-12-28)', () => {
    const base = {
      profiles: [p('a', 3), p('b', 9)],
      storedHands: new Map([
        ['plo5|a', 10],
        ['plo5|b', 4],
      ]),
      sinceMs: first,
      firstRetainedMs: first,
    };
    const wipes = planOpponentHudBackfill({ ...base, storedWithSections: new Set(['plo5|b']) });
    expect(wipes.ok).toBe(false);
    expect(wipes.refusal).toMatch(/1 stored rows hold hands filed by situation/);
    expect(wipes.write).toEqual([]);
    // built with them, or the only row with sections is one it keeps: as always
    for (const more of [
      { storedWithSections: new Set(['plo5|b']), rebuildsSections: true },
      { storedWithSections: new Set(['plo5|a']) },
    ]) {
      const plan = planOpponentHudBackfill({ ...base, ...more });
      expect(plan.ok).toBe(true);
      expect(plan.write.map((x) => x.user)).toEqual(['b']);
    }
    // and the script really tells the plan which stored rows hold them
    const src = readFileSync(
      fileURLToPath(new URL('../../scripts/opponent-hud-build.ts', import.meta.url)),
      'utf8'
    );
    expect(src).toMatch(/storedRecordHandsFiled\(r\.profile\) > 0\) storedWithSections\.add/);
    expect(src).toMatch(/storedWithSections,\s+rebuildsSections: SECTIONS,/);
  });
  it('the operator workflow can merge one game alone, for every game the store keeps, and never rebuild one (2026-12-28)', () => {
    const yml = readFileSync(
      fileURLToPath(
        new URL('../../../.github/workflows/opponent-hud-backfill.yml', import.meta.url)
      ),
      'utf8'
    );
    const input = yml.slice(yml.indexOf('      family:'), yml.indexOf('      slow_ms:'));
    const options = [...input.matchAll(/^          - (\w+)$/gm)].map((m) => m[1]!);
    expect(options.sort()).toEqual(['all', ...HUD_STORE_FAMILIES].sort());
    expect(input).toMatch(/default: all/);
    // run the step's own checks: the lines that validate the inputs, as the runner would
    const checks = yml
      .split('\n')
      .filter((l) => /BACKFILL_(FAMILY|SCOPE)" (=~|==)/.test(l) && l.includes('::error::'))
      .join('\n');
    const run = (scope: string, family: string) =>
      spawnSync('bash', ['-c', checks], {
        env: { ...process.env, BACKFILL_SCOPE: scope, BACKFILL_FAMILY: family },
      }).status;
    for (const f of HUD_STORE_FAMILIES) expect(run('merge-sections', f), f).toBe(0);
    expect(run('merge-sections', 'all')).toBe(0);
    expect(run('rebuild', 'all')).toBe(0);
    expect(run('rebuild', 'plo6')).toBe(1);
    expect(run('merge-sections', 'plo6; id')).toBe(1);
    // the value reaches the script only inside the merge branch, quoted
    expect(yml).toContain(
      'if [ "$BACKFILL_FAMILY" != "all" ]; then EXTRA+=(--family "$BACKFILL_FAMILY"); fi'
    );
  });
  it('the build script defaults --since to the first retained hand and has no wiping override', () => {
    const src = readFileSync(
      fileURLToPath(new URL('../../scripts/opponent-hud-build.ts', import.meta.url)),
      'utf8'
    );
    expect(src).toMatch(/since \?\?= new Date\(firstRetainedMs/);
    expect(src).not.toMatch(/2026-01-01T00:00:00Z|2026-10-01/);
    expect(src).not.toMatch(/stored > p\.hands && !flag\('--force'\)/);
    expect(src).toMatch(/planOpponentHudBackfill\(/);
    // Regression guard (2026-11-22 dry-runs 44984942583, 45026021393 & 45048446094): PostgREST max_rows=1000
    // truncated p_limit=1500 after page 1, p_limit=1000 crossed the 8s statement_timeout on a heavy page,
    // single-stream 500-row scans flirted with the 360-min GHA cap, and missing process.exit(0) hung 6 hours.
    expect(HUD_BACKFILL_PAGE_LIMIT).toBeLessThanOrEqual(500);
    expect(HUD_BACKFILL_DEFAULT_CONCURRENCY).toBeGreaterThanOrEqual(2);
    expect(src).toMatch(/pageAllOpponentHudHandsConcurrent</);
    expect(src).toMatch(/SharedBackfillPacer/);
    expect(src).toMatch(/withTransientBackfillRetry\(/);
    expect(src).not.toMatch(/rows\.length\s*<\s*1500|p_limit:\s*1500/);
    expect(src).toMatch(/process\.exit\(0\)/);
  });
  it('drains every page to true EOF even when PostgREST caps pages below the requested limit', async () => {
    const allRows = Array.from({ length: 2350 }, (_, i) => ({
      id: H(i + 1),
      created_at: new Date(Date.parse('2026-07-22T14:29:00.000Z') + i * 1000).toISOString(),
    }));
    // Simulate PostgREST server-side cap strictly smaller than requested limit.
    const serverCap = 300;
    const seen: string[] = [];
    const requestedLimits: number[] = [];
    const res = await pageAllOpponentHudHands({
      since: '2026-07-22T14:29:00.000Z',
      until: '2026-11-22T00:00:00.000Z',
      limit: HUD_BACKFILL_PAGE_LIMIT,
      fetchPage: async ({ afterAt, afterId, limit }) => {
        requestedLimits.push(limit);
        const start = allRows.findIndex(
          (r) => r.created_at > afterAt || (r.created_at === afterAt && r.id > afterId)
        );
        if (start === -1) return [];
        return allRows.slice(start, start + Math.min(limit, serverCap));
      },
      onRow: (r) => seen.push(r.id),
    });
    expect(Math.max(...requestedLimits)).toBeLessThanOrEqual(500);
    expect(res.pages).toBe(8);
    expect(res.rows).toBe(2350);
    expect(res.retries).toBe(0);
    expect(seen).toHaveLength(2350);
    expect(seen[0]).toBe(H(1));
    expect(seen[seen.length - 1]).toBe(H(2350));
  });
  it('halves page size and retries cleanly on transient statement timeouts, then recovers back to base limit', async () => {
    const allRows = Array.from({ length: 2100 }, (_, i) => ({
      id: H(i + 1),
      created_at: new Date(Date.parse('2026-07-22T14:29:00.000Z') + i * 1000).toISOString(),
    }));
    const seen: string[] = [];
    const observedLimits: number[] = [];
    const sleeps: number[] = [];
    let timedOutOnce = false;
    const res = await pageAllOpponentHudHands({
      since: '2026-07-22T14:29:00.000Z',
      until: '2026-11-22T00:00:00.000Z',
      limit: 500,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchPage: async ({ afterAt, afterId, limit }) => {
        observedLimits.push(limit);
        const start = allRows.findIndex(
          (r) => r.created_at > afterAt || (r.created_at === afterAt && r.id > afterId)
        );
        if (start === -1) return [];
        // Page 2 fails once at limit=500 with PostgREST 8s statement timeout, succeeds at limit=250.
        if (start === 500 && limit > 250 && !timedOutOnce) {
          timedOutOnce = true;
          throw new Error('hands page failed: canceling statement due to statement timeout');
        }
        return allRows.slice(start, start + limit);
      },
      onRow: (r) => seen.push(r.id),
    });
    expect(res.rows).toBe(2100);
    expect(res.retries).toBe(1);
    expect(sleeps).toEqual([1000]);
    expect(observedLimits.slice(0, 3)).toEqual([500, 500, 250]);
    // After 5 clean pages at 250, limit recovers back to 500.
    expect(observedLimits[observedLimits.length - 1]).toBe(500);
    expect(new Set(seen).size).toBe(2100);
    expect(seen[0]).toBe(H(1));
    expect(seen[seen.length - 1]).toBe(H(2100));
  });
  it('fails closed immediately on non-transient errors and after exhausting bounded transient retries', async () => {
    expect(
      isTransientBackfillError(new Error('canceling statement due to statement timeout'))
    ).toBe(true);
    expect(isTransientBackfillError(new Error('permission denied for function'))).toBe(false);
    let permAttempts = 0;
    await expect(
      pageAllOpponentHudHands({
        since: '2026-07-22T14:29:00.000Z',
        until: '2026-11-22T00:00:00.000Z',
        sleep: async () => {},
        fetchPage: async () => {
          permAttempts += 1;
          throw new Error('permission denied for function fn_opponent_hud_hands_page');
        },
        onRow: () => {},
      })
    ).rejects.toThrow(/permission denied/);
    expect(permAttempts).toBe(1);

    let timeoutAttempts = 0;
    await expect(
      pageAllOpponentHudHands({
        since: '2026-07-22T14:29:00.000Z',
        until: '2026-11-22T00:00:00.000Z',
        maxRetries: 3,
        sleep: async () => {},
        fetchPage: async () => {
          timeoutAttempts += 1;
          throw new Error('hands page failed: canceling statement due to statement timeout');
        },
        onRow: () => {},
      })
    ).rejects.toThrow(/statement timeout/);
    expect(timeoutAttempts).toBe(4);

    let rpcAttempts = 0;
    const out = await withTransientBackfillRetry(
      async () => {
        rpcAttempts += 1;
        if (rpcAttempts < 3) throw new Error('502 Bad Gateway');
        return 'ok';
      },
      { sleep: async () => {} }
    );
    expect(out).toBe('ok');
    expect(rpcAttempts).toBe(3);
  });
  it('fails closed when a non-empty page fails to advance the keyset cursor', async () => {
    await expect(
      pageAllOpponentHudHands({
        since: '2026-07-22T14:29:00.000Z',
        until: '2026-11-22T00:00:00.000Z',
        fetchPage: async () => [{ id: H(1), created_at: '2026-07-22T14:29:00.000Z' }],
        onRow: () => {},
      })
    ).rejects.toThrow(/cursor did not advance/);
  });
  it('partitions [since, until] into exact non-overlapping keyset windows across exact and microsecond boundaries', () => {
    const since = '2026-07-22T00:00:00.000Z';
    const until = '2026-07-22T10:00:00.000Z';
    const windows = buildBackfillTimeWindows(since, until, 4 * HOUR);
    expect(windows).toEqual([
      {
        index: 0,
        afterAt: since,
        afterId: HUD_BACKFILL_ZERO_UUID,
        until: '2026-07-22T04:00:00.000Z',
      },
      {
        index: 1,
        afterAt: '2026-07-22T04:00:00.000Z',
        afterId: HUD_BACKFILL_MAX_UUID,
        until: '2026-07-22T08:00:00.000Z',
      },
      {
        index: 2,
        afterAt: '2026-07-22T08:00:00.000Z',
        afterId: HUD_BACKFILL_MAX_UUID,
        until,
      },
    ]);
    // Simulate Postgres predicate (created_at > afterAt OR (created_at = afterAt AND id > afterId)) AND created_at <= until
    // using ISO strings padded with microsecond precision.
    const samples = [
      { id: H(1), created_at: '2026-07-22T00:00:00.000000Z' },
      { id: H(2), created_at: '2026-07-22T03:59:59.999999Z' },
      { id: H(3), created_at: '2026-07-22T04:00:00.000000Z' },
      { id: H(4), created_at: '2026-07-22T04:00:00.000001Z' },
      { id: H(5), created_at: '2026-07-22T08:00:00.000000Z' },
      { id: H(6), created_at: '2026-07-22T08:00:00.000001Z' },
      { id: H(7), created_at: '2026-07-22T10:00:00.000000Z' },
    ];
    const normIso = (s: string) => s.replace(/\.(\d{3})Z$/, '.$1000Z');
    const inWindow = (r: { id: string; created_at: string }, w: (typeof windows)[number]) => {
      const a = normIso(w.afterAt);
      const u = normIso(w.until);
      return (r.created_at > a || (r.created_at === a && r.id > w.afterId)) && r.created_at <= u;
    };
    const matchedIds: string[] = [];
    for (const w of windows) {
      for (const s of samples) {
        if (inWindow(s, w)) matchedIds.push(s.id);
      }
    }
    expect(matchedIds).toEqual(samples.map((s) => s.id));
  });
  it('concurrent windowed reader produces byte-for-byte identical OpponentHudProfiles even when later windows resolve first', async () => {
    const startMs = Date.parse('2026-08-01T00:00:00.000Z');
    const allRows: ReturnType<typeof row>[] = [];
    // 120 hands across 24 hours (6 x 4h windows), alternating winners/actors so recency, days, ids, recall all exercise order.
    for (let i = 0; i < 120; i++) {
      const at = startMs + i * 12 * 60 * 1000; // every 12 minutes; includes exact 4h boundaries (i = 0, 20, 40, 60, 80, 100)
      allRows.push(row(i + 1, i % 2 === 0 ? 1 : 2, i % 2 === 0 ? 2 : 1, at));
    }
    const since = new Date(startMs).toISOString();
    const until = new Date(startMs + 24 * HOUR).toISOString();

    const makeFetch = (outOfOrderDelays: boolean) => {
      let active = 0;
      let peakActive = 0;
      const fetchPage = async ({
        afterAt,
        afterId,
        until: u,
        limit,
      }: {
        afterAt: string;
        afterId: string;
        until: string;
        limit: number;
      }) => {
        active += 1;
        peakActive = Math.max(peakActive, active);
        try {
          if (outOfOrderDelays) {
            // Earlier windows take LONGER than later windows so completion order is intentionally reversed!
            const ageHours = Math.max(0, (Date.parse(u) - startMs) / HOUR);
            const delayMs = Math.max(1, Math.round(28 - ageHours));
            await new Promise((r) => setTimeout(r, delayMs));
          }
          const matching = allRows.filter(
            (r) =>
              (r.created_at > afterAt || (r.created_at === afterAt && r.id > afterId)) &&
              r.created_at <= u
          );
          return matching.slice(0, Math.min(limit, 7));
        } finally {
          active -= 1;
        }
      };
      return { fetchPage, getPeakActive: () => peakActive };
    };

    const runWith = async (concurrency: number) => {
      const profiles = new Map<string, OpponentHudProfile>();
      const seenIds: string[] = [];
      const f = makeFetch(concurrency > 1);
      const res = await pageAllOpponentHudHandsConcurrent<
        ReturnType<typeof row>,
        HudHandRecord | string
      >({
        since,
        until,
        concurrency,
        windowMs: 4 * HOUR,
        limit: 500,
        pacer: new SharedBackfillPacer({
          maxConcurrency: concurrency,
          basePauseMs: 0,
          slowMs: 5000,
        }),
        sleep: async () => {},
        fetchPage: f.fetchPage,
        mapRow: (r) => handRecordFromRow(r),
        onItem: (rec) => {
          if (typeof rec === 'string') return;
          seenIds.push(rec.id);
          applyHudHandToProfiles(rec, (user) => {
            const k = `${rec.family}|${user}`;
            let p = profiles.get(k);
            if (!p) {
              p = emptyHudProfile(user, rec.family);
              profiles.set(k, p);
            }
            return p;
          });
        },
      });
      return { res, seenIds, profiles, peakActive: f.getPeakActive() };
    };

    const seq = await runWith(1);
    const par = await runWith(4);
    expect(par.peakActive).toBeGreaterThan(1);
    expect(par.peakActive).toBeLessThanOrEqual(4);
    expect(par.res.rows).toBe(120);
    expect(par.seenIds).toEqual(seq.seenIds);
    expect(JSON.stringify([...par.profiles.entries()])).toBe(
      JSON.stringify([...seq.profiles.entries()])
    );
  });
  it('SharedBackfillPacer throttles effective concurrency on slow/transient pressure and recovers after clean pages, while fatal errors fail closed', async () => {
    const pacer = new SharedBackfillPacer({
      maxConcurrency: 4,
      basePauseMs: 200,
      slowMs: 5000,
      recoverCleanPages: 3,
    });
    expect(pacer.getEffectiveConcurrency()).toBe(4);
    expect(pacer.getPauseMs()).toBe(200);
    // Transient timeout immediately throttles concurrency down and doubles pause.
    pacer.recordTransientError();
    expect(pacer.getEffectiveConcurrency()).toBe(3);
    expect(pacer.getPauseMs()).toBe(400);
    pacer.recordTransientError();
    pacer.recordTransientError();
    pacer.recordTransientError();
    // Floors cleanly at 1 (never 0 -> never deadlocks).
    expect(pacer.getEffectiveConcurrency()).toBe(1);
    expect(pacer.getPauseMs()).toBe(3200);
    // 3 consecutive fast clean pages recover concurrency +1 and halve pause back down.
    pacer.recordSuccess(500);
    pacer.recordSuccess(500);
    pacer.recordSuccess(500);
    expect(pacer.getEffectiveConcurrency()).toBe(2);
    expect(pacer.getPauseMs()).toBe(400);

    // Fatal non-transient error in one concurrent window aborts cleanly without hanging or leaking half-applied items.
    const committed: string[] = [];
    await expect(
      pageAllOpponentHudHandsConcurrent<{ id: string; created_at: string }>({
        since: '2026-08-01T00:00:00.000Z',
        until: '2026-08-01T16:00:00.000Z',
        concurrency: 4,
        windowMs: 4 * HOUR,
        sleep: async () => {},
        fetchPage: async ({ afterAt }) => {
          if (afterAt === '2026-08-01T04:00:00.000Z') {
            throw new Error('permission denied for function fn_opponent_hud_hands_page');
          }
          await new Promise((r) => setTimeout(r, 10));
          return [];
        },
        onItem: (r) => committed.push(r.id),
      })
    ).rejects.toThrow(/permission denied/);
    expect(committed).toEqual([]);
  });
});
