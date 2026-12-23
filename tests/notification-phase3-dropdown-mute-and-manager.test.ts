import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { listMutedNotificationTargets } from '../src/lib/notificationTypeMute';

const ROOT = process.cwd();

describe('Club Arena Phase 3: Muted Notifications manager & bell dropdown per-type mute', () => {
  it('maps muted type keys to ordered targets and skips unknown keys', () => {
    expect(listMutedNotificationTargets(new Set())).toEqual([]);
    expect(listMutedNotificationTargets(null)).toEqual([]);

    const targets = listMutedNotificationTargets(new Set(['comment', 'like', 'not_real']));
    expect(targets).toEqual([
      { key: 'like', label: 'Post Likes' },
      { key: 'comment', label: 'Comments' },
    ]);
  });

  it('NotificationsPage renders the Turned Off manager and hides turned-off rows instead of labelling them', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/pages/NotificationsPage.tsx'), 'utf8');
    expect(src).toMatch(/listMutedNotificationTargets/);
    expect(src).toMatch(/data-testid="ca-notif-muted-manager-trigger"/);
    expect(src).toMatch(/data-testid="ca-notif-muted-manager-sheet"/);
    expect(src).not.toMatch(/ca-notif-row-muted-pill/);
    expect(src).toMatch(/Turned Off Notifications/);
    expect(src).toMatch(/isNotificationTypeTurnedOff\(n, mutedTypeKeys\)/);
    expect(src).toMatch(/Turn On/);
  });

  it('NotificationDropdown supports long-press and options per-type mute with Undo', () => {
    const src = fs.readFileSync(
      path.join(ROOT, 'src/components/navigation/NotificationDropdown.tsx'),
      'utf8'
    );
    expect(src).toMatch(/resolveNotificationMuteTarget/);
    expect(src).toMatch(/setNotificationTypeEnabled/);
    expect(src).toMatch(/onTouchStart/);
    expect(src).toMatch(/onContextMenu/);
    expect(src).toMatch(/Don't Receive \$\{muteTarget\.label\} Notifications/);
    expect(src).toMatch(/Turn On \$\{muteTarget\.label\} Notifications/);
    expect(src).toMatch(/data-testid="ca-dropdown-mute-undo-bar"/);
  });

  it('maps all 15 audited live production notification types in lockstep with World Hub', async () => {
    const { resolveNotificationMuteTarget } = await import('../src/lib/notificationTypeMute');
    const expected: Array<[string, string]> = [
      ['rakeback_received', 'cashier'],
      ['settlement', 'cashier'],
      ['financial_attestation', 'cashier'],
      ['accounting_invoice_detail', 'cashier'],
      ['financial_digest', 'cashier'],
      ['club_monthly_pnl', 'cashier'],
      ['financial_incident', 'cashier'],
      ['weekly_payout_report', 'cashier'],
      ['union_statements_issued', 'cashier'],
      ['weekly_horse_promo_report', 'cashier'],
      ['weekly_settlement_summary', 'cashier'],
      ['club_invite_signup', 'club_announcement'],
      ['club_invite_verified', 'club_announcement'],
      ['weekly_wire_published', 'system'],
      ['monthly_magazine_published', 'system'],
    ];
    for (const [raw, key] of expected) {
      expect(resolveNotificationMuteTarget({ type: raw })?.key).toBe(key);
    }
  });

  it('hardens NotificationsPage and NotificationDropdown for cross-surface sync, modal errors, and Realtime visibility', () => {
    const pageSrc = fs.readFileSync(path.join(ROOT, 'src/pages/NotificationsPage.tsx'), 'utf8');
    expect(pageSrc).toMatch(/NOTIFICATION_PREFS_CHANGED/);
    expect(pageSrc).toMatch(/mutedManagerTrapRef/);
    expect(pageSrc).toMatch(/mutedHydratedRef/);
    expect(pageSrc).toMatch(/ca-notif__sheetError/);

    const dropdownSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/navigation/NotificationDropdown.tsx'),
      'utf8'
    );
    expect(dropdownSrc).toMatch(/NOTIFICATION_PREFS_CHANGED/);
    expect(dropdownSrc).toMatch(/muteBusyRef/);
    expect(dropdownSrc).toMatch(/mutePrefsSeqRef/);
    expect(dropdownSrc).toMatch(/\/api\/poker\/notifications/);
    expect(dropdownSrc).toMatch(/data-testid="ca-dropdown-mute-error"/);
  });

  it('TODO upgrades: auto-dismisses Undo bar, adds dropdown Muted manager, and enforces read/is_read + AppBadge parity', () => {
    const pageSrc = fs.readFileSync(path.join(ROOT, 'src/pages/NotificationsPage.tsx'), 'utf8');
    expect(pageSrc).toMatch(/setTimeout\(\(\) => setUndoMute\(null\), 8000\)/);

    const dropdownSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/navigation/NotificationDropdown.tsx'),
      'utf8'
    );
    expect(dropdownSrc).toMatch(/setTimeout\(\(\) => setUndoMute\(null\), 8000\)/);
    expect(dropdownSrc).toMatch(/data-testid="ca-dropdown-muted-manager-trigger"/);
    expect(dropdownSrc).toMatch(/data-testid="ca-dropdown-muted-manager-panel"/);

    const svcSrc = fs.readFileSync(path.join(ROOT, 'src/services/NotificationService.ts'), 'utf8');
    expect(svcSrc).toMatch(/Boolean\(data\.read \|\| data\.is_read\)/);
    expect(svcSrc).toMatch(/is_read:\s*false/);
    expect(svcSrc).toMatch(/\.not\('is_read', 'is', true\)/);

    const headerStoreSrc = fs.readFileSync(
      path.join(ROOT, 'src/stores/useHeaderDataStore.ts'),
      'utf8'
    );
    expect(headerStoreSrc).toMatch(
      /UNREAD_DM_COUNT_CHANGED[\s\S]*?syncAppBadge\(get\(\)\.notificationCount \+ event\.payload\.count\)/
    );
  });

  it('hardens NotificationDropdown markAsRead and markAllAsRead against silent failures', () => {
    const dropdownSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/navigation/NotificationDropdown.tsx'),
      'utf8'
    );
    expect(dropdownSrc).toMatch(
      /receipt\?\.success !== true[\s\S]*?setMuteError\('Could Not Mark Notification Read\. Please Try Again\.'\)/
    );
    expect(dropdownSrc).toMatch(
      /socialReceipt\?\.success !== true[\s\S]*?pokerReceipt\?\.success !== true[\s\S]*?setMuteError\('Read Status Could Not Be Confirmed\. Please Try Again\.'\)/
    );
  });

  it('hardens NotificationsPage delete against silent 0-row refusals and keeps diamond_spin_settlement visible under authenticated RLS', () => {
    const pageSrc = fs.readFileSync(path.join(ROOT, 'src/pages/NotificationsPage.tsx'), 'utf8');
    expect(pageSrc).toMatch(/typeof payload\.deleted === 'number' && payload\.deleted === 0/);
    expect(pageSrc).toMatch(/throw new Error\('Notification Dismissal Refused'\)/);

    const migSrc = fs.readFileSync(
      path.join(
        ROOT,
        'supabase/migrations/20261213101800_diamond_spin_settlement_visible_to_authenticated_rls.sql'
      ),
      'utf8'
    );
    expect(migSrc).toMatch(
      /CREATE OR REPLACE FUNCTION public\.fn_messenger_notification_visible_to/
    );
    expect(migSrc).toMatch(/n\.type IS DISTINCT FROM 'accounting_invoice_detail'/);
    expect(migSrc).toMatch(/OR n\.type = 'diamond_spin_settlement'/);
    expect(migSrc).toMatch(/-- @live-proof:.*diamond_spin_settlement.*accounting_invoice_detail/);
  });

  it('mega-hardening: locks 12 newly mapped aliases in 1:1 parity with World Hub and hardens isKeptOutOfTheBell', async () => {
    const { resolveNotificationMuteTarget } = await import('../src/lib/notificationTypeMute');
    const { isKeptOutOfTheBell } = await import('../src/lib/notificationFilters');

    for (const [raw, key] of [
      ['page_like', 'like'],
      ['post_like', 'like'],
      ['page_comment', 'comment'],
      ['post_comment', 'comment'],
      ['reply', 'comment'],
      ['page_mention', 'mention'],
      ['tag', 'mention'],
      ['follow_request', 'new_follow'],
      ['club_member_left', 'club_announcement'],
      ['club_security', 'system'],
      ['ticket_cancelled', 'bonus'],
      ['diamond_spin_owner_credit', 'cashier'],
    ] as Array<[string, string]>) {
      expect(resolveNotificationMuteTarget({ type: raw })?.key).toBe(key);
    }

    expect(isKeptOutOfTheBell({ type: 'tournament_blinding_off', read: false })).toBe(true);
    expect(isKeptOutOfTheBell({ type: 'club_announcement', read: false, is_read: true })).toBe(
      true
    );
    expect(isKeptOutOfTheBell({ type: 'club_announcement', read: false, is_read: false })).toBe(
      false
    );
  });

  it('mega-hardening: NotificationsPage uses keepalive read persistence, bus sync, hash preservation, and avatar loop guard', () => {
    const pageSrc = fs.readFileSync(path.join(ROOT, 'src/pages/NotificationsPage.tsx'), 'utf8');
    expect(pageSrc).toMatch(/keepalive:\s*true/);
    expect(pageSrc).toMatch(/readLocalSession/);
    expect(pageSrc).toMatch(/masterBus\.subscribe\('NOTIFICATION_DISMISSED'/);
    expect(pageSrc).toMatch(/masterBus\.subscribe\('NOTIFICATION_READ'/);
    expect(pageSrc).toMatch(/url\.pathname \+ url\.search \+ url\.hash/);
    expect(pageSrc).toMatch(/img\.getAttribute\('src'\) !== DEFAULT_AVATAR/);
    expect(pageSrc).toMatch(/Mark As Read/);
    expect(pageSrc).toMatch(/writeCache\(userId, optimisticRows\)/);
  });

  it('mega-hardening: useHeaderDataStore, MasterBus, NotificationService, NotificationDropdown, PushEnableBanner, and SettingsPage', () => {
    const storeSrc = fs.readFileSync(path.join(ROOT, 'src/stores/useHeaderDataStore.ts'), 'utf8');
    expect(storeSrc).toMatch(/\.from\('personal_notifications'\)/);
    expect(storeSrc).toMatch(/\.not\('read', 'is', true\)[\s\S]*?\.not\('is_read', 'is', true\)/);
    expect(storeSrc).toMatch(/notifMutationRevision/);
    expect(storeSrc).toMatch(/refreshNotifBadgeOnFocus/);
    expect(storeSrc).toMatch(/equippedFrame:\s*null,[\s\S]*?equippedAura:\s*null/);

    const busSrc = fs.readFileSync(path.join(ROOT, 'src/core/MasterBus.ts'), 'utf8');
    expect(busSrc).toMatch(
      /'NOTIFICATION_READ',[\s\S]*?'NOTIFICATION_DISMISSED',[\s\S]*?'NOTIFICATION_PREFS_CHANGED'/
    );

    const svcSrc = fs.readFileSync(path.join(ROOT, 'src/services/NotificationService.ts'), 'utf8');
    expect(svcSrc).toMatch(/if \(isKeptOutOfTheBell\(payload\.new\)\) return;/);
    expect(svcSrc).toMatch(/if \(type === 'bonus'\) return '\/bonuses';/);
    expect(svcSrc).toMatch(
      /\/tournaments\/\$\{(?:String\(metadata\.tournament_id \?\? metadata\.tournamentId\)|metadata\.tournamentId)\}/
    );
    expect(svcSrc).not.toMatch(/if \(Notification\.permission === 'default'\)/);

    const dropdownSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/navigation/NotificationDropdown.tsx'),
      'utf8'
    );
    expect(dropdownSrc).toMatch(/\/api\/notifications\/feed\?limit=20&bust=1/);
    expect(dropdownSrc).toMatch(/markingAllReadRef/);
    expect(dropdownSrc).toMatch(/aria-label=\{\s*shownUnreadCount > 0/);

    const bannerSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/notifications/PushEnableBanner.tsx'),
      'utf8'
    );
    expect(bannerSrc).toMatch(/subscribed && granted \? null : 'ask'/);
    expect(bannerSrc).toMatch(/document\.addEventListener\('visibilitychange', onVisible\)/);

    const settingsSrc = fs.readFileSync(path.join(ROOT, 'src/pages/SettingsPage.tsx'), 'utf8');
    expect(settingsSrc).toMatch(/fetchMutedNotificationTypes/);
    expect(settingsSrc).toMatch(/setNotificationTypeEnabled/);
    expect(settingsSrc).toMatch(/data-testid="settings-muted-push-types"/);
    expect(settingsSrc).toMatch(/Turned Off Notification Types/);

    const friendListSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/social/FriendListPanel.tsx'),
      'utf8'
    );
    expect(friendListSrc).not.toMatch(/from\('notifications'\)\.insert/);

    const supabaseSrc = fs.readFileSync(path.join(ROOT, 'src/lib/supabase.ts'), 'utf8');
    expect(supabaseSrc).toMatch(/export function markRealtimeSignedOut/);
    expect(supabaseSrc).toMatch(/signedOutAccessToken/);
    expect(supabaseSrc).toMatch(
      /event === 'INITIAL_SESSION' \|\| event === 'SIGNED_IN' \|\| event === 'TOKEN_REFRESHED'/
    );
    expect(supabaseSrc).toMatch(/supabase\.realtime\.setAuth\(\)/);

    const identitySrc = fs.readFileSync(path.join(ROOT, 'src/core/IdentityDNA.ts'), 'utf8');
    expect(identitySrc).toMatch(/__markRealtimeSignedOut/);

    // Security-review hardening assertions
    const pageSrc = fs.readFileSync(path.join(ROOT, 'src/pages/NotificationsPage.tsx'), 'utf8');
    expect(busSrc).toMatch(/fromBroadcast && isNotifEvent/);
    expect(busSrc).toMatch(
      /if \(!account\.userId \|\| !currentUserId \|\| account\.userId !== currentUserId\) return;/
    );
    expect(settingsSrc).toMatch(/setMutedPushTypes\(new Set\(\)\)/);
    expect(settingsSrc).toMatch(/local && local\.userId === ownerId \? local\.accessToken : null/);
    expect(pageSrc).toMatch(/if \(!path\.startsWith\('\/'\) \|\| path\.startsWith\('\/\/'\)\)/);
    expect(dropdownSrc).toMatch(/if \(!path\.startsWith\('\/'\) \|\| path\.startsWith\('\/\/'\)\)/);
    expect(dropdownSrc).toMatch(/!sessionError && sessionUserId === targetUserId/);
  });
});
