/**
 * THE EVERY-HAND BOOT RECORD, THE ROW AND ITS HAND (omahaBettorRecordCoversRaisesAndEveryHand, default OFF; PLO lead-20
 * worker plo-horsebettor 2026-12-13; docs/horse-option-authority.d/omahaBettorRecordCoversRaisesAndEveryHand.md).
 *
 * The per-bettor bet record (HorseOmahaBetRead) is rebuilt at boot from the hands of the last 72 h that the boot read
 * loads. The graded build (#13365) also loaded, one game at a time, the hands of that same window the boot read did not
 * load (one keyset page function) and learned them into the every-hand layer (HorseOmahaBetRead.omahaBetReadEveryHandBuilder).
 * That load and its database function are NOT in this landing (tools20, 2026-12-13): nothing loads the layer, so the option
 * falls back to the boot read's record. This module is the pure part, kept for the replay and a later load: the page row as the database returns
 * it (public fields only: the action log in a compact form, the board, the showdown list and the holdings revealed at
 * that showdown) and the hand the learner receives, built exactly as the boot read builds its own
 * (HorseExploitHydrator.betReadHandOfRow: the same hand key, so a hand the recent store holds is never learned twice).
 * Only hands that reached the turn are paged: the option reads turn and river cells, and a hand that ended on the flop
 * adds nothing to them. No identity, no draw, no clock.
 */
import type { OmahaBetReadAction, OmahaBetReadHand } from './HorseOmahaBetRead.js';
import { publicMemoryDomainIsValid } from './HorsePublicMemoryDomain.js';

/** One page row of public.fn_horse_bet_record_other_hands_page. */
export interface BettorRecordEveryHandRow {
  id: string;
  created_at: string;
  table_id: string | null;
  hand_number: number | string | null;
  public_memory_domain: unknown;
  community_cards: unknown;
  showdown: unknown;
  hole_cards: unknown;
  /** seat -> user id of the players dealt in */
  seats: unknown;
  /** the action log, one array per action: [seat, action, amount, stage, origin, pot before, to call] */
  actions: unknown;
}

/** Rows per page read. */
export const BETTOR_RECORD_EVERY_HAND_PAGE_ROWS = 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether a page row carries the identity and order fields a keyset page needs. */
export function bettorRecordEveryHandRowIsValid(row: unknown): row is BettorRecordEveryHandRow {
  const r = row as BettorRecordEveryHandRow | null;
  return (
    !!r &&
    typeof r.id === 'string' &&
    UUID.test(r.id) &&
    typeof r.created_at === 'string' &&
    Number.isFinite(Date.parse(r.created_at))
  );
}

/**
 * The hand the learner receives from one page row of `game` (null: no usable action log). The hand key is the boot
 * read's and the live learner's (`${table_id}:${hand_number}`, else the row id); the hand's time is its created_at.
 */
export function bettorRecordEveryHandOf(
  row: BettorRecordEveryHandRow,
  game: string
): OmahaBetReadHand | null {
  if (!bettorRecordEveryHandRowIsValid(row) || !Array.isArray(row.actions)) return null;
  const seats =
    row.seats && typeof row.seats === 'object' && !Array.isArray(row.seats)
      ? (row.seats as Record<string, unknown>)
      : {};
  const actions: OmahaBetReadAction[] = [];
  for (const a of row.actions as unknown[]) {
    if (!Array.isArray(a) || typeof a[1] !== 'string' || typeof a[3] !== 'string') continue;
    const uid = seats[String(a[0])];
    const amount = typeof a[2] === 'number' && Number.isFinite(a[2]) ? a[2] : null;
    const pot = typeof a[5] === 'number' && Number.isFinite(a[5]) ? a[5] : undefined;
    const toCall = typeof a[6] === 'number' && Number.isFinite(a[6]) ? a[6] : undefined;
    actions.push({
      ...(typeof uid === 'string' && uid ? { userId: uid } : {}),
      action: a[1],
      amount,
      stage: a[3],
      ...(typeof a[4] === 'string' ? { origin: a[4] } : {}),
      ...(pot !== undefined || toCall !== undefined
        ? {
            publicNode: {
              ...(pot !== undefined ? { pot } : {}),
              ...(toCall !== undefined ? { toCall } : {}),
            },
          }
        : {}),
    });
  }
  if (actions.length === 0) return null;
  const handNumber =
    typeof row.hand_number === 'number'
      ? row.hand_number
      : typeof row.hand_number === 'string' && row.hand_number.trim() !== ''
        ? Number(row.hand_number)
        : NaN;
  const handKey =
    typeof row.table_id === 'string' && row.table_id.length > 0 && Number.isFinite(handNumber)
      ? `${row.table_id}:${handNumber}`
      : row.id;
  const shown =
    row.hole_cards && typeof row.hole_cards === 'object' && !Array.isArray(row.hole_cards)
      ? new Map(Object.entries(row.hole_cards as Record<string, unknown[]>))
      : new Map<string, unknown[]>();
  return {
    handKey,
    variant: game,
    mode: 'cash',
    actions,
    board: Array.isArray(row.community_cards) ? row.community_cards : null,
    shown,
    showdown: Array.isArray(row.showdown) ? (row.showdown as never) : null,
    bombPot: false,
    boardCount: 1,
    speed: publicMemoryDomainIsValid(row.public_memory_domain)
      ? row.public_memory_domain.speed
      : null,
    handTimestampMs: Date.parse(row.created_at),
  };
}
