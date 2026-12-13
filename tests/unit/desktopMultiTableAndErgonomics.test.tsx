import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import {
  buildPopoutTableUrl,
  computeDesktopGridLayout,
  isTurnFocusGuardActive,
  openTablePopoutWindow,
  TURN_FOCUS_GUARD_MS,
} from '../../src/lib/desktopMultiTable';
import { computeDesktopTableFit } from '../../src/lib/desktopTableFit';
import { ActionPanel } from '../../src/components/table/ActionPanel';
import SeatSlot, { type SeatPlayer } from '../../src/components/table/SeatSlot';

vi.mock('../../src/services/SoundService', () => ({
  soundService: new Proxy({}, { get: () => vi.fn() }),
  haptic: new Proxy({}, { get: () => vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('computeDesktopGridLayout', () => {
  it('uses 1x2 full-height side-by-side for 2 tables on desktop >= 1024px', () => {
    const layout = computeDesktopGridLayout({
      viewportWidth: 1280,
      viewportHeight: 800,
      tableCount: 2,
    });
    expect(layout.interactive).toBe(true);
    expect(layout.columns).toBe(2);
    expect(layout.rows).toBe(1);
    expect(layout.layoutClass).toContain('multi-table-grid--cols-2-row-1');
  });

  it('uses 1x3 full-height side-by-side for 3 tables on wide >= 1500px monitors, and 2x2 below 1500px', () => {
    const wide = computeDesktopGridLayout({
      viewportWidth: 1680,
      viewportHeight: 900,
      tableCount: 3,
    });
    expect(wide.interactive).toBe(true);
    expect(wide.columns).toBe(3);
    expect(wide.rows).toBe(1);

    const laptop = computeDesktopGridLayout({
      viewportWidth: 1366,
      viewportHeight: 768,
      tableCount: 3,
    });
    expect(laptop.interactive).toBe(true);
    expect(laptop.columns).toBe(2);
    expect(laptop.rows).toBe(2);
  });

  it('uses 2x2 interactive grid for 4 tables on desktop', () => {
    const quad = computeDesktopGridLayout({
      viewportWidth: 1440,
      viewportHeight: 900,
      tableCount: 4,
    });
    expect(quad.interactive).toBe(true);
    expect(quad.columns).toBe(2);
    expect(quad.rows).toBe(2);
  });

  it('keeps legacy mobile/tablet tile view below 1024px or on short landscape phones', () => {
    for (const vp of [
      { viewportWidth: 390, viewportHeight: 844, tableCount: 2 },
      { viewportWidth: 768, viewportHeight: 1024, tableCount: 2 },
      { viewportWidth: 1024, viewportHeight: 480, tableCount: 2 },
      { viewportWidth: 1440, viewportHeight: 900, tableCount: 1 },
    ]) {
      const layout = computeDesktopGridLayout(vp);
      expect(layout.interactive).toBe(false);
      expect(layout.layoutClass).toBe('');
    }
  });
});

describe('desktop auto-fit compact interactive multi-table pane support', () => {
  it('auto-fits 1x2 and 2x2 interactive desktop panes cleanly when allowCompactSlot is true', () => {
    const pane = computeDesktopTableFit({
      viewportWidth: 1440,
      viewportHeight: 900,
      slotWidth: 700,
      slotHeight: 820,
      mode: 'auto',
      allowCompactSlot: true,
    });
    expect(pane.eligible).toBe(true);
    expect(pane.active).toBe(true);
    expect(pane.scale).toBeCloseTo(0.82, 2);
  });
});

describe('turn-switch anti-misclick guard & pop-out windows', () => {
  it('enforces the 250ms absorption window cleanly', () => {
    expect(isTurnFocusGuardActive(null, 1000)).toBe(false);
    expect(isTurnFocusGuardActive(1000, 1000)).toBe(true);
    expect(isTurnFocusGuardActive(1000, 1000 + TURN_FOCUS_GUARD_MS - 1)).toBe(true);
    expect(isTurnFocusGuardActive(1000, 1000 + TURN_FOCUS_GUARD_MS)).toBe(false);
  });

  it('builds pop-out URLs and reports popup-blocker outcome cleanly', () => {
    expect(buildPopoutTableUrl('tbl-123', 'https://smarter.poker', '/hub/club-arena')).toBe(
      'https://smarter.poker/hub/club-arena/table/tbl-123?popout=1'
    );
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    expect(openTablePopoutWindow('tbl-123').opened).toBe(false);
    expect(openSpy).toHaveBeenCalledTimes(1);

    const fakeWin = { focus: vi.fn() } as unknown as Window;
    openSpy.mockReturnValue(fakeWin);
    expect(openTablePopoutWindow('tbl-123').opened).toBe(true);
  });
});

describe('ActionPanel desktop ergonomics (mouse-wheel sizing & 250ms turn-switch guard)', () => {
  it('adjusts raise amount via mouse wheel up/down on the expanded raise layout', () => {
    const onAction = vi.fn();
    const { container, getByRole } = render(
      <ActionPanel
        canFold={true}
        canCheck={false}
        canCall={true}
        canRaise={true}
        canAllIn={true}
        callAmount={10}
        minRaise={20}
        maxRaise={200}
        pot={30}
        bigBlind={10}
        smallBlind={5}
        isMyTurn={true}
        onAction={onAction}
      />
    );

    fireEvent.click(getByRole('button', { name: /Open (Raise|Bet) Panel/i }));
    const layout = container.querySelector('.raise-layout') as HTMLElement;
    expect(layout).not.toBeNull();
    const slider = container.querySelector('.raise-slider') as HTMLInputElement;
    const before = Number(slider.value);

    // Wheel up increases bet
    fireEvent.wheel(layout, { deltaY: -100 });
    const afterUp = Number(slider.value);
    expect(afterUp).toBeGreaterThan(before);

    // Shift + wheel up steps by big blind (10). happy-dom's WheelEvent does not
    // inherit MouseEvent's shiftKey initializer, so define shiftKey on the event.
    const shiftWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -100,
    });
    Object.defineProperty(shiftWheel, 'shiftKey', { value: true });
    fireEvent(layout, shiftWheel);
    expect(Number(slider.value)).toBeGreaterThanOrEqual(afterUp + 10);

    // macOS / Windows Chrome can translate Shift+wheel into horizontal deltaX
    const beforeHorizontal = Number(slider.value);
    const shiftWheelHorizontal = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaX: -100,
      deltaY: 0,
    });
    Object.defineProperty(shiftWheelHorizontal, 'shiftKey', { value: true });
    fireEvent(layout, shiftWheelHorizontal);
    expect(Number(slider.value)).toBeGreaterThanOrEqual(beforeHorizontal + 10);

    // Wheel down decreases bet back toward minRaise
    fireEvent.wheel(layout, { deltaY: 100 });
    expect(Number(slider.value)).toBeLessThan(beforeHorizontal + 10);
  });

  it('absorbs accidental multi-table clicks for 250ms after a turn transition, then allows clicks', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T21:00:00.000Z'));
    const onAction = vi.fn();
    const props = {
      canFold: true,
      canCheck: false,
      canCall: true,
      canRaise: true,
      canAllIn: true,
      callAmount: 10,
      minRaise: 20,
      maxRaise: 200,
      pot: 30,
      bigBlind: 10,
      focusGuardEnabled: true,
      onAction,
    };

    const { rerender, getByRole } = render(<ActionPanel {...props} isMyTurn={false} />);
    rerender(<ActionPanel {...props} isMyTurn={true} />);

    // Immediate click within 250ms guard is absorbed
    fireEvent.click(getByRole('button', { name: 'Fold' }));
    expect(onAction).not.toHaveBeenCalled();

    // After 250ms elapses, Fold submits normally
    vi.advanceTimersByTime(TURN_FOCUS_GUARD_MS + 10);
    fireEvent.click(getByRole('button', { name: 'Fold' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0][0]).toBe('fold');
  });
});

describe('SeatSlot desktop hover quick-inspect & right-click note shortcut', () => {
  const villain: SeatPlayer = {
    id: 'villain-1',
    name: 'VeryLongDesktopPlayerName99',
    stack: 12600,
    bounty: 11.04,
    status: 'active',
    isHero: false,
    showCards: false,
  };

  it('renders zero tooltip DOM at rest, shows full info on mouse hover, and opens note on right-click', () => {
    const onQuickNote = vi.fn();
    const { container } = render(
      <SeatSlot
        seatNumber={4}
        player={villain}
        position="CO"
        isActive={false}
        bigBlind={600}
        bountyValue={11.04}
        hasNote={true}
        onQuickNote={onQuickNote}
      />
    );

    // Zero tooltip DOM at rest (keeps resting fixture markup byte-identical)
    expect(container.querySelector('.seat__hover-inspect')).toBeNull();

    const plate = container.querySelector('.seat__info') as HTMLElement;
    // Touch pointer never opens desktop quick-inspect
    fireEvent.pointerEnter(plate, { pointerType: 'touch' });
    expect(container.querySelector('.seat__hover-inspect')).toBeNull();

    // Mouse hover reveals full name, chips + BB, bounty, and note cue
    fireEvent.pointerEnter(plate, { pointerType: 'mouse' });
    const tip = container.querySelector('.seat__hover-inspect') as HTMLElement;
    expect(tip).not.toBeNull();
    expect(tip.textContent).toContain('VeryLongDesktopPlayerName99');
    expect(tip.textContent).toContain('12,600');
    expect(tip.textContent).toContain('21 BB');
    expect(tip.textContent).toContain('Bounty +11.04');
    expect(tip.textContent).toContain('Right-Click To Edit');

    fireEvent.pointerLeave(plate);
    expect(container.querySelector('.seat__hover-inspect')).toBeNull();

    // Right-click on opponent seat opens Player Notes directly
    const seat = container.querySelector('.seat') as HTMLElement;
    fireEvent.contextMenu(seat);
    expect(onQuickNote).toHaveBeenCalledTimes(1);
  });

  it('clears the hover tooltip automatically when the opponent folds', () => {
    const { container, rerender } = render(
      <SeatSlot seatNumber={4} player={villain} position="CO" isActive={false} bigBlind={600} />
    );
    const plate = container.querySelector('.seat__info') as HTMLElement;
    fireEvent.pointerEnter(plate, { pointerType: 'mouse' });
    expect(container.querySelector('.seat__hover-inspect')).not.toBeNull();

    // Opponent folds — nameplate becomes inert so onPointerLeave never fires;
    // tooltip must still clear immediately.
    rerender(
      <SeatSlot
        seatNumber={4}
        player={{ ...villain, status: 'folded' }}
        position="CO"
        isActive={false}
        bigBlind={600}
      />
    );
    expect(container.querySelector('.seat__hover-inspect')).toBeNull();
  });
});

describe('ActionPanel hardening (All-In focus guard & modal Escape isolation)', () => {
  it('absorbs All-In arming during the 250ms turn-switch guard, and ignores Escape behind a modal', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T21:00:00.000Z'));
    const onAction = vi.fn();
    const baseProps = {
      canFold: true,
      canCheck: false,
      canCall: true,
      canRaise: false,
      canAllIn: true,
      callAmount: 10,
      minRaise: 20,
      maxRaise: 200,
      pot: 30,
      bigBlind: 10,
      focusGuardEnabled: true,
      onAction,
    };

    const { rerender, getByRole } = render(<ActionPanel {...baseProps} isMyTurn={false} />);
    rerender(<ActionPanel {...baseProps} isMyTurn={true} />);

    // First tap within 250ms must neither arm nor shove All-In
    const allInBtn = getByRole('button', { name: /All In/i });
    fireEvent.click(allInBtn);
    expect(onAction).not.toHaveBeenCalled();
    expect(allInBtn.textContent).not.toMatch(/Confirm/i);

    // After 250ms elapses, first tap arms and second tap shoves
    vi.advanceTimersByTime(TURN_FOCUS_GUARD_MS + 10);
    fireEvent.click(getByRole('button', { name: /All In/i }));
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.click(getByRole('button', { name: /All In|Confirm/i }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0][0]).toBe('allin');

    // Escape while an aria-modal dialog is open must not dismiss the raise panel
    cleanup();
    const { container, getByRole: getByRole2 } = render(
      <ActionPanel {...baseProps} canRaise={true} isMyTurn={true} focusGuardEnabled={false} />
    );
    fireEvent.click(getByRole2('button', { name: /Open (Raise|Bet) Panel/i }));
    expect(container.querySelector('.raise-layout')).not.toBeNull();

    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('.raise-layout')).not.toBeNull();
    modal.remove();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('.raise-layout')).toBeNull();
  });
});
