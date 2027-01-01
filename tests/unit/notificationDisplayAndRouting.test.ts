import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const selectCalls: string[] = [];
let mockQueryRows: Record<string, unknown>[] = [];

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => {
      const chain: Record<string, unknown> = {};
      chain.select = vi.fn((cols: string) => {
        selectCalls.push(cols);
        return chain;
      });
      chain.eq = vi.fn(() => chain);
      chain.or = vi.fn(() => chain);
      chain.not = vi.fn(() => chain);
      chain.order = vi.fn(() => chain);
      chain.limit = vi.fn(async () => ({ data: mockQueryRows, error: null }));
      return chain;
    }),
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

import { InAppAlerts } from '../../src/components/notifications/InAppAlerts';
import {
  formatNotificationDisplayText,
  isInAppClubArenaRoute,
  notificationArenaRoute,
  resolveOperationalResolutionStatus,
  stripClubArenaBasePrefix,
  stripInternalEngineeringTokens,
} from '../../src/lib/notificationDisplay';
import {
  formatNotificationCenterRecord,
  navigateFromNotificationCenter,
} from '../../src/pages/NotificationCenter';
import { notificationService } from '../../src/services/NotificationService';

describe('CA-P4-6 notification display, routing, and service hardening', () => {
  afterEach(() => {
    cleanup();
    selectCalls.length = 0;
    mockQueryRows = [];
    vi.restoreAllMocks();
  });

  it('NotificationService.getNotifications selects link and resolves actionUrl from row.link || row.action_url || data.action_url', async () => {
    mockQueryRows = [
      {
        id: 'n-link',
        user_id: 'u1',
        type: 'system',
        title: 'Engine Watch',
        message: 'Recovered',
        link: '/hub/club-arena/engine',
        action_url: '/fallback-ignored',
        data: { action_url: '/data-ignored' },
        read: false,
        is_read: false,
        created_at: '2026-12-22T00:00:00Z',
      },
      {
        id: 'n-action',
        user_id: 'u1',
        type: 'system',
        title: 'Incidents',
        message: 'Open',
        link: null,
        action_url: '/financial-incidents',
        data: { action_url: '/data-ignored' },
        read: true,
        is_read: true,
        created_at: '2026-12-22T00:01:00Z',
      },
      {
        id: 'n-data-action',
        user_id: 'u1',
        type: 'system',
        title: 'Hand History',
        message: 'Replay ready',
        link: null,
        action_url: null,
        data: { action_url: '/hand-history' },
        read: false,
        is_read: true,
        created_at: '2026-12-22T00:02:00Z',
      },
    ];

    const list = await notificationService.getNotifications('u1');
    expect(selectCalls[0]).toContain('link');
    expect(list.map((n) => n.actionUrl)).toEqual([
      '/hub/club-arena/engine',
      '/financial-incidents',
      '/hand-history',
    ]);
  });

  it('strips [table ...] and [tournament ...] tokens and humanises ./=//-adjacent snake_case while preserving URLs, paths, emails, @handles, and .sql filenames', () => {
    expect(
      stripInternalEngineeringTokens(
        'Alert [tournament 18f7c294-1111-4222-8333-444444444444] stalled on [table 7a8db697-8592-4c7e-8588-99ad001fb5f7]'
      )
    ).toBe('Alert stalled on');

    const formatted = formatNotificationDisplayText(
      'Alert [tournament 18f7c294-1111-4222-8333-444444444444] phase=next_hand_rest Cash_Bust/All_In_Showdown In Tournament.final_table_count_unavailable See https://smarter.poker/hub/club_arena/table_1?top_phase=deal_allocate /api/hand_gap ops_team@smarter.poker @river_rat_99 And 20261222_hand_gap_fix.sql...',
      'system'
    );
    expect(formatted).toBe(
      'Alert phase=Next Hand Rest Cash Bust/All-In Showdown In Tournament.Final Table Count Unavailable See https://smarter.poker/hub/club_arena/table_1?top_phase=deal_allocate /api/hand_gap ops_team@smarter.poker @river_rat_99 And 20261222_hand_gap_fix.sql...'
    );
  });

  it('recognises all top-level Club Arena routes and strips /hub/club-arena only on exact segment boundaries without double-prefixing', () => {
    for (const route of [
      '/financial-incidents',
      '/financial-alerts',
      '/financial-health',
      '/engine',
      '/hand-history',
      '/challenges',
      '/bankroll-challenge',
      '/rewards',
      '/leaderboard',
      '/vip',
      '/disputes',
      '/transactions',
      '/stats',
      '/smarter-hud',
      '/invite',
      '/messages',
      '/friends',
      '/rakeback',
      '/promotions',
      '/marketplace',
      '/cashier',
      '/admin',
      '/settlement-dashboard',
      '/jackpot',
    ]) {
      expect(isInAppClubArenaRoute(route), route).toBe(true);
    }
    expect(isInAppClubArenaRoute('/hub/poker-near-me')).toBe(false);
    expect(stripClubArenaBasePrefix('/hub/club-arena')).toBe('/');
    expect(stripClubArenaBasePrefix('/hub/club-arena/financial-incidents?tab=open')).toBe(
      '/financial-incidents?tab=open'
    );
    expect(stripClubArenaBasePrefix('/hub/club-arena-guide')).toBeNull();

    const nav = vi.fn();
    const ext = vi.fn();
    expect(
      navigateFromNotificationCenter(
        {
          title: 'Incident [tournament 18f7c294-1111-4222-8333-444444444444]',
          message: 'cause=deal_retain_start',
          type: 'system',
          link: null,
          action_url: '/hub/club-arena/financial-incidents',
        },
        nav,
        ext
      )
    ).toBe(true);
    expect(nav).toHaveBeenCalledWith('/financial-incidents');
    expect(ext).not.toHaveBeenCalled();

    const rec = formatNotificationCenterRecord({
      title: 'Alert ledger_imbalance [table 7a8db697-8592-4c7e-8588-99ad001fb5f7]',
      message: 'status=manual_needed',
      type: 'financial_incident',
      action_url: '/financial-incidents',
    });
    expect(rec).toEqual({
      title: 'Alert Ledger Imbalance',
      message: 'status=Manual Needed',
      destination: '/financial-incidents',
    });

    expect(
      resolveOperationalResolutionStatus({ operational_resolution: { status: 'resolved' } })
    ).toBe('resolved');
    expect(
      resolveOperationalResolutionStatus({ data: { operational_resolution: { status: 'open' } } })
    ).toBe('open');
  });

  it('applies formatNotificationDisplayText to InAppAlerts title and message', () => {
    render(
      React.createElement(InAppAlerts, {
        alerts: [
          {
            id: 'a1',
            type: 'warning',
            title: 'Delay Alert [tournament 18f7c294-1111-4222-8333-444444444444]',
            message: 'Slow phase=deal_retain_start on [table 7a8db697-8592-4c7e-8588-99ad001fb5f7]',
          },
        ],
        onDismiss: () => {},
      })
    );
    expect(screen.getByText('Delay Alert')).toBeInTheDocument();
    expect(screen.getByText('Slow phase=Deal Retain Start on')).toBeInTheDocument();
  });

  /* 2027-01-01: the weekly rakeback notice carries /club/<its club>. A tap on it left the app for World
     Hub's page of a card room, which knows no such id and said "Venue Not Found". */
  it('a notice about a club opens the club, whichever address its writer used', () => {
    const club = 'c36ae5c2-32a5-4bdb-b5d7-1a07b8b3f8a1';
    const tap = (link: string, data: Record<string, unknown> | null = { club_id: club }) => {
      const nav = vi.fn();
      const hub = vi.fn();
      navigateFromNotificationCenter({ type: 'rakeback_received', link, data }, nav, hub);
      return { nav: nav.mock.calls[0]?.[0], hub: hub.mock.calls[0]?.[0] };
    };
    expect(tap(`/club/${club}`)).toEqual({ nav: `/clubs/${club}`, hub: undefined });
    expect(tap(`https://smarter.poker/club/${club}?from=bell`).nav).toBe(
      `/clubs/${club}?from=bell`
    );
    expect(tap(`/hub/club-arena/club/${club}`, null).nav).toBe(`/clubs/${club}`);
    expect(tap(`/clubs/${club}/members`).nav).toBe(`/clubs/${club}/members`);
    // A card room's page is World Hub's: its id is not the id of a club the notice names.
    expect(tap(`/club/${club}`, { page_id: club })).toEqual({
      nav: undefined,
      hub: `/club/${club}`,
    });
    expect(tap('/club/another-room').hub).toBe('/club/another-room');
  });

  it('every surface that opens a notification asks the one resolver', () => {
    for (const file of [
      'src/pages/NotificationsPage.tsx',
      'src/pages/NotificationCenter.tsx',
      'src/components/navigation/NotificationDropdown.tsx',
    ]) {
      const source = readFileSync(resolve(__dirname, '../..', file), 'utf8');
      expect(source, file).toContain('notificationArenaRoute(path, ');
      expect(source, file).not.toMatch(/isInAppClubArenaRoute|stripClubArenaBasePrefix/);
    }
  });

  it('knows every page of this app by its first word', () => {
    const app = readFileSync(resolve(__dirname, '../../src/App.tsx'), 'utf8');
    const first = [...app.matchAll(/\bpath="\/?([a-z][a-z-]*)[^"]*"/g)].map(([, word]) => word);
    expect(first.length).toBeGreaterThan(150);
    // Sign-in belongs to World Hub, and the other two are not for players.
    const notOurs = ['auth', 'dev', 'sim'];
    expect(
      [...new Set(first)].filter(
        (word) => !notOurs.includes(word) && notificationArenaRoute(`/${word}/x`) === null
      )
    ).toEqual([]);
  });
});
