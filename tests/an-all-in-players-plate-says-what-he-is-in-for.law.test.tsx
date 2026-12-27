/**
 * LAW: the name plate of a player who is all in says what he is all in for.
 *
 * ChrisMorgan21, 2026-12-25: "I folded here bc I thought he bet 6.8bb and had
 * 54bb behind." ZoeA had shoved 6.8 BB; her own plate said only "0 BB", so the
 * only thing tying the bet to a player was where its chips stood. Dan,
 * 2026-12-26, took the amount onto the plate. It holds wherever the chips are.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import SeatSlot, { allInPlateText, type SeatPlayer } from '../src/components/table/SeatSlot';

const seat = (over: Partial<SeatPlayer>, props: Record<string, unknown> = {}) => {
  const { container } = render(
    <SeatSlot
      seatNumber={2}
      player={{
        id: 'zoe',
        name: 'ZoeA',
        avatar: '',
        stack: 0,
        status: 'all_in',
        isHero: false,
        showCards: false,
        ...over,
      }}
      position={null}
      isActive={false}
      lastAction="all_in"
      lastBetAmount={21760}
      bigBlind={3200}
      {...props}
    />
  );
  const line = container.querySelector('.seat__stack')!;
  return {
    line: line.textContent!.replace(/\s+/g, ' ').trim(),
    tag: !!line.querySelector('.seat__stack-allin'),
    label: container.querySelector('.seat')!.getAttribute('aria-label')!,
    above: container.querySelector('.seat__action'),
  };
};
afterEach(cleanup);

describe("an all-in player's plate says what he is in for", () => {
  it('in the display the player chose, with the red tag, never a bare zero', () => {
    expect(seat({}, { showStackInBB: true })).toMatchObject({ line: 'All In 6.8 BB', tag: true });
    cleanup();
    expect(seat({})).toMatchObject({ line: 'All In 21,760', tag: true });
  });

  it('says All In once the chips are in the pot, and to a screen reader', () => {
    expect(seat({}, { lastBetAmount: 0 })).toMatchObject({ line: 'All In', tag: false });
    cleanup();
    expect(seat({}, { showStackInBB: true }).label).toMatch(/Stack All In For 6\.8 BB/);
  });

  it('never takes the place of chips a player still has, or of the result', () => {
    expect(allInPlateText(true, 5, 10, String)).toBeNull();
    expect(allInPlateText(false, 0, 10, String)).toBeNull();
    expect(seat({ status: 'active', stack: 172800 }, { showStackInBB: true }).line).toBe('54 BB');
    cleanup();
    expect(seat({}, { isWinner: true }).tag).toBe(false);
    cleanup();
    expect(seat({ stackPending: true }).line).toBe('...');
  });

  it('keeps ALL IN off the space above the portrait (Dan 2026-10-22)', () => {
    expect(seat({}).above).toBeNull();
  });

  it('is asked for in the real app, at every seat', () => {
    expect(readFileSync('tests/live-turn/phone-table-layout.pw.ts', 'utf8')).toContain(
      '.seat__stack-allin'
    );
  });
});
