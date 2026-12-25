import { useEffect, useMemo, useState } from 'react';
import { engineChannelClient } from '../services/EngineStateClient';
import { realtimeChannelService } from '../services/RealtimeChannelService';

const HANDOFF_TTL_MS = 15_000;
const handForHandHandoff = new Map<string, { active: boolean; at: number }>();

function readHandoff(key: string): boolean | null {
  const entry = handForHandHandoff.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > HANDOFF_TTL_MS) {
    handForHandHandoff.delete(key);
    return null;
  }
  return entry.active;
}

export function __resetTournamentHandForHandCacheForTests(): void {
  handForHandHandoff.clear();
}

/** Display-only manager state. Unknown never means play has resumed. */
export function useTournamentHandForHand(
  tournamentId: string | undefined,
  userId: string | undefined,
  enabled = true
): boolean | null {
  const scope = useMemo(() => ({ tournamentId, userId, enabled }), [tournamentId, userId, enabled]);
  const handoffKey = tournamentId && userId ? `${tournamentId}:${userId}` : '';
  const [observed, setObserved] = useState<{
    scope: typeof scope;
    active: boolean | null;
  } | null>(() => {
    if (!enabled || !handoffKey) return null;
    if (engineChannelClient.getStatus?.() !== 'connected') return null;
    const warm = readHandoff(handoffKey);
    return warm === null ? null : { scope, active: warm };
  });
  useEffect(() => {
    if (!enabled || !tournamentId || !userId) return;
    let current = true;
    const key = `${tournamentId}:${userId}`;
    const update = (active: boolean | null) => {
      if (active === null) {
        handForHandHandoff.delete(key);
      } else {
        handForHandHandoff.set(key, { active, at: Date.now() });
      }
      if (current) setObserved({ scope, active });
    };
    const warm = engineChannelClient.getStatus?.() === 'connected' ? readHandoff(key) : null;
    if (warm === null) {
      if (current) setObserved({ scope, active: null });
    } else if (current) {
      setObserved({ scope, active: warm });
    }
    const stopStatus = engineChannelClient.onStatusChange((status) => {
      if (status !== 'connected') update(null);
      // The existing channel client replays JOINs on reconnect. Only the
      // server's subsequent snapshot may make the banner active again.
    });
    const stopEvents = realtimeChannelService.subscribeToTournament(
      tournamentId,
      {
        onEvent: (event) => {
          if (event.type !== 'tournament_presentation') return;
          const payload = event.payload as { handForHand?: unknown } | null;
          update(typeof payload?.handForHand === 'boolean' ? payload.handForHand : null);
        },
      },
      { presentationSnapshot: true }
    );
    return () => {
      current = false;
      stopEvents();
      stopStatus();
    };
  }, [scope, tournamentId, userId, enabled]);
  return enabled && observed?.scope === scope ? observed.active : null;
}
