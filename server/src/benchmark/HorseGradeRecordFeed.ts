/**
 * THE ONE OPPONENT RECORD IN THE GRADING HARNESS (2026-12-05, lane SEATJOIN stage 2, bar SJ6). Test support only: no
 * production caller, no engine behaviour change.
 *
 * HorseGradeHarness had no record seam: its worlds own a HorseMind sandbox, bet-read stores and a public street record,
 * but nothing played the role of OpponentHudStore's one record per player, so a grade could not show what a Horse
 * decides when it reads a player from his record (opponentRecordIsOnePerPlayer). This is that seam:
 *  - GradeRecordBook: per player, his three family rows (OpponentRecordSections), the store's 'ready' cache.
 *  - applyGradeRecordHand: one completed hand into every seat's row through the PRODUCTION writer functions, in the
 *    order applyHudHand runs them (recordHandIncrements + applyRecordHand, recordBetRowsOfHand +
 *    applyRecordBetRows, recordStyleOfHand + applyRecordStyle). Public actions, the showdown reveal and the shown hand
 *    names only (bar SJ16): a hand ended by folds reveals nothing; a mucked seat reveals nothing.
 *  - gradeRecordPacket: the decision field OpponentHudStore.recordPacketFor builds (opponentRecordRead,
 *    recordBetRowsForRead, recordStyleForRead per opponent, the hero excluded, sorted ids), installed by
 *    gradeRecordObserver's beforeDecision exactly where the decision worker installs request.opponentRecord.
 * An arm without the option installs nothing (clearDecisionRecord): the engine then reads as main does.
 */
import type { Card } from '../types.js';
import {
  applyRecordBetRows,
  applyRecordHand,
  applyRecordStyle,
  emptyRecordSections,
  recordBetRowsForRead,
  recordHandIncrements,
  recordSizeOf,
  recordStyleForRead,
  recordStyleOfHand,
  type OpponentRecordSections,
  type RecordMode,
  type RecordSpeed,
} from '../engine/opponentRecord/OpponentRecordSections.js';
import { recordBetRowsOfHand, type RecordBetRows } from '../engine/opponentRecord/RecordBetRead.js';
import {
  opponentRecordRead,
  type OpponentRecordPacket,
  type OpponentRecordRead,
  type RecordReadContext,
} from '../engine/opponentRecord/OpponentRecordRead.js';
import { OPPONENT_RECORD_CONSTANTS } from '../engine/opponentRecord/OpponentRecordConstants.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
} from '../engine/opponentRecord/OpponentRecordDecision.js';
import {
  familyForVariant,
  hudIdPrefix,
  type HudFamily,
} from '../engine/opponentHud/OpponentHudProfile.js';
import type { RecordStyleRead } from '../engine/opponentRecord/OpponentRecordSections.js';
import type { LeagueHandObserver } from './HorseLeague.js';

export type GradeRecordRows = Partial<Record<HudFamily, OpponentRecordSections>>;
/** per player (lower-case id): his family rows */
export type GradeRecordBook = Map<string, GradeRecordRows>;

export const newGradeRecordBook = (): GradeRecordBook => new Map();
export const cloneGradeRecordBook = (b: GradeRecordBook): GradeRecordBook => structuredClone(b);

export interface GradeRecordHand {
  id: string;
  at: number;
  variant: string;
  dealt: number;
  mode: RecordMode;
  speed: RecordSpeed;
  actions: Array<{
    userId: string;
    action: string;
    amount: number;
    stage: string;
    publicNode: { pot: number; toCall: number };
  }>;
  board: Card[];
  /** every seat still in at a showdown: mucked false = its cards were shown */
  showdown: Array<{ user_id: string; mucked: boolean; handName: string | null }>;
  /** the shown seats' cards (the hand's showdown reveal) */
  reveal: Record<string, Card[]>;
}

/** One completed hand into every seat's row, with the production writer's functions in applyHudHand's order. */
export function applyGradeRecordHand(book: GradeRecordBook, hand: GradeRecordHand): void {
  const family = familyForVariant(hand.variant);
  if (!family) return;
  const ctx = { mode: hand.mode, size: recordSizeOf(hand.dealt), speed: hand.speed };
  const rowOf = (u: string): OpponentRecordSections => {
    const rows = book.get(u) ?? {};
    book.set(u, rows);
    return (rows[family] ??= emptyRecordSections());
  };
  const prefix = hudIdPrefix(hand.id);
  const incs = recordHandIncrements(
    hand.actions.map((a) => ({
      userId: a.userId,
      stage: a.stage,
      action: a.action,
      amount: a.amount,
    }))
  );
  for (const [u, inc] of incs) applyRecordHand(rowOf(u.toLowerCase()), ctx, hand.at, prefix, inc);
  // the bet-read rows exactly as handRecordFromRow derives rec.br from the stored hand row (cash only)
  const br =
    hand.mode === 'cash'
      ? recordBetRowsOfHand({
          id: hand.id,
          game_variant: hand.variant,
          actions: hand.actions,
          community_cards: hand.board,
          showdown: hand.showdown.map((s) => ({ user_id: s.user_id, mucked: s.mucked })),
          showdown_reveal: hand.reveal,
          public_memory_domain: { speed: hand.speed },
        })
      : null;
  if (br) for (const [u, rows] of Object.entries(br)) applyRecordBetRows(rowOf(u), rows);
  const sty = recordStyleOfHand(
    hand.actions,
    hand.showdown.map((s) => ({ userId: s.user_id, mucked: s.mucked, handName: s.handName }))
  );
  const users = new Set([...sty.agg.keys(), ...sty.river.keys()]);
  for (const u of [...users].sort())
    applyRecordStyle(rowOf(u), ctx, sty.agg.get(u), sty.river.get(u));
}

/** The decision field for one Horse decision: OpponentHudStore.recordPacketFor over the book (every row 'ready'). */
export function gradeRecordPacket(
  book: GradeRecordBook,
  ctx: RecordReadContext,
  heroId: string,
  opponentIds: readonly string[]
): OpponentRecordPacket {
  const opponents: Record<string, OpponentRecordRead | null> = {};
  const bet: Record<string, RecordBetRows | null> = {};
  const sty: Record<string, RecordStyleRead> = {};
  for (const u of [...new Set(opponentIds)].filter((x) => x !== heroId).sort()) {
    const rows = book.get(u.toLowerCase());
    if (!rows) {
      // a player with no row at all: the store would hold an empty ready row (people), never cold here
      opponents[u] = opponentRecordRead({}, ctx, OPPONENT_RECORD_CONSTANTS);
      bet[u] = null;
      sty[u] = recordStyleForRead({}, ctx, OPPONENT_RECORD_CONSTANTS);
      continue;
    }
    opponents[u] = opponentRecordRead(rows, ctx, OPPONENT_RECORD_CONSTANTS);
    bet[u] = recordBetRowsForRead(rows[ctx.family as HudFamily], ctx.family);
    sty[u] = recordStyleForRead(rows, ctx, OPPONENT_RECORD_CONSTANTS);
  }
  return { v: 1, ctx, constants: OPPONENT_RECORD_CONSTANTS.version, opponents, bet, sty };
}

export interface GradeRecordTable {
  variant: string;
  seats: number;
  mode: RecordMode;
  speed: RecordSpeed;
}

/**
 * The observer of one hand: before every Horse decision installs the acting seat's record field (arm with the
 * option) or clears it (arm without); after the hand, if `learn`, writes the hand into the book.
 */
export function gradeRecordObserver(input: {
  book: GradeRecordBook;
  table: GradeRecordTable;
  install: boolean;
  learn: boolean;
  handId: string;
  at: number;
  uidOf: (seatIdx: number) => string;
  isScripted: (seatIdx: number) => boolean;
}): LeagueHandObserver {
  const { book, table, uidOf } = input;
  const family = familyForVariant(table.variant);
  const ids = Array.from({ length: table.seats }, (_, i) => uidOf(i));
  const ctx: RecordReadContext | null = family
    ? { family, mode: table.mode, size: recordSizeOf(table.seats), speed: table.speed }
    : null;
  const actions: GradeRecordHand['actions'] = [];
  return {
    beforeDecision: (e) => {
      if (!input.install || !ctx || input.isScripted(e.seatIdx)) {
        clearDecisionRecord();
        return;
      }
      installDecisionRecord(gradeRecordPacket(book, ctx, uidOf(e.seatIdx), ids));
    },
    onAction: (e) => {
      actions.push({
        userId: uidOf(e.seatIdx),
        action: e.action,
        amount: e.amount,
        stage: e.stage,
        publicNode: { pot: e.pot, toCall: e.toCall },
      });
    },
    onEnd: (e) => {
      clearDecisionRecord();
      if (!input.learn) return;
      const names = new Map(e.shown.map((s) => [s.seatIdx, s.handName]));
      const showdown: GradeRecordHand['showdown'] = [];
      const reveal: Record<string, Card[]> = {};
      if (!e.endedByFolds)
        e.folded.forEach((f, i) => {
          if (f) return;
          showdown.push({ user_id: uidOf(i), mucked: false, handName: names.get(i) ?? null });
          reveal[uidOf(i)] = e.cards[i]!;
        });
      applyGradeRecordHand(book, {
        id: input.handId,
        at: input.at,
        variant: table.variant,
        dealt: table.seats,
        mode: table.mode,
        speed: table.speed,
        actions,
        board: e.board,
        showdown,
        reveal,
      });
    },
  };
}

/** Two observers as one (the world's own and the record's), each event to both in order. */
export function bothObservers(a: LeagueHandObserver, b: LeagueHandObserver): LeagueHandObserver {
  return {
    beforeDecision: (e) => {
      a.beforeDecision?.(e);
      b.beforeDecision?.(e);
    },
    onAction: (e) => {
      a.onAction?.(e);
      b.onAction?.(e);
    },
    onEnd: (e) => {
      a.onEnd?.(e);
      b.onEnd?.(e);
    },
  };
}
