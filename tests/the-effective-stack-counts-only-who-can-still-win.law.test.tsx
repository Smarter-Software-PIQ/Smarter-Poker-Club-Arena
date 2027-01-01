/**
 * The effective stack (2026-12-31): the smaller of the hero's chips and the
 * deepest opponent STILL IN THE HAND, with chips already bet this street. The
 * desktop dock used to count a player who had folded.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { effectiveStack } from '../src/lib/effectiveStack';
import ActionPanel from '../src/components/table/ActionPanel';

afterEach(cleanup);
const p = (stack: number, status = 'active', over = {}) => ({
  id: `u${stack}`,
  stack,
  status,
  ...over,
});

describe('who counts', () => {
  it('the shorter of the hero and the deepest live opponent', () => {
    expect(effectiveStack(1, [p(200), p(80), p(120)])).toBe(120);
    expect(effectiveStack(1, [p(60), p(80), p(120)])).toBe(60);
  });

  it.each([
    ['folded', p(500, 'folded')],
    ['sitting out', p(500, 'sitting_out')],
    ['just sat down', p(500, 'active', { seatArrival: 'seated' })],
    ['waiting for the button', p(500, 'active', { waitingForButton: true })],
    ['waiting for the big blind', p(500, 'active', { id: 'waiting' })],
    ['not yet known', p(500, 'active', { stackPending: true })],
  ])('a deep player who is %s does not', (_name, deep) => {
    expect(effectiveStack(1, [p(300), deep, p(90)], [], ['waiting'])).toBe(90);
  });

  it('an all-in player counts for what he put in, and a disconnected one still counts', () => {
    expect(effectiveStack(1, [p(200), p(0, 'all_in')], [0, 45])).toBe(45);
    expect(effectiveStack(1, [p(200), p(75, 'disconnected')])).toBe(75);
  });

  it('chips already bet this street count for both, so it reads like a raise-to', () => {
    expect(effectiveStack(1, [p(98), p(188)], [2, 12])).toBe(100);
  });

  it('nobody left, or no hero, is no number', () => {
    expect(effectiveStack(1, [p(200), p(90, 'folded')])).toBeNull();
    expect(effectiveStack(0, [p(200), p(90)])).toBeNull();
    expect(effectiveStack(1, [null, p(90)])).toBeNull();
  });
});

describe('where it is read', () => {
  const panel = (over = {}) => {
    render(
      <ActionPanel
        canFold
        canCheck
        canCall={false}
        canRaise
        canAllIn
        callAmount={0}
        minRaise={4}
        maxRaise={200}
        pot={26}
        bigBlind={2}
        effectiveStack={90}
        isDesktopEligible={false}
        onAction={() => {}}
        {...over}
      />
    );
  };
  it('on a phone, only while a bet is being sized, in the unit the table reads', () => {
    panel();
    expect(screen.queryByTestId('raise-effective-stack')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Open Bet Panel/ }));
    expect(screen.getByTestId('raise-effective-stack').textContent).toBe('Effective Stack90');
    cleanup();
    panel({ showStackInBB: true });
    fireEvent.click(screen.getByRole('button', { name: /Open Bet Panel/ }));
    expect(screen.getByTestId('raise-effective-stack').textContent).toBe('Effective Stack45 BB');
  });

  it('not on a desktop, whose dock prints it, and not with nobody to win from', () => {
    for (const over of [{ isDesktopEligible: true }, { effectiveStack: null }]) {
      panel(over);
      fireEvent.click(screen.getByRole('button', { name: /Open Bet Panel/ }));
      expect(screen.queryByTestId('raise-effective-stack')).toBeNull();
      cleanup();
    }
  });

  it('the dock and the panel are handed the same one number', () => {
    const page = readFileSync(resolve(__dirname, '../src/pages/TablePage.tsx'), 'utf8');
    expect(page.match(/effectiveStack=\{heroEffectiveStack\}/g)).toHaveLength(2);
    expect(page).not.toMatch(/MaxOppStack/);
  });
});
