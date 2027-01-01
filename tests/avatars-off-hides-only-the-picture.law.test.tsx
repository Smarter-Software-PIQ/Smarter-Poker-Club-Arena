/**
 * LAW (2026-12-30): SHOW AVATARS OFF HIDES THE PICTURE AND NOTHING ELSE, and
 * writing a note never costs a hand.
 *
 * WHY IT BROKE. The setting hid the whole avatar wrap, and over the months that
 * wrap became the home of the player menu, the hero's own hub, the post-it, the
 * status dot, the sitting-out and disconnected tags and the position badge.
 * Each was built and tested with avatars on, so each vanished with them off and
 * nothing failed. The note editor was built away from the table and never
 * learned the Hero Hub's rule about the viewer's turn.
 *
 * WHAT HOLDS IT. Everything a seat offers with avatars on is compared with the
 * same seat with them off, so an addition is covered the day it is written. The
 * browser cases that measure it (avatarsOffCases, turnYieldCases) must stay in
 * the selection of any change to these files.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SeatSlot, { type SeatPlayer } from '../src/components/table/SeatSlot';
import { PlayerNotesDialog } from '../src/components/gameplay/PlayerNotesDialog';
import {
  __resetActionLaneForTests,
  KEYBOARD_OWNER_SELECTOR,
  setOwnTurnActive,
} from '../src/lib/actionLane';
import { withinTime, readWeights } from '../scripts/ci/css-beat-shards.mjs';
import { simpleBrowserSpecs } from '../scripts/ci/ui-test-selection.mjs';

vi.mock('../src/components/gameplay/PlayerNotesPanel', () => ({
  default: () => <textarea aria-label="Draft" defaultValue="" />,
}));

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const player = (over: Partial<SeatPlayer> = {}): SeatPlayer => ({
  id: 'p1',
  name: 'Mongo',
  stack: 1000,
  status: 'active',
  isHero: false,
  showCards: false,
  ...over,
});
const seat = (showAvatar: boolean, over: Partial<React.ComponentProps<typeof SeatSlot>> = {}) =>
  render(
    <SeatSlot
      seatNumber={3}
      player={player()}
      position="CO"
      isActive={false}
      showAvatar={showAvatar}
      onAvatarClick={() => undefined}
      onNoteOpen={() => undefined}
      hasNote
      {...over}
    />
  ).container;

afterEach(() => {
  cleanup();
  __resetActionLaneForTests();
});

/** What the wrap holds beside the avatar itself, and whether the setting hides it. */
const offered = (container: HTMLElement) => {
  const wrap = container.querySelector<HTMLElement>('.seat__avatar-wrap')!;
  expect(wrap.style.visibility, 'the wrap is never hidden for this setting').toBe('');
  expect(wrap.style.display).toBe('');
  return Array.from(wrap.children)
    .map((el) => el.className.toString())
    .filter((name) => !/^seat__avatar(\s|$)/.test(name));
};

describe('avatars off hides only the picture', () => {
  it.each([
    ['an opponent', player()],
    ['a player sitting out', player({ status: 'sitting_out' })],
    ['a player who is away', player({ status: 'away' })],
    ['a disconnected player', player({ status: 'disconnected' })],
    ['the hero', player({ isHero: true })],
  ])('%s keeps every badge, tag and marker', (_who, who) => {
    const on = offered(seat(true, { player: who }));
    cleanup();
    const container = seat(false, { player: who });
    expect(offered(container)).toEqual(on);
    expect(on.join(' ')).toContain('seat__position-badge');
    expect(container.querySelector('.seat__avatar-img')).toBeNull();
  });

  it.each([false, true])(
    'the name and the empty avatar open the same menu (hero: %s)',
    (isHero) => {
      const onAvatarClick = vi.fn();
      const onAction = vi.fn();
      const container = seat(false, { player: player({ isHero }), onAvatarClick, onAction });
      fireEvent.click(container.querySelector('.seat__name')!);
      fireEvent.click(container.querySelector('.seat__avatar')!);
      expect(onAvatarClick).toHaveBeenCalledTimes(2);
      expect(onAction).not.toHaveBeenCalled();
      const name = container.querySelector('.seat__name-menu')!;
      expect(name.contains(container.querySelector('.seat__stack'))).toBe(false);
      // One control in the Tab order for one menu.
      expect(name.getAttribute('tabindex')).toBe('-1');
      expect(container.querySelector('.seat__avatar')!.getAttribute('tabindex')).toBe('0');
    }
  );

  it('follows the setting on a mounted seat, and a seat with no menu offers none', () => {
    const props = { seatNumber: 3, player: player(), position: 'CO' as const, isActive: false };
    const open = vi.fn();
    const view = render(<SeatSlot {...props} onAvatarClick={open} />);
    const name = () => view.container.querySelector('.seat__name-menu');
    expect(name()).toBeNull();
    view.rerender(<SeatSlot {...props} onAvatarClick={open} showAvatar={false} />);
    expect(name()).toBeTruthy();
    view.rerender(<SeatSlot {...props} onAvatarClick={open} />);
    expect(name()).toBeNull();
    cleanup();
    expect(
      render(<SeatSlot {...props} showAvatar={false} />).container.querySelector('.seat__name-menu')
    ).toBeNull();
  });

  it('unpaints the avatar and never its siblings', () => {
    const css = read('src/components/table/SeatSlot.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]*seat__avatar-wrap--no-art[^{}]*)\{([^{}]*)\}/g)];
    expect(rules.length).toBeGreaterThan(0);
    for (const [, selector, body] of rules)
      if (/visibility|display|opacity|pointer-events/.test(body))
        expect(selector.trim()).toMatch(/> \.seat__avatar-paint$/);
  });
});

describe('writing a note never costs a hand', () => {
  it('gives the table back on the turn, stays open with its draft, and covers it again after', () => {
    const onClose = vi.fn();
    render(<PlayerNotesDialog targetUserId="p1" onClose={onClose} aboveDialogs />);
    const dialog = screen.getByRole('dialog', { name: 'Player Notes' });
    const overlay = dialog.parentElement!;
    const draft = screen.getByLabelText<HTMLTextAreaElement>('Draft');
    fireEvent.change(draft, { target: { value: 'half typed' } });
    expect(overlay.hasAttribute('data-yields-to-turn')).toBe(false);

    act(() => setOwnTurnActive('table:a', true));
    expect(overlay.getAttribute('data-yields-to-turn')).toBe('true');
    expect(dialog.getAttribute('aria-modal')).toBe('false');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Draft').value).toBe('half typed');

    act(() => setOwnTurnActive('table:b', true));
    act(() => setOwnTurnActive('table:a', false));
    expect(overlay.hasAttribute('data-yields-to-turn'), 'another table still waits').toBe(true);
    act(() => setOwnTurnActive('table:b', false));
    expect(overlay.hasAttribute('data-yields-to-turn')).toBe(false);
    expect(draft.value).toBe('half typed');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('puts a phone keyboard away once as the turn arrives, and leaves a desktop alone', () => {
    const original = window.matchMedia;
    try {
      for (const coarse of [true, false]) {
        window.matchMedia = ((query: string) => ({
          matches: coarse && query.includes('coarse'),
        })) as unknown as typeof window.matchMedia;
        const view = render(<PlayerNotesDialog onClose={() => undefined} />);
        const draft = screen.getByLabelText('Draft');
        draft.focus();
        act(() => setOwnTurnActive('table:a', true));
        expect(document.activeElement === draft).toBe(!coarse);
        draft.focus();
        expect(document.activeElement).toBe(draft);
        act(() => setOwnTurnActive('table:a', false));
        view.unmount();
      }
    } finally {
      window.matchMedia = original;
    }
  });

  it('lets Tab out to the action buttons only on the turn', () => {
    render(
      <>
        <button>Call</button>
        <PlayerNotesDialog onClose={() => undefined} aboveDialogs />
      </>
    );
    const call = screen.getByText('Call');
    const tab = () => {
      call.focus();
      return fireEvent.keyDown(call, { key: 'Tab' });
    };
    expect(tab(), 'trapped').toBe(false);
    act(() => setOwnTurnActive('table:a', true));
    expect(tab(), 'free').toBe(true);
  });

  it('a letter meant for the note never folds the hand, on the turn or off it', () => {
    render(<PlayerNotesDialog onClose={() => undefined} aboveDialogs />);
    expect(document.querySelector(KEYBOARD_OWNER_SELECTOR)).not.toBeNull();
    act(() => setOwnTurnActive('table:a', true));
    expect(document.querySelector(KEYBOARD_OWNER_SELECTOR), 'stepped aside').not.toBeNull();
    cleanup();
    expect(document.querySelector(KEYBOARD_OWNER_SELECTOR)).toBeNull();
    // Every listener that turns a key into a table action asks this one rule.
    for (const file of [
      'src/hooks/useTableKeyboard.ts',
      'src/components/table/ActionPanel.tsx',
      'src/pages/MultiTablePage.tsx',
      'src/components/handdetail/LogThisHandControl.tsx',
    ]) {
      expect(read(file), file).toContain('document.querySelector(KEYBOARD_OWNER_SELECTOR)');
      expect(read(file), file).not.toMatch(/querySelector\(\s*'\[aria-modal/);
    }
  });

  it('the yielding surfaces take no tap outside their own panel', () => {
    for (const [file, overlay, panel] of [
      ['src/components/gameplay/PlayerNotesPanel.module.css', '.overlayYield', '.dialog'],
      [
        'src/components/table/ThrowableSelector.css',
        '.throwable-selector-overlay--yield',
        '.throwable-selector',
      ],
    ]) {
      const css = read(file);
      const body = (selector: string) => css.split(`${selector} {`)[1].split('}')[0];
      expect(body(overlay)).toContain('pointer-events: none');
      expect(body(overlay)).toContain('background: transparent');
      expect(body(`${overlay} > ${panel}`)).toContain('pointer-events: auto');
    }
    expect(read('src/components/table/TableModalsLayer.tsx')).toMatch(
      /ownTurn \? ' throwable-selector-overlay--yield'/
    );
    // The table is what says whose turn it is.
    expect(read('src/pages/TablePage.tsx')).toContain(
      'setOwnTurnActive(laneKey, isHeroTurnContext)'
    );
  });
});

describe('the browser cases run for every change to these files', () => {
  const SPEC = 'tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts';
  const line = read('.github/workflows/ci.yml')
    .split('\n')
    .find((l) => l.includes('ui-test-selection.mjs browser ') && l.includes(SPEC))!;
  const specs = line.match(/tests\/e2e\/[\w./-]+\.spec\.ts/g)!;

  it.each([
    'src/components/table/SeatSlot.tsx',
    'src/components/table/SeatSlot.css',
    'src/components/table/TableModalsLayer.tsx',
    'src/pages/TablePage.tsx',
    'src/components/gameplay/PlayerNotesDialog.tsx',
    'src/components/gameplay/PlayerNotesPanel.module.css',
    'src/lib/actionLane.ts',
    'src/hooks/useOwnTurnActive.ts',
  ])('%s', (file) => expect(simpleBrowserSpecs(ROOT, [file], specs)).toContain(SPEC));

  it.each(['avatarsOffCases', 'turnYieldCases', 'seatTagCases'])(
    '%s is never sampled out',
    (name) => {
      const path = `support/thePostItSeat/${name}.ts`;
      expect(read(SPEC)).toContain(`'../${path.replace(/\.ts$/, '')}'`);
      // The first case of a file always runs, so the file holds exactly one.
      expect(read(`tests/e2e/${path}`).match(/^\s*test\(/gm)).toHaveLength(1);
      const own = ['chromium', 'webkit-footer'].map((b) => `[${b}] › ${path}:10:5 › the case`);
      const crowd = Array.from(
        { length: 4000 },
        (_, i) => `[webkit-footer] › support/thePostItSeat/sceneCases.ts:${i + 1}:5 › case ${i}`
      );
      const run = withinTime([...crowd, ...own], ['src/pages/TablePage.tsx'], readWeights());
      expect(run.length).toBeLessThan(crowd.length);
      expect(run).toEqual(expect.arrayContaining(own));
    }
  );
});
