/**
 * Dan 2026-12-25: "CLICK ANY CHIP STACK ON THE TABLE TO CHANGE IT FROM TOTAL TO
 * BB, AND ALSO THE SAME TO CHANGE IT BACK FROM BB TO ACTUAL TOTALS."
 *
 * Dan 2026-12-24: "HOLD DOWN ANY CHIP AMOUNT ON THE TABLE AND IT INSTANTLY
 * CHANGES ANY CHIPS TO BB'S OR CLICK TO HOLD AGAIN, AND IT CONVERTS INSTANTLY
 * TO TOTAL CHIPS."
 *
 * Driven through the real SeatSlot and PotDisplay, because the traps are in
 * how the press meets them: the pot has its own click (one press must not
 * switch twice), a seat has its own tap and its own right-click note, and the
 * bet chips cannot be touched at all (pointer-events: none).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState } from 'react';
import { act, cleanup, createEvent, fireEvent, render } from '@testing-library/react';
import SeatSlot from '../src/components/table/SeatSlot';
import { PotDisplay } from '../src/components/table/PotDisplay';
import {
  CHIP_HOLD_MS,
  chipAmountAt,
  useHoldToSwitchChipDisplay,
} from '../src/hooks/useHoldToSwitchChipDisplay';

const seatTap = vi.fn();
const note = vi.fn();
const control = vi.fn();

function Felt() {
  const [saved, setSaved] = useState(false);
  const [peeking, setPeeking] = useState(false);
  const flip = () => setSaved((v) => !v);
  const hold = useHoldToSwitchChipDisplay(flip, setPeeking);
  const bb = saved !== peeking;
  return (
    <div className="table-page" {...hold}>
      <div className="table-scaler">
        <SeatSlot
          seatNumber={2}
          player={{
            id: 'v',
            name: 'villain',
            avatar: '',
            stack: 200,
            status: 'active',
            isHero: false,
            showCards: false,
          }}
          position={null}
          isActive={false}
          lastAction="raise"
          lastBetAmount={12}
          bigBlind={2}
          showStackInBB={bb}
          onAction={seatTap}
          onQuickNote={note}
        />
        <PotDisplay
          mainPot={150}
          sidePots={[{ id: 's', amount: 40, eligiblePlayers: ['v'] }]}
          bigBlind={2}
          displayMode={bb ? 'bb' : 'chips'}
          onToggleDisplayMode={flip}
        />
        <button className="fold-button" onClick={control}>
          Call 6
        </button>
      </div>
      <button className="outside">Call 6</button>
    </div>
  );
}

/* jsdom lays nothing out, so each figure is given its own box. */
const BOXES: [string, number][] = [
  ['.seat__stack', 100],
  ['.seat__bet-chips[data-wager-kind="chips"]', 200],
  ['.seat__action', 300],
  ['.pot-display__main', 400],
  ['.pot-display__side-pot', 500],
  ['.pot-display__total', 600],
];
const setup = () => {
  const { container } = render(<Felt />);
  for (const [selector, top] of BOXES) {
    const el = container.querySelector(selector)!;
    expect(el, selector).toBeTruthy();
    el.getBoundingClientRect = () => new DOMRect(100, top, 60, 20);
  }
  const $ = (s: string) => container.querySelector(s) as HTMLElement;
  return {
    $,
    shown: () => [
      $('.seat__stack').textContent,
      $('.cp-amount').textContent,
      $('.seat__action').textContent,
      $('.pot-display__main').textContent,
      $('.pot-display__side-pot-amount').textContent,
      $('.pot-display__total').textContent,
    ],
  };
};
const point = (y: number, over = {}) => ({
  clientX: 130,
  clientY: y,
  pointerId: 1,
  isPrimary: true,
  button: 0,
  ...over,
});
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const letGo = (el: Element, y: number) => {
  fireEvent.pointerUp(el, point(y));
  fireEvent.click(el, { detail: 1 });
};
const hold = (el: Element, y: number) => {
  fireEvent.pointerDown(el, point(y));
  wait(CHIP_HOLD_MS);
  letGo(el, y);
};

const click = (el: Element, y: number) => {
  fireEvent.pointerDown(el, point(y));
  wait(60);
  letGo(el, y);
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('clicking a chip amount switches every figure on the felt', () => {
  it.each(BOXES)('click %s: all BB, click again: all chips', (_selector, top) => {
    const { $, shown } = setup();
    const seat = $('.seat');
    const chips = shown();
    click(seat, top + 10);
    for (const text of shown()) expect(text).toContain('BB');
    click(seat, top + 10);
    expect(shown()).toEqual(chips);
    expect(seatTap).not.toHaveBeenCalled();
  });

  it('on the pot itself one click switches once, not twice', () => {
    const { $, shown } = setup();
    const chips = shown();
    click($('.pot-display__main'), 410);
    for (const text of shown()) expect(text).toContain('BB');
    click($('.pot-display__main'), 410);
    expect(shown()).toEqual(chips);
  });

  it('a double click ends where it began', () => {
    const { $, shown } = setup();
    const chips = shown();
    click($('.seat'), 110);
    click($('.seat'), 110);
    expect(shown()).toEqual(chips);
  });
});

describe('holding a chip amount peeks at the other unit (Dan 2026-12-31)', () => {
  const press = (el: Element, y: number) => {
    fireEvent.pointerDown(el, point(y));
    wait(CHIP_HOLD_MS);
  };

  it.each(BOXES)('hold %s: all BB while held, all chips on release', (_selector, top) => {
    const { $, shown } = setup();
    const seat = $('.seat');
    const chips = shown();
    press(seat, top + 10);
    for (const text of shown()) expect(text).toContain('BB');
    letGo(seat, top + 10);
    expect(shown()).toEqual(chips);
  });

  it('a player who reads BB peeks at chips', () => {
    const { $, shown } = setup();
    click($('.seat'), 110);
    const bb = shown();
    press($('.seat'), 110);
    expect(shown().join(' ')).not.toContain('BB');
    letGo($('.seat'), 110);
    expect(shown()).toEqual(bb);
  });

  it('starts at the hold, not before, and a thumb that drifts does not end it', () => {
    const { $, shown } = setup();
    fireEvent.pointerDown($('.seat'), point(110));
    wait(CHIP_HOLD_MS - 1);
    expect(shown()[0]).not.toContain('BB');
    wait(1);
    expect(shown()[0]).toContain('BB');
    fireEvent.pointerMove($('.seat'), point(170));
    expect(shown()[0]).toContain('BB');
    letGo($('.seat'), 170);
    expect(shown()[0]).not.toContain('BB');
  });

  it.each([
    ['a cancelled touch', () => fireEvent.pointerCancel(document.body, point(110))],
    ['the window losing focus', () => fireEvent.blur(window)],
    ['the page being hidden', () => fireEvent(document, new Event('visibilitychange'))],
    [
      'a second finger',
      () =>
        fireEvent.pointerDown(
          document.querySelector('.seat')!,
          point(110, { pointerId: 2, isPrimary: false })
        ),
    ],
  ])('%s ends it: a peek can never be left on', (_name, end) => {
    const { $, shown } = setup();
    press($('.seat'), 110);
    expect(shown()[0]).toContain('BB');
    act(() => void end());
    expect(shown().join(' ')).not.toContain('BB');
  });

  it('its closing click does nothing: no switch, no pot tap, no seat tap', () => {
    const { $, shown } = setup();
    const chips = shown();
    hold($('.pot-display__main'), 410);
    hold($('.seat'), 110);
    expect(shown()).toEqual(chips);
    expect(seatTap).not.toHaveBeenCalled();
    // And the next click is an ordinary one.
    click($('.seat'), 110);
    expect(shown()[0]).toContain('BB');
  });

  it('never opens the Android long-press note', () => {
    const { $ } = setup();
    press($('.seat'), 110);
    const menu = createEvent.contextMenu($('.seat'));
    fireEvent($('.seat'), menu);
    letGo($('.seat'), 110);
    expect(menu.defaultPrevented).toBe(true);
    expect(note).not.toHaveBeenCalled();
  });
});

describe('everything that is not a press on a figure is left alone', () => {
  it('a click on a seat away from its figures is still the seat tap', () => {
    const { $, shown } = setup();
    click($('.seat'), 160);
    expect(seatTap).toHaveBeenCalledTimes(1);
    expect(shown().join(' ')).not.toContain('BB');
  });

  it('a keyboard or scripted click never switches on its own', () => {
    const { $, shown } = setup();
    fireEvent.click($('.seat'), { detail: 0 });
    fireEvent.click($('.seat'), { detail: 1 });
    expect(shown().join(' ')).not.toContain('BB');
  });

  it('a drag that starts on a figure does not switch when it ends', () => {
    const { $, shown } = setup();
    fireEvent.pointerDown($('.seat'), point(110));
    fireEvent.pointerMove($('.seat'), point(130));
    letGo($('.seat'), 130);
    expect(shown().join(' ')).not.toContain('BB');
  });

  it('a press the open bet-sizing panel took to close itself switches nothing', () => {
    const { $, shown } = setup();
    // ActionPanel's own listener: native, capture, on .table-page.
    const page = $('.table-page');
    const dismiss = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    page.addEventListener('pointerdown', dismiss, true);
    click($('.seat'), 110);
    click($('.pot-display__main'), 410);
    hold($('.seat'), 110);
    expect(shown().join(' ')).not.toContain('BB');
    page.removeEventListener('pointerdown', dismiss, true);
    click($('.seat'), 110);
    expect(shown()[0]).toContain('BB');
    // The contract both sides rely on.
    const panel = readFileSync(
      resolve(__dirname, '../src/components/table/ActionPanel.tsx'),
      'utf8'
    );
    expect(panel).toMatch(
      /const onPointerDown = \(e: Event\) => \{[\s\S]{0,300}e\.preventDefault\(\);[\s\S]{0,60}setIsRaiseMode\(false\)/
    );
  });

  it('the dock hide button is painted over the average stack, and the figure wins there', () => {
    const dock = document.createElement('div');
    dock.className = 'tournament-dock';
    dock.innerHTML =
      '<button class="tournament-dock__line--toggle"></button>' +
      '<div class="tournament-dock__seg--avg">Avg 15K</div><button class="other"></button>';
    const avg = dock.querySelector('.tournament-dock__seg--avg')!;
    avg.getBoundingClientRect = () => new DOMRect(100, 100, 60, 20);
    const hide = dock.querySelector('.tournament-dock__line--toggle')!;
    expect(chipAmountAt(dock, hide, 130, 110)).toBe(true);
    // One pixel outside the figure it is the hide button again.
    expect(chipAmountAt(dock, hide, 130, 121)).toBe(false);
    expect(chipAmountAt(dock, dock.querySelector('.other')!, 130, 110)).toBe(false);
  });

  it('a right-click still opens the note', () => {
    const { $ } = setup();
    fireEvent.pointerDown($('.seat'), point(110, { button: 2 }));
    fireEvent.contextMenu($('.seat'));
    expect(note).toHaveBeenCalledTimes(1);
  });

  it('a drag, a cancelled touch, a second finger and empty felt do not switch', () => {
    const { $, shown } = setup();
    const seat = $('.seat');
    fireEvent.pointerDown(seat, point(110));
    fireEvent.pointerMove(seat, point(130));
    wait(1000);
    fireEvent.pointerDown(seat, point(110));
    fireEvent.pointerCancel(seat, point(110));
    wait(1000);
    fireEvent.pointerDown(seat, point(110));
    fireEvent.pointerDown(seat, point(110, { pointerId: 2, isPrimary: false }));
    wait(1000);
    fireEvent.pointerDown(seat, point(900));
    wait(1000);
    expect(shown().join(' ')).not.toContain('BB');
  });

  it('a control on or off the felt is never ours, and its click always lands', () => {
    const { $, shown } = setup();
    hold($('.fold-button'), 110);
    hold($('.outside'), 110);
    click($('.fold-button'), 110);
    expect(control).toHaveBeenCalledTimes(2);
    expect(shown().join(' ')).not.toContain('BB');
  });
});

it('the table switches its own kind of choice, and asks through the one path', () => {
  const page = readFileSync(resolve(__dirname, '../src/pages/TablePage.tsx'), 'utf8');
  expect(page).toMatch(
    /const bbKey = stackDisplayKey\(Boolean\(tableState\.isTournament \|\| tableState\.tournamentId\)\)/
  );
  expect(page).toMatch(/onSwitch: \(\) => void toggleV8Setting\(bbKey\)/);
  expect(page).toMatch(/askFirst: v8Settings\.confirm_bb_switch/);
  // Every figure reads the peek too: the saved choice reaches the switch and the tip only.
  expect(page).toMatch(/const showStacksInBB = chipDisplaySwitch\.shown;/);
  expect(page.match(/v8Settings\[bbKey\]/g)).toHaveLength(2);
  expect(page).toMatch(/ref=\{pageRootRef\}\s*\{\.\.\.chipDisplaySwitch\.handlers\}/);
  expect(page).toMatch(/\{chipDisplaySwitch\.prompt\}/);
  // Reading or switching one named choice at a table is how the two would merge again.
  expect(page).not.toMatch(/v8Settings\.show_stack_in_bb\b|toggleV8Setting\('show_stack_in_bb/);
});

it('a pot figure never breaks onto a second line, in chips or BB', () => {
  // .pot-area is zero wide, so a breakable "410 BB" stacked and doubled the pill.
  const css = readFileSync(resolve(__dirname, '../src/components/table/PotDisplay.css'), 'utf8');
  expect(css).toMatch(
    /\.pot-display__amount,\s*\.pot-display__side-pot-amount,\s*\.pot-display__total-amount \{\s*white-space: nowrap;/
  );
  expect(css).not.toMatch(/white-space:\s*normal|overflow-wrap:\s*anywhere/);
});
