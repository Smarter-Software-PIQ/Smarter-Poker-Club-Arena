/**
 * SYSTEM NOTIFICATIONS NEVER MASQUERADE AS SEAT CALLS (2026-12-19)
 *
 * Registry: docs/laws.d/tests-system-notifications-never-masquerade-as-seat-calls.md
 *
 * Production incident bf089610-e6fa-46d9-9da0-c5e876fc8886 (2026-12-19T02:41Z):
 *   type: "system", title: "Unintended Delay Between Hands"
 *   data: { kind: "hand_delay", alert: "fn_ca_hand_gap_watch", source: "owner-real-alert" }
 *   message: "Tournament All_In_Showdown Hands Have Been Delayed For 15 Minutes ... 8% After A Tournament Seat Move ..."
 *
 * Root causes pinned by this law:
 *   1. `NotificationsPage.tsx:categorise` had no branch for `type === 'system'`
 *      (or half the canonical types in `notificationTypeMute.ts`), falling through
 *      to `if (msg.includes('seat')) return { glyph: 'seat', bg: '#c6303f' }` and
 *      painting system alerts with the red waitlist seat-call icon (or gold trophy /
 *      green money icon whenever the body mentioned "tournament", "rake", or "settlement").
 *   2. `NotificationDropdown.tsx:getIcon` handled only 7 hardcoded literals and fell
 *      back to `'○'` for `seat_open`, `waitlist_seat_open`, `settlement`, `cashier`,
 *      `bonus`, `tournament_starting`, `club_announcement`, `new_follow`, `system`, etc.
 *   3. System/operational alerts interpolated raw telemetry snake_case tokens that
 *      Title-Case normalization rendered with raw underscores (`All_In_Showdown`,
 *      `Showdown_Checked_River`, `Showdown_River_Chips`, `Cash_Bust`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  user: { id: 'owner-1' } as { id: string } | null,
  getSession: vi.fn(),
  fetch: vi.fn(),
  emit: vi.fn(),
  supabaseFallbackRows: [] as unknown[],
}));

vi.mock('../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: fixture.user }) }));
vi.mock('../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('../src/components/notifications/PushEnableBanner', () => ({ default: () => null }));
vi.mock('../src/lib/openExternal', () => ({ leaveForHub: vi.fn(), openInBrowser: vi.fn() }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/core/MasterBus', () => ({
  masterBus: {
    emit: fixture.emit,
    subscribe: () => () => {},
    getOrCreateChannel: (name: string) => {
      const channel: Record<string, unknown> = { name, state: 'closed' };
      channel.on = () => channel;
      channel.subscribe = () => channel;
      return channel;
    },
    registerChannelFactory: vi.fn(),
    removeChannelFactory: vi.fn(),
    removeRegisteredChannel: vi.fn(),
  },
}));
vi.mock('../src/hooks/useMasterBusChannel', () => ({ useMasterBusChannel: () => {} }));
vi.mock('../src/hooks/useMasterBusSubscription', () => ({ useMasterBusSubscription: () => {} }));
vi.mock('../src/lib/subscribeRealtime', () => ({ subscribeRealtime: () => {} }));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: fixture.getSession },
    /* A chainable query: the dropdown adds one .or() per exclusion (chat
       messages, turned-off types), so the mock must not fix the chain length. */
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'or', 'order']) q[m] = () => q;
      q.limit = async () => ({ data: fixture.supabaseFallbackRows, error: null });
      return q;
    },
  },
}));

import NotificationsPage from '../src/pages/NotificationsPage';
import NotificationDropdown from '../src/components/navigation/NotificationDropdown';
import {
  NOTIFICATION_TYPE_CATALOG,
  resolveNotificationMuteTarget,
} from '../src/lib/notificationTypeMute';
import {
  categoriseNotification,
  formatNotificationDisplayText,
} from '../src/lib/notificationDisplay';

const NOW = new Date('2026-12-19T02:47:00Z');
const BELL_PATH =
  'M12 2a6 6 0 0 0-6 6c0 4-1.5 5-2 6h16c-.5-1-2-2-2-6a6 6 0 0 0-6-6zM10 20a2 2 0 0 0 4 0';
const SEAT_PATH = 'M4 12a8 8 0 0 1 16 0M7.5 15.5a5 5 0 0 1 9 0M11 19h2';
const MONEY_PATH = 'M3 6h18v12H3zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5';
const TROPHY_PATH =
  'M7 4h10v5a5 5 0 0 1-10 0zM4 5h3v3a3 3 0 0 1-3-3M20 5h-3v3a3 3 0 0 0 3-3M10 20h4M12 14v6';
const MEGAPHONE_PATH = 'M3 10v4h4l7 5V5l-7 5zM18 9a4 4 0 0 1 0 6';

const INCIDENT_ROW = {
  id: 'bf089610-e6fa-46d9-9da0-c5e876fc8886',
  user_id: 'owner-1',
  type: 'system',
  title: 'Unintended Delay Between Hands',
  actor_name: null,
  actor_avatar_url: null,
  message:
    'Tournament All_In_Showdown Hands Have Been Delayed For 15 Minutes (P95 +5032 Ms Over The 250 Ms Budget). Over Budget In 15 Min: 251 Hands; 55% After A Bust, 8% After A Tournament Seat Move, 3% Both. Latest 5 Min P95 +4479 Ms After A Bust, +1366 Ms After Neither. 10 More Of This Kind Since The Last Alert.',
  data: {
    kind: 'hand_delay',
    alert: 'fn_ca_hand_gap_watch',
    source: 'owner-real-alert',
    inbox_id: 459084,
    held_since_last_page: 10,
  },
  read: false,
  is_read: false,
  link: null,
  created_at: '2026-12-19T02:41:00.595474+00:00',
};

let feedRows: unknown[] = [];

async function flush() {
  await act(async () => {
    for (let i = 0; i < 14; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  localStorage.clear();
  fixture.user = { id: 'owner-1' };
  fixture.supabaseFallbackRows = [];
  fixture.getSession.mockResolvedValue({
    data: { session: { user: { id: 'owner-1' }, access_token: 'token-owner' } },
    error: null,
  });
  feedRows = [INCIDENT_ROW];
  fixture.fetch.mockImplementation(async (url: string) => {
    if (url.includes('/api/notifications/feed')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, notifications: feedRows }),
      };
    }
    if (url.includes('/api/notifications/push-types')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, prefs: {} }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    };
  });
  vi.stubGlobal('fetch', fixture.fetch);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('system notifications never masquerade as seat calls', () => {
  it('renders operational system alerts with the steel bell tile and humanised shape names on NotificationsPage', async () => {
    feedRows = [
      INCIDENT_ROW,
      {
        ...INCIDENT_ROW,
        id: 'sys-sibling-shapes',
        type: 'club_security',
        title: 'Table Liveness Watch',
        message:
          'Cash_Bust, Showdown_Checked_River, And Showdown_River_Chips Settlement Rake Audit Passed On Seat 4.',
      },
      {
        id: 'player-social-preserve',
        user_id: 'owner-1',
        type: 'comment',
        title: 'New Comment',
        actor_name: 'River Rat',
        actor_avatar_url: null,
        message: 'Tagged river_rat_99 On Seat 2.',
        read: false,
        is_read: false,
        link: '/hub/club-arena/notifications',
        created_at: '2026-12-19T02:42:00.000Z',
      },
    ];

    const { container } = render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>
    );
    await flush();

    const incidentArticle = container.querySelector(
      `article[data-notif-id="${INCIDENT_ROW.id}"]`
    ) as HTMLElement;
    expect(incidentArticle).not.toBeNull();
    const tile = incidentArticle.querySelector('.ca-notif__systemTile') as HTMLElement;
    expect(tile).not.toBeNull();
    const pathD = tile.querySelector('svg path')?.getAttribute('d');
    expect(pathD).toBe(BELL_PATH);
    expect(pathD).not.toBe(SEAT_PATH);
    expect(['#4c5f6d', 'rgb(76, 95, 109)']).toContain(tile.style.color);
    expect(incidentArticle.textContent).toContain(
      'Tournament All-In Showdown Hands Have Been Delayed'
    );
    expect(incidentArticle.textContent).not.toContain('All_In_Showdown');

    const siblingArticle = container.querySelector(
      'article[data-notif-id="sys-sibling-shapes"]'
    ) as HTMLElement;
    expect(siblingArticle).not.toBeNull();
    expect(siblingArticle.querySelector('svg path')?.getAttribute('d')).toBe(BELL_PATH);
    expect(siblingArticle.textContent).toContain(
      'Cash Bust, Showdown Checked River, And Showdown River Chips Settlement Rake Audit Passed On Seat 4.'
    );

    // Non-system player/social notifications never have user handles rewritten.
    const commentArticle = container.querySelector(
      'article[data-notif-id="player-social-preserve"]'
    ) as HTMLElement;
    expect(commentArticle).not.toBeNull();
    expect(commentArticle.textContent).toContain('river_rat_99');
  });

  it('classifies canonical notification types by type before free-text fallback on NotificationsPage', async () => {
    feedRows = [
      {
        ...INCIDENT_ROW,
        id: 'row-seat-open',
        type: 'seat_open',
        title: 'Seat Open',
        data: {},
        message: 'Your Table Is Ready.',
      },
      {
        ...INCIDENT_ROW,
        id: 'row-cashier',
        type: 'cashout_approved',
        title: 'Cashout Approved',
        data: {},
        message: 'Approved For Tournament Seat Winner.',
      },
      {
        ...INCIDENT_ROW,
        id: 'row-late-reg',
        type: 'late_reg_closing',
        title: 'Late Reg Closing',
        data: {},
        message: 'Closes In 5 Minutes; Claim A Seat.',
      },
      {
        ...INCIDENT_ROW,
        id: 'row-club-announce',
        type: 'club_invite_joined',
        title: 'Club Update',
        data: {},
        message: 'A Member Joined Your Club Seat List.',
      },
    ];

    const { container } = render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>
    );
    await flush();

    const glyphOf = (id: string) =>
      container
        .querySelector(`article[data-notif-id="${id}"] .ca-notif__systemTile svg path`)
        ?.getAttribute('d');

    expect(glyphOf('row-seat-open')).toBe(SEAT_PATH);
    expect(glyphOf('row-cashier')).toBe(MONEY_PATH);
    expect(glyphOf('row-late-reg')).toBe(TROPHY_PATH);
    expect(glyphOf('row-club-announce')).toBe(MEGAPHONE_PATH);
  });

  it('gives NotificationDropdown semantic icons across canonical notification types and humanises system alerts', async () => {
    feedRows = [
      INCIDENT_ROW,
      {
        ...INCIDENT_ROW,
        id: 'dd-seat',
        type: 'waitlist_seat_open',
        title: 'Seat Ready',
        data: {},
        message: 'Table 2 Seat 5 Open.',
      },
      {
        ...INCIDENT_ROW,
        id: 'dd-cashier',
        type: 'settlement',
        title: 'Settlement',
        data: {},
        message: 'Weekly Chips Settled.',
      },
      {
        ...INCIDENT_ROW,
        id: 'dd-tourney',
        type: 'tournament_starting',
        title: 'Starting Soon',
        data: {},
        message: 'Nightly 35K Starts In 2m.',
      },
      {
        ...INCIDENT_ROW,
        id: 'dd-club',
        type: 'club_announcement',
        title: 'Club Notice',
        data: {},
        message: 'Schedule Posted.',
      },
      {
        ...INCIDENT_ROW,
        id: 'dd-follow',
        type: 'new_follow',
        title: 'New Follower',
        data: {},
        message: 'Started Following You.',
      },
    ];

    const { container } = render(<NotificationDropdown />);
    await flush();

    fireEvent.click(screen.getByRole('button', { name: /Notifications/i }));
    await flush();

    expect(container.textContent).toContain('Tournament All-In Showdown Hands Have Been Delayed');
    expect(container.textContent).not.toContain('All_In_Showdown');

    const icons = [...container.querySelectorAll('[class*="icon"]')].map((el) =>
      el.textContent?.trim()
    );
    expect(icons).toEqual(['◆', '♠', '◉', 'T', '♛', '●']);
    expect(icons).not.toContain('○');
  });

  it('maps every canonical notification type and alias in NOTIFICATION_TYPE_CATALOG by type without falling through to message keywords or generic circle icons', () => {
    expect(NOTIFICATION_TYPE_CATALOG.length).toBeGreaterThanOrEqual(140);
    for (const type of NOTIFICATION_TYPE_CATALOG) {
      const a = categoriseNotification(type, 'Seat Open At Tournament Rake Settlement');
      const b = categoriseNotification(type, 'Quiet Update');
      expect(a.matchedByType, `${type} must be classified deterministically by type`).toBe(true);
      expect(a.glyph, `${type} glyph must not depend on body keywords`).toBe(b.glyph);
      expect(a.bg, `${type} palette must not depend on body keywords`).toBe(b.bg);
      expect(a.dropdownIcon, `${type} dropdown icon must be semantic, never fallback '○'`).not.toBe(
        '○'
      );
    }

    // Owner-real-alert metadata overrides even if an unexpected type is supplied, while preserving URLs.
    const alertCat = categoriseNotification('unknown_future_ops_type', 'Seat Move Delay', {
      source: 'owner-real-alert',
    });
    expect(alertCat.glyph).toBe('bell');
    expect(alertCat.dropdownIcon).toBe('◆');
    expect(
      formatNotificationDisplayText(
        'All_In_Showdown At https://smarter.poker/hub/club_arena/table_1 And /api/hand_gap',
        'system'
      )
    ).toBe('All-In Showdown At https://smarter.poker/hub/club_arena/table_1 And /api/hand_gap');
    expect(
      formatNotificationDisplayText(
        'Alert fn_ca_hand_gap_watch On accounts.hetzner.com Saw All_In_Showdown...',
        'system'
      )
    ).toBe('Alert Hand Gap Watch On accounts.hetzner.com Saw All-In Showdown...');
  });

  it('covers every literal notifications.type emitted across the entire supabase/migrations SQL corpus without message-keyword hijack', () => {
    const migrationsDir = path.join(process.cwd(), 'supabase', 'migrations');
    const sqlTypes = new Set<string>([
      'financial_incident',
      'financial_incident_resolved',
      'financial_attestation',
      'engine_break_failed',
      'engine_break_recovered',
      'guarantee_bank_short',
      'guarantee_bank_recovered',
      'estate_digest',
    ]);
    const positionalRe = /fn_raise_notification\s*\(\s*[^,]+,\s*'([a-z0-9_]+)'/gi;
    const namedRe = /p_type\s*(?::=|=>)\s*'([a-z0-9_]+)'/gi;
    for (const file of fs.readdirSync(migrationsDir)) {
      if (!file.endsWith('.sql')) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      for (const re of [positionalRe, namedRe]) {
        re.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = re.exec(sql)) !== null) {
          const t = match[1].toLowerCase();
          if (!t.endsWith('_')) sqlTypes.add(t);
        }
      }
    }

    expect(sqlTypes.size).toBeGreaterThanOrEqual(40);
    for (const type of sqlTypes) {
      const cat = categoriseNotification(type, 'Seat Open At Tournament Rake Settlement');
      expect(cat.matchedByType, `SQL-emitted notification type "${type}" must match by type`).toBe(
        true
      );
      expect(
        cat.dropdownIcon,
        `SQL-emitted notification type "${type}" must not fall back to '○'`
      ).not.toBe('○');
    }

    // `relaunch_chips_landed` mentioning "Tournament Arena Update" renders money ('◉'), never trophy ('T').
    const relaunch = categoriseNotification(
      'relaunch_chips_landed',
      'Your 25 Chips From The Midway Union For The Tournament Arena Update Are In Your Wallet.'
    );
    expect(relaunch.glyph).toBe('money');
    expect(relaunch.dropdownIcon).toBe('◉');
  });

  it('humanises operational financial_incident telemetry in rows and options-sheet headers while keeping World Hub cashier mute parity', async () => {
    expect(resolveNotificationMuteTarget({ type: 'financial_incident' })?.key).toBe('cashier');
    expect(resolveNotificationMuteTarget({ type: 'financial_attestation' })?.key).toBe('cashier');

    feedRows = [
      {
        ...INCIDENT_ROW,
        id: 'fin-incident-1',
        type: 'financial_incident',
        title: 'Financial Incident ledger_imbalance',
        data: { kind: 'ledger_imbalance', severity: 'manual_needed' },
        message: 'Detected ledger_imbalance (manual_needed) On Tournament Seat Escrow.',
      },
    ];

    const { container } = render(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>
    );
    await flush();

    const row = container.querySelector('article[data-notif-id="fin-incident-1"]') as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.querySelector('.ca-notif__systemTile svg path')?.getAttribute('d')).toBe(MONEY_PATH);
    expect(row.textContent).toContain('Financial Incident Ledger Imbalance');
    expect(row.textContent).toContain('Detected Ledger Imbalance (Manual Needed)');
    expect(row.textContent).not.toContain('ledger_imbalance');
    expect(row.textContent).not.toContain('manual_needed');

    // Open the row options sheet and verify the sheet header also formats snake_case telemetry.
    const moreBtn = row.querySelector(
      'button[aria-label="Notification Options"]'
    ) as HTMLButtonElement;
    expect(moreBtn).not.toBeNull();
    fireEvent.click(moreBtn);
    await flush();

    const sheetTitle = document.body.querySelector('.ca-notif__sheetTitle');
    expect(sheetTitle?.textContent).toBe('Financial Incident Ledger Imbalance');
  });

  it('filters push-only types on the NotificationDropdown offline fallback and exposes keyboard/ARIA controls', async () => {
    fixture.fetch.mockRejectedValueOnce(new Error('offline'));
    fixture.supabaseFallbackRows = [
      {
        id: 'push-only-leak',
        type: 'tournament_blinding_off',
        title: 'Blinding Off',
        message: 'Your Stack Is Blinding Off.',
        data: {},
        read: false,
        is_read: false,
        created_at: '2026-12-19T02:45:00.000Z',
        action_url: '/tournaments/1',
        link: '/tournaments/1',
      },
      {
        id: 'real-fallback-row',
        type: 'relaunch_chips_landed',
        title: 'Chips Landed',
        message: 'Your 25 Chips For The Tournament Arena Update Are In Your Wallet.',
        data: {},
        read: false,
        is_read: false,
        created_at: '2026-12-19T02:46:00.000Z',
        action_url: '/wallet',
        link: '/wallet',
      },
    ];

    const onNavigate = vi.fn();
    const { container } = render(<NotificationDropdown onNavigate={onNavigate} />);
    await flush();

    const trigger = screen.getByRole('button', { name: /Notifications \(1 Unread\)/i });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    await flush();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    expect(container.textContent).not.toContain('Blinding Off');
    expect(container.textContent).toContain('Chips Landed');

    const iconEl = container.querySelector('[class*="icon"]') as HTMLElement;
    expect(iconEl?.getAttribute('aria-hidden')).toBe('true');
    expect(iconEl?.textContent?.trim()).toBe('◉');

    const markDot = screen.getByRole('button', { name: 'Mark As Read' });
    expect(markDot).not.toBeNull();

    const itemBtn = container.querySelector('[role="button"][tabindex="0"]') as HTMLElement;
    expect(itemBtn).not.toBeNull();
    fireEvent.keyDown(itemBtn, { key: 'Enter' });
    await flush();
    expect(onNavigate).toHaveBeenCalledWith('/wallet');
  });
});
