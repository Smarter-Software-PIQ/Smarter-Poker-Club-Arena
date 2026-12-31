/**
 * Dan 2026-12-31: with the table in BB, a bet is typed, sized and read in BB, and
 * "the button you press has to show the exact chips going in. If a player switches
 * units halfway through typing a bet, the box clears instead of turning '3 chips'
 * into '3 BB'."
 *
 * What is SENT is chips in every case below: that is the number that costs money.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ActionPanel from '../src/components/table/ActionPanel';
import { formatExactBigBlinds } from '../src/utils/format';

afterEach(cleanup);

const onAction = vi.fn();
const props = (over = {}) => ({
  canFold: true,
  canCheck: false,
  canCall: true,
  canRaise: true,
  canAllIn: true,
  callAmount: 6,
  currentBet: 6,
  minRaise: 12,
  maxRaise: 187.5,
  allInTo: 187.5,
  pot: 9,
  bigBlind: 2,
  smallBlind: 1,
  displayBigBlind: 2,
  showStackInBB: true,
  onAction,
  ...over,
});
const open = (over = {}) => {
  onAction.mockClear();
  const view = render(<ActionPanel {...props(over)} />);
  fireEvent.click(screen.getByRole('button', { name: /Open (Raise|Bet) Panel/ }));
  return {
    ...view,
    again: (next = {}) => view.rerender(<ActionPanel {...props({ ...over, ...next })} />),
  };
};
const box = () => screen.getByRole('button', { name: /^Edit Bet Amount/ });
const field = () => screen.queryByLabelText(/^Type Exact Bet Amount/) as HTMLInputElement | null;
const edit = () => {
  fireEvent.click(box());
  return field()!;
};
const type = (text: string) => {
  const input = edit();
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
};
const confirm = () => document.querySelector('.raise-confirm') as HTMLElement;
const sent = () => {
  fireEvent.click(confirm());
  return onAction.mock.calls.at(-1);
};

describe('typed in BB, sent in chips', () => {
  it.each([
    ['10', { bigBlind: 2, displayBigBlind: 2 }, '10 BB', 20],
    ['6.25', { bigBlind: 2, displayBigBlind: 2 }, '6.25 BB', 12.5],
    ['2,5', { bigBlind: 10, displayBigBlind: 10 }, '2.5 BB', 25],
    ['4.44', { bigBlind: 3, displayBigBlind: 3 }, '4.44 BB', 13.32],
  ])('%s types %s', (text, over, shown, chips) => {
    open(over);
    type(text);
    expect(box().textContent).toBe(shown);
    expect(sent()).toEqual(['raise', chips]);
  });

  it('the box and the button both print the exact chips', () => {
    open();
    type('6.25');
    expect(screen.getByTestId('raise-exact-chips').textContent).toBe('12.5 Chips');
    expect(confirm().textContent).toBe('Raise 6.25 BB (12.5)');
    expect(confirm().getAttribute('aria-label')).toBe('Raise 6.25 BB (12.5)');
  });

  it('under the minimum snaps to the minimum raise, and says so in BB while typing', () => {
    open();
    const input = edit();
    fireEvent.change(input, { target: { value: '3' } });
    expect(screen.getByTestId('raise-clamp-badge').textContent).toBe('Min 6 BB');
    // The limit alone: beside the chips it ran out of the box on a small iPhone.
    expect(screen.getByTestId('raise-typing-preview').textContent).toBe('Min 6 BB');
    expect(confirm().textContent).toBe('Raise 6 BB (12)');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(sent()).toEqual(['raise', 12]);
  });

  it('over the stack is the whole stack, to the cent, and it is an all-in', () => {
    open();
    type('9999');
    expect(confirm().textContent).toBe('All In 93.75 BB (187.5)');
    expect(sent()).toEqual(['allin', 187.5]);
  });

  it('a whole-unit table (tournament, Diamonds) takes 2.5 BB and never sends a fraction', () => {
    const whole = {
      unit: 1,
      isTournament: true,
      bigBlind: 25,
      displayBigBlind: 25,
      smallBlind: 10,
      currentBet: 25,
      callAmount: 25,
      minRaise: 50,
      maxRaise: 1000,
      allInTo: 1000,
    };
    open(whole);
    type('2.5');
    expect(sent()).toEqual(['raise', 63]);
    cleanup();
    open({ ...whole, isDiamondTable: true });
    type('4');
    expect(screen.getByTestId('raise-exact-chips').textContent).toBe('100 Diamonds');
  });
});

describe('the button says what it does', () => {
  it.each([true, false])(
    'while a size is being typed, label and wager are that size (BB %s)',
    (showStackInBB) => {
      open({ showStackInBB });
      fireEvent.change(edit(), { target: { value: '15' } });
      const chips = showStackInBB ? 30 : 15;
      expect(confirm().textContent).toBe(showStackInBB ? 'Raise 15 BB (30)' : 'Raise 15');
      // No blur: an iPhone keeps the keypad's focus when a button is tapped.
      expect(sent()).toEqual(['raise', chips]);
    }
  );

  it('typing past the stack turns the button into All In before it is pressed', () => {
    open();
    fireEvent.change(edit(), { target: { value: '500' } });
    expect(confirm().textContent).toBe('All In 93.75 BB (187.5)');
    expect(sent()).toEqual(['allin', 187.5]);
  });

  it('the keypad names its unit only when it is BB', () => {
    open();
    edit();
    expect(document.querySelector('.raise-value__unit')!.textContent).toBe('BB');
    cleanup();
    open({ showStackInBB: false });
    edit();
    expect(document.querySelector('.raise-value__unit')).toBeNull();
  });
});

describe('a unit is never read as the other one', () => {
  it.each([
    ['chips to BB', { showStackInBB: false }, { showStackInBB: true }],
    ['BB to chips', { showStackInBB: true }, { showStackInBB: false }],
    ['a new big blind', { displayBigBlind: 2 }, { displayBigBlind: 4 }],
  ])('%s halfway through typing clears the draft and keeps the bet', (_name, from, to) => {
    const { again } = open(from);
    fireEvent.change(edit(), { target: { value: '50' } });
    again(to);
    expect(field()).toBeNull();
    expect(sent()).toEqual(['raise', 12]);
  });

  it('a blur that arrives after the switch commits nothing', () => {
    const { again } = open({ showStackInBB: false });
    const input = edit();
    fireEvent.change(input, { target: { value: '50' } });
    again({ showStackInBB: true });
    fireEvent.blur(input);
    expect(sent()).toEqual(['raise', 12]);
  });

  it('opening the keypad and leaving it alone never changes the bet', () => {
    // 20 at a big blind of 3 is 6.666..., and 6.66 BB would be 19.98.
    open({ bigBlind: 3, displayBigBlind: 3, minRaise: 20 });
    const input = edit();
    expect(input.value).toBe('6.66');
    fireEvent.blur(input);
    expect(sent()).toEqual(['raise', 20]);
  });
});

describe('chips stay chips', () => {
  it('the default box, button and keypad have no BB and no second line', () => {
    open({ showStackInBB: false });
    type('13.37');
    expect(box().textContent).toBe('13.37');
    expect(confirm().textContent).toBe('Raise 13.37');
    expect(screen.queryByTestId('raise-exact-chips')).toBeNull();
    expect(sent()).toEqual(['raise', 13.37]);
  });

  it('before the blinds are known the box is in chips, never a guess', () => {
    open({ displayBigBlind: 0 });
    type('20');
    expect(confirm().textContent).toBe('Raise 20');
    expect(sent()).toEqual(['raise', 20]);
  });

  it('nudges, presets and the slider still send what they always sent', () => {
    for (const showStackInBB of [true, false]) {
      open({ showStackInBB });
      fireEvent.click(screen.getByRole('button', { name: /^Increase By/ }));
      expect(sent()).toEqual(['raise', 13]);
      cleanup();
    }
  });
});

it('BB is turned into chips in one place only', () => {
  const src = readFileSync(resolve(__dirname, '../src/components/table/ActionPanel.tsx'), 'utf8');
  expect(src.match(/Number\(amountDraft\)/g)).toBeNull();
  expect(src.match(/\* \(sizingBB \|\| 1\)/g)).toHaveLength(1);
});

it('an exact figure keeps its hundredth and is cut, never rounded up', () => {
  expect(formatExactBigBlinds(12.5, 2)).toBe('6.25 BB');
  expect(formatExactBigBlinds(20, 3)).toBe('6.66 BB');
  expect(formatExactBigBlinds(2500, 2)).toBe('1,250 BB');
  expect(formatExactBigBlinds(20, 0)).toBeNull();
});
