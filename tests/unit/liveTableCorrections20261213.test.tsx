import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import PreActionBar from '../../src/components/table/PreActionBar';

/**
 * Dan 2026-12-13, live table corrections 2, 4, 5 and 6. Each assertion is one
 * sentence of his, pinned where it was fixed.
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
