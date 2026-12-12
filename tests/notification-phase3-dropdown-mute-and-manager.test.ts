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

  it('NotificationsPage renders Muted Notifications manager and per-row Muted pill', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/pages/NotificationsPage.tsx'), 'utf8');
    expect(src).toMatch(/listMutedNotificationTargets/);
    expect(src).toMatch(/data-testid="ca-notif-muted-manager-trigger"/);
    expect(src).toMatch(/data-testid="ca-notif-muted-manager-sheet"/);
    expect(src).toMatch(/data-testid="ca-notif-row-muted-pill"/);
    expect(src).toMatch(/Muted Notifications/);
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
});
