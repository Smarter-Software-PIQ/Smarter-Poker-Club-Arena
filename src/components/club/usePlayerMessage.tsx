import { useCallback, useLayoutEffect, useState } from 'react';
import { PlayerComposer, type Recipient } from './PlayerMessageButton';

// Keep the draft above the virtual list. A seat change can move its row off screen.
export function usePlayerMessage(viewerId: string | undefined, club: string | null) {
  const [recipient, openMessage] = useState<Recipient | null>(null);
  const close = useCallback(() => openMessage(null), []);
  useLayoutEffect(close, [viewerId, club, close]);
  const composer =
    viewerId && club && recipient ? (
      <PlayerComposer
        key={JSON.stringify([viewerId, club, recipient.playerId])}
        actor={viewerId}
        recipient={recipient}
        close={close}
      />
    ) : null;
  return { openMessage, composer };
}
