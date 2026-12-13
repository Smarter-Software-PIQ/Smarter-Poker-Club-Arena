import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { canonicalCards } from '../src/utils/tableGeometry';
import {
  boardCanJudgeHolding,
  heroCardsCollideWithBoard,
  isPrivateHolding,
} from '../src/lib/tableCardDisplay';
import { isLightningObserverSnapshot } from '../src/utils/mapEngineSnapshot';
import { heroCardRecoveryReadCanApply } from '../src/lib/heroCardRecoveryRead';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Execute the actual recovery effect. Mounting the complete TablePage would
// introduce unrelated sockets, money controls and global page services.
const source = ts.createSourceFile(
  'TablePage.tsx',
  readFileSync('src/pages/TablePage.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
);
let effectSource = '';
function visit(node: ts.Node): void {
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(source) === 'useEffect' &&
    node.arguments[0]?.getText(source).includes("'TablePage.hole_card_recovery_read_failed'")
  ) {
    if (effectSource) throw new Error('Recovery effect is ambiguous');
    effectSource = node.arguments[0].getText(source);
  }
  ts.forEachChild(node, visit);
}
visit(source);
if (!effectSource) throw new Error('Actual recovery effect was not found');

function start(
  userId: string,
  response: Promise<{
    data: { hand_number: number; cards: unknown[] } | null;
    error: null;
  }> = Promise.resolve({ data: null, error: null }),
  observer = false
) {
  const filters: Array<[string, unknown]> = [];
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn((key: string, value: unknown) => {
      filters.push([key, value]);
      return query;
    }),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(() => response),
  };
  const from = vi.fn((_table: string) => query);
  const setTableState = vi.fn();
  const dependencies = {
    tableId: '11111111-1111-4111-8111-111111111111',
    userId,
    lightningObserver: observer,
    engineSnapshotRef: { current: observer ? { lightning_observer: true } : null },
    isLightningObserverSnapshot,
    supabase: { from },
    reportError: vi.fn(),
    heroCardFetchRef: { current: null },
    // A physical table: no Lightning pool-session room.
    lightningRoomRef: { current: null },
    heroCardsRecoveredRef: { current: false },
    heroHandRef: { current: 0 },
    leftSeatPendingRef: { current: false },
    heroCardsHandRef: { current: 0 },
    heroHandOutcomeRef: { current: { dealtIn: false } },
    heroEngineCardOrderRef: { current: [] },
    cardsPreSortRef: { current: false },
    canonicalCards,
    boardCanJudgeHolding,
    heroCardsCollideWithBoard,
    isPrivateHolding,
    // A seated hero holding no cards: the only state the read can paint
    // (src/lib/heroCardRecoveryRead.ts asks this before every read).
    tableStateRef: { current: { players: [{ id: userId, holeCards: [] }], communityCards: [] } },
    heroCardRecoveryReadCanApply,
    setTableState,
  };
  const javascript = ts.transpileModule(`const effect = ${effectSource}; effect();`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const body = javascript.replace(/effect\(\);\s*$/, 'return effect();');
  const cleanup = new Function(...Object.keys(dependencies), body)(...Object.values(dependencies));
  return { cleanup, from, filters, setTableState, dependencies };
}

afterEach(() => vi.useRealTimers());

it('stops reading once the hero holds cards or leaves the roster', async () => {
  vi.useFakeTimers();
  const id = '22222222-2222-4222-8222-222222222222';
  const holding = start(id);
  // The synchronous first attempt read; then the socket delivered the cards.
  holding.dependencies.tableStateRef.current.players = [{ id, holeCards: ['As', 'Ah'] as never[] }];
  await vi.advanceTimersByTimeAsync(12_000);
  expect(holding.from).toHaveBeenCalledTimes(1);
  holding.cleanup();
  const leaving = start(id);
  leaving.dependencies.tableStateRef.current.players = [];
  await vi.advanceTimersByTimeAsync(12_000);
  expect(leaving.from).toHaveBeenCalledTimes(1);
  leaving.cleanup();
  expect(vi.getTimerCount()).toBe(0);
});

describe('actual private hole-card recovery effect', () => {
  it.each(['', 'guest'])('does not query or arm retries for unresolved identity %s', async (id) => {
    vi.useFakeTimers();
    const recovery = start(id);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(recovery.from).not.toHaveBeenCalled();
    expect(recovery.dependencies.heroCardFetchRef.current).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps every initial and retry read scoped to the resolved account and table', async () => {
    vi.useFakeTimers();
    const id = '22222222-2222-4222-8222-222222222222';
    const recovery = start(id);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(recovery.from).toHaveBeenCalledTimes(4);
    expect(recovery.from.mock.calls.every(([name]) => name === 'table_hole_cards')).toBe(true);
    expect(recovery.filters).toEqual(
      Array.from({ length: 4 }, () => [
        ['table_id', recovery.dependencies.tableId],
        ['user_id', id],
      ]).flat()
    );
    recovery.cleanup();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(recovery.from).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retires its hand rearm callback when the account or table owner unmounts', () => {
    vi.useFakeTimers();
    const recovery = start('22222222-2222-4222-8222-222222222222');
    const staleRearm = recovery.dependencies.heroCardFetchRef.current as unknown as () => void;
    recovery.cleanup();
    staleRearm();
    expect(recovery.from).toHaveBeenCalledTimes(1);
    expect(recovery.dependencies.heroCardFetchRef.current).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('never queries private cards for a public observer with a resolved identity', async () => {
  vi.useFakeTimers();
  const recovery = start('22222222-2222-4222-8222-222222222222', undefined, true);
  await vi.advanceTimersByTimeAsync(6000);
  expect(recovery.from).not.toHaveBeenCalled();
  expect(recovery.dependencies.heroCardFetchRef.current).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it('does not apply an in-flight private read after the room becomes a public observer', async () => {
  vi.useFakeTimers();
  let answer!: (value: any) => void;
  const response = new Promise<any>((resolve) => {
    answer = resolve;
  });
  const recovery = start('22222222-2222-4222-8222-222222222222', response);
  recovery.dependencies.engineSnapshotRef.current = { lightning_observer: true };
  answer({ data: { cards: ['As', 'Ah'], hand_number: 1 }, error: null });
  await vi.advanceTimersByTimeAsync(2000);
  expect(recovery.from).toHaveBeenCalledTimes(1);
  expect(recovery.setTableState).not.toHaveBeenCalled();
  recovery.cleanup();
  expect(vi.getTimerCount()).toBe(0);
});

describe('private recovery between request, reply and state commit', () => {
  const id = '22222222-2222-4222-8222-222222222222';
  const reply = (cards: unknown[]) =>
    Promise.resolve({ data: { hand_number: 7, cards }, error: null });

  it.each([
    [null, null],
    ['As', 'Aspades'],
    [{}, {}],
  ])('rejects unreadable or duplicate cards %j %j', async (a, b) => {
    vi.useFakeTimers();
    const recovery = start(id, reply([a, b]));
    await vi.advanceTimersByTimeAsync(0);
    expect(recovery.setTableState).not.toHaveBeenCalled();
    expect(recovery.dependencies.heroCardsRecoveredRef.current).toBe(false);
    recovery.cleanup();
  });

  it('drops a read if the player stands up before the reply', async () => {
    vi.useFakeTimers();
    const recovery = start(id, reply(['As', 'Ah']));
    recovery.dependencies.leftSeatPendingRef.current = true;
    await vi.advanceTimersByTimeAsync(0);
    expect(recovery.setTableState).not.toHaveBeenCalled();
    recovery.cleanup();
  });

  it.each(['current', 'stand', 'next hand'])(
    'validates the seat and hand again at commit (%s)',
    async (scenario) => {
      vi.useFakeTimers();
      const recovery = start(id, reply(['As', 'Ah']));
      const deps = recovery.dependencies;
      deps.heroHandRef.current = 7;
      await vi.advanceTimersByTimeAsync(0);
      expect(recovery.setTableState).toHaveBeenCalledOnce();
      if (scenario === 'stand') deps.leftSeatPendingRef.current = true;
      if (scenario === 'next hand') deps.heroHandRef.current = 8;
      const original = deps.tableStateRef.current;
      const next = recovery.setTableState.mock.calls[0][0](original);
      if (scenario === 'current') {
        expect(next.players[0].holeCards).toEqual([
          { rank: 'A', suit: 's' },
          { rank: 'A', suit: 'h' },
        ]);
      } else expect(next).toBe(original);
      expect(deps.heroCardsHandRef.current).toBe(scenario === 'current' ? 7 : 0);
      expect(deps.heroCardsRecoveredRef.current).toBe(scenario === 'current');
      recovery.cleanup();
    }
  );
});
