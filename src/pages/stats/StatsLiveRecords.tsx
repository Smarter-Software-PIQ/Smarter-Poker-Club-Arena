import { useRef } from 'react';
import { useMasterBusBroadcastChannel } from '../../hooks/useMasterBusBroadcastChannel';

interface RecordProps {
  userId: string;
  clubId: string;
  onChange: () => void;
}

function StatsLiveRecord({ userId, clubId, onChange }: RecordProps) {
  const subscribedOnce = useRef(false);
  const hadDisconnect = useRef(false);
  useMasterBusBroadcastChannel({
    channelName: `member-record:${clubId.toLowerCase()}:${userId.toLowerCase()}`,
    event: 'record_changed',
    onPayload: onChange,
    // A reconnect covers commits missed while this subscription was away;
    // skip the initial clean SUBSCRIBED because the page already runs its mount read.
    onSubscriptionStatus: (status) => {
      if (status === 'SUBSCRIBED') {
        const shouldRefresh = hadDisconnect.current;
        subscribedOnce.current = true;
        hadDisconnect.current = false;
        if (shouldRefresh) onChange();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        hadDisconnect.current = true;
      }
    },
  });
  return null;
}

/** Reuse the transaction's private invalidation; never subscribe to raw hand rows. */
export default function StatsLiveRecords({
  userId,
  clubIds,
  enabled,
  onChange,
}: {
  userId: string | undefined;
  clubIds: string[];
  enabled: boolean;
  onChange: () => void;
}) {
  if (!enabled || !userId) return null;
  return [...new Set(clubIds)].map((clubId) => (
    <StatsLiveRecord
      key={`${clubId}:${userId}`}
      clubId={clubId}
      userId={userId}
      onChange={onChange}
    />
  ));
}
