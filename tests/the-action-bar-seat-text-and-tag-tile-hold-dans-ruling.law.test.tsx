import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import PreActionBar from '@/components/table/PreActionBar';

/**
 * THE ACTION BAR, THE SEAT TEXT AND THE TAG TILE (Dan, 2026-12-13).
 *
 * Five of the six corrections Dan sent from a live table that day, each with
 * why it had been that way, so the next change cannot quietly undo it. (The
 * sixth, the sit-out on joining, has its own law:
 * tests/a-new-player-is-never-told-they-are-sitting-out.law.test.ts.)
 *
 * 1. COLOURS. "THE ACTION BAR BUTTONS 'FOLD' NEEDS TO BE RED, CALL 5 IS GREEN
 *    AND ITS GOOD. BUT THE 'CALL ANY' SHOULD BE BLUE." Fold was grey by an
 *    earlier rule ("red is reserved for All In"), and Call Any shared the one
 *    green rule with Call. All three are cut from one blue chassis; the colour
 *    is a hue turn on each, so it lives in exactly one rule per button.
 * 2. THE CIRCLE. "REMOVE THE CIRCLE OVER EACH WORD." A toggle dot (spec 5.3)
 *    sat above every label. It is gone from the markup, so no stylesheet can
 *    bring it back by accident.
 * 3. THE WHITE BOX. "YOUR BUTTON SHOULD BE HIGHLIGHTED, AND THE REST DIMMED."
 *    An old focus outline (2px solid white) marked the queued choice. The
 *    choice now lights and the bar dims the rest.
 * 4. CHECK/FOLD ON ONE LINE. `overflow-wrap: anywhere` broke "Check/Fold"
 *    into "Check/Fol" over "d". Labels never wrap; the long one is a step
 *    smaller.
 * 5. THE TAG TILE. "NEEDS TO GO ABOVE THE 'PREVIOUS HANDS' ICON, NOT TO THE
 *    RIGHT OF IT ... LOOK AND FEEL LIKE THE PREVOIUS HANDS ICON." It was a
 *    generic drawn bookmark appended to the corner's row, so it landed to the
 *    right. It is now painted on the previous-hand master and stacked above it.
 *
 * The seat-text sizes ("THE PLAYERS NAMES AND CHIP TOTALS ARE FAR TOO SMALL")
 * are pinned below and, by measurement, in
 * tests/components/SeatPlateWheelReadability.test.tsx. They were three copies
 * of a 12-14px clamp plus a dense-ring override at 11px, and the readability
 * floor itself was pinned at 12px, so nothing flagged them.
 */
const css = (path: string) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const controller = css('src/components/table/ActionController.css');
const bar = css('src/components/table/PreActionBar.css');
afterEach(cleanup);

describe('the pre-action buttons', () => {
  it('Fold is red, Call and Check are green, Call Any is blue', () => {
    expect(controller).toMatch(
      /\.pre-action-btn\.fold::before,\s*\.action-panel\[data-controller-color\] \.action-btn--fold::before \{\s*filter: hue-rotate\(130deg\);/
    );
    expect(controller).toMatch(
      /\.pre-action-btn:is\(\.check, \.call\)::before,[^{]*\{\s*filter: hue-rotate\(265deg\);/
    );
    expect(controller).toMatch(/\.pre-action-btn\.call-any::before \{\s*filter: none;/);
    expect(controller).not.toMatch(/grayscale\(1\) brightness\(0\.8\)/);
  });

  it('carry no circle over the word, and the word is alone in its frame', () => {
    const { container } = render(
      <PreActionBar canCheck isMyTurn={false} preAction={null} onPreActionChange={() => {}} />
    );
    expect(container.querySelector('.pre-action-btn__dot')).toBeNull();
    for (const button of container.querySelectorAll('.pre-action-btn')) {
      expect(button.querySelectorAll('.pre-action-btn__label')).toHaveLength(1);
    }
    expect(bar).not.toContain('pre-action-btn__dot');
    expect(readFileSync('src/pages/TablePage.css', 'utf8')).not.toContain('pre-action-btn__dot');
  });

  it('Check/Fold is a step smaller and never wraps', () => {
    render(
      <PreActionBar canCheck isMyTurn={false} preAction={null} onPreActionChange={() => {}} />
    );
    expect(screen.getByText('Check/Fold').className).toContain('pre-action-btn__label--long');
    cleanup();
    render(
      <PreActionBar
        canCheck={false}
        currentBet={5}
        isMyTurn={false}
        preAction={null}
        onPreActionChange={() => {}}
      />
    );
    expect(screen.getByText('Fold').className).not.toContain('pre-action-btn__label--long');
    expect(bar).toMatch(/\.pre-action-btn__label \{[^}]*white-space: nowrap;/);
    expect(bar).not.toMatch(/overflow-wrap: anywhere/);
    expect(bar).toMatch(/\.pre-action-btn__label--long \{\s*zoom: 0\.9;/);
  });

  it('a queued choice lights its button and dims the rest, with no white box', () => {
    const { container } = render(
      <PreActionBar canCheck isMyTurn={false} preAction="callAny" onPreActionChange={() => {}} />
    );
    expect(container.querySelector('.pre-action-bar--armed')).not.toBeNull();
    expect(container.querySelectorAll('.pre-action-btn.active')).toHaveLength(1);
    expect(bar).not.toMatch(/outline: 2px solid white/);
    expect(bar).toMatch(/\.pre-action-btn\.active \{\s*outline: none;\s*filter: brightness/);
    expect(bar).toMatch(
      /\.pre-action-bar--armed \.pre-action-btn:not\(\.active\) \{\s*opacity: 0\.38;/
    );
  });
});

describe('the seat names and chip totals', () => {
  const seat = css('src/components/table/SeatSlot.css');
  it('start at 14px and 16px on a phone and stay there on a dense ring', () => {
    expect(seat).toContain(
      'font-size: clamp(0.875rem, calc(var(--table-w, 360px) * 0.04), 1.0625rem);'
    );
    expect(seat).toContain(
      'font-size: clamp(1rem, calc(var(--table-w, 360px) * 0.046), 1.1875rem);'
    );
    expect(seat).not.toMatch(/\.seat__name \{\s*font-size: 0\.6875rem;/);
    expect(seat).not.toMatch(/\.seat__stack \{\s*font-size: 0\.8125rem;/);
  });
  it('keep the plate the height it was, so bets and cards do not move', () => {
    // Each line keeps the old size at 1.3; only the type grew.
    expect(seat).toContain(
      'line-height: calc(clamp(0.75rem, calc(var(--table-w, 360px) * 0.033), 0.875rem) * 1.3);'
    );
    expect(seat).toContain(
      'line-height: calc(clamp(0.875rem, calc(var(--table-w, 360px) * 0.04), 1rem) * 1.3);'
    );
  });
});

describe('the tag-last-hand tile', () => {
  const page = readFileSync('src/pages/TablePage.tsx', 'utf8');
  it('stands above the previous-hand tile, in one column', () => {
    const stack = page.slice(page.indexOf('<div className="hud-bl-stack">'));
    const tag = stack.indexOf('<LogThisHandControl');
    const previous = stack.indexOf('<PreviousHandCard');
    expect(tag).toBeGreaterThan(-1);
    expect(previous).toBeGreaterThan(tag);
    expect(stack.indexOf('</div>')).toBeGreaterThan(previous);
    expect(css('src/pages/TablePage.css')).toMatch(
      /\.hud-bl-row \.hud-bl-stack \{\s*order: 0;\s*display: flex;\s*flex-direction: column;/
    );
  });

  it('is painted and sized like the previous-hand tile', () => {
    const sizing = css('src/components/table/TableToolIconSizing.css');
    expect(sizing).toMatch(/\.prev-hand-card__icon-img,\s*\.lth__tile-img/);
    expect(sizing).toMatch(/icon-prevhand\.webp'\],\s*\.table-page img\[src\*='tag-hand-black'\]/);
    expect(sizing).toMatch(/icon-prevhand\.webp'\],\s*\.table-page img\[src\*='tag-hand-blue'\]/);
    for (const name of ['black', 'blue', 'saved-black', 'saved-blue']) {
      expect(
        readFileSync(`public/assets/club-buttons/tag-hand-${name}-v1.webp`).length
      ).toBeGreaterThan(1000);
    }
  });
});
