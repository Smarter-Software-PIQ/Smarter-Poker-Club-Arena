/**
 * LAW: BELL UI GROUPS RAPID CONSECUTIVE PROMO NOTICES AND SHOWS CLEAR TITLES
 * FOR TOURNAMENT-NEVER-STARTED OWNER ALERTS (2026-12-28).
 *
 * Registry: docs/laws.d/notification-bell-grouping-and-display.md
 */
import { describe, expect, it } from 'vitest';
import {
  groupConsecutivePromoNotifications,
  resolveNotificationDisplayTitle,
  type GroupableBellNotification,
} from '../src/lib/notificationDisplay';

describe('notification bell grouping and alert title display (2026-12-28)', () => {
  it('displays Tournament Did Not Start for TournamentNeverStarted alerts without breaking DB push title', () => {
    expect(
      resolveNotificationDisplayTitle('Tables Have Stopped Dealing', 'system', {
        source: 'owner-real-alert',
        kind: 'dealing',
        alert: 'TournamentNeverStarted',
      })
    ).toBe('Tournament Did Not Start');

    expect(
      resolveNotificationDisplayTitle('Tables Have Stopped Dealing', 'system', {
        source: 'owner-real-alert',
        kind: 'dealing',
        alert: 'SLOTableHasStalled',
      })
    ).toBe('Tables Have Stopped Dealing');
  });

  it('collapses consecutive Promo Chips Received notices from the same source into one grouped row', () => {
    const rows: GroupableBellNotification[] = [
      {
        id: 'n1',
        type: 'promo_play_through',
        title: 'Promo Chips Received',
        message:
          'You Received 1 Free Chip From Diamond Spins. It Was Added To Your Wallet And You Can Play With It Right Now.',
        data: { principal: 1 },
        isRead: false,
        createdAt: '2026-12-28T10:05:00Z',
      },
      {
        id: 'n2',
        type: 'promo_play_through',
        title: 'Promo Chips Received',
        message:
          'You Received 2.5 Free Chips From Diamond Spins. They Were Added To Your Wallet And You Can Play With Them Right Now.',
        data: { principal: 2.5 },
        isRead: true,
        createdAt: '2026-12-28T10:04:00Z',
      },
      {
        id: 'n3',
        type: 'promo_play_through',
        title: 'Promo Chips Received',
        message:
          'You Received 1 Free Chip From Diamond Spins. It Was Added To Your Wallet And You Can Play With It Right Now.',
        data: { principal: 1 },
        isRead: false,
        createdAt: '2026-12-28T10:03:00Z',
      },
      {
        id: 'n4',
        type: 'tournament_cash',
        title: 'Tournament Summary',
        message:
          'You Finished 10th In Sunrise Bounty (NLH) And Won 12 Chips In Bounties (6 Knockouts). It Is Already In Your Wallet.',
        isRead: false,
        createdAt: '2026-12-28T10:02:00Z',
      },
    ];

    const grouped = groupConsecutivePromoNotifications(rows);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].groupedIds).toEqual(['n1', 'n2', 'n3']);
    expect(grouped[0].groupedCount).toBe(3);
    expect(grouped[0].isRead).toBe(false);
    expect(grouped[0].message).toContain('3 Wins From Diamond Spins (+4.5 Free Chips Total).');
    expect(grouped[1].id).toBe('n4');
  });

  it('does not merge promo notices from different sources or single notices', () => {
    const rows: GroupableBellNotification[] = [
      {
        id: 'a1',
        type: 'promo_play_through',
        title: 'Promo Chips Received',
        message:
          'You Received 1 Free Chip From Diamond Spins. It Was Added To Your Wallet And You Can Play With It Right Now.',
        data: { principal: 1 },
        isRead: true,
        createdAt: '2026-12-28T10:05:00Z',
      },
      {
        id: 'a2',
        type: 'promo_play_through',
        title: 'Promo Chips Received',
        message:
          'You Received 25 Free Chips From A Club Promotion. They Were Added To Your Wallet And You Can Play With Them Right Now.',
        data: { principal: 25 },
        isRead: true,
        createdAt: '2026-12-28T10:04:00Z',
      },
    ];

    const grouped = groupConsecutivePromoNotifications(rows);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].groupedIds).toBeUndefined();
    expect(grouped[1].groupedIds).toBeUndefined();
  });
});
