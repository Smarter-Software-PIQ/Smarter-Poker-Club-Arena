import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { installMoneyChecks } from './alertWriters';
import { carryForward, functionsIn } from './carryForward';
import { installMondayBooks } from './mondayClose';
import type { OwnerAlertRoute } from './ownerAlertRoute';
import { installPromoAudit } from './promoAuditRoute';

/**
 * Goes on from 20270101062111 to the alert route production runs.
 *
 * Every later migration that replaces a function of the route is found on disk and installed whole, in
 * order: as bodies alone they would call tables and functions that are not there. On January 1 this was
 * a list kept by hand, and the next alert migration turned other lanes red. One that cannot be installed
 * here (it also pins something this scratch server lacks) is played as bodies, and if those need more
 * than is here, the error says which file and why it was refused.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const START = [
  '_an_alert_never_holds_up_the_write_that_raised_it.sql',
  '_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql',
];
/** What the scratch server holds of the route before those: the file that gave it its limits. */
const BEFORE = '_owner_alerts_are_limited_per_game_and_tried_in_silence.sql';
/** Only these read tables of other lanes, which are put in place first. */
const NEEDS: [string, (db: OwnerAlertRoute) => void, ownProof?: true][] = [
  ['_a_money_alert_proves_itself_before_it_reaches_the_owner.sql', installMoneyChecks],
  ['_a_promo_leak_takes_the_one_door_to_the_owner.sql', installPromoAudit, true],
  ['_the_monday_close_is_judged_when_it_is_finished.sql', installMondayBooks, true],
];

/** `has` is the number of NEEDS the proof has installed itself. Returns the files it installed whole. */
export function goOnToday(db: OwnerAlertRoute, has = 0): string[] {
  const files = readdirSync(DIR).filter((file) => /^\d{14}_.*\.sql$/.test(file)).sort(); // prettier-ignore
  const read = (file: string) => readFileSync(resolve(DIR, file), 'utf8');
  const route = files.filter((file) => START.some((name) => file.endsWith(name)));
  if (route.length !== START.length) throw new Error('the files the alert route starts from moved');
  const before = files.find((file) => file.endsWith(BEFORE))!;
  const functions = new Set([before, ...route].flatMap((file) => functionsIn(read(file))));
  const installed = [...route];
  const refused: string[] = [];
  for (const file of files.slice(files.indexOf(route[1]) + 1)) {
    const at = NEEDS.findIndex(([name]) => file.endsWith(name));
    const own = functionsIn(read(file));
    if (at < 0 && !own.some((name) => functions.has(name))) continue;
    if (at < 0 || at >= has) {
      if (at >= 0) NEEDS[at][1](db);
      try {
        db.sql(read(file));
      } catch (e) {
        if (at >= 0) throw e;
        refused.push(`${file}: ${/ERROR: .*/.exec(String(e))?.[0] ?? String(e).slice(0, 300)}`);
        continue;
      }
    }
    installed.push(file);
    // The promo audit and the Monday close are here for what the route calls; their own proofs play them.
    if (NEEDS[at]?.[2]) continue;
    route.push(file);
    own.forEach((name) => functions.add(name));
  }
  try {
    for (const file of route) goOn(db, file, installed);
  } catch (e) {
    throw new Error(`${(e as Error).message}\nnot installed whole here:\n${refused.join('\n')}`);
  }
  return installed;
}

/** Plays what later migrations make of the functions of this file. */
export const goOn = (db: OwnerAlertRoute, file: string, installed: string[] = []) =>
  carryForward({ play: (text) => db.one(text) }, file, () => true, installed);
