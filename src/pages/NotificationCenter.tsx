/**
 * NOTIFICATION CENTER — retired 2026-08-25
 * ═══════════════════════════════════════════════════════════════════════
 * This was a THIRD notification UI reading the same `public.notifications`
 * table as /notifications and the World Hub's /hub/notifications, with its
 * own layout, its own filters and its own routing rules.
 *
 * Nothing linked to it. No nav item, no button, no redirect pointed at
 * `/notification-center` — it was reachable only by typing the URL. It
 * survived purely because it compiled, and it was a standing invitation
 * for the display to fork again.
 *
 * Dan, 2026-08-25: "we need ONE DISPLAY."
 *
 * The route is kept as a redirect rather than deleted for two reasons:
 * any bookmark or old push payload pointing here still lands somewhere
 * real, and tests/e2e-page-load-audit.ts imports this module by path — a
 * deleted file there is a red CI test, which blocks the World Hub sync for
 * every agent (CLAUDE.md section 5.8).
 */

import { Navigate } from 'react-router-dom';
import {
  formatNotificationDisplayText,
  isInAppClubArenaRoute,
  isSameSmarterPokerHost,
  stripClubArenaBasePrefix,
} from '../lib/notificationDisplay';
import { leaveForHub, openInBrowser } from '../lib/openExternal';

export interface NotificationCenterRecord {
  title?: string | null;
  message?: string | null;
  type?: string | null;
  data?: Record<string, unknown> | null;
  operational_resolution?: { status?: string | null } | null;
  link?: string | null;
  action_url?: string | null;
}

export function formatNotificationCenterRecord(notif: NotificationCenterRecord): {
  title: string;
  message: string;
  destination: string | null;
} {
  const rawTarget = (
    notif.link ||
    notif.action_url ||
    (typeof notif.data?.action_url === 'string' ? notif.data.action_url : '') ||
    ''
  ).trim();
  return {
    title: formatNotificationDisplayText(
      notif.title,
      notif.type,
      notif.data,
      notif.operational_resolution
    ),
    message: formatNotificationDisplayText(
      notif.message,
      notif.type,
      notif.data,
      notif.operational_resolution
    ),
    destination: rawTarget || null,
  };
}

export function navigateFromNotificationCenter(
  notif: NotificationCenterRecord,
  navigate: (to: string) => void,
  onExternalHub: (to: string) => void = leaveForHub,
  onExternalBrowser: (to: string) => void = openInBrowser
): boolean {
  const { destination } = formatNotificationCenterRecord(notif);
  if (!destination) return false;
  let path = destination;
  if (path.startsWith('http://') || path.startsWith('https://')) {
    try {
      const parsed = new URL(path);
      if (isSameSmarterPokerHost(parsed.hostname)) {
        path = parsed.pathname + parsed.search + parsed.hash;
      } else {
        onExternalBrowser(path);
        return true;
      }
    } catch {
      return false;
    }
  }
  if (!path.startsWith('/') || path.startsWith('//')) return false;
  const stripped = stripClubArenaBasePrefix(path);
  if (stripped !== null) {
    navigate(stripped);
    return true;
  }
  if (isInAppClubArenaRoute(path)) {
    navigate(path);
    return true;
  }
  onExternalHub(path);
  return true;
}

export default function NotificationCenter() {
  return <Navigate to="/notifications" replace />;
}
