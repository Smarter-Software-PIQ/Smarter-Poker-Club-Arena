export interface ChipClub {
  id: string;
  name: string;
  role: string;
  keys: string[];
}
export const STAFF: string[];
export function loadChipClubs(db: unknown, bearer: string, peer: string): Promise<ChipClub[]>;
export function clubInPath(pathname?: string | null): string | null;
export function openingClub(
  clubs: ChipClub[],
  from?: { chatClubId?: string | null; pathname?: string | null }
): string | null;
