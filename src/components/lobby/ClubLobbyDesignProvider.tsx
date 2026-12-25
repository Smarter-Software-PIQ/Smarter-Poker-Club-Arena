import { useMemo, type ReactNode } from 'react';
import { parseClubLobbyDesign, type ClubLobbyDesign } from '../../lib/clubLobbyDesign';
import { variantKey } from './advancedFilterSpec';
import { cashDesignAttributes, headerDesignAttributes } from './clubLobbyCatalog';
import { isLightningCashRow, type LobbyEntry, type LobbyTableRow } from './lobbyEntries';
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
  const value = useMemo(() => {
    const selected = design ?? parseClubLobbyDesign(settings);
    return {
      header: headerDesignAttributes(selected.header),
      cash(entry: LobbyEntry, scene: string) {
        const variant = variantKey((entry.raw as LobbyTableRow).game_variant);
        const game = isLightningCashRow(entry) ? 'lightning-' + variant : variant;
        return cashDesignAttributes(selected, game, scene);
      },
    };
  }, [design, settings]);
  return <DesignContext.Provider value={value}>{children}</DesignContext.Provider>;
}
