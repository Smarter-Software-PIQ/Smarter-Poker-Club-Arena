/**
 * The nodes and the two switch states that the cost laws of omahaTurnCallAgainstAnAllInIsFinal measure:
 * aTurnCallAgainstAnAllInIsFinalIsFast (total cost) and aTurnCallAgainstAnAllInIsFinalHasNoSlowTail (each decision).
 * One list for both, so splitting the law on 2026-12-31 left neither with fewer decisions than before.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { omahaFacingBetEvSpot } from './HorseOmahaFacingBetEv.js';
import { PEOPLE_TABLES_LIVE_BASE } from './HorseOmahaPeopleTables.test-support.js';

export const BASE = Object.freeze({
  ...PEOPLE_TABLES_LIVE_BASE,
  omahaFacingBetPriorIsPeopleMeasured: false,
});
export const ON = Object.freeze({ ...BASE, omahaTurnCallAgainstAnAllInIsFinal: true });
type Node = { gs: any; player: any };
const load = (f: string, every = 1): Node[] =>
  gunzipSync(readFileSync(join(__dirname, `${f}.states.ndjson.gz`)))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Node)
    .filter(
      (n, i) =>
        i % every === 0 && ['plo4', 'plo5'].includes(String(n.gs.gameVariant ?? '').toLowerCase())
    );
export const REAL: Node[] = [
  ...load('HorseOmahaBluffRollIsPriced'),
  ...load('HorseOmahaPeopleRaiseFold'),
  ...load('HorseOptionTailCost'),
  ...load('HorseOmahaFacingBetPriced', 4),
];
/** The same real turn nodes with the bettor all in (heads-up after him): the spots the option acts on. */
export const ALL_IN: Node[] = REAL.flatMap((n) => {
  if (String(n.gs.stage) !== 'turn') return [];
  const s = omahaFacingBetEvSpot(n.player, n.gs);
  if (!s || s.final) return [];
  const others = (n.gs.players ?? []).filter(
    (p: any) => p.seat !== n.player.seat && !p.is_folded && !p.is_sitting_out
  );
  if (others.length !== 1) return [];
  const gs = structuredClone(n.gs);
  for (const p of gs.players)
    if (p.seat === s.bettorSeat) Object.assign(p, { stack: 0, is_all_in: true });
  return [{ gs, player: structuredClone(n.player) }];
});
export const NODES = [...REAL, ...ALL_IN];
