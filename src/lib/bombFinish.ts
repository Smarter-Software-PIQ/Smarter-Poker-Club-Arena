import { mediaUrl } from '../utils/mediaBase';

export const BOMB_FINISHES = [
  ['midnight', 'Midnight'],
  ['satin', 'Satin Steel'],
  ['magma', 'Magma'],
  ['forged', 'Forged Iron'],
  ['onyx', 'Onyx Cut'],
] as const;
export type BombFinish = (typeof BOMB_FINISHES)[number][0];
export const DEFAULT_FINISH = BOMB_FINISHES[0][0];
export const finishImage = (id: BombFinish) => mediaUrl(`images/bomb-pot/${id}.webp`);

export interface FinishClub {
  id: string;
  owner_id: string;
  is_platform: boolean;
  is_union: boolean;
  union_id: string | null;
  settings?: unknown;
}

export function standalone(club?: FinishClub | null): club is FinishClub {
  return (
    !!club?.id && club.union_id === null && club.is_union === false && club.is_platform === false
  );
}

export function ownsFinishes(club: FinishClub | null, user?: string | null): club is FinishClub {
  return !!user && standalone(club) && club.owner_id === user;
}

export function objectSettings(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// One choice follows a game across its physical tables and Lightning rooms.
// Unclustered legacy tables use their own id. Missing and invalid choices are Midnight.
export function bombFinish(settings: unknown, game: string): BombFinish {
  const map = objectSettings(settings) && settings.bomb_pot_finishes;
  const value = objectSettings(map) && map[game];
  return BOMB_FINISHES.find(([id]) => id === value)?.[0] ?? DEFAULT_FINISH;
}
