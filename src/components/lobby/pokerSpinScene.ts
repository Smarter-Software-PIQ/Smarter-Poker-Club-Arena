import type { SpinGameType } from '../../config/spinSpec';
import type { LobbyEntry, LobbyTournamentRow } from './lobbyEntries';
import './PokerSpinScene.css';

// Use the tournament game key. The display name for four-card Omaha is just PLO.
const scenes = {
  NLH: 'spin-nlh',
  PLO4: 'spin-plo4',
  PLO5: 'spin-plo5',
  PLO6: 'spin-plo6',
} as const satisfies Record<SpinGameType, string>;

export function pokerSpinScene(entry: Pick<LobbyEntry, 'raw' | 'gameLabel'>) {
  const game = ((entry.raw as LobbyTournamentRow).game_type || entry.gameLabel)
    .trim()
    .toUpperCase();
  if (game === 'PLO') return scenes.PLO4;
  return Object.prototype.hasOwnProperty.call(scenes, game)
    ? scenes[game as SpinGameType]
    : scenes.NLH;
}
