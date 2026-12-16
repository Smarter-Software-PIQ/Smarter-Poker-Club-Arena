import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveNotificationMuteTarget,
  fetchMutedNotificationTypes,
  setNotificationTypeEnabled,
} from '../src/lib/notificationTypeMute';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Club Arena long-press notification type mute', () => {
  it('resolves production notification types to canonical push-types keys and labels', () => {
    for (const type of ['tournament_reminder_15m', 'tournament_reminder_2m']) {
      expect(resolveNotificationMuteTarget({ type })).toEqual({
        key: 'tournament_starting',
        label: 'Tournament Starting',
      });
    }
    expect(resolveNotificationMuteTarget({ type: 'club_invite_joined' })).toEqual({
      key: 'club_announcement',
      label: 'Club Announcements',
    });
    expect(resolveNotificationMuteTarget({ type: 'promo_play_through' })).toEqual({
      key: 'bonus',
      label: 'Bonuses',
    });
    expect(resolveNotificationMuteTarget({ type: 'waitlist_seat_open' })).toEqual({
      key: 'seat_open',
      label: 'Seat Available',
    });
    expect(resolveNotificationMuteTarget({ type: 'diamond_spin_settlement' })).toEqual({
      key: 'cashier',
      label: 'Cashier And Credit',
    });
    expect(resolveNotificationMuteTarget({ type: 'admin_test' })).toBeNull();
  });

  it('loads muted types and persists PATCH /api/notifications/push-types without swallowing errors', async () => {
    const muted = await fetchMutedNotificationTypes(
      'tok',
      async () =>
        ({
          ok: true,
          json: async () => ({ prefs: { bonus: false, seat_open: true } }),
        }) as Response
    );
    expect([...muted]).toEqual(['bonus']);

    const sent: Array<{ url: string; method?: string; body?: string }> = [];
    await setNotificationTypeEnabled('bonus', false, 'tok-1', (async (
      url: string,
      init?: RequestInit
    ) => {
      sent.push({ url, method: init?.method, body: String(init?.body || '') });
      return { ok: true, json: async () => ({ ok: true }) } as Response;
    }) as typeof fetch);
    expect(sent).toEqual([
      {
        url: '/api/notifications/push-types',
        method: 'PATCH',
        body: JSON.stringify({ key: 'bonus', enabled: false }),
      },
    ]);

    await expect(
      setNotificationTypeEnabled(
        'bonus',
        false,
        'tok-1',
        (async () =>
          ({
            ok: false,
            json: async () => ({ error: 'Refused' }),
          }) as Response) as typeof fetch
      )
    ).rejects.toThrow(/Refused/);
  });

  it("wires long-press, context menu, options button, and Don't Receive sheet with Undo in NotificationsPage", () => {
    const src = read('src/pages/NotificationsPage.tsx');
    expect(src).toMatch(/onTouchStart=\{\(e\) => startLongPress\(n, e\)\}/);
    expect(src).toMatch(/onContextMenu=/);
    expect(src).toMatch(/data-testid="ca-notif-action-sheet"/);
    expect(src).toMatch(/Don't Receive \$\{muteTarget\.label\} Notifications/);
    expect(src).toMatch(/data-testid="ca-notif-mute-undo-bar"/);
  });
});
