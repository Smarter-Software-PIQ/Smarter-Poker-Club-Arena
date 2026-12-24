import { useEffect, useState } from 'react';
import DiamondWheelService from '../services/DiamondWheelService';
import { reportError } from '../utils/errorReporter';

/**
 * Whether this club's wheel is on contract 7, asked once and only when `wanted`:
 * the lobby has something to say about it only while a big win is on its floor.
 * Until the server says so, nothing about the page changes.
 */
export function useSealedWheelLive(clubUuid: string | null, wanted: boolean): boolean {
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!clubUuid || !wanted) return;
    let current = true;
    DiamondWheelService.getStateV2(clubUuid)
      .then((state) => {
        if (current) setLive(state.contract_version === 7);
      })
      .catch((error) => reportError(error, 'useSealedWheelLive'));
    return () => {
      current = false;
    };
  }, [clubUuid, wanted]);
  return live;
}
