/**
 * Test support for omahaPeoplePriorTurnCallIsPricedOverTwoStreets (PLO/NLH Strategy lane lead-25 worker plo28 2026-12-24):
 * real PLO4/PLO5 cash TURN decisions of a Horse facing a bet or a raise heads-up, from hands with a person dealt in
 * (2026-12-10 .. 2026-12-22) where the people-measured share left a per-hand note. Each line is the public state at the
 * decision, rebuilt from the hand's own action list and the decision's own public node (chips at the decision, never the
 * stored after-hand stack), the deciding Horse's OWN cards only (no other seat's cards), user ids replaced by seat names and
 * no record counts. The decision options are the live options the repo's HorseOmahaRaisedOwnBetRecord fixture carries for
 * the same game (the people-measured share on). Tags: turn.facing.<plo4|plo5>.<the live note of the share at that decision:
 * fold_to_call, call_to_call, call_to_fold, fold_to_all_in, or none>. Built by the lane's generator
 * (plo-lead16-01BNteGa/plo28: an/fix3.py).
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';

export interface PeoplePriorTurnNode {
  k: string;
  tag: string;
  /** what the Horse did in the hand */
  recorded: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
  opts: Record<string, unknown>;
  bettorSeat: number;
}

export function loadPeoplePriorTurnNodes(): PeoplePriorTurnNode[] {
  return gunzipSync(
    readFileSync(join(__dirname, 'HorseOmahaPeoplePriorTurnTwoStreet.states.ndjson.gz'))
  )
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as PeoplePriorTurnNode);
}
