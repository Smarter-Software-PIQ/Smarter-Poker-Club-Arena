/**
 * Audit 2026-12-25, after Dan's "ANYWHERE AND EVERYWHERE": with the table in BB
 * the seats, bets and pot read BB, and these still read chip totals: the label
 * on chips flying to and from the pot, the winner's rising "+N", run it twice,
 * the refused-bet hint, the pot on the table's tab and Call / Raise on a grid
 * tile. Each had its own formatter and nobody told it which unit was showing.
 *
 * TablePage now works that out once (`shownBigBlind`, 0 for chips) and hands
 * the same number to all of them. Bounties and insurance payouts are money, so
 * they never read BB. A replay reads the player's own saved choice for its kind
 * of hand; it used to keep one answer for cash and tournaments together.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ChipAnimationManager,
  createPotToWinnerEvent,
  type ChipAnimationEvent,
} from '../src/components/table/ChipAnimation';
import { RunItTwicePrompt } from '../src/components/table/RunItTwice';
import { ActionErrorToast } from '../src/components/table/ActionErrorToast';
import { TableTabBar } from '../src/components/table/TableTabBar';
import SeatSlot, { type SeatPlayer } from '../src/components/table/SeatSlot';
import HandReplay from '../src/components/replay/HandReplay';
import { captureChip, readSharedChips, replayChip } from '../src/lib/sharedChipFlights';
import { buildReplay, replayInputFromRow } from '../src/utils/handReplay';
import { formatBigBlinds } from '../src/utils/format';

const viewer = vi.hoisted(() => ({ id: null as string | null }));
vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: viewer.id ? { id: viewer.id } : null }),
}));

const code = (file: string) =>
  readFileSync(resolve(__dirname, '..', file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');

beforeEach(() => {
  localStorage.clear();
  viewer.id = null;
});
afterEach(cleanup);

const text = (node: React.ReactElement) => render(node).container.ownerDocument.body.textContent;
const fan = (money = false): ChipAnimationEvent[] =>
  createPotToWinnerEvent({ x: 0, y: 0 }, { x: 9, y: 9 }, 150).map((e) => ({
    ...e,
    ...(money ? { isMoney: true } : null),
  }));

describe('chips in flight', () => {
  const float = { id: 1, fromX: 0, fromY: 0, toX: 1, toY: 1, label: '+150' };

  it.each([
    [2, '75 BB', '+75 BB'],
    [0, '150', '+150'],
  ])('against a big blind of %s the fan reads %s and the float %s', (bigBlind, label, won) => {
    render(
      <ChipAnimationManager
        animations={fan()}
        bigBlind={bigBlind}
        floats={[{ ...float, chips: 150 }]}
      />
    );
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText(won)).toBeTruthy();
  });

  it('a bounty or an insurance payout is money, whatever the table shows', () => {
    const shown = text(
      <ChipAnimationManager animations={fan(true)} bigBlind={2} floats={[float]} />
    );
    expect(shown).toContain('+150');
    expect(shown).not.toContain('BB');
  });

  it('money stays money through a shared replay', () => {
    const rect = { left: 0, top: 0, width: 100, height: 100 };
    const through = (money: boolean) => {
      const saved = readSharedChips([captureChip(0, fan(money)[0], rect)]);
      return replayChip(saved![0], 'x', rect, 1);
    };
    expect(through(true)).toMatchObject({ isMoney: true, showLabel: true, labelAmount: 150 });
    expect(through(false).isMoney).toBeUndefined();
  });

  it('TablePage marks both money flights and both money floats', () => {
    const page = code('src/pages/TablePage.tsx');
    expect(page.match(/isMoney: true/g)).toHaveLength(2);
    expect(page.match(/spawnPotWinFloat\([^;]*'money'\)/g)).toHaveLength(2);
    expect(page.match(/spawnPotWinFloat\([^;]*'chips'\)/g)).toHaveLength(1);
  });
});

describe('everything else that prints a table amount', () => {
  const rit = {
    isOpen: true,
    onAccept: () => {},
    onDecline: () => {},
    timeRemaining: 9,
    opponentName: 'Villain',
    potAmount: 150,
  };
  const refused = {
    errorData: { error: 'x', hint: { suggestedAction: 'raise', suggestedAmount: 40 } },
    onClear: () => {},
    onApplyHint: () => {},
  };
  const tab = {
    id: 't1',
    name: 'NLH 1/2',
    stakes: '1/2',
    isMyTurn: false,
    seated: true,
    pot: 150,
  };
  const bar = (shownBigBlind: number) => (
    <TableTabBar
      tabs={[{ ...tab, shownBigBlind }]}
      activeTabId="t1"
      onTabSelect={() => {}}
      onAddTable={() => {}}
    />
  );

  it.each([
    ['run it twice', (bb: number) => <RunItTwicePrompt {...rit} bigBlind={bb} />, '75 BB', '150'],
    [
      'the refused bet',
      (bb: number) => <ActionErrorToast {...refused} bigBlind={bb} />,
      '20 BB',
      '40',
    ],
    ['the table tab', bar, 'Pot 75 BB', 'Pot 150'],
  ])('%s', (_name, surface, inBB, inChips) => {
    expect(text(surface(2))).toContain(inBB);
    cleanup();
    const chips = text(surface(0));
    expect(chips).toContain(inChips);
    expect(chips).not.toContain(' BB');
  });

  it.each([
    [true, 'Stack 75 BB'],
    [false, 'Stack 150'],
  ])('the seat says aloud what it prints (BB: %s)', (inBB, spoken) => {
    render(
      <SeatSlot
        seatNumber={2}
        player={{ id: 'p', name: 'Ann', stack: 150, status: 'active' } as SeatPlayer}
        position={null}
        isActive={false}
        showStackInBB={inBB}
        bigBlind={2}
      />
    );
    expect(screen.getByRole('region').getAttribute('aria-label')).toContain(spoken);
  });

  it('one number feeds them all, and it is the felt own', () => {
    const page = code('src/pages/TablePage.tsx');
    expect(page).toMatch(/const shownBigBlind = effectiveShowStackInBB \? seatBigBlind : 0;/);
    expect(page).toMatch(/onTableInfoUpdate\?\.\(\{ shownBigBlind \}\)/);
    // Flying chips, the refused-bet hint, the run-it-twice panel and boards, the spoken turn.
    expect(page.match(/bigBlind=\{shownBigBlind\}/g)).toHaveLength(2);
    expect(page).toMatch(/formatBigBlinds\(board\.shareAmount, shownBigBlind\)/);
    expect(page).toMatch(/formatBigBlinds\(toCall, shownBigBlind\)/);
    expect(code('src/components/table/TableModalsLayer.tsx')).toMatch(/bigBlind=\{shownBigBlind\}/);
    const grid = code('src/pages/MultiTablePage.tsx');
    expect(grid).toMatch(/formatBigBlinds\(n, table\.shownBigBlind\)/);
    expect(grid).toMatch(/Call \{fmt\(toCall\)\}/);
    expect(grid).toMatch(/shownBigBlind: t\.shownBigBlind/);
  });

  it('chips too few for a tenth of a blind never read "0 BB"', () => {
    expect(formatBigBlinds(0.02, 0.5)).toBe('<0.1 BB');
    expect(formatBigBlinds(-0.02, 0.5)).toBe('-<0.1 BB');
    expect(formatBigBlinds(0, 0.5)).toBe('0 BB');
    expect(formatBigBlinds(0.05, 0.5)).toBe('0.1 BB');
  });
});

describe("a replay reads the player's own choice for that kind of hand", () => {
  const model = (tournamentId: string | null) =>
    buildReplay(
      replayInputFromRow({
        hand_number: 7,
        tournament_id: tournamentId,
        game_variant: 'nlh',
        small_blind: 1,
        big_blind: 2,
        pot_size: 20,
        button_seat: 1,
        players: [
          { userId: 'a', username: 'Alice', seat: 1, stack: 110, cards: [] },
          { userId: 'b', username: 'Bob', seat: 2, stack: 90, cards: [] },
        ],
        actions: [
          { seat: 1, userId: 'a', action: 'raise', amount: 10, stage: 'preflop' },
          { seat: 2, userId: 'b', action: 'call', amount: 8, stage: 'preflop' },
        ],
        winners: [{ userId: 'a', amount: 20, potIndex: 0 }],
      })
    );
  const watch = async (tournamentId: string | null) => {
    await act(async () => {
      render(<HandReplay source={{ model: model(tournamentId), tableName: 'T', handNumber: 7 }} />);
    });
    return document.querySelector('.hr-seat__stack') as HTMLElement;
  };
  const click = (stack: HTMLElement) => {
    stack.getBoundingClientRect = () => new DOMRect(0, 0, 60, 20);
    const at = { clientX: 30, clientY: 10, pointerId: 1, isPrimary: true, button: 0 };
    fireEvent.pointerDown(stack, at);
    fireEvent.pointerUp(stack, at);
    fireEvent.click(stack, { detail: 1, clientX: 30, clientY: 10 });
    fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
  };

  it('signed in, cash in BB and tournaments in chips', async () => {
    viewer.id = 'u1';
    localStorage.setItem(
      'user_table_settings_cache:u1',
      JSON.stringify({ show_stack_in_bb: true, show_stack_in_bb_tournament: false })
    );
    expect((await watch(null)).textContent).toContain('BB');
    cleanup();
    expect((await watch('event')).textContent).not.toContain('BB');
  });

  it('a switch in a tournament replay is saved as the tournament choice, not the cash one', async () => {
    viewer.id = 'u1';
    const stack = await watch('event');
    click(stack);
    await act(async () => {});
    expect(document.querySelector('.hr-seat__stack')!.textContent).toContain('BB');
    const saved = JSON.parse(localStorage.getItem('user_table_settings_cache:u1')!);
    expect(saved).toMatchObject({ show_stack_in_bb: false, show_stack_in_bb_tournament: true });
  });

  it('signed out, each kind keeps its own answer on the device', async () => {
    const stack = await watch('event');
    click(stack);
    await act(async () => {});
    cleanup();
    expect((await watch('event')).textContent).toContain('BB');
    cleanup();
    expect((await watch(null)).textContent).not.toContain('BB');
  });
});
