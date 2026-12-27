import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import SeatSlot, { type SeatPlayer } from '../src/components/table/SeatSlot';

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
    wager: container.querySelector('.cp-amount')?.textContent,
    tag: !!line.querySelector('.seat__stack-allin'),
    label: container.querySelector('.seat')!.getAttribute('aria-label')!,
    above: container.querySelector('.seat__action'),
  };
};
afterEach(cleanup);

describe('an all-in plate shows only the remaining stack beside the tag', () => {
  it('keeps the wager on the felt in BB and chip modes', () => {
    expect(seat({}, { showStackInBB: true, lastBetAmount: 101120 })).toMatchObject({
      line: 'All In 0.00',
      tag: true,
      wager: '31.6 BB',
    });
    cleanup();
    expect(seat({})).toMatchObject({ line: 'All In 0.00', tag: true, wager: '21,760' });
  });

  it('keeps the zero through the runout and announces it as the stack', () => {
    expect(seat({}, { lastBetAmount: 0 })).toMatchObject({ line: 'All In 0.00', tag: true });
    cleanup();
    expect(seat({}, { showStackInBB: true }).label).toMatch(/\(All In\), Stack 0\.00$/);
  });

  it('preserves real stacks, results and pending states', () => {
    expect(seat({ stack: 5 }).line).toBe('5.00');
    cleanup();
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
