/**
 * THE HANDS THE BOOT REBUILD LEAVES OUT (option opponentMemoryCountsEveryHand, default OFF; PLO/NLH strategy lane lead-24
 * worker adapt26, 2026-12-22; docs/horse-option-authority.d/opponentMemoryCountsEveryHand.md).
 *
 * The boot rebuild (HorseExploitHydrator) reads only hands a person was dealt into. That is harmless for the reads that
 * are null for a Horse, and wrong for two that are not: what a player's No Limit Hold'em cash bets were shown to be
 * (HorseHoldemBetRead) and the reference his raise rate is compared with (the style read). Here the other hands are read,
 * ONLY WHILE THE OPTION IS ON (EveryHandMemoryArming):
 *  - bets: the hands of the rebuild's own 72 hours that reached the turn (the record holds nothing about the others);
 *  - reference: the newest hands of any game.
 * Both walk idx_hand_history_horse_only_created_id newest first, one page at a time, off the decision path, inside one
 * time budget; what was read by then is used and the stop is counted. Nothing is written, nothing throws. Public rows
 * only: the action log, the board, the showdown list and the holdings revealed at that showdown.
 */
import { supabase } from './supabase.js';
import { POSTGREST_PAGE } from './supabase/pagination.js';
import { reportError } from './errorReporter.js';
import { noteFire } from '../engine/BrainTelemetry.js';
import { HorseMind } from '../engine/HorseMind.js';
import type { MemorySize } from '../engine/HorseOpponentMemory.js';
import { postflopAggressionIncrements } from '../engine/HorseOpponentStyle.js';
import {
  HOLDEM_BET_READ_EVERY_HAND_MAX_HANDS,
  holdemBetReadEveryHandBuilder,
  type HoldemBetReadHand,
} from '../engine/HorseHoldemBetRead.js';
import {
  betReadHandOfRow,
  EXPLOIT_HYDRATION_WINDOW_HOURS,
  exploitHydrationSinceMs,
  styleEvidenceHandOfRow,
  type HumanHandRow,
} from './HorseExploitHydrator.js';

export const EVERY_HAND_REFERENCE_MAX_HANDS = 12_000;
/** Both reads together stop here. */
export const EVERY_HAND_BOOT_BUDGET_MS = 60_000;
/** Hands learned between two turns of the event loop (an arming after READY shares the thread with decisions). */
const LEARN_SLICE = 25;
/** Failed page reads asked again, per read, and the pause before each. */
const QUERY_RETRIES = 3;
const QUERY_RETRY_MS = 250;
const WINDOW_MS = EXPLOIT_HYDRATION_WINDOW_HOURS * 3_600_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BET_COLUMNS =
  'id, created_at, table_id, hand_number, tournament_id, game_variant, actions, showdown, public_memory_domain, hole_cards, community_cards, community_cards2, bomb_pot';
const REFERENCE_COLUMNS =
  'id, created_at, table_id, hand_number, tournament_id, game_variant, players, actions, big_blind, showdown, horse_exploit_dealt_count, public_memory_domain, community_cards2';

export type EveryHandRead = 'bets' | 'reference';
export interface EveryHandReadOutcome {
  rows: number;
  pages: number;
  learned: number;
  stopped: null | 'budget' | 'query' | 'page' | 'cap';
}
export interface EveryHandBootOutcome {
  bets: EveryHandReadOutcome;
  reference: EveryHandReadOutcome;
  ms: number;
}

async function readPages(
  which: EveryHandRead,
  window: { sinceMs: number; throughMs: number },
  maxRows: number,
  overBudget: () => boolean,
  learn: (row: HumanHandRow) => boolean
): Promise<EveryHandReadOutcome> {
  const out: EveryHandReadOutcome = { rows: 0, pages: 0, learned: 0, stopped: null };
  let cursor: { created_at: string; id: string } | null = null;
  let failures = 0;
  try {
    for (;;) {
      if (out.rows >= maxRows) {
        out.stopped = 'cap';
        break;
      }
      if (overBudget()) {
        out.stopped = 'budget';
        break;
      }
      const want = Math.min(POSTGREST_PAGE, maxRows - out.rows);
      let q = supabase
        .from('hand_history')
        .select(which === 'bets' ? BET_COLUMNS : REFERENCE_COLUMNS)
        .is('has_human', false)
        .gt('created_at', new Date(window.sinceMs).toISOString())
        .lte('created_at', new Date(window.throughMs).toISOString());
      if (which === 'bets')
        q = q
          .eq('game_variant', 'nlh')
          .is('tournament_id', null)
          .not('community_cards->>3', 'is', null);
      if (cursor)
        q = q.or(
          `created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`
        );
      const { data, error } = await q
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(want);
      if (error && ++failures <= QUERY_RETRIES && !overBudget()) {
        // a read, so asking again is safe; without it one refused page leaves the worker short until the next boot
        await new Promise<void>((r) => setTimeout(r, QUERY_RETRY_MS));
        continue;
      }
      if (error) {
        out.stopped = 'query';
        reportError(
          new Error((error as { message?: string }).message || 'every-hand boot query failed'),
          `HorseEveryHandBoot.${which}.query`
        );
        break;
      }
      const got = (Array.isArray(data) ? data : []) as unknown as HumanHandRow[];
      let last: { created_at: string; id: string } | null = cursor;
      let ordered = got.length <= want;
      for (const row of got) {
        if (
          !row ||
          typeof row.id !== 'string' ||
          !UUID.test(row.id) ||
          typeof row.created_at !== 'string' ||
          !Number.isFinite(Date.parse(row.created_at)) ||
          (last &&
            (row.created_at > last.created_at ||
              (row.created_at === last.created_at && row.id >= last.id)))
        ) {
          ordered = false;
          break;
        }
        last = { created_at: row.created_at, id: row.id };
      }
      if (!ordered) {
        out.stopped = 'page';
        reportError(
          new Error('every-hand boot page identity or ordering invalid'),
          `HorseEveryHandBoot.${which}.page`
        );
        break;
      }
      out.pages++;
      out.rows += got.length;
      for (let i = 0; i < got.length; i++) {
        if (i > 0 && i % LEARN_SLICE === 0) await new Promise<void>((r) => setImmediate(r));
        try {
          if (learn(got[i]!)) out.learned++;
        } catch {
          // one malformed row never stops the read
        }
      }
      if (got.length < want) break;
      cursor = last;
    }
  } catch (err) {
    out.stopped = 'query';
    reportError(err, `HorseEveryHandBoot.${which}`);
  }
  return out;
}

/** File one row into the style reference of the hands with no person (HorseMind). Exported for the law. */
export function learnReferenceRow(row: HumanHandRow): boolean {
  const hand = styleEvidenceHandOfRow(row, false);
  if (!hand) return false;
  // opponentRaiseReferenceCountsEverySeat: the same hand, every seat
  HorseMind.learnEverySeatReference(
    hand.handKey,
    postflopAggressionIncrements(hand.actions as never),
    typeof row.game_variant === 'string' ? row.game_variant : null,
    hand.mode === 'tournament' ? 'tournament' : 'cash',
    String(hand.scope).split(':')[1] as MemorySize,
    hand.speed === 'lightning'
  );
  return HorseMind.learnEveryHandStyleReference(
    hand.handKey,
    hand.actions as never,
    typeof row.game_variant === 'string' ? row.game_variant : null,
    hand.mode === 'tournament' ? 'tournament' : 'cash',
    String(hand.scope).split(':')[1] as MemorySize,
    hand.speed === 'lightning'
  );
}

/**
 * Both reads, bets first. The bets' window ends where the boot rebuild's ended: a live worker has learned every hand
 * since, so no hand is counted twice and none is missed whenever the option is switched on.
 */
export async function loadEveryHandMemory(
  nowMs: number = Date.now(),
  budgetMs: number = EVERY_HAND_BOOT_BUDGET_MS,
  clock: () => number = Date.now
): Promise<EveryHandBootOutcome> {
  const started = clock();
  const overBudget = (): boolean => clock() - started >= budgetMs;
  const sinceMs = exploitHydrationSinceMs() ?? nowMs - WINDOW_MS;
  const window = { sinceMs, throughMs: sinceMs + WINDOW_MS };
  const builder = holdemBetReadEveryHandBuilder(window);
  const bets = await readPages(
    'bets',
    window,
    HOLDEM_BET_READ_EVERY_HAND_MAX_HANDS,
    overBudget,
    (row) => {
      const hand: HoldemBetReadHand | null = betReadHandOfRow(row);
      return hand !== null && builder.add([hand]) === 1;
    }
  );
  // Rows read before a stop are the newest ones, and they are true: they are used.
  if (builder.commit() === null) noteFire('opponent_memory_every_hand_store_replaced');
  const reference = await readPages(
    'reference',
    { sinceMs: nowMs - WINDOW_MS, throughMs: nowMs },
    EVERY_HAND_REFERENCE_MAX_HANDS,
    overBudget,
    learnReferenceRow
  );
  // the reference is a sample of the newest hands by design: reaching its cap is its normal end
  if (reference.stopped === 'cap') reference.stopped = null;
  const ms = clock() - started;
  for (const r of [bets, reference])
    if (r.stopped) noteFire(`opponent_memory_every_hand_boot_stopped_${r.stopped}`);
  if (!bets.stopped && !reference.stopped) noteFire('opponent_memory_every_hand_boot_loaded');
  console.log(
    `[HorseMind] Every-hand memory: bets ${bets.learned} of ${bets.rows} rows in ${bets.pages} pages` +
      `${bets.stopped ? ` (stopped: ${bets.stopped})` : ''}, reference ${reference.learned} of ${reference.rows} rows in ` +
      `${reference.pages} pages${reference.stopped ? ` (stopped: ${reference.stopped})` : ''}, ${Math.round(ms)} ms`
  );
  return { bets, reference, ms };
}
