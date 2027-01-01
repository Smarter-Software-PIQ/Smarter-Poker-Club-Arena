import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { carryForward } from './carryForward';
import { OWNER, migration, startOwnerAlertRoute, type OwnerAlertRoute } from './ownerAlertRoute';

/** What a money or game write runs when it raises or resolves an alert, as production held it on 2027-01-01. */
export const fixture = (name: string) =>
  readFileSync(resolve(__dirname, '../fixtures/alert-route-drill', name), 'utf8');
/** One statement of a migration, from its first words to the end mark after them. */
export const cut = (text: string, from: string, end: string) => {
  const at = text.indexOf(from);
  if (at < 0) throw new Error(`not in the migration: ${from}`);
  return text.slice(at, text.indexOf(end, at + from.length) + end.length);
};
/** The account the installed functions know as the owner. */
const DAN = '47965354-0e56-43ef-931c-ddaab82af765';
/** The intake that copies each alert and incident to the inbox, with its one later edit. */
const sourceIntake = () => {
  const text = migration('20260917062322_');
  const made = text.slice(
    text.indexOf('CREATE TABLE operational_source_intake.snapshots'),
    text.indexOf('CREATE FUNCTION operational_source_intake.record_engine(')
  );
  return `CREATE SCHEMA operational_source_intake; ${made}
    CREATE TRIGGER a00_operational_source_intake AFTER INSERT OR UPDATE ON public.financial_alerts
      FOR EACH ROW EXECUTE FUNCTION public.fn_capture_operational_source_event();
    CREATE TRIGGER a00_operational_source_intake AFTER INSERT OR UPDATE ON public.ca_drift_incidents
      FOR EACH ROW EXECUTE FUNCTION public.fn_capture_operational_source_event();`;
};

/** The owner alert route at 20261231203636 and everything that raises into it. */
export function startAlertWriters(name: string): OwnerAlertRoute {
  const db = startOwnerAlertRoute(name);
  try {
    db.sql(migration('20261231203636_'));
    db.sql(fixture('writer-stubs.sql'));
    db.sql(`${fixture('fn_ca_raise_drift_incident.8687f48f.sql')};`);
    // The whole path of a finding, as installed: what it pages and mirrors, and
    // the functions that write each row of it. Nothing that takes a lock is a
    // stand-in.
    db.sql(fixture('finding-chain.live-20270101.sql'));
    db.sql(`${fixture('fn_record_operational_alerts.sql')};`);
    db.sql(`${fixture('fn_ca_incident_notify.0abfd723.sql')};`);
    db.sql(`${fixture('fn_ca_financial_alert_to_incident.402fa9a8.sql')};`);
    db.sql(sourceIntake());
    db.sql(`CREATE TRIGGER trg_ca_financial_alert_incident AFTER INSERT ON public.financial_alerts
              FOR EACH ROW EXECUTE FUNCTION public.fn_ca_financial_alert_to_incident();
            CREATE TRIGGER zz_capture_owner_notification_destination BEFORE INSERT ON public.notifications
              FOR EACH ROW EXECUTE FUNCTION public.fn_capture_owner_notification_destination();
            UPDATE public.ca_incident_recipients SET user_id = '${DAN}' WHERE user_id = '${OWNER}';
            UPDATE public.clubs SET owner_id = '${DAN}' WHERE owner_id = '${OWNER}';`);
    db.sql(
      cut(
        migration('20261110000020_'),
        'CREATE FUNCTION smarter_private.reliability_trg_operational_alert_intake()',
        '$fn$;'
      ).replace(/\$fn\$/g, '$function$')
    );
    db.sql(`CREATE TRIGGER zzz_reliability_intake_insert AFTER INSERT ON public.operational_alert_events
              FOR EACH ROW EXECUTE FUNCTION smarter_private.reliability_trg_operational_alert_intake();`);
    db.sql(
      cut(
        migration('20261231021218_'),
        'CREATE FUNCTION smarter_private.ca_promo_sweep_error_is_heard()',
        '$function$;'
      )
    );
    db.sql(`CREATE TRIGGER ca_promo_sweep_error_is_heard_new AFTER INSERT ON public.ca_promo_profit_sweep_state
              FOR EACH ROW WHEN (NEW.last_error IS NOT NULL) EXECUTE FUNCTION smarter_private.ca_promo_sweep_error_is_heard();`);
    return db;
  } catch (error) {
    db.stop();
    throw error;
  }
}

/** What runs when an alert or its incident is resolved, and when a tournament day is held. */
export function installResolvers(db: OwnerAlertRoute) {
  const held = migration('20261225165344_');
  db.sql(
    cut(
      migration('20261118072500_'),
      'CREATE OR REPLACE FUNCTION public.fn_ca_alert_resolution_reaches_the_incident()',
      '$function$;'
    )
  );
  db.sql(
    cut(
      migration('20261224043100_'),
      'CREATE OR REPLACE FUNCTION public.fn_ca_incident_resolution_reaches_the_alerts()',
      'END $_$;'
    ).replace(/\$_\$/g, () => '$function$')
  );
  db.sql(`CREATE TRIGGER zz_ca_alert_resolution_reaches_the_incident AFTER UPDATE ON public.financial_alerts
            REFERENCING OLD TABLE AS ca_alert_resolution_old NEW TABLE AS ca_alert_resolution_new
            FOR EACH STATEMENT EXECUTE FUNCTION public.fn_ca_alert_resolution_reaches_the_incident();
          CREATE TRIGGER zz_ca_incident_resolution_reaches_the_alerts AFTER UPDATE OF status, closure_basis ON public.ca_drift_incidents
            FOR EACH ROW EXECUTE FUNCTION public.fn_ca_incident_resolution_reaches_the_alerts();
          CREATE TABLE public.tournament_stages (tournament_id uuid, stage_no integer, day_no integer, flight_label text);
          CREATE TABLE public.tournament_stage_transitions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, stage_no integer, kind text, facts jsonb, created_at timestamptz DEFAULT now());`);
  for (const fn of ['signal', 'trigger'])
    db.sql(
      cut(
        held,
        `CREATE OR REPLACE FUNCTION smarter_private.ca_tournament_day_held_${fn}(`,
        '$fn$;'
      ).replace(/\$fn\$/g, () => '$function$')
    );
  db.sql(`CREATE TRIGGER tournament_day_held_reaches_the_owner AFTER INSERT ON public.tournament_stage_transitions
            FOR EACH ROW WHEN (NEW.kind IN ('blocked', 'unblocked')) EXECUTE FUNCTION smarter_private.ca_tournament_day_held_trigger();`);
}

/** The hand delay watch, with a grade the test writes. */
export function installHandWatch(db: OwnerAlertRoute) {
  const cols = `graded boolean, hands integer, gap_p50_ms integer, owed_p50_ms integer, unintended_p50_ms integer, unintended_p95_ms integer, unintended_p99_ms integer,
    over_budget integer, budget_ms integer, after_bust integer, after_bust_over_budget integer, after_bust_unintended_p95_ms integer, after_seat_move integer,
    after_seat_move_over_budget integer, after_seat_move_unintended_p95_ms integer, after_bust_and_seat_move_over_budget integer, neither_unintended_p95_ms integer, unintended_max_ms integer`;
  db.sql(`CREATE TABLE public.ca_hand_gap_watch_history (window_end timestamptz, window_minutes integer, kind text, shape text, ${cols}, PRIMARY KEY (window_end, kind, shape));
    CREATE TABLE public.hand_gap_grade (window_end timestamptz, kind text, shape text, ${cols}, worst_hands jsonb);
    CREATE FUNCTION public.fn_ca_hand_gap_unintended_delay(p_end timestamptz, p_minutes integer) RETURNS TABLE (kind text, shape text, ${cols}, worst_hands jsonb)
      LANGUAGE sql AS $$ SELECT (jsonb_populate_record(g, '{}')).kind, g.shape, g.graded, g.hands, g.gap_p50_ms, g.owed_p50_ms, g.unintended_p50_ms, g.unintended_p95_ms, g.unintended_p99_ms,
        g.over_budget, g.budget_ms, g.after_bust, g.after_bust_over_budget, g.after_bust_unintended_p95_ms, g.after_seat_move, g.after_seat_move_over_budget,
        g.after_seat_move_unintended_p95_ms, g.after_bust_and_seat_move_over_budget, g.neither_unintended_p95_ms, g.unintended_max_ms, g.worst_hands
        FROM public.hand_gap_grade g WHERE g.window_end = p_end $$;
    ALTER TABLE public.hand_history ADD COLUMN id uuid DEFAULT gen_random_uuid(), ADD COLUMN table_id uuid, ADD COLUMN cadence jsonb, ADD COLUMN engine_build text;`);
  db.sql(`${fixture('fn_ca_hand_gap_watch.2a12d24e.sql')};`);
}

/** The checks money findings come from, and the installed sweep whose queries are read again. */
export function installMoneyChecks(db: OwnerAlertRoute) {
  db.sql(fixture('money-check-stubs.sql'));
  db.sql(
    cut(
      migration('20261231052454_'),
      'CREATE OR REPLACE FUNCTION public.fn_ca_conservation_sweep()',
      '$function$;'
    )
  );
}

/**
 * Goes on from 20270101062111 to the alert route production runs. The later files that bring tables and
 * functions of their own are installed whole, in order: their bodies alone call what would not be there.
 * Anything newer that rewrites a function of these files is then played on top.
 */
export function goOnToday(db: OwnerAlertRoute) {
  const whole = [
    '_a_money_alert_proves_itself_before_it_reaches_the_owner.sql',
    '_one_frozen_event_is_one_message.sql',
  ];
  installMoneyChecks(db);
  for (const file of whole) db.sql(migration(file));
  for (const file of [
    '_an_alert_never_holds_up_the_write_that_raised_it.sql',
    '_a_resolve_never_waits_and_a_slow_hand_is_limited_per_game.sql',
    whole[0],
  ])
    goOn(db, file, whole[1]);
}

/** Plays what migrations after `past` make of the functions of this file. */
export const goOn = (db: OwnerAlertRoute, file: string, past = file) =>
  carryForward({ play: (text) => db.one(text) }, file, () => true, past);
