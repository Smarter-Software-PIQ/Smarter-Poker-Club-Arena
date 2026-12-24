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
});
