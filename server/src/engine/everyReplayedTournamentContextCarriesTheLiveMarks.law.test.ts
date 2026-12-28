/**
 * LAW: A REPLAYED TOURNAMENT DECISION READS THE CONTEXT MARKS THE LIVE ONE READ (2026-12-28, PLO lead-28 bbcall3).
 * Replay only: no live decision is touched. Root cause:
 * docs/horse-root-causes.d/a-replayed-tournament-context-carried-no-incomplete-mark.md
 *
 * Live refuses a tournament context it cannot vouch for: schemaVersion 1 with a contextStatus other than 'complete'
 * (ServerTableEngineTurns.horseTournamentContext), and every trusted reader then stands aside. The stored stage was
 * copied into the replayed state without those marks, so an option could act in a replay where live it does nothing:
 * 1,269 of the 4,431 changes of the big-blind call's grade of Dec 25-27 were at such nodes.
 *  A  RECORDED: one decision of each of the four classes found in the live records of Dec 25-27 (204 read, 128 with a
 *     context). Captured with the button dealt in: complete. Captured with an EMPTY button seat: incomplete. Not
 *     captured: incomplete, the satellite flag kept. Not captured and yet complete in live (4 of 49): only the recorded
 *     context can say so, and it outranks the rebuilt form.
 *  B  DRIFT: the real table engine projects the context of the same feed snapshot, button seat and field that the real
 *     capture stores as the public stage; the state rebuilt from that stage carries the same status, the same
 *     satellite and near-bubble flags. A new way for live to refuse a context that a replay does not follow fails here.
 *  C  a replay names the context each decision read, and a captured stage alone is never named complete.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: () => {
      throw new Error('Unexpected database read');
    },
    rpc: () => {
      throw new Error('Unexpected database RPC');
    },
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
import * as brainContext from '../services/TournamentBrainContext.js';
import {
  replayTournamentContextUsed,
  withRecordedTournamentContext,
} from '../benchmark/ReplayLiveDecisionInputs.js';
import type { HandConfig } from '../types.js';
import { stateAt, type ComplaintAction, type ExtractedHand } from './HorseComplaintReplay.js';
import { captureHorsePublicTournamentStage } from './HorsePublicTournamentStage.js';
import { ServerTableEngine } from './ServerTableEngine.js';

type Stage = Record<string, unknown>;
interface Node {
  dealerSeat: number;
  actorSeat: number;
  bigBlind: number;
  smallBlind: number;
  ante: number | null;
  anteType: string | null;
  seats: number[][];
  tournamentStage: Stage;
}
const FIXTURE = JSON.parse(
  readFileSync(
    new URL('./everyReplayedTournamentContextCarriesTheLiveMarks.fixture.json', import.meta.url),
    'utf8'
  )
) as {
  decisions: Array<{
    name: string;
    class: string;
    node: Node;
    live: {
      contextStatus: string;
      contextIssues: string[];
      satellite: boolean;
      nearBubble: boolean;
      inMoney: boolean;
    };
  }>;
};

/** The replayed state of a node: the actor holds two cards nobody reads here. */
function replayed(node: Node) {
  const publicNode = {
    ...node,
    mode: 'tournament',
    variant: 'nlh',
    structure: 'no_limit',
    street: 'preflop',
    boards: [''],
    pot: node.bigBlind * 2,
    currentBet: node.bigBlind,
    toCall: node.bigBlind,
    minRaiseTo: node.bigBlind * 2,
    maxRaiseTo: node.bigBlind * 10,
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    chipUnit: 1,
  };
  const action = {
    ord: 1,
    seat: node.actorSeat,
    stage: 'preflop',
    action: 'fold',
    amount: 0,
    userId: 'h',
    origin: 'horse_policy',
    publicNode,
  } as unknown as ComplaintAction;
  const hand = {
    handId: 'law',
    tournamentId: 'law',
    variant: 'nlh',
    bigBlind: node.bigBlind,
    smallBlind: node.smallBlind,
    players: node.seats.map(([seat]) => ({
      seat,
      userId: seat === node.actorSeat ? 'h' : `u${seat}`,
      isHorse: true,
    })),
    horseHoleCards: {
      h: [
        { rank: 'K', suit: 'clubs' },
        { rank: '9', suit: 'hearts' },
      ],
    },
    actions: [action],
  } as unknown as ExtractedHand;
  return stateAt(hand, action);
}
const contextOf = (st: { gs: unknown }) =>
  (st.gs as { tournament: Record<string, unknown> }).tournament;
/** The status a reader sees: a captured stage alone carries no status (it is counts and flags, not the projection). */
const refused = (t: Record<string, unknown>) =>
  t.schemaVersion === 1 && t.contextStatus !== 'complete';

describe('A: recorded decisions, what live sent and what the replay reads', () => {
  const by = (name: string) => FIXTURE.decisions.find((d) => d.name === name)!;
  it('holds one decision of each class', () => {
    expect(FIXTURE.decisions.map((d) => [d.class, d.live.contextStatus])).toEqual([
      ['captured', 'complete'],
      ['captured/empty-button', 'incomplete'],
      ['unavailable', 'complete'],
      ['unavailable/satellite', 'incomplete'],
    ]);
  });
  it('captured, the button dealt in: nothing refuses it, and the bubble flag is the recorded one', () => {
    const d = by('captured, button dealt in, near the bubble');
    const st = replayed(d.node);
    expect(refused(contextOf(st))).toBe(false);
    expect(contextOf(st).nearBubble).toBe(d.live.nearBubble);
    expect(replayTournamentContextUsed(st.gs, 'no_record')).toBe('stage_only');
  });
  it.each(['captured, button seat empty', 'not captured: a satellite whose seats are not final'])(
    '%s: refused in the replay as live refused it, with the same issues and flags',
    (name) => {
      const d = by(name);
      const st = replayed(d.node);
      expect(contextOf(st)).toMatchObject({
        schemaVersion: 1,
        contextStatus: d.live.contextStatus,
        contextIssues: d.live.contextIssues,
        satellite: d.live.satellite,
      });
      expect(contextOf(st).nearBubble ?? false).toBe(d.live.nearBubble);
      expect(replayTournamentContextUsed(st.gs, 'no_record')).toBe('rebuilt_incomplete');
    }
  );
  it('not captured in the public record and complete in live: the recorded context outranks the rebuilt form', () => {
    const d = by('not captured in the public record, complete in live');
    const st = replayed(d.node);
    expect(contextOf(st).contextStatus).toBe('incomplete');
    // the block as the record writes it: the status is left out when complete, the bubble flag is 1
    const tc = { v: 1, k: d.live.nearBubble ? { nb: 1 } : {} };
    const pinned = withRecordedTournamentContext(st, { tc }, 'law');
    expect(contextOf(pinned.st)).toMatchObject({
      schemaVersion: 1,
      contextStatus: 'complete',
      nearBubble: d.live.nearBubble,
      satellite: d.live.satellite,
    });
    expect(replayTournamentContextUsed(pinned.st.gs, pinned.context)).toBe('recorded');
  });
});

const NOW = Date.UTC(2026, 11, 28, 9, 0, 0);
const TID = 'law-event';
const UMBRELLA = 'TOURNAMENT_CONTEXT_INCOMPLETE';
/** A feed snapshot from the service's own derivation; `change` is what this case closes or flags. */
function snapshot(
  change: Partial<brainContext.TournamentBrainContext>,
  status: brainContext.TournamentBrainContextSnapshot['status'],
  issues: string[]
): brainContext.TournamentBrainContextSnapshot {
  const context = brainContext.deriveContext(
    {
      format_contract: 'mtt-v1',
      effective_max_players: 100,
      tournament_type: 'MTT',
      status: 'RUNNING',
      game_type: 'NLH',
      variant: 'freezeout',
      max_players: 100,
      table_size: 6,
      payout_structure: [{ place: 1, percentage: 100 }],
      prize_pool: 100,
      bounty_pool: 0,
      is_pko: false,
      is_bounty: false,
      is_mystery_bounty: false,
      late_reg_mins: 0,
      late_reg_levels: 0,
      is_reentry: false,
      max_reentries: 0,
      is_rebuy: false,
      rebuy_levels: 0,
      max_rebuys: 0,
      add_on_available: false,
      addon_period_triggered: false,
      prize_pool_finalized: false,
      on_break: false,
      accelerated_mtt: false,
      big_blind_ante: false,
      authorized_to_register: false,
      blind_structure: [{ level: 1, smallBlind: 10, bigBlind: 20, ante: 2, durationMinutes: 10 }],
      current_level: 0,
      level_started_at: new Date(NOW - 60_000).toISOString(),
      started_at: new Date(NOW - 120_000).toISOString(),
    } as never,
    5,
    5,
    5000,
    [1000, 1000, 1000, 1000, 1000],
    [],
    [],
    0,
    {},
    NOW
  );
  expect(context.contextIssues).toEqual([]);
  Object.assign(context, change, {
    contextStatus: issues.length ? 'incomplete' : 'complete',
    contextIssues: [...issues],
  });
  return {
    context,
    status,
    issues: [...issues],
    ageMs: 10,
    contextProvenance: { version: 1, readAtMs: NOW, status, issues, ageMs: 10, source: null },
  } as unknown as brainContext.TournamentBrainContextSnapshot;
}
const SATELLITE_OPEN = {
  satellite: true,
  satelliteSeats: 2,
  satelliteProvisional: brainContext.satelliteProvisionalPlan({
    configuredSeats: 2,
    ticketValue: 75,
    pool: 558,
    field: 31,
    playersLeft: 28,
  }),
} as Partial<brainContext.TournamentBrainContext>;
const FEEDS = {
  complete: () => snapshot({}, 'complete', []),
  'near the bubble': () => snapshot({ nearBubble: true }, 'complete', []),
  'in the money': () => snapshot({ inMoney: true }, 'complete', []),
  'a satellite with its seats final': () =>
    snapshot({ satellite: true, satelliteSeats: 2 }, 'complete', []),
  'a satellite before entry closes': () =>
    snapshot(SATELLITE_OPEN, 'incomplete', [UMBRELLA, 'satellite_award_depth_unavailable']),
  'a hand through the break': () =>
    snapshot({ onBreak: true }, 'incomplete', [UMBRELLA, 'level_timing_paused']),
  'a stack that did not load': () =>
    snapshot({}, 'incomplete', [UMBRELLA, 'live_stack_distribution_missing']),
  'a stale feed': () => snapshot({}, 'stale', [UMBRELLA, 'tournament_context_stale']),
  'a warming feed': () => snapshot({}, 'warming', [UMBRELLA, 'tournament_context_warming']),
} as const;
const TABLES = [
  { name: 'the button dealt in', dealer: 2, seats: [1, 2, 3, 5, 6] },
  { name: 'an empty button seat', dealer: 4, seats: [1, 2, 3, 5, 6] },
  { name: 'two dealt, the button one of them', dealer: 1, seats: [1, 2] },
  { name: 'two dealt, the button neither', dealer: 4, seats: [1, 2] },
] as const;

const engines: ServerTableEngine[] = [];
afterEach(() => {
  for (const engine of engines.splice(0)) {
    const e = engine as any;
    e.preciseTimer.dispose();
    e.engineTelemetry.dispose();
  }
  vi.restoreAllMocks();
});

describe('B: the live projection and the replayed state of the same moment', () => {
  const cases = Object.keys(FEEDS).flatMap((feed) =>
    TABLES.map((table) => ({ feed: feed as keyof typeof FEEDS, table, at: table.name }))
  );
  it.each(cases)('$feed, $at', ({ feed, table }) => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const snap = FEEDS[feed]();
    vi.spyOn(brainContext, 'getTournamentBrainContextSnapshot').mockReturnValue(snap);
    const engine = new ServerTableEngine('law-table') as any;
    engines.push(engine);
    engine.tableInfo = {
      id: 'law-table',
      game_variant: 'nlh',
      game_type: 'tournament',
      tournament_id: TID,
      max_players: 6,
    };
    const players = table.seats.map((seat) => ({
      seat,
      user_id: `u${seat}`,
      username: `u${seat}`,
      stack: 1000,
      bet: 0,
      totalInvested: 0,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    }));
    const live = engine.horseTournamentContext(players[0], players, table.dealer, 'nlh', {
      smallBlind: 10,
      bigBlind: 20,
      ante: 2,
      bigBlindAnte: false,
    }).tournament as Record<string, unknown>;
    // the live builder states schema 1 and a status whatever the feed said: a live decision never reads a bare stage
    expect(live.schemaVersion).toBe(1);
    expect(['complete', 'incomplete', 'warming', 'stale']).toContain(live.contextStatus);
    expect(live).not.toHaveProperty('status');
    // what the dealing layer stores for this moment
    const stage = captureHorsePublicTournamentStage(
      {
        tableId: 'law-table',
        handNumber: 1,
        gameVariant: 'nlh',
        isTournament: true,
        smallBlind: 10,
        bigBlind: 20,
        ante: 2,
        rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
      } as unknown as HandConfig,
      () => snap
    );
    const t = contextOf(
      replayed({
        dealerSeat: table.dealer,
        actorSeat: table.seats[0],
        bigBlind: 20,
        smallBlind: 10,
        ante: 2,
        anteType: 'per_player',
        seats: table.seats.map((seat) => [seat, 1000, 0, 0, 0, 0, 0]),
        tournamentStage: JSON.parse(JSON.stringify(stage)) as Stage,
      })
    );
    expect(refused(t)).toBe(refused(live));
    if (refused(live)) {
      expect(t.contextStatus).toBe(live.contextStatus);
      const local = (issues: unknown) =>
        (issues as string[]).filter((i) => /button|dealer_seat/.test(i));
      expect(local(t.contextIssues)).toEqual(local(live.contextIssues));
    } else {
      expect(live.contextStatus).toBe('complete');
      for (const flag of ['nearBubble', 'inMoney'] as const) expect(t[flag]).toBe(live[flag]);
    }
    // the satellite flag wherever the record holds one; a record that holds none leaves it absent, never false
    if (t.satellite !== undefined) expect(t.satellite).toBe(live.satellite);
    if (stage.status === 'captured' || 'provisional' in stage)
      expect(t.satellite).toBe(live.satellite);
  });
});

describe('C: the context a replayed decision read is named', () => {
  it('a captured stage alone is never named the complete context', () => {
    for (const d of FIXTURE.decisions) {
      const st = replayed(d.node);
      for (const pinned of ['no_record', 'none_recorded', 'block_missing'] as const)
        expect(['rebuilt_incomplete', 'stage_only']).toContain(
          replayTournamentContextUsed(st.gs, pinned)
        );
    }
    expect(replayTournamentContextUsed({}, 'no_record')).toBe('none');
  });
});
