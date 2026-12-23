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
  return pokerSpinSceneForGame((entry.raw as LobbyTournamentRow).game_type || entry.gameLabel);
}

// Club Data may report the format (SPIN) as variant, with the actual game in the event name.
export function pokerSpinSceneForGame(variant?: string | null, name = '') {
  const game = (
    variant?.match(/^\s*(NLH|PLO[456]?)\s*$/i)?.[1] ??
    name.match(/\b(NLH|PLO[456]?)\b/i)?.[1] ??
    'NLH'
  ).toUpperCase();
  if (game === 'PLO') return scenes.PLO4;
  return Object.prototype.hasOwnProperty.call(scenes, game)
    ? scenes[game as SpinGameType]
    : scenes.NLH;
}
