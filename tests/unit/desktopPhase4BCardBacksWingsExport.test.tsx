import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  computeDesktopTableFit,
  DESKTOP_STAGE_MIN_FINE_POINTER_H,
  evaluateDesktopZoomHint,
} from '../../src/lib/desktopTableFit';
import { placeHiddenFans } from '../../src/lib/protectedCardPlacement';
import HandHistoryPanel, { type HandRecord } from '../../src/components/table/HandHistoryPanel';
import { TableChat } from '../../src/components/table/TableChat';
import { DesktopLeftDock } from '../../src/components/table/DesktopLeftDock';
import { buildReplay, replayInputFromRow } from '../../src/utils/handReplay';
import { toPokerStarsHand } from '../../src/utils/pokerStarsExport';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const copyTextMock = vi.fn();
vi.mock('../../src/lib/share', () => ({
  copyText: (...args: unknown[]) => copyTextMock(...args),
}));

vi.mock('../../src/services/HandNotesService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/HandNotesService')>();
  return {
    ...actual,
    handNotesService: {
      listFor: vi.fn().mockResolvedValue(new Map()),
      getOne: vi.fn().mockResolvedValue({ ok: true, note: null }),
      get: vi.fn().mockResolvedValue(null),
      save: vi.fn().mockResolvedValue(null),
    },
  };
});

vi.mock('../../src/services/HandFlagService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/HandFlagService')>();
  return {
    ...actual,
    handFlagService: {
      mineFor: vi.fn().mockResolvedValue(new Map()),
      getOne: vi.fn().mockResolvedValue({ ok: true, flag: null }),
      listFor: vi.fn().mockResolvedValue(new Map()),
      get: vi.fn().mockResolvedValue(null),
    },
  };
});

vi.mock('../../src/services/SavedHandsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/SavedHandsService')>();
  return {
    ...actual,
    checkSavedHandsBatch: vi.fn().mockResolvedValue({}),
    isCanonicalUuid: () => false,
    subscribeSavedHandsUpdates: () => () => {},
  };
});

vi.mock('../../src/components/table/VoiceControls', () => ({
  default: () => null,
}));

vi.mock('../../src/hooks/useButtonImage', () => ({
  useButtonImage: () => '/assets/chat.png',
}));

const REAL_HAND_ROW = (
  JSON.parse(readFileSync(resolve(__dirname, '../fixtures-realhands.json'), 'utf8')) as Array<
    Record<string, unknown>
  >
).find((r) => {
  try {
    const model = buildReplay(replayInputFromRow(r as never));
    return toPokerStarsHand(model, {
      handNumber: 4042,
      tableName: 'Midway Cash 1',
      playedAt: '2026-12-12T17:00:00.000Z',
    }).faithful;
  } catch {
    return false;
  }
});

function makeCashHandRecord(): HandRecord {
  const model = buildReplay(replayInputFromRow(REAL_HAND_ROW));
  const hero = model.players[0];
  return {
    id: 'hand-pt4-1',
    handNumber: 4042,
    timestamp: new Date('2026-12-12T17:00:00.000Z').getTime(),
    tableMaxSeats: 9,
    gameType: 'NLH',
    blinds: `${model.smallBlind}/${model.bigBlind}`,
    tableName: 'Midway Cash 1',
    players: model.players.map((p) => ({
      id: p.userId,
      name: p.username,
      seat: p.seat,
      stack: p.startStack ?? 100,
      position: p.position,
      result: p.net,
    })),
    streets: [],
    winners: model.players
      .filter((p) => p.won > 0)
      .map((p) => ({ playerId: p.userId, playerName: p.username, amount: p.won })),
    heroId: hero?.userId ?? 'hero-1',
    heroResult: hero?.net ?? 0,
    potTotal: model.potTotal,
    wentToShowdown: model.showdown.length > 0,
    muckedIds: [],
    rake: 0,
    bbjFee: 0,
    replay: model,
  };
}

function mockBox(el: Element, box: { left: number; top: number; width: number; height: number }) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () =>
      ({
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
        right: box.left + box.width,
        bottom: box.top + box.height,
        x: box.left,
        y: box.top,
        toJSON: () => box,
      }) as DOMRect,
  });
}

describe('PR 4B — fine-pointer multi-DPI Auto-Fit & zoom-hint sidebar guard', () => {
  it('keeps 1366x768 @ 150% and 1280x720 @ 150% fine-pointer laptops on Auto-Fit while leaving touch phone landscape untouched', () => {
    expect(DESKTOP_STAGE_MIN_FINE_POINTER_H).toBe(360);

    const laptop1366At150 = computeDesktopTableFit({
      viewportWidth: 910,
      viewportHeight: 420,
      slotWidth: 910,
      slotHeight: 371,
      mode: 'auto',
      finePointer: true,
    });
    expect(laptop1366At150.eligible).toBe(true);
    expect(laptop1366At150.active).toBe(true);
    expect(laptop1366At150.stageClass).toBe('table-page--desktop-stage');
    expect(laptop1366At150.scale).toBeCloseTo(0.371, 2);

    const laptop1280At150 = computeDesktopTableFit({
      viewportWidth: 853,
      viewportHeight: 390,
      slotWidth: 853,
      slotHeight: 341,
      mode: 'auto',
      finePointer: true,
    });
    expect(laptop1280At150.eligible).toBe(true);
    expect(laptop1280At150.active).toBe(true);

    const phoneLandscape = computeDesktopTableFit({
      viewportWidth: 844,
      viewportHeight: 390,
      slotWidth: 844,
      slotHeight: 341,
      mode: 'auto',
      finePointer: false,
    });
    expect(phoneLandscape.eligible).toBe(false);
    expect(phoneLandscape.active).toBe(false);
  });

  it('classifies docked browser sidebars at 100% zoom as short_viewport instead of browser_zoom', () => {
    const crushed = computeDesktopTableFit({
      viewportWidth: 1080,
      viewportHeight: 570,
      slotWidth: 1080,
      slotHeight: 521,
      mode: 'auto',
    });

    const desktopSidebar1x = evaluateDesktopZoomHint({
      fit: crushed,
      dismissed: false,
      devicePixelRatio: 1,
      outerWidth: 1440,
      innerWidth: 1080,
      visualViewportScale: 1,
      isFullscreen: false,
    });
    expect(desktopSidebar1x.showHint).toBe(true);
    expect(desktopSidebar1x.reason).toBe('short_viewport');

    const retinaSidebar2x = evaluateDesktopZoomHint({
      fit: crushed,
      dismissed: false,
      devicePixelRatio: 2,
      outerWidth: 1440,
      innerWidth: 1100,
      visualViewportScale: 1,
      isFullscreen: false,
    });
    expect(retinaSidebar2x.showHint).toBe(true);
    expect(retinaSidebar2x.reason).toBe('short_viewport');

    const genuine200Zoom = evaluateDesktopZoomHint({
      fit: crushed,
      dismissed: false,
      devicePixelRatio: 2,
      outerWidth: 1920,
      innerWidth: 960,
      visualViewportScale: 1,
      isFullscreen: false,
    });
    expect(genuine200Zoom.showHint).toBe(true);
    expect(genuine200Zoom.reason).toBe('browser_zoom');
  });
});

describe('PR 4B — placeHiddenFans obstacle expansion (neighbor avatar, Post-It, HUD, chips, dealer)', () => {
  afterEach(cleanup);

  it('shifts an opponent closed card fan clear of a neighboring seat avatar and Post-It note', () => {
    const page = document.createElement('div');
    page.className = 'table-page';
    const scaler = document.createElement('div');
    scaler.className = 'table-scaler';
    page.appendChild(scaler);

    const seatA = document.createElement('div');
    seatA.className = 'seat';
    const ownAvatar = document.createElement('div');
    ownAvatar.className = 'seat__avatar';
    const fan = document.createElement('div');
    fan.className = 'seat__cards seat__cards--opponent';
    const card1 = document.createElement('div');
    card1.className = 'seat__card';
    fan.appendChild(card1);
    seatA.appendChild(ownAvatar);
    seatA.appendChild(fan);

    const seatB = document.createElement('div');
    seatB.className = 'seat';
    const neighborAvatar = document.createElement('div');
    neighborAvatar.className = 'seat__avatar';
    const noteMarker = document.createElement('div');
    noteMarker.className = 'seat__note-marker';
    seatB.appendChild(neighborAvatar);
    seatB.appendChild(noteMarker);

    scaler.appendChild(seatA);
    scaler.appendChild(seatB);
    document.body.appendChild(page);

    const pageBox = {
      left: 0,
      top: 0,
      width: 1000,
      height: 800,
      right: 1000,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
    mockBox(ownAvatar, { left: 100, top: 100, width: 64, height: 64 });
    // Closed fan starts overlapping Seat B's avatar at (170..200, 110..140)
    mockBox(card1, { left: 174, top: 112, width: 24, height: 36 });
    mockBox(neighborAvatar, { left: 170, top: 100, width: 64, height: 64 });
    mockBox(noteMarker, { left: 168, top: 146, width: 18, height: 18 });

    placeHiddenFans(scaler, page, pageBox, 1);

    const clearX = parseFloat(fan.style.getPropertyValue('--sp-fan-clear-x')) || 0;
    const clearY = parseFloat(fan.style.getPropertyValue('--sp-fan-clear-y')) || 0;
    expect(Math.hypot(clearX, clearY)).toBeGreaterThan(0);

    document.body.removeChild(page);
  });
});

describe('PR 4B — HandHistoryPanel Copy PT4 / PS, right-wing switcher & tiled-grid dock suppression', () => {
  beforeEach(() => {
    copyTextMock.mockReset();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
  });
  afterEach(cleanup);

  it('copies faithful PokerStars / PT4 hand history through single-door copyText and rejects unfaithful formats', async () => {
    copyTextMock.mockResolvedValue(true);
    const cashHand = makeCashHandRecord();
    const tourneyHand: HandRecord = {
      ...cashHand,
      id: 'hand-pt4-mtt',
      handNumber: 4043,
      tournamentId: 'tourney-1',
    };
    const onSwitchToChat = vi.fn();

    const { getByRole, getByText, rerender } = render(
      <HandHistoryPanel
        isOpen
        onClose={vi.fn()}
        hands={[cashHand, tourneyHand]}
        heroId={cashHand.heroId}
        onSwitchToChat={onSwitchToChat}
      />
    );

    // Docked right-wing switcher switches cleanly to Chat
    const chatSwitch = getByRole('button', { name: 'Chat' });
    fireEvent.click(chatSwitch);
    expect(onSwitchToChat).toHaveBeenCalledTimes(1);

    // Expand cash hand and copy PT4 / PS format
    fireEvent.click(getByText('#4042'));
    const pt4Btn = getByRole('button', { name: 'Copy PokerStars And PokerTracker Hand History' });
    fireEvent.click(pt4Btn);
    await waitFor(() => {
      expect(copyTextMock).toHaveBeenCalledWith(
        expect.stringContaining('PokerStars Hand #4042:'),
        'HandHistoryPanel.copy_pt4_ps'
      );
    });

    // Tournament hand refuses unfaithful tracker copy without calling copyText again
    copyTextMock.mockClear();
    fireEvent.click(getByText('#4043'));
    const pt4BtnMtt = getByRole('button', {
      name: 'Copy PokerStars And PokerTracker Hand History',
    });
    fireEvent.click(pt4BtnMtt);
    await waitFor(() => {
      expect(pt4BtnMtt.textContent).toBe('Format Unavailable');
    });
    expect(copyTextMock).not.toHaveBeenCalled();

    // Suppressing desktop dock inside tiled grids marks panel undocked and restores aria-modal
    rerender(
      <HandHistoryPanel
        isOpen
        onClose={vi.fn()}
        hands={[cashHand]}
        heroId={cashHand.heroId}
        disableDesktopDock
        onSwitchToChat={onSwitchToChat}
      />
    );
    const dialog = getByRole('dialog', { name: 'Hand History' });
    expect(dialog.className).toContain('hh-panel--undocked');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
  });

  it('wires docked TableChat Hands switcher and suppresses docking inside tiled grids', () => {
    const onSwitchToHands = vi.fn();
    const { getByRole, rerender } = render(
      <TableChat
        messages={[]}
        onSendMessage={vi.fn()}
        isCollapsed={false}
        onSwitchToHands={onSwitchToHands}
      />
    );
    const handsBtn = getByRole('button', { name: 'Switch To Hand History' });
    fireEvent.click(handsBtn);
    expect(onSwitchToHands).toHaveBeenCalledTimes(1);

    rerender(
      <TableChat
        messages={[]}
        onSendMessage={vi.fn()}
        isCollapsed={false}
        disableDesktopDock
        onSwitchToHands={onSwitchToHands}
      />
    );
    const chatDialog = getByRole('dialog', { name: 'Table Chat' });
    expect(chatDialog.className).toContain('table-chat--undocked');
    expect(chatDialog.getAttribute('aria-modal')).toBe('true');
  });
});

describe('PR 4B — DesktopLeftDock BBJ clearance, Effective Stack (BB) & rich Tournament telemetry', () => {
  afterEach(cleanup);

  it('renders BBJ clearance class and Effective Stack (BB) on cash tables', () => {
    const { container, getByText } = render(
      <DesktopLeftDock
        isOpen
        onClose={vi.fn()}
        tableName="Midway 5/10"
        isTournament={false}
        blindsLabel="5/10"
        ante={0}
        bigBlind={10}
        smallBlind={5}
        heroStack={1500}
        effectiveStack={820}
        seatedCount={6}
        maxPlayers={9}
        pot={120}
        handNumber={99}
        hasBbjBanner
        sessionStats={null}
      />
    );
    expect(container.querySelector('.desktop-left-dock--below-bbj')).toBeTruthy();
    expect(getByText('Effective Stack')).toBeTruthy();
    expect(getByText('820 (82 BB)')).toBeTruthy();
  });

  it('renders Tournament Level, Next Level, server-clock Time Left, Players Left / Rank, Avg Stack & Hero M-Ratio', () => {
    const futureEndsAt = Date.now() + 185_000;
    const { getByText } = render(
      <DesktopLeftDock
        isOpen
        onClose={vi.fn()}
        tableName="Midway Free Buy"
        isTournament
        blindsLabel="400/800"
        ante={100}
        bigBlind={800}
        smallBlind={400}
        heroStack={16800}
        effectiveStack={12000}
        seatedCount={9}
        maxPlayers={9}
        pot={2400}
        handNumber={42}
        hasBbjBanner={false}
        tournamentSnapshot={{
          levelNumber: 10,
          isBreak: false,
          currentBlindsLabel: '400 / 800',
          nextBlindsLabel: '500 / 1,000 Ante 100',
          levelEndsAtMs: futureEndsAt,
          isClockPaused: false,
          playersRemaining: 330,
          averageStack: 9500,
          heroRank: 261,
          currentSmallBlind: 400,
          currentBigBlind: 800,
          currentAnte: 100,
        }}
        sessionStats={null}
      />
    );

    expect(getByText('Level')).toBeTruthy();
    expect(getByText('Time Left')).toBeTruthy();
    expect(getByText('Next Level')).toBeTruthy();
    expect(getByText('500 / 1,000 Ante 100')).toBeTruthy();
    expect(getByText('330 (Rank #261)')).toBeTruthy();
    expect(getByText('9,500 (11.9 BB)')).toBeTruthy();
    expect(getByText('Hero M-Ratio')).toBeTruthy();
    expect(getByText('8.0')).toBeTruthy();
    expect(getByText('12,000 (15 BB)')).toBeTruthy();
  });
});
