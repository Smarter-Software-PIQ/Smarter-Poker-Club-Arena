/**
 * Every kind of lobby card, drawn by the real LobbyTable with every action wired, for
 * tests/e2e/css/every-button-on-a-lobby-card-takes-a-tap.spec.ts. A card's own actions are written
 * to `window.__lobby.did`; the invite popup, its service and its share door are the real ones.
 */
import React, { useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../../../../src/components/common/Toast';
import LobbyTable from '../../../../src/components/lobby/LobbyTable';
import type { LobbyRowContext } from '../../../../src/components/lobby/lobbyCardContext';
import {
  cashEntry,
  tournamentEntry,
  type LobbyEntry,
  type LobbyTableRow,
} from '../../../../src/components/lobby/lobbyEntries';
import '../../../../src/pages/ClubHomePage.css';
import '../../../../src/components/lobby/ClubLobbyCommandTop.css';
import '../../../../src/pages/ClubHomeMobilePremium.css';
import '../../../../src/components/lobby/LobbyStreamlinedChrome.css';
import { CLUB } from './supabaseStub';

const did = (what: string) => (entry: LobbyEntry) => window.__lobby.did.push(`${what}:${entry.id}`);
const none = () => new Set<string>();
const ctx: LobbyRowContext = {
  waitlistedIds: none(),
  seatedIds: none(),
  registeredIds: none(),
  favoriteIds: none(),
  onRegister: did('register'),
  onUnregister: did('unregister'),
  onSpinJoin: did('sit'),
  onJoinTable: did('join'),
  onViewTable: did('watch'),
  onToggleFavorite: (id) => window.__lobby.did.push(`favorite:${id}`),
  onWaitlistToggle: (id) => window.__lobby.did.push(`waitlist:${id}`),
  inviteCode: 'ABC2345',
  clubId: CLUB,
};

function LobbyCards() {
  const now = useMemo(() => Date.now(), []);
  const blinds = JSON.stringify([
    { level: 1, small_blind: 50, big_blind: 100, duration_minutes: 10 },
  ]);
  const spinEntries = useMemo(
    () => [
      tournamentEntry(
        {
          id: '20000000-0000-4000-8000-000000000001',
          name: '100 Chip Spin PLO4',
          game_type: 'PLO4',
          variant: 'spin',
          format_contract: 'spin-v1',
          buy_in_amount: 100,
          buy_in_fee: 0,
          guaranteed_prize: 0,
          start_time: new Date(now + 60_000).toISOString(),
          status: 'REGISTERING',
          current_players: 2,
          max_players: 3,
          starting_chips: 500,
          blind_structure: blinds,
        },
        'spin'
      ),
      tournamentEntry(
        {
          id: '20000000-0000-4000-8000-000000000002',
          name: '5 Chip Deep Stack Spin NLH',
          game_type: 'NLH',
          variant: 'spin',
          format_contract: 'spin-v1',
          buy_in_amount: 5,
          buy_in_fee: 0,
          guaranteed_prize: 0,
          start_time: new Date(now + 60_000).toISOString(),
          status: 'REGISTERING',
          current_players: 1,
          max_players: 3,
          starting_chips: 1000,
          blind_structure: blinds,
        },
        'spin'
      ),
      tournamentEntry(
        {
          id: '20000000-0000-4000-8000-000000000003',
          name: '5 Chip Spin PLO5',
          game_type: 'PLO5',
          variant: 'spin',
          format_contract: 'spin-v1',
          buy_in_amount: 5,
          buy_in_fee: 0,
          guaranteed_prize: 0,
          start_time: new Date(now + 60_000).toISOString(),
          status: 'REGISTERING',
          current_players: 0,
          max_players: 3,
          starting_chips: 500,
          blind_structure: blinds,
        },
        'spin'
      ),
      tournamentEntry(
        {
          id: '20000000-0000-4000-8000-000000000004',
          name: '25 Chip Spin NLH',
          game_type: 'NLH',
          variant: 'spin',
          format_contract: 'spin-v1',
          buy_in_amount: 25,
          buy_in_fee: 0,
          guaranteed_prize: 0,
          start_time: new Date(now - 120_000).toISOString(),
          started_at: new Date(now - 120_000).toISOString(),
          status: 'RUNNING',
          current_players: 3,
          max_players: 3,
          starting_chips: 500,
          blind_structure: blinds,
        },
        'spin'
      ),
    ],
    [blinds, now]
  );

  const sngEntries = useMemo(
    () => [
      {
        ...tournamentEntry(
          {
            id: '20000000-0000-4000-8000-000000000005',
            name: 'Satellite Into Sunday 200 Deep Stack',
            game_type: 'NLH',
            variant: 'sng',
            tournament_type: 'SATELLITE',
            format_contract: 'seat-first-satellite-v1',
            is_satellite: true,
            satellite_target: 'Sunday 200 Deep Stack',
            buy_in_amount: 57,
            buy_in_fee: 0,
            guaranteed_prize: 0,
            start_time: new Date(now + 120_000).toISOString(),
            status: 'REGISTERING',
            current_players: 0,
            max_players: 9,
            starting_chips: 5000,
            blind_structure: blinds,
          },
          'sng'
        ),
        status: 'starting_soon' as const,
        statusLabel: 'Starting Soon',
      },
      {
        ...tournamentEntry(
          {
            id: '20000000-0000-4000-8000-000000000006',
            name: 'Satellite Into Sunday Funday PLO5 Mystery',
            game_type: 'PLO5',
            variant: 'sng',
            tournament_type: 'SATELLITE',
            format_contract: 'seat-first-satellite-v1',
            is_satellite: true,
            satellite_target: 'Sunday Funday PLO5 Mystery',
            buy_in_amount: 23,
            buy_in_fee: 0,
            guaranteed_prize: 0,
            start_time: new Date(now + 120_000).toISOString(),
            status: 'REGISTERING',
            current_players: 0,
            max_players: 6,
            starting_chips: 5000,
            blind_structure: blinds,
          },
          'sng'
        ),
        status: 'starting_soon' as const,
        statusLabel: 'Starting Soon',
      },
      tournamentEntry(
        {
          id: '20000000-0000-4000-8000-000000000007',
          name: '50 Chip Heads-Up NLH',
          game_type: 'NLH',
          variant: 'sng',
          format_contract: 'sng-v1',
          buy_in_amount: 50,
          buy_in_fee: 0,
          guaranteed_prize: 0,
          start_time: new Date(now + 60_000).toISOString(),
          status: 'REGISTERING',
          current_players: 1,
          max_players: 2,
          starting_chips: 1500,
          blind_structure: blinds,
        },
        'sng'
      ),
      tournamentEntry(
        {
          id: '20000000-0000-4000-8000-000000000008',
          name: '25 Chip Heads-Up PLO',
          game_type: 'PLO4',
          variant: 'sng',
          format_contract: 'sng-v1',
          buy_in_amount: 25,
          buy_in_fee: 0,
          guaranteed_prize: 0,
          start_time: new Date(now + 60_000).toISOString(),
          status: 'REGISTERING',
          current_players: 0,
          max_players: 2,
          starting_chips: 1500,
          blind_structure: blinds,
        },
        'sng'
      ),
    ],
    [blinds, now]
  );

  const mttEntries = useMemo(
    () => [
      tournamentEntry(
        {
          id: '20000000-0000-4000-8000-000000000009',
          name: 'Nightly Deepstack Championship Guarantee',
          game_type: 'NLH',
          buy_in_amount: 50,
          buy_in_fee: 5,
          guaranteed_prize: 5000,
          start_time: new Date(now + 20 * 60_000).toISOString(),
          status: 'REGISTERING',
          current_players: 24,
          max_players: 200,
          tournament_type: 'MTT',
          format_contract: 'mtt-v1',
          starting_chips: 20000,
          late_reg_mins: 60,
          blind_structure: blinds,
        },
        'mtt'
      ),
      tournamentEntry(
        {
          id: '20000000-0000-4000-8000-000000000010',
          name: 'Sunday High Roller Bounty',
          game_type: 'PLO4',
          buy_in_amount: 100,
          buy_in_fee: 10,
          guaranteed_prize: 10000,
          start_time: new Date(now - 15 * 60_000).toISOString(),
          started_at: new Date(now - 15 * 60_000).toISOString(),
          status: 'RUNNING',
          current_players: 68,
          max_players: 500,
          tournament_type: 'MTT',
          format_contract: 'mtt-v1',
          starting_chips: 25000,
          late_reg_mins: 60,
          blind_structure: blinds,
        },
        'mtt'
      ),
    ],
    [blinds, now]
  );

  const cashEntries = useMemo(() => {
    const rows: LobbyTableRow[] = [
      {
        id: '20000000-0000-4000-8000-000000000011',
        name: 'NLH 1/2 Classic',
        game_variant: 'nlh',
        small_blind: 1,
        big_blind: 2,
        min_buy_in: 80,
        max_buy_in: 400,
        current_players: 4,
        max_players: 6,
        status: 'open',
        cluster_id: 'cluster-nlh-12',
        cluster_template: 'classic',
      },
      {
        id: '20000000-0000-4000-8000-000000000012',
        name: 'PLO5 0.25/0.50 Classic',
        game_variant: 'plo5',
        small_blind: 0.25,
        big_blind: 0.5,
        min_buy_in: 20,
        max_buy_in: 100,
        current_players: 3,
        max_players: 6,
        status: 'open',
        cluster_id: 'cluster-plo5-025',
        cluster_template: 'classic',
        big_blind_ante_enabled: true,
        maintain_percent_min: 50,
      },
    ];
    return rows.map((row) => cashEntry(row));
  }, []);

  const sections = [
    ['spin', 'SPIN', spinEntries],
    ['sng', 'SNG', sngEntries],
    ['mtt', 'MTT', mttEntries],
    ['cash', 'HOLDEM', cashEntries],
  ] as const;
  return (
    <main className="club-home" style={{ background: '#000', padding: '120px 0 60px' }}>
      {sections.map(([kind, category, entries]) => (
        <section key={kind} data-testid={`cards-${kind}`} style={{ marginBottom: 16 }}>
          <LobbyTable
            entries={entries}
            category={category}
            selectedId={null}
            onSelect={did('open')}
            onActivate={did('open')}
            ctx={ctx}
          />
        </section>
      ))}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <ToastProvider>
    <MemoryRouter>
      <LobbyCards />
    </MemoryRouter>
  </ToastProvider>
);
