/**
 * Test support for omahaRiverBetRaiseReplyReadsRaiseRate (PLO/NLH Strategy lane lead-25 worker leaks27 2026-12-23): real
 * PLO4/PLO5 cash river hands with a person dealt in (2026-09-20 .. 2026-12-23) where a Horse's first river wager was
 * raised once heads-up. Each line is the public state at the Horse's reply, rebuilt from the hand's own action list and its
 * first public node (chips before the hand, never the stored after-hand stack), the deciding Horse's OWN cards only (no
 * other seat's cards), user ids replaced by seat names and no record counts. The decision options are the live options
 * the repo's HorseOmahaRaisedOwnBetRecord fixture carries for the same game. Tags: river.raised.<small|bigger>.<part|whole>.
 * <plo4|plo5>: small = the Horse's wager was under 40% of the pot; whole = the call is the Horse's whole stack. Built by the
 * lane's generator (plo-lead16-01BNteGa/leaks27/dev/fixture.py).
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';

export interface RiverBetRaiseReplyNode {
  k: string;
  tag: string;
  /** what the Horse did in the hand */
  recorded: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
  opts: Record<string, unknown>;
  raiserSeat: number;
}

export function loadRiverBetRaiseReplyNodes(): RiverBetRaiseReplyNode[] {
  return gunzipSync(readFileSync(join(__dirname, 'HorseOmahaRiverBetRaiseReply.states.ndjson.gz')))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as RiverBetRaiseReplyNode);
}
