import { useMemo, type ReactNode } from 'react';
import { parseClubLobbyDesign, type ClubLobbyDesign } from '../../lib/clubLobbyDesign';
import { DesignContext } from './useLobbyDesign';
import './ClubLobbyDesign.css';

// Use the club snapshot already loaded for this lobby. An editor preview can
// supply an isolated draft without touching the live lobby or another club.
export function ClubLobbyDesignProvider({
  settings,
  design,
  children,
}: {
  settings?: unknown;
  design?: ClubLobbyDesign;
  children: ReactNode;
}) {
  const value = useMemo(() => design ?? parseClubLobbyDesign(settings), [design, settings]);
  return <DesignContext.Provider value={value}>{children}</DesignContext.Provider>;
}
