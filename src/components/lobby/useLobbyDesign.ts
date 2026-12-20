import { createContext, useContext } from 'react';
import type { cashDesignAttributes, headerDesignAttributes } from './clubLobbyCatalog';
import type { LobbyEntry } from './lobbyEntries';

// The shared club identity component is used on table routes. Keep artwork
// imports in the lobby provider so importing this hook never pulls in a gallery.
interface LobbyAppearance {
  header: ReturnType<typeof headerDesignAttributes>;
  cash: (entry: LobbyEntry, scene: string) => ReturnType<typeof cashDesignAttributes>;
}

export const DesignContext = createContext<LobbyAppearance | undefined>(undefined);

export function useLobbyHeaderDesign() {
  return useContext(DesignContext)?.header;
}

export function useLobbyBoardDesign(entry: LobbyEntry, scene: string) {
  const appearance = useContext(DesignContext);
  if (!appearance || entry.kind !== 'cash') return { 'data-board-scene': scene };
  return appearance.cash(entry, scene);
}
