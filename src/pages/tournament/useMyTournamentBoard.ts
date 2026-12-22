import { readMyLiveStandings, readPublicWinners } from './myLiveStandings';
import { tournamentInPlay } from '../../utils/tournamentEntryWindow';
import { TICKETS_CHANGED_EVENT } from '../../hooks/useHeldTicketCount';
import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { supabase } from '../../lib/supabase';
import {
  FAVORITES_SCOPE,
  LOBBY_FAVORITES_CHANGED,
  fetchLobbyFavorites,
  pendingFavoriteStates,
  toggleLobbyFavorite,
  flushFavorites,
  type LobbyFavoritesRead,
} from '../../components/lobby/lobbyFavorites';
import { onResume, readPending } from '../../lib/preferenceSync';
import { tournamentService } from '../../services/TournamentService';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import { reportError } from '../../utils/errorReporter';

export type MyEntry = {
  tournament_id: string;
  status: string;
  table_id: string | null;
  position: number | null;
  prize: number | null;
  chips: number | null;
  rebuys?: number | null;
};
export type TicketEvent = {
  id: string;
  buyIn: number;
  status: string;
  isRegistered: boolean | null;
  personalEntry?: MyEntry;
};
type TicketMatches = Map<string, 'Satellite' | 'Entry' | 'Promo'>;

// A held ticket is only a candidate. The registration selector verifies price,
// club, provenance and destination before a match is shown. It never redeems.
export async function readTicketMatches(owner: string, events: TicketEvent[], signal: AbortSignal) {
  const held = await supabase
    .from('tournament_tickets')
    .select(
      'id, value, redemption_mode, source_tournament_id, source_satellite_id, source_refund_entitlement_id'
    )
    .eq('holder_id', owner)
    .eq('status', 'issued')
    .abortSignal(signal);
  if (held.error || !held.data) throw held.error || new Error('Ticket inventory unavailable');
  const matches: TicketMatches = new Map();
  if (!held.data.length) return matches;
  const targets = await supabase
    .from('tournament_ticket_entry_targets')
    .select('ticket_id, tournament_id')
    .eq('holder_id', owner)
    .abortSignal(signal);
  if (targets.error || !targets.data)
    throw targets.error || new Error('Ticket destinations unavailable');
  const inventory = new Map(held.data.map((row) => [row.id, row] as const));
  const destinations = new Set(
    targets.data.filter((row) => inventory.has(row.ticket_id)).map((row) => row.tournament_id)
  );
  const bound = new Set(targets.data.map((row) => row.ticket_id));
  const transferable = new Set<number>();
  for (const row of held.data) {
    if (row.source_refund_entitlement_id) transferable.add(Number(row.value));
    else if (row.source_tournament_id) destinations.add(row.source_tournament_id);
    else if (row.redemption_mode === 'wallet_chips' && !bound.has(row.id))
      transferable.add(Number(row.value));
  }
  const candidates = events.filter(
    (row) =>
      row.isRegistered === false &&
      !['COMPLETED', 'CANCELLED', 'BAGGED'].includes(row.status) &&
      (destinations.has(row.id) || transferable.has(row.buyIn))
  );
  async function worker() {
    while (!signal.aborted) {
      const event = candidates.shift();
      if (!event) return;
      const match = await tournamentService.findTournamentEntryTicket(event.id);
      if (!match) continue;
      const heldTicket = inventory.get(match.id);
      if (!heldTicket) throw new Error('Ticket inventory changed');
      matches.set(
        event.id,
        heldTicket.source_satellite_id && heldTicket.source_tournament_id === event.id
          ? 'Satellite'
          : match.promoChipBuyIn
            ? 'Promo'
            : 'Entry'
      );
    }
  }
  await Promise.all([worker(), worker()]);
  return matches;
}

export function useMyTournamentBoard(
  owner: string | undefined,
  events: TicketEvent[],
  checkTickets: boolean,
  activeTables: string[]
) {
  const [favorites, setFavorites] = useState<LobbyFavoritesRead | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [revision, setRevision] = useState(0);
  const retry = useCallback(() => setRevision((n) => n + 1), []);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const ids = events.map((t) => t.id).join(',');
  useEffect(() => {
    if (!owner || !ids) return;
    let current = true;
    const refresh = (event: Event) => {
      if ((event as CustomEvent).detail?.owner === owner) retry();
    };
    window.addEventListener(LOBBY_FAVORITES_CHANGED, refresh);
    const resume = () => {
      if (Object.keys(readPending(owner, FAVORITES_SCOPE)).length) void flushFavorites(owner);
    };
    resume();
    const off = onResume(resume);
    void fetchLobbyFavorites().then((result) => {
      if (!current) return;
      setUnavailable(!result.ok);
      if (!result.ok) return;
      const shown = new Set(result.ids);
      for (const [id, on] of Object.entries(pendingFavoriteStates(owner))) {
        if (on) shown.add(id);
        else shown.delete(id);
      }
      setFavorites({ ...result, ids: [...shown] });
    });
    return () => {
      current = false;
      off();
      window.removeEventListener(LOBBY_FAVORITES_CHANGED, refresh);
    };
  }, [owner, ids, revision, retry]);
  const toggle = async (id: string) => {
    if (!owner || !favorites || lock.current) return;
    lock.current = true;
    setSaving(true);
    try {
      await toggleLobbyFavorite(
        owner,
        'tournament',
        id,
        !favorites.ids.includes(id),
        favorites.revisions[id] ?? 0
      );
    } catch (error) {
      reportError(error, 'TournamentLobbyPage.favorite');
      if (alive.current) setUnavailable(true);
    } finally {
      lock.current = false;
      if (alive.current) {
        setSaving(false);
        retry();
      }
    }
  };

  const [tickets, setTickets] = useState<TicketMatches | null>(null);
  const [ticketError, setTicketError] = useState(false);
  const [ticketRevision, setTicketRevision] = useState(0);
  useEffect(() => {
    if (!owner || !checkTickets) return;
    const refresh = () => setTicketRevision((previous) => previous + 1);
    window.addEventListener(TICKETS_CHANGED_EVENT, refresh);
    const off = onResume(refresh);
    return () => {
      off();
      window.removeEventListener(TICKETS_CHANGED_EVENT, refresh);
    };
  }, [owner, checkTickets]);
  // Quiet lobby updates change clocks and counts every 20s. Recheck only
  // when the actual candidate set, entry price, or registration state changes.
  const ticketKey =
    checkTickets && events.length
      ? JSON.stringify(
          events.map(({ id, status, buyIn, isRegistered }) => ({ id, status, buyIn, isRegistered }))
        )
      : '';
  useEffect(() => {
    setTickets(null);
    setTicketError(false);
    if (!owner || !ticketKey) return;
    const candidates: TicketEvent[] = JSON.parse(ticketKey);
    const controller = new AbortController();
    void runWithRequestDeadline((signal) => readTicketMatches(owner, candidates, signal), {
      signal: controller.signal,
    }).then(
      (rows) => {
        if (!controller.signal.aborted) setTickets(rows);
      },
      (error) => {
        if (!controller.signal.aborted) {
          reportError(error, 'TournamentLobbyPage.tickets');
          setTicketError(true);
        }
      }
    );
    return () => controller.abort();
  }, [owner, ticketKey, revision, ticketRevision]);

  const [winners, setWinners] = useState(new Map<string, string[]>());
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const completedWinnersKey = events
    .filter((t) => t.status === 'COMPLETED')
    .map((t) => {
      const row = t as TicketEvent & {
        is_private?: boolean | null;
        format_contract?: unknown;
        variant?: string;
        tournamentType?: string;
        satellite_target_id?: string | null;
        satellite_target?: string | null;
      };
      return `${row.id}:${String(row.is_private ?? '')}:${String(row.format_contract ?? '')}:${row.variant ?? ''}:${row.tournamentType ?? ''}:${row.satellite_target_id ?? ''}:${row.satellite_target ?? ''}`;
    })
    .join('|');
  useEffect(() => {
    if (!completedWinnersKey) {
      setWinners((previous) => (previous.size ? new Map() : previous));
      return;
    }
    const snapshot = eventsRef.current;
    const controller = new AbortController();
    void runWithRequestDeadline((signal) => readPublicWinners(snapshot, signal), {
      signal: controller.signal,
    }).then(
      (rows) => {
        if (!controller.signal.aborted) setWinners(rows);
      },
      (error) => {
        if (!controller.signal.aborted) {
          reportError(error, 'TournamentLobbyPage.winners');
          setWinners(new Map());
        }
      }
    );
    return () => controller.abort();
  }, [completedWinnersKey, revision]);

  const [standings, setStandings] = useState<Awaited<ReturnType<typeof readMyLiveStandings>>>(
    new Map()
  );
  const activeIdsKey = useMemo(
    () =>
      events
        .filter(
          (t) =>
            tournamentInPlay(t.status) &&
            t.personalEntry?.tournament_id === t.id &&
            ['registered', 'playing'].includes(t.personalEntry.status)
        )
        .map((t) => t.id)
        .join(','),
    [events]
  );
  useEffect(() => {
    if (!owner || !activeIdsKey) {
      setStandings((previous) => (previous.size ? new Map() : previous));
      return;
    }
    const active = activeIdsKey.split(',');
    const controller = new AbortController();
    void runWithRequestDeadline((signal) => readMyLiveStandings(owner, active, signal), {
      signal: controller.signal,
    }).then(
      (rows) => {
        if (!controller.signal.aborted) setStandings(rows);
      },
      (error) => {
        if (!controller.signal.aborted) {
          reportError(error, 'TournamentLobbyPage.standings');
          setStandings(new Map());
        }
      }
    );
    return () => controller.abort();
  }, [owner, activeIdsKey, revision]);

  const [seats, setSeats] = useState<
    Map<string, { number: number; name: string; tournamentId: string }>
  >(new Map());
  const [seatError, setSeatError] = useState(false);
  const tables = activeTables.join(',');
  useEffect(() => {
    setSeatError(false);
    if (!owner || !tables) {
      setSeats(new Map());
      return;
    }
    const controller = new AbortController();
    void runWithRequestDeadline(
      (signal) =>
        supabase
          .from('table_seats')
          .select('table_id, seat_number, tables!table_seats_table_id_fkey(name, tournament_id)')
          .eq('user_id', owner)
          .is('left_at', null)
          .in('table_id', tables.split(','))
          .abortSignal(signal),
      { signal: controller.signal }
    )
      .then(({ data, error }) => {
        if (error || !data) throw error || new Error('Seat lookup unavailable');
        if (!controller.signal.aborted)
          setSeats(
            new Map(
              data.map((s) => {
                const table = Array.isArray(s.tables) ? s.tables[0] : s.tables;
                return [
                  s.table_id,
                  { number: s.seat_number, name: table?.name, tournamentId: table?.tournament_id },
                ];
              })
            )
          );
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        reportError(error, 'TournamentLobbyPage.seats');
        setSeatError(true);
        setSeats(new Map());
      });
    return () => controller.abort();
  }, [owner, tables, revision]);
  return {
    favorites,
    unavailable,
    saving,
    toggle,
    retry,
    tickets,
    ticketError,
    standings,
    winners,
    seats,
    seatError,
  };
}
