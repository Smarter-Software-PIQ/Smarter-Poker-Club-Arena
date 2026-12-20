import { createContext, useContext } from 'react';
import type { ClubLobbyDesign } from '../../lib/clubLobbyDesign';
import { variantKey } from './advancedFilterSpec';
import { cashDesignAttributes, headerDesignAttributes } from './clubLobbyCatalog';
import { isLightningCashRow, type LobbyEntry, type LobbyTableRow } from './lobbyEntries';

export const DesignContext = createContext<ClubLobbyDesign | undefined>(undefined);

export function useLobbyHeaderDesign() {
  return headerDesignAttributes(useContext(DesignContext)?.header);
}

export function useLobbyBoardDesign(entry: LobbyEntry, scene: string) {
  const design = useContext(DesignContext);
  if (!design || entry.kind !== 'cash') return { 'data-board-scene': scene };
  const variant = variantKey((entry.raw as LobbyTableRow).game_variant);
  const game = isLightningCashRow(entry) ? 'lightning-' + variant : variant;
  return cashDesignAttributes(design, game, scene);
}
