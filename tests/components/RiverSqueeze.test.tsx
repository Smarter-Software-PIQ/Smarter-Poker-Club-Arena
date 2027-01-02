/**
 * RIVER SQUEEZE 2026-09-04 / ROUND 2 2026-09-05 — the board, rendered for
 * real (happy-dom), driven street by street the way TablePage drives it.
 * Proves the turn and the river both get the shared two-surface squeeze with
 * the resolved profile's timing, that the snap lands on the reveal beat and
 * not on the street transition, that a duplicate snapshot does not replay it,
 * that the undealt slots keep their geometry, and that a new hand interrupts
 * a squeeze in flight.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, fireEvent } from '@testing-library/react';
import React from 'react';

const played: string[] = [];
vi.mock('../../src/services/SoundService', () => {
  const make =
    (name: string) =>
    (...a: unknown[]) => {
      played.push(name);
      void a;
    };
  const soundService = new Proxy({ isEnabled: () => true } as Record<string, unknown>, {
    get: (t, p: string) => (p in t ? t[p] : make(p)),
  });
  const haptic = new Proxy({} as Record<string, unknown>, {
    get: (_t, p: string) => make(`haptic.${p}`),
  });
  return { soundService, haptic, default: soundService };
});

import { finishesRiverSwipe, startRiverGesture } from '../../src/components/table/riverGesture';
import { placeRiver } from '../../src/components/table/riverLayout';
import { CommunityCards } from '../../src/components/table/CommunityCards';
import {
  cardPresentationEngine,
  CARD_PRESENTATION_PROFILES,
  flipMs,
} from '../../src/presentation/cardPresentation';
import { ALL_IN_SQUEEZE_CEILING_MS } from '../../src/config/handCompletionSpec';

const BOARD = [
  { rank: '4' as const, suit: 'd' as const },
  { rank: '7' as const, suit: 's' as const },
  { rank: 'A' as const, suit: 's' as const },
  { rank: 'T' as const, suit: 'd' as const },
  { rank: '7' as const, suit: 'c' as const },
];

let hand = 0;
const props = (over: Partial<React.ComponentProps<typeof CommunityCards>> = {}) => ({
  tableId: 'table-rs',
  handId: hand,
  ...over,
});

const squeezing = (c: HTMLElement) => c.querySelector<HTMLElement>('.card-squeeze-host');
const riverCard = (c: HTMLElement) => c.querySelector<HTMLElement>('.community-cards__card--river');
const turnCard = (c: HTMLElement) => c.querySelector<HTMLElement>('.community-cards__card--turn');

/**
 * Is this element hidden from a screen reader by ITSELF or by any ancestor?
 *
 * `aria-hidden` is inherited down the whole subtree, which is the part that is
 * easy to forget: an element can carry a perfect `role` and `aria-label` and
 * still be absent from the accessibility tree because something above it is
 * hidden. Walking up is the only way to see it.
 */
const hiddenFromReader = (el: HTMLElement | null): boolean => {
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    if (n.getAttribute('aria-hidden') === 'true') return true;
  }
  return false;
};

describe('the squeeze on the board', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hand += 1;
    played.length = 0;
    cardPresentationEngine.forgetTable('table-rs');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('the river materialises face down on the shared two-surface card, cash profile', () => {
    const { container, rerender } = render(
      <CommunityCards {...props()} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD} stage="river" />);
    });
    const card = riverCard(container)!;
    expect(card).toBeTruthy();
    expect(card.classList.contains('card-squeeze-host')).toBe(true);
    // two real surfaces, plus the spine and the shadow layer
    expect(card.querySelector('.card-squeeze')).toBeTruthy();
    expect(card.querySelector('.card-squeeze__face--back .card-back')).toBeTruthy();
    expect(card.querySelector('.card-squeeze__face--front')).toBeTruthy();
    expect(card.querySelector('.card-squeeze__spine')).toBeTruthy();
    expect(card.querySelector('.card-squeeze__shadow')).toBeTruthy();
    // timing is the resolved profile, passed to the stylesheet inline
    const p = CARD_PRESENTATION_PROFILES.cashDesktop;
    expect(card.style.getPropertyValue('--rs-prepare')).toBe(`${p.prepareMs}ms`);
    expect(card.style.getPropertyValue('--rs-hold')).toBe(`${p.holdMs}ms`);
    expect(card.style.getPropertyValue('--rs-flip')).toBe(`${flipMs(p)}ms`);
    expect(card.style.getPropertyValue('--rs-overshoot')).toBe(String(p.overshoot));
    expect(card.dataset.rsProfile).toBe('cash-desktop');
  });

  it('the turn uses the ordinary two-surface deal without a peel control', () => {
    const { container, rerender } = render(
      <CommunityCards {...props()} cards={BOARD.slice(0, 3)} stage="flop" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD.slice(0, 4)} stage="turn" />);
    });
    const card = turnCard(container)!;
    expect(card).toBeTruthy();
    expect(card.classList.contains('card-squeeze-host')).toBe(true);
    expect(card.dataset.rsProfile).toBe('cash-desktop');
    expect(card.querySelector('.card-squeeze__face--back .card-back')).toBeTruthy();
  });

  it('the snap lands on the REVEAL beat, not on the street transition', () => {
    const p = CARD_PRESENTATION_PROFILES.cashDesktop;
    const { rerender } = render(
      <CommunityCards {...props()} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    played.length = 0;
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD} stage="river" />);
    });
    // The street has arrived and the card is still FACE DOWN: silence.
    expect(played).not.toContain('playCommunityCard');
    // Just before the surfaces swap: still silent.
    act(() => {
      vi.advanceTimersByTime(p.prepareMs + p.holdMs + p.squeezeMs - 5);
    });
    expect(played).not.toContain('playCommunityCard');
    // The face appears; the snap lands with it.
    act(() => {
      vi.advanceTimersByTime(10);
    });
    expect(played).toContain('playCommunityCard');
    expect(played).toContain('haptic.medium');
    // and exactly once
    expect(played.filter((p2) => p2 === 'playCommunityCard')).toHaveLength(1);
  });

  it('deals a normal turn, then mounts one private pop-up only on the river', () => {
    const shared = { ...props(), slowReveal: true, squeezeEligible: true };
    const holds = vi.fn();
    const { container, rerender, unmount } = render(
      <CommunityCards {...shared} cards={BOARD.slice(0, 3)} stage="flop" onSqueezeHold={holds} />
    );
    rerender(
      <CommunityCards {...shared} cards={BOARD.slice(0, 4)} stage="turn" onSqueezeHold={holds} />
    );
    const turn = turnCard(container)!;
    expect(turn.dataset.rsHold).toBeUndefined();
    expect(turn.dataset.rsProfile).toBe('cash-desktop');
    expect(turn.getAttribute('role')).toBeNull();
    expect(turn.getAttribute('tabindex')).toBeNull();
    expect(holds).not.toHaveBeenCalled();
    expect(document.querySelector('.river-peel')).toBeNull();
    rerender(<CommunityCards {...shared} cards={BOARD} stage="river" onSqueezeHold={holds} />);
    expect(document.querySelectorAll('.river-peel')).toHaveLength(1);
    expect(holds).toHaveBeenCalledWith(true);
    unmount();
    expect(document.querySelector('.river-peel')).toBeNull();
  });

  it('an all-in river holds face down for the squeezer, and the snap waits with it', () => {
    // VIP ALL-IN SQUEEZE 2026-09-05: `slowReveal` alone no longer holds the
    // card - that is what every other seat sees, and it is the ordinary
    // reveal. The hold belongs to the viewer with `squeezeEligible`, and its
    // length is the player's ceiling, not the equity gate.
    const p = CARD_PRESENTATION_PROFILES.allIn;
    expect(p.prepareMs + p.holdMs).toBe(ALL_IN_SQUEEZE_CEILING_MS);
    const { container, rerender } = render(
      <CommunityCards
        {...props()}
        cards={BOARD.slice(0, 4)}
        stage="turn"
        slowReveal
        squeezeEligible
      />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    played.length = 0;
    act(() => {
      rerender(
        <CommunityCards {...props()} cards={BOARD} stage="river" slowReveal squeezeEligible />
      );
    });
    expect(riverCard(container)!.dataset.rsProfile).toBe('all-in');
    expect(riverCard(container)!.style.getPropertyValue('--rs-hold')).toBe(`${p.holdMs}ms`);
    // A full second of hold, and no sound yet — the card is still face down.
    act(() => {
      vi.advanceTimersByTime(p.prepareMs + p.holdMs - 5);
    });
    expect(played).not.toContain('playCommunityCard');
    act(() => {
      vi.advanceTimersByTime(p.squeezeMs + 10);
    });
    expect(played).toContain('playCommunityCard');
  });

  it('an all-in river for a seat WITHOUT the squeeze right is the ordinary reveal (Dan: NORMAL for everyone else)', () => {
    // VIP ALL-IN SQUEEZE 2026-09-05 (R7). The folded player, the spectator,
    // the all-in opponent without a VIP card or with the perk off: same
    // markup, same profile, same timing as a river on any other hand.
    const ordinary = (over: Partial<React.ComponentProps<typeof CommunityCards>>) => {
      const { container, rerender, unmount } = render(
        <CommunityCards {...props(over)} cards={BOARD.slice(0, 4)} stage="turn" />
      );
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      act(() => {
        rerender(<CommunityCards {...props(over)} cards={BOARD} stage="river" />);
      });
      const card = riverCard(container)!;
      const out = {
        profile: card.dataset.rsProfile,
        hold: card.style.getPropertyValue('--rs-hold'),
        interactive: card.dataset.rsHold ?? null,
      };
      unmount();
      return out;
    };
    const plain = ordinary({});
    hand += 1;
    cardPresentationEngine.forgetTable('table-rs');
    const allInNoRight = ordinary({ slowReveal: true });
    hand += 1;
    cardPresentationEngine.forgetTable('table-rs');
    const allInRightButRerun = ordinary({ slowReveal: true, squeezeEligible: true, runs: 2 });
    hand += 1;
    cardPresentationEngine.forgetTable('table-rs');
    // Dan 2026-09-05: not on a bomb pot's second board either.
    const allInRightButBoard2 = ordinary({
      slowReveal: true,
      squeezeEligible: true,
      boardIndex: 1,
    });
    expect(plain.profile).not.toBe('all-in');
    expect(allInNoRight).toEqual(plain);
    expect(allInRightButRerun).toEqual(plain);
    expect(allInRightButBoard2).toEqual(plain);
    expect(plain.interactive).toBeNull();
  });

  it('the squeezer can open the card early, and the snap follows their hand', () => {
    const p = CARD_PRESENTATION_PROFILES.allIn;
    const { container, rerender } = render(
      <CommunityCards
        {...props()}
        cards={BOARD.slice(0, 4)}
        stage="turn"
        slowReveal
        squeezeEligible
      />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    played.length = 0;
    act(() => {
      rerender(
        <CommunityCards {...props()} cards={BOARD} stage="river" slowReveal squeezeEligible />
      );
    });
    const card = riverCard(container)!;
    expect(card.dataset.rsHold).toBe('drag');
    expect(card.getAttribute('aria-label')).toBe('Squeeze To Reveal');
    /* PHASE 7 DEEP DIVE 2026-09-06 — a control the keyboard can reach must be
       a control the reader can hear.
       Phase 7 put `aria-hidden="true"` on `.community-cards__container` so the
       board was not announced twice: once as the region's sentence and again
       card by card. But the squeeze lives ON a board card, and when it is live
       that card IS the control - role="button", tabIndex 0, its own label.
       aria-hidden is inherited, so hiding the container took the control out of
       the accessibility tree while leaving it in the TAB ORDER: focus landed on
       something that announced nothing. That is the very defect this phase was
       written to remove, reintroduced by the fix for a different one. */
    expect(card.getAttribute('role')).toBe('button');
    expect(card.tabIndex).toBe(0);
    expect(hiddenFromReader(card), 'the squeeze control is inside an aria-hidden subtree').toBe(
      false
    );
    act(() => {
      vi.advanceTimersByTime(p.prepareMs + 300);
    });
    // Still the player's: no sound, still under the hand.
    expect(played).not.toContain('playCommunityCard');
    expect(card.dataset.rsHold).toBe('drag');
    // The player opens it (the pointer path ends in releaseHold; drive the
    // engine directly here - pointer capture is not something happy-dom has).
    act(() => {
      const key = [...cardPresentationEngine.activeViews()].find((v) => v.street === 'river')!.key;
      expect(cardPresentationEngine.releaseHold(key)).toBe(true);
    });
    expect(riverCard(container)!.dataset.rsHold).toBe('released');
    act(() => {
      vi.advanceTimersByTime(p.squeezeMs + 10);
    });
    expect(played).toContain('playCommunityCard');
  });

  it('keeps a squeeze local to the board, conceals the name and accepts a tap', () => {
    const swipe = vi.fn();
    const board = (river: boolean) => (
      <div onTouchStart={swipe}>
        <CommunityCards
          {...props()}
          cards={river ? BOARD : BOARD.slice(0, 4)}
          stage={river ? 'river' : 'turn'}
          slowReveal
          squeezeEligible
        />
      </div>
    );
    const { container, rerender } = render(board(false));
    rerender(board(true));
    const card = riverCard(container)!;
    const region = container.querySelector('[role="region"]')!;
    expect.soft(region.getAttribute('aria-label')).toContain('Face Down');
    fireEvent.touchStart(card);
    expect.soft(swipe).not.toHaveBeenCalled();
    const pointer = { pointerId: 1, pointerType: 'touch', clientX: 8, clientY: 10 };
    fireEvent.pointerDown(card, pointer);
    fireEvent.pointerCancel(window, pointer);
    expect(card.dataset.rsHold).toBe('drag');
    fireEvent.pointerDown(card, pointer);
    fireEvent.pointerUp(window, pointer);
    expect(card.dataset.rsHold).toBe('released');
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(region.getAttribute('aria-label')).not.toContain('Face Down');
  });

  it('keeps rank, artwork and highlights out of the DOM from admission through a reversible keyboard peel', async () => {
    const board = (river: boolean) => (
      <CommunityCards
        {...props()}
        cards={river ? BOARD : BOARD.slice(0, 4)}
        stage={river ? 'river' : 'turn'}
        slowReveal
        squeezeEligible
        highlightedIndices={river ? [0, 4] : []}
        winningHandName={river ? 'Two Pair' : undefined}
      />
    );
    const view = render(board(false));
    const mounted: Node[] = [];
    const observer = new MutationObserver((records) =>
      records.forEach((r) => mounted.push(...Array.from(r.addedNodes)))
    );
    observer.observe(view.container, { subtree: true, childList: true });
    view.rerender(board(true));
    await Promise.resolve();
    observer.disconnect();
    const host = riverCard(view.container)!;
    const popup = document.querySelector<HTMLElement>('.river-peel')!;
    for (const node of mounted)
      if (node instanceof Element) expect(node.outerHTML).not.toContain('Seven Of Clubs');
    expect(view.container.innerHTML).not.toContain('Two Pair');
    expect(view.container.querySelector('.community-cards__highlight-glow')).toBeNull();
    fireEvent.keyDown(host, { key: 'ArrowRight' });
    expect(popup.style.getPropertyValue('--peel')).toBe('0.125');
    fireEvent.keyDown(host, { key: 'ArrowLeft' });
    expect(popup.style.getPropertyValue('--peel')).toBe('0.000');
    for (let i = 0; i < 9; i++) fireEvent.keyDown(host, { key: 'ArrowRight' });
    expect(host.dataset.rsHold).toBe('drag');
    expect(view.container.innerHTML).not.toContain('Seven Of Clubs');
    fireEvent.keyDown(host, { key: 'Home' });
    expect(popup.style.getPropertyValue('--peel')).toBe('0.000');
    fireEvent.keyDown(host, { key: ' ' });
    expect(host.dataset.rsHold).toBe('released');
    expect(host.innerHTML).toContain('Seven Of Clubs');
  });

  it('snaps open past 60 percent without waiting for the lift', () => {
    const board = (river: boolean) => (
      <CommunityCards
        {...props()}
        cards={river ? BOARD : BOARD.slice(0, 4)}
        stage={river ? 'river' : 'turn'}
        slowReveal
        squeezeEligible
      />
    );
    const view = render(board(false));
    view.rerender(board(true));
    const host = riverCard(view.container)!;
    host.getBoundingClientRect = () => new DOMRect(0, 0, 100, 140);
    const at = (clientX: number) => ({ pointerType: 'touch', pointerId: 1, clientX, clientY: 10 });
    fireEvent.pointerDown(host, at(0));
    fireEvent.pointerMove(window, at(53));
    expect(host.dataset.rsHold).toBe('drag');
    fireEvent.pointerMove(window, at(56));
    expect(host.dataset.rsHold).toBe('released');
  });

  it('ignores a stray lift, pinch and interrupted drag without extending the clock', () => {
    const board = (river: boolean) => (
      <CommunityCards
        {...props()}
        cards={river ? BOARD : BOARD.slice(0, 4)}
        stage={river ? 'river' : 'turn'}
        slowReveal
        squeezeEligible
      />
    );
    const view = render(board(false));
    view.rerender(board(true));
    const host = riverCard(view.container)!;
    const touch = { pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10 };
    fireEvent.pointerUp(window, touch);
    fireEvent.pointerDown(host, touch);
    fireEvent.pointerDown(host, { ...touch, pointerId: 2 });
    fireEvent.pointerUp(window, touch);
    expect(host.dataset.rsHold).toBe('drag');
    act(() => vi.advanceTimersByTime(1800));
    fireEvent.pointerDown(host, touch);
    fireEvent(window, new Event('orientationchange'));
    fireEvent.pointerUp(window, touch);
    act(() => vi.advanceTimersByTime(1199));
    expect(host.dataset.rsHold).toBe('drag');
    act(() => vi.advanceTimersByTime(1));
    expect(host.dataset.rsHold).toBe('released');
  });
  it.each([false, true])(
    'tracks diagonal peeling and small reversals from either edge (right %s)',
    (right) => {
      const point = (distance: number, timeStamp: number, clientY = 120) => ({
        clientX: right ? 200 - distance : distance,
        clientY,
        timeStamp,
        pointerId: 1,
      });
      const motion = startRiverGesture(point(0, 0), { top: 20, height: 200 }, 200, right);
      motion.sample(point(90, 80, 160));
      expect(motion.progress).toBeCloseTo(0.5);
      expect(motion.tilt).toBeCloseTo(0.2);
      expect(motion.contact).toBeCloseTo(0.7);
      expect(motion.velocity).toBeGreaterThan(0);
      for (let i = 1; i <= 6; i++) motion.sample(point(90 - i, 80 + i));
      expect(motion.shouldOpen(point(84, 88))).toBe(false);
      motion.sample(point(45, 110, 100));
      expect(motion.progress).toBeCloseTo(0.25);
      expect(motion.tilt).toBeCloseTo(-0.1);
      expect(motion.contact).toBeCloseTo(0.4);
      motion.sample(point(125, 240));
      expect(motion.shouldOpen(point(125, 240))).toBe(true);
    }
  );

  it('keeps a resting thumb, vertical swipe and paused flick from committing a reveal', () => {
    const point = (clientX: number, clientY: number, timeStamp: number) => ({
      clientX,
      clientY,
      timeStamp,
      pointerId: 1,
    });
    const begin = () => startRiverGesture(point(0, 0, 0), { top: 0, height: 250 }, 200, false);
    const resting = begin();
    expect(resting.shouldOpen(point(0, 0, 50))).toBe(true);
    expect(resting.shouldOpen(point(0, 0, 700))).toBe(false);
    const vertical = begin();
    vertical.sample(point(120, 280, 100));
    expect(vertical.shouldOpen(point(120, 280, 100))).toBe(false);
    const flick = begin();
    flick.sample(point(85, 0, 35));
    expect(flick.shouldOpen(point(85, 0, 35))).toBe(true);
    expect(flick.shouldOpen(point(85, 0, 120))).toBe(false);
  });

  it('gives one rank-independent detent, then stops a drag when the player switches it off', () => {
    const held = vi.fn();
    const shared = { ...props(), slowReveal: true, onSqueezeHold: held };
    const view = render(
      <CommunityCards {...shared} cards={BOARD.slice(0, 4)} stage="turn" squeezeEligible />
    );
    view.rerender(<CommunityCards {...shared} cards={BOARD} stage="river" squeezeEligible />);
    const popup = document.querySelector<HTMLElement>('.river-peel')!;
    popup.getBoundingClientRect = () => new DOMRect(0, 0, 200, 280);
    const touch = { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 10 };
    played.length = 0;
    fireEvent.pointerDown(popup, touch);
    for (const clientX of [95, 32, 96])
      fireEvent.pointerMove(window, { ...touch, clientX, clientY: 70 });
    expect(popup.style.getPropertyValue('--peel-contact')).toBe('0.250');
    expect(played.filter((cue) => cue === 'haptic.light')).toHaveLength(1);
    expect(played).not.toContain('playCommunityCard');
    view.rerender(
      <CommunityCards {...shared} cards={BOARD} stage="river" squeezeEligible={false} />
    );
    fireEvent.pointerUp(window, touch);
    expect(document.querySelector('.river-peel')).toBeNull();
    expect(held.mock.calls).toEqual([[true], [false]]);
    expect(view.container.innerHTML).toContain('Seven Of Clubs');
    expect(cardPresentationEngine.activeCount).toBe(0);
  });

  it('fails open immediately if the pointer surface cannot be measured', () => {
    const held = vi.fn();
    const shared = { ...props(), slowReveal: true, squeezeEligible: true, onSqueezeHold: held };
    const view = render(<CommunityCards {...shared} cards={BOARD.slice(0, 4)} stage="turn" />);
    view.rerender(<CommunityCards {...shared} cards={BOARD} stage="river" />);
    const popup = document.querySelector<HTMLElement>('.river-peel')!;
    popup.getBoundingClientRect = () => {
      throw Error('surface unavailable');
    };
    fireEvent.pointerDown(popup, { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 10 });
    expect(document.querySelector('.river-peel')).toBeNull();
    expect(view.container.innerHTML).toContain('Seven Of Clubs');
    act(() => vi.advanceTimersByTime(3200));
    expect(held.mock.calls).toEqual([[true], [false]]);
    expect(cardPresentationEngine.activeCount).toBe(0);
  });

  it('requires a substantial, fast, horizontal flick that is still moving at lift', () => {
    expect(finishesRiverSwipe(85, 20, 200, 100, 12)).toBe(true);
    for (const args of [
      [85, 20, 200, 240, 12],
      [85, 20, 200, 100, 99],
      [85, 80, 200, 100, 3],
      [20, 0, 200, 25, 0],
      [90, 0, 0, 90, 0],
      [85, 20, 200, 0, 0],
    ])
      expect(finishesRiverSwipe(args[0], args[1], args[2], args[3], args[4])).toBe(false);
  });
  it('keeps the popup inside its tile and fails open in unusably small space', () => {
    const tile = document.createElement('div');
    const popup = document.createElement('div');
    const host = document.createElement('div');
    tile.getBoundingClientRect = () => new DOMRect(120, 20, 320, 500);
    expect(placeRiver(host, popup, tile)).toBe(true);
    const half = parseFloat(popup.style.width) / 2,
      x = parseFloat(popup.style.left);
    expect(x - half).toBeGreaterThanOrEqual(120);
    expect(x + half).toBeLessThanOrEqual(440);
    tile.getBoundingClientRect = () => new DOMRect(120, 20, 70, 200);
    expect(placeRiver(host, popup, tile)).toBe(false);
  });

  it('a keyboard user opens the held card with Enter or Space (audit 2026-09-05)', () => {
    const { container, rerender } = render(
      <CommunityCards
        {...props()}
        cards={BOARD.slice(0, 4)}
        stage="turn"
        slowReveal
        squeezeEligible
      />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      rerender(
        <CommunityCards {...props()} cards={BOARD} stage="river" slowReveal squeezeEligible />
      );
    });
    const card = riverCard(container)!;
    expect(card.getAttribute('tabindex')).toBe('0');
    expect(card.dataset.rsHold).toBe('drag');
    act(() => {
      fireEvent.keyDown(card, { key: 'Enter' });
    });
    expect(riverCard(container)!.dataset.rsHold).toBe('released');
    expect(riverCard(container)!.style.getPropertyValue('--rs-drag')).toBe('1.000');
  });

  it('with no squeeze in flight the cue is paid on the spot, never dropped (10.6)', () => {
    // A hidden table: the engine returns `instant`, so there is no reveal beat
    // to wait for and the sound must not be swallowed.
    const { container, rerender } = render(
      <CommunityCards {...props({ isVisible: false })} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    played.length = 0;
    act(() => {
      rerender(<CommunityCards {...props({ isVisible: false })} cards={BOARD} stage="river" />);
    });
    expect(container.querySelector('.card-squeeze-host')).toBeNull();
    expect(played).toContain('playCommunityCard');
  });

  it('the temporary markup is torn down after the window; the face stays', () => {
    const { container, rerender } = render(
      <CommunityCards {...props()} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD} stage="river" />);
    });
    expect(squeezing(container)).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(squeezing(container)).toBeNull();
    expect(container.querySelector('.card-squeeze')).toBeNull();
    expect(container.querySelectorAll('.community-cards__card')).toHaveLength(5);
  });

  it('a duplicate river snapshot does not animate twice (spec 15)', () => {
    const { container, rerender } = render(
      <CommunityCards {...props()} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD} stage="river" />);
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    // The same hand re-delivers the same river (a re-sync).
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD.slice(0, 4)} stage="turn" />);
    });
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD} stage="river" />);
    });
    expect(squeezing(container)).toBeNull();
    expect(container.querySelectorAll('.community-cards__card')).toHaveLength(5);
  });

  it('a background (unfocused) table gets the compact profile, a hidden one none', () => {
    const a = render(
      <CommunityCards {...props({ isFocused: false })} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      a.rerender(<CommunityCards {...props({ isFocused: false })} cards={BOARD} stage="river" />);
    });
    expect(riverCard(a.container)!.dataset.rsProfile).toBe('background');
    expect(riverCard(a.container)!.dataset.rsSweep).toBe('off');
    a.unmount();

    hand += 1;
    const b = render(
      <CommunityCards {...props({ isVisible: false })} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      b.rerender(<CommunityCards {...props({ isVisible: false })} cards={BOARD} stage="river" />);
    });
    expect(b.container.querySelector('.card-squeeze-host')).toBeNull();
    expect(b.container.querySelectorAll('.community-cards__card')).toHaveLength(5);
  });

  it('a tournament board resolves the tournament profile', () => {
    const { container, rerender } = render(
      <CommunityCards
        {...props({ gameMode: 'tournament' })}
        cards={BOARD.slice(0, 4)}
        stage="turn"
      />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      rerender(
        <CommunityCards {...props({ gameMode: 'tournament' })} cards={BOARD} stage="river" />
      );
    });
    expect(riverCard(container)!.dataset.rsProfile).toBe('tournament-desktop');
  });

  it('boards 2 and 3 of a bomb pot stagger behind board 1 (spec 33)', () => {
    const p = CARD_PRESENTATION_PROFILES.cashDesktop;
    const boards = [0, 1, 2].map((boardIndex) =>
      render(<CommunityCards {...props({ boardIndex })} cards={BOARD.slice(0, 4)} stage="turn" />)
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    boards.forEach((b, boardIndex) => {
      act(() => {
        b.rerender(<CommunityCards {...props({ boardIndex })} cards={BOARD} stage="river" />);
      });
      const card = riverCard(b.container)!;
      expect(card.classList.contains('card-squeeze-host')).toBe(true);
      expect(card.style.getPropertyValue('--rs-stagger')).toBe(`${boardIndex * p.staggerMs}ms`);
    });
  });

  it('undealt slots keep their geometry and draw nothing (spec 11)', () => {
    const { container, rerender } = render(
      <CommunityCards {...props()} cards={[]} stage="preflop" />
    );
    const row = container.querySelector('.community-cards__container')!;
    expect(row.children).toHaveLength(5);
    expect(container.querySelectorAll('.community-cards__slot-reserve')).toHaveLength(5);
    expect(container.querySelector('.community-cards__placeholder')).toBeNull();
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD.slice(0, 3)} stage="flop" />);
    });
    expect(row.children).toHaveLength(5);
    expect(container.querySelectorAll('.community-cards__slot-reserve')).toHaveLength(2);
    for (const r of Array.from(container.querySelectorAll('.community-cards__slot-reserve'))) {
      expect(r.getAttribute('aria-hidden')).toBe('true');
      expect(r.textContent).toBe('');
    }
  });

  it('opens on an early result without waiting for the hold timer or paying a second snap', () => {
    const holds: boolean[] = [];
    const shared = {
      ...props(),
      slowReveal: true,
      squeezeEligible: true,
      onSqueezeHold: (held: boolean) => holds.push(held),
    };
    const { container, rerender } = render(
      <CommunityCards {...shared} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    played.length = 0;
    rerender(<CommunityCards {...shared} cards={BOARD} stage="river" />);
    act(() => {
      vi.advanceTimersByTime(1750);
    });
    expect(holds).toEqual([true]);
    rerender(<CommunityCards {...shared} cards={BOARD} stage="river" revealRiverNow />);
    expect(squeezing(container)).toBeNull();
    expect(holds).toEqual([true, false]);
    expect(cardPresentationEngine.activeCount).toBe(0);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(played.filter((cue) => cue === 'playCommunityCard')).toHaveLength(1);
  });

  it('a new hand interrupts a squeeze in flight and the new board is authoritative', () => {
    const { container, rerender } = render(
      <CommunityCards {...props()} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD} stage="river" />);
    });
    expect(squeezing(container)).toBeTruthy();
    hand += 1;
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD.slice(0, 3)} stage="flop" />);
    });
    expect(squeezing(container)).toBeNull();
    expect(container.querySelectorAll('.community-cards__card--flop-deal')).toHaveLength(3);
    expect(cardPresentationEngine.activeCount).toBe(0);
  });

  it('a hidden table does not fan the flop either (spec 47)', () => {
    const { container, rerender } = render(
      <CommunityCards {...props({ isVisible: false })} cards={[]} stage="preflop" />
    );
    act(() => {
      rerender(
        <CommunityCards {...props({ isVisible: false })} cards={BOARD.slice(0, 3)} stage="flop" />
      );
    });
    expect(container.querySelectorAll('.community-cards__card--flop-deal')).toHaveLength(0);
    // and the board is still correct: three faces on the felt
    expect(container.querySelectorAll('.community-cards__card')).toHaveLength(3);
  });

  it('a re-delivered flop does not fan a second time (spec 15)', () => {
    const { container, rerender } = render(
      <CommunityCards {...props()} cards={[]} stage="preflop" />
    );
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD.slice(0, 3)} stage="flop" />);
    });
    expect(container.querySelectorAll('.community-cards__card--flop-deal')).toHaveLength(3);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    // a resync drops back to preflop and re-delivers the same flop
    act(() => {
      rerender(<CommunityCards {...props()} cards={[]} stage="preflop" />);
    });
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD.slice(0, 3)} stage="flop" />);
    });
    expect(container.querySelectorAll('.community-cards__card--flop-deal')).toHaveLength(0);
    expect(container.querySelectorAll('.community-cards__card')).toHaveLength(3);
  });

  it('a turn arriving after the river never turns a face-up card over', () => {
    const { container, rerender } = render(
      <CommunityCards {...props()} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD} stage="river" />);
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    // an out-of-order resync: the same hand, back to the turn
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD.slice(0, 3)} stage="flop" />);
    });
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD.slice(0, 4)} stage="turn" />);
    });
    expect(squeezing(container)).toBeNull();
  });

  it('the flop keeps its own three-card fan, not the squeeze', () => {
    const { container, rerender } = render(
      <CommunityCards {...props()} cards={[]} stage="preflop" />
    );
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD.slice(0, 3)} stage="flop" />);
    });
    expect(container.querySelectorAll('.community-cards__flip')).toHaveLength(3);
    expect(container.querySelector('.card-squeeze-host')).toBeNull();
  });

  it('without a table id, two boards on one page never share a lane (sim page)', () => {
    const a = render(<CommunityCards cards={BOARD.slice(0, 4)} stage="turn" />);
    const b = render(<CommunityCards cards={BOARD.slice(0, 4)} stage="turn" />);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    act(() => {
      a.rerender(<CommunityCards cards={BOARD} stage="river" />);
      b.rerender(<CommunityCards cards={BOARD} stage="river" />);
    });
    expect(riverCard(a.container)!.classList.contains('card-squeeze-host')).toBe(true);
    expect(riverCard(b.container)!.classList.contains('card-squeeze-host')).toBe(true);
  });

  it('the accessible label carries the river whether or not it animated (spec 50)', () => {
    const { container, rerender } = render(
      <CommunityCards {...props()} cards={BOARD.slice(0, 4)} stage="turn" />
    );
    act(() => {
      rerender(<CommunityCards {...props()} cards={BOARD} stage="river" />);
    });
    /* PHASE 7 (2026-09-06): the words changed, the claim did not. This region
       built its sentence from the RAW fields - "7 of c" is the rank letter and
       the suit LETTER, which is what a screen reader was actually being read.
       It speaks through `cardWords` now, so the river is "Seven Of Clubs".
       Still asserting the river specifically, which is what spec 50 is about. */
    expect(container.querySelector('[role="region"]')!.getAttribute('aria-label')).toContain(
      'Seven Of Clubs'
    );
  });
});
