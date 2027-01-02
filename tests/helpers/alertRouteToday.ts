import { installMoneyChecks } from './alertWriters';
import { carryForward } from './carryForward';
import { installMondayBooks } from './mondayClose';
import { migration, type OwnerAlertRoute } from './ownerAlertRoute';
import { installPromoAudit } from './promoAuditRoute';

/**
 * Goes on from 20270101062111 to the alert route production runs.
 *
 * Files that bring tables and functions of their own are installed whole, each after what it reads: as
 * bodies alone they would call what is not there. Everything newer that rewrites a function of these
 * files is then played on top, and one that needs its own file stops here and names what is missing.
 */
const FILES: [string, ((db: OwnerAlertRoute) => void)?][] = [
  ['_a_money_alert_proves_itself_before_it_reaches_the_owner.sql', installMoneyChecks],
  ['_a_promo_leak_takes_the_one_door_to_the_owner.sql', installPromoAudit],
  ['_the_monday_close_is_judged_when_it_is_finished.sql', installMondayBooks],
  ['_one_frozen_event_is_one_message.sql'],
  ['_a_closed_door_goes_at_once.sql'],
];

/** `has` is the number of FILES the proof has installed itself. */
export function goOnToday(db: OwnerAlertRoute, has = 0) {
  for (const [file, needs] of FILES.slice(has)) {
    needs?.(db);
    db.sql(migration(file));
  }
  const route = [
    '_an_alert_never_holds_up_the_write_that_raised_it.sql',
    '_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql',
    FILES[0][0],
    FILES[3][0],
    FILES[4][0],
  ];
  // The promo audit and the Monday close are here for what the route calls; their own proofs play them.
  for (const file of route) goOn(db, file, [...route, ...FILES.map(([name]) => name)]);
}

/** Plays what later migrations make of the functions of this file. */
export const goOn = (db: OwnerAlertRoute, file: string, installed: string[] = []) =>
  carryForward({ play: (text) => db.one(text) }, file, () => true, installed);
