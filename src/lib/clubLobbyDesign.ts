import {
  CASH_ART,
  CASH_GAMES,
  CASH_LAYOUTS,
  HEADER_ART,
  HEADER_LAYOUTS,
} from '../components/lobby/clubLobbyCatalog';

export interface LobbyDesignChoice {
  layout?: string;
  art?: string;
}

export interface ClubLobbyDesign {
  header: LobbyDesignChoice;
  cash: LobbyDesignChoice;
  games: Record<string, LobbyDesignChoice>;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Only catalog IDs cross the boundary. Saved JSON never supplies a URL, CSS or a
// dynamic key. Rebuild in catalog order so JSONB key ordering cannot cause conflicts.
export function normalizeLobbyDesign(input: unknown, strict = false): ClubLobbyDesign {
  function invalid() {
    if (strict) throw new Error('Choose A Listed Layout And Image');
  }
  function choice(value: unknown, header = false): LobbyDesignChoice {
    if (!record(value)) {
      if (value !== undefined) invalid();
      return {};
    }
    const result: LobbyDesignChoice = {};
    for (const [key, options] of [
      ['layout', header ? HEADER_LAYOUTS : CASH_LAYOUTS],
      ['art', header ? HEADER_ART : CASH_ART],
    ] as const) {
      const id = value[key];
      if (id === undefined || id === '') continue;
      if (typeof id === 'string' && options.some((option) => option.id === id)) {
        result[key] = id;
      } else invalid();
    }
    return result;
  }

  const design = record(input) ? input : {};
  const overrides = record(design.games) ? design.games : {};
  if (
    strict &&
    (!record(design.header) ||
      !record(design.cash) ||
      !record(design.games) ||
      Object.keys(overrides).some((key) => !CASH_GAMES.some((game) => game.id === key)))
  )
    invalid();
  const games: ClubLobbyDesign['games'] = {};
  for (const { id } of CASH_GAMES) {
    const override = choice(overrides[id]);
    if (override.art || override.layout) games[id] = override;
  }
  return { header: choice(design.header, true), cash: choice(design.cash), games };
}

export function parseClubLobbyDesign(settings: unknown): ClubLobbyDesign {
  return normalizeLobbyDesign(record(settings) ? settings.lobby_design : undefined);
}
