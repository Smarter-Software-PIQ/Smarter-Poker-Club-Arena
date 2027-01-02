import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ClubIdentityCard } from '../../../src/components/club-buttons/ClubIdentityCard';
import LobbyTable from '../../../src/components/lobby/LobbyTable';
import {
  cashEntry,
  tournamentEntry,
  type LobbyTournamentRow,
} from '../../../src/components/lobby/lobbyEntries';

const floorRules = { big_blind_ante_enabled: true, nit_game: true, maintain_percent_min: 50 };
const denseTournaments = document.body.dataset.lobbyFixtureDense === 'true';
const membership = document.body.hasAttribute('data-test-membership');
const games = [
  { id: 'classic', template: 'classic', variant: 'plo6', rules: floorRules },
  { id: 'plain-classic', template: 'classic', variant: membership ? 'nlh' : 'plo4' },
  { id: 'action', template: 'action', variant: 'plo6' },
  { id: 'madness', template: 'madness', variant: 'plo4', smallBlind: 0.25, bigBlind: 0.5 },
  // Ordinary Madness is stored as a Classic cluster with a floor, ante and bomb pots.
  {
    id: 'straight-madness',
    template: 'classic',
    variant: 'plo5',
    rules: { ...floorRules, maintain_percent_min: 40, bomb_pot_enabled: true },
  },
];
const cashEntries = games.map((game, index) =>
  cashEntry({
    id: `fixture-${game.id}`,
    name: game.template,
    game_variant: game.variant,
    small_blind: game.smallBlind ?? 1,
    big_blind: game.bigBlind ?? 2,
    min_buy_in: 80,
    max_buy_in: 400,
    current_players: 6 - index,
    max_players: 6,
    status: 'active',
    label_as_new: index === 0,
    cluster_id: `cluster-${game.id}`,
    cluster_template: game.template,
    cluster_players: 12 - index,
    cluster_tables: 2,
    ...game.rules,
  })
);
const tournamentSpecs = [
  {
    id: 'daily-main',
    name: 'Daily Main Event',
    guaranteed_prize: 20000,
    is_rebuy: true,
    add_on_available: true,
  },
  {
    id: 'satellite-nightly',
    name: 'Satellite Into Nightly 20K',
    tournament_type: 'SATELLITE',
    buy_in_amount: 5,
    is_rebuy: true,
    blind_structure: [{ level: 1, small_blind: 25, big_blind: 50, duration_minutes: 5 }],
  },
  {
    id: 'long-pko',
    status: 'RUNNING',
    start_time: new Date(Date.now() - 60000).toISOString(),
    started_at: new Date(Date.now() - 60000).toISOString(),
    late_reg_mins: 30,
    name: 'Sunday Progressive Knockout Championship',
    guaranteed_prize: 100000,
    is_bounty: true,
    is_pko: true,
  },
  {
    id: 'free-buy',
    name: 'Midday Free Buy (NLH)',
    label_as_new: true,
    buy_in_amount: 0,
    is_bounty: true,
  },
  {
    id: 'long-free-buy',
    name: 'Sunday Mystery Bounty Free Buy Championship',
    buy_in_amount: 0,
    is_bounty: true,
    is_mystery_bounty: true,
  },
  {
    id: 'sng',
    name: '9-Max Sit & Go',
    kind: 'sng',
    max_players: 9,
    tournament_type: 'SNG',
    format_contract: 'sng-v1',
    start_time: null,
  },
  {
    id: 'spin',
    name: '3-Max Spins',
    kind: 'spin',
    max_players: 3,
    tournament_type: 'SPIN',
    format_contract: 'spin-v1',
    start_time: null,
  },
  {
    id: 'heads-up',
    name: 'Heads Up Turbo',
    kind: 'sng',
    max_players: 2,
    tournament_type: 'SNG',
    format_contract: 'sng-v1',
    start_time: null,
  },
];
const tournamentEntries = tournamentSpecs.map((spec) =>
  tournamentEntry(
    {
      game_type: 'NLH',
      status: 'REGISTERING',
      buy_in_amount: 20,
      buy_in_fee: 0,
      guaranteed_prize: 0,
      current_players: 1,
      max_players: 200,
      format_contract: 'mtt-v1',
      tournament_type: 'MTT',
      starting_chips: 10000,
      // An hour ahead, but always today. A start tomorrow prints its date too, so from 23:00 UTC
      // to midnight these rows measured a longer label and every pull request failed (2027-01-01).
      start_time: new Date(
        Math.min(Date.now() + 3_600_000, new Date().setHours(23, 59, 0, 0))
      ).toISOString(),
      blind_structure: [{ level: 1, small_blind: 25, big_blind: 50, duration_minutes: 10 }],
      ...spec,
      // Longer seat-first titles exercise chip geometry when the heading grows.
      name:
        denseTournaments && (spec.id === 'sng' || spec.id === 'spin')
          ? `${spec.name} Championship`
          : spec.name,
    } as LobbyTournamentRow,
    (spec.kind ?? 'mtt') as 'mtt' | 'sng' | 'spin'
  )
);
const tournaments = document.body.dataset.lobbyFixture === 'tournaments';
createRoot(document.getElementById('root')!).render(
  <MemoryRouter>
    <main className="club-home">
      <div className="club-lobby-machine">
        {membership && (
          <ClubIdentityCard
            clubName="Kings Club"
            pokerAlias="KingFish"
            clubId="25450"
            playersPlaying={402}
            wallet={<div className="lobby-player-wallet">Player Wallet Balance</div>}
          />
        )}
        <LobbyTable
          entries={tournaments ? tournamentEntries : cashEntries}
          category={tournaments ? 'TOURNAMENTS' : 'OMAHA'}
          selectedId={null}
          onSelect={() => {
            document.body.dataset.selected = 'true';
          }}
          onActivate={() => {}}
          ctx={{
            waitlistedIds: new Set(['fixture-classic']),
            seatedIds: new Set(['fixture-straight-madness']),
            notedSeatColours: (entry) =>
              denseTournaments
                ? ['green', 'blue', 'red', 'orange', 'yellow']
                : entry.id === 'fixture-classic'
                  ? ['green', 'blue']
                  : [],
            taggedSeatHere: (entry) => denseTournaments || entry.id === 'fixture-classic',
            registeredIds: new Set(
              tournaments
                ? denseTournaments
                  ? tournamentSpecs.map((spec) => spec.id)
                  : ['free-buy']
                : []
            ),
            favoriteIds: new Set(),
            onToggleFavorite: (id) => {
              document.body.dataset.favorite = id;
            },
          }}
        />
      </div>
    </main>
  </MemoryRouter>
);
