import { useEffect, useRef } from 'react';
import { useMasterBusSubscriptions } from './useMasterBusSubscription';
import type { BusEventType } from '../core/MasterBus';

const events: BusEventType[] = [
  'BALANCE_UPDATED',
  'WALLET_REFRESHED',
  'NOTIFICATION_RECEIVED',
  'CASHOUT_REQUESTED',
  'CASHOUT_APPROVED',
  'CASHOUT_CANCELLED',
];
export function affectsPromoStatus(
  payload: unknown,
  clubId: string,
  userId: string,
  self: boolean
) {
  if (!payload || typeof payload !== 'object') return false;
  const event = payload as Record<string, unknown>;
  const notice = event.notification as Record<string, unknown> | undefined;
  if (notice && notice.type !== 'promo_play_through') return false;
  const data = (notice?.data ?? event) as Record<string, unknown>;
  const member = data.userId ?? data.user_id ?? notice?.user_id;
  const club = data.clubId ?? data.club_id ?? data.source_club_id;
  if (club && club !== clubId) return false;
  if (member) return member === userId;
  // Wallet refreshes only concern the signed-in account. A cashout event
  // without a member is useful only in the matching club.
  return self && (club === clubId || !!event.walletType);
}

// Only an already-open status for the affected account can refresh. Bursts of
// events share a single request. Never run a timer in the background.
export function usePromoStatusEvents(
  clubId: string,
  userId: string,
  self: boolean,
  open: boolean,
  refresh: () => void
) {
  const queued = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(
    () => () => {
      if (queued.current) clearTimeout(queued.current);
      queued.current = null;
    },
    [clubId, userId, self, open]
  );
  useMasterBusSubscriptions(events, (payload) => {
    if (!open || !affectsPromoStatus(payload, clubId, userId, self) || queued.current) return;
    queued.current = setTimeout(() => {
      queued.current = null;
      latest.current();
    }, 350);
  });
}
