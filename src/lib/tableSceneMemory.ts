/**
 * WHAT A TABLE'S FELT ALREADY KNOWS (2026-12-22, TheRake: "when it moves me to
 * a new table the table flashes four or five times before it shows up").
 *
 * A seat moved inside one game arrives at a table whose event, club, arena,
 * ring size and blinds the table it left was already showing. The new felt
 * used to start from nothing ("Loading...", six chairs, no blinds) and learn
 * each of them from its own read, repainting at every answer.
 *
 * The open felt keeps its facts here. A move copies the facts the two tables
 * share, plus the destination's own row, so the new felt's FIRST paint has
 * them. The new page still reads everything itself; this only means the
 * answers change nothing on screen. In memory only: a reload starts fresh.
 */
export interface TableScene {
  /** The game both ends of a move must share before anything is carried. */
  tournamentId?: string;
  clusterId?: string;
  /** This table's own facts. Never carried from another table. */
  tableName?: string;
  blinds?: string;
  maxPlayers?: number;
  /** The game's facts. */
  gameType?: string;
  arenaAsset?: unknown;
  arenaId?: string;
  clubName?: string;
  unionName?: string;
  isBountyTournament?: boolean;
  tournamentFormat?: 'spin' | 'sng' | 'mtt' | null;
  tournamentBuyInTotal?: number;
  tournamentEventName?: string;
  tournamentTypeLine?: string | null;
}

const MAX_SCENES = 16;
const scenes = new Map<string, TableScene>();

export function rememberTableScene(tableId: string | null | undefined, scene: TableScene): void {
  if (!tableId) return;
  const next = { ...scenes.get(tableId), ...scene };
  scenes.delete(tableId);
  scenes.set(tableId, next);
  while (scenes.size > MAX_SCENES) scenes.delete(scenes.keys().next().value as string);
}

export function knownTableScene(tableId: string | null | undefined): TableScene | null {
  return (tableId && scenes.get(tableId)) || null;
}

/** True only when both ids name the same event, or the same must-move game. */
function sameGame(from: TableScene, to: TableScene): boolean {
  if (from.tournamentId || to.tournamentId) return from.tournamentId === to.tournamentId;
  return !!from.clusterId && from.clusterId === to.clusterId;
}

/**
 * Seed the destination of a move from its own row and, when both tables belong
 * to the same game, from the felt being left. A different game shares nothing.
 */
export function carryTableScene(
  fromId: string | null | undefined,
  toId: string,
  own: TableScene
): void {
  const from = knownTableScene(fromId);
  if (from && sameGame(from, own)) {
    const { tableName: _name, blinds: _blinds, maxPlayers: _seats, ...shared } = from;
    rememberTableScene(toId, { ...shared, ...own });
    return;
  }
  // Not the same game after all: nothing assumed about it survives its own row.
  scenes.delete(toId);
  rememberTableScene(toId, own);
}

/** Test seam. */
export function forgetTableScenesForTest(): void {
  scenes.clear();
}
