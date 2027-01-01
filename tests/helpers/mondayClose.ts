import { migration, type OwnerAlertRoute } from './ownerAlertRoute';
import { installNewest } from './newestFunctionText';
import { startPromoAudit } from './promoAuditRoute';

/**
 * The Monday close check on the owner alert route, with the books it reads cut to the columns
 * it uses, and the week of December 21 to 27, 2026 as its stored rows have it.
 */
export const MONDAY_CLOSE = '20270101190500';
export const UNION = 'fade0000-0000-0000-0000-000000000001';
export const DAN = '47965354-0e56-43ef-931c-ddaab82af765';
const WEEK_END = '2026-12-28 08:00:00+00';
const clubs = [
  ['2a1132b9-5ba2-42e6-9f01-30a7fcffebe3', 'Deep Stack Society', 136787.5, 123108.74],
  ['a0000000-0000-0000-0000-000000000001', 'The Felt Society', 151939.69, 136745.71],
  ['a41434bb-8d0c-400a-8f0d-e8b3d65afed4', 'KINGS CLUB', 2660.08, 2394.06],
  ['946747c6-b991-4220-b0cb-effbea46ecd2', 'Club Savage', 0, 0],
] as const;

export function startMondayClose(name: string): OwnerAlertRoute {
  const db = startPromoAudit(name);
  try {
    db.sql(migration('_a_promo_leak_takes_the_one_door_to_the_owner.sql'));
    installMondayBooks(db);
    return db;
  } catch (error) {
    db.stop();
    throw error;
  }
}

/** The books the close check reads, and the check as it was before 20270101190500. */
export function installMondayBooks(db: OwnerAlertRoute) {
  db.sql(`INSERT INTO public.unions (id, owner_id, name) VALUES ('${UNION}', '${DAN}', 'Midway Union');
      CREATE TABLE public.union_clubs (union_id uuid, club_id uuid);
      CREATE TABLE public.union_accounting_runs (union_id uuid, scope_kind text, scope_id uuid, period_start timestamptz, period_end timestamptz, status text, attempts integer, started_at timestamptz DEFAULT now());
      CREATE TABLE public.union_settlement_rounds (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), union_id uuid, period_end timestamptz, round_no integer, payees integer, amount numeric, detail jsonb DEFAULT '{}', executed_at timestamptz DEFAULT now());
      CREATE TABLE public.rakeback_periods (id uuid, user_id uuid, club_id uuid, period_start date, rakeback_amount numeric, status text, deferred_reason text);
      CREATE TABLE public.rakeback_period_payouts (id uuid, rakeback_period_id uuid, payout_amount numeric, status text, created_at timestamptz DEFAULT now());
      CREATE TABLE public.agent_commission_settlements (club_id uuid, user_id uuid, union_id uuid, period_start timestamptz, period_end timestamptz, amount numeric);
      CREATE TABLE public.chip_ledger (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), category text, from_type text, to_type text, to_entity_id uuid, club_id uuid, amount numeric, status text DEFAULT 'posted', metadata jsonb DEFAULT '{}', created_at timestamptz);
      CREATE TABLE public.settlement_invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, invoice_type text, from_entity_type text, to_entity_type text, gross_amount numeric, net_amount numeric,
        breakdown jsonb, status text, message_sent boolean, invoice_number text, created_at timestamptz DEFAULT now());
      CREATE TABLE public.accounting_invoice_deliveries (invoice_id uuid, recipient_id uuid);
      CREATE TABLE smarter_private.weekly_club_rakeback_documents (union_id uuid, period_end timestamptz, club_id uuid, fees numeric, rakeback numeric);
      CREATE TABLE smarter_private.weekly_close_checks (period_end timestamptz, union_id uuid, part text, first_checked_at timestamptz DEFAULT clock_timestamp(), checked_at timestamptz DEFAULT clock_timestamp(),
        all_match boolean, counts jsonb, findings jsonb, findings_signature text, flagged_at timestamptz, messaged_at timestamptz, resolved_at timestamptz, PRIMARY KEY (period_end, union_id, part),
        CONSTRAINT weekly_close_checks_part_check CHECK (part = ANY (ARRAY['payouts', 'square_ups', 'square_up_delivery', 'agent_statements'])));
      CREATE TABLE smarter_private.weekly_settlement_summaries (period_end timestamptz, union_id uuid, recipient_id uuid, conversation_id uuid, message_id uuid, notification_id uuid, body text);
      CREATE FUNCTION smarter_private.weekly_settlement_summary_body(uuid, uuid, timestamptz) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
      CREATE FUNCTION smarter_private.weekly_close_check_agent_statements(uuid, timestamptz) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"ready": true, "all_match": true, "findings": []}'::jsonb $$;
      -- What it posted to him: his bell, and the Messenger post behind it.
      CREATE FUNCTION smarter_private.weekly_close_post(p_recipient uuid, text, p_kind text, p_title text, p_text text, p_meta jsonb) RETURNS jsonb LANGUAGE sql AS $$
        INSERT INTO public.notifications (user_id, type, title, message, data) VALUES ($1, $3, $4, $5, $6) RETURNING '{"sent": true}'::jsonb $$;`);
  db.sql(
    clubs
      .map(
        ([id, club]) => `INSERT INTO public.clubs VALUES ('${id}', '${club}', '${DAN}', NULL);
          INSERT INTO public.union_clubs VALUES ('${UNION}', '${id}');`
      )
      .join('\n')
  );
  // The clock of a union week, as installed: it ends Monday midnight Pacific and runs at 4 AM Central.
  db.sql(`CREATE FUNCTION public.fn_union_week_start(p_at timestamptz DEFAULT now()) RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $$
        SELECT date_trunc('week', (p_at AT TIME ZONE 'America/Los_Angeles')) AT TIME ZONE 'America/Los_Angeles' $$;
      CREATE FUNCTION public.fn_union_accounting_run_at(p_period_end timestamptz) RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $$
        SELECT (((p_period_end AT TIME ZONE 'America/Chicago')::date + time '04:00') AT TIME ZONE 'America/Chicago') $$;`);
  for (const fn of [
    'weekly_close_figure',
    'weekly_close_week_label',
    'weekly_square_up_delivery_check',
    'weekly_close_check_payouts',
    'weekly_close_check_square_ups',
    'weekly_close_record',
    'weekly_close_tick',
    'fn_weekly_close_check_ran',
  ])
    db.sql(installNewest(fn, MONDAY_CLOSE));
}

/** What happened that Monday, step by step, at the times its rows carry (UTC). */
export const monday = (db: OwnerAlertRoute) => ({
  /** 10:06 to 10:26: clubs, agents and players are paid. */
  paid: () =>
    db.sql(`INSERT INTO public.union_accounting_runs (union_id, scope_kind, scope_id, period_start, period_end, status, attempts) VALUES ('${UNION}', 'union', '${UNION}', '2026-12-21 08:00+00', '${WEEK_END}', 'running', 9);
      INSERT INTO public.union_settlement_rounds (union_id, period_end, round_no, payees, amount, detail) VALUES
        ('${UNION}', '${WEEK_END}', 1, 3, 262248.51, '{"period_rake": 291387.27, "union_retained": 29138.76}'), ('${UNION}', '${WEEK_END}', 2, 0, 0, '{}'), ('${UNION}', '${WEEK_END}', 3, 0, 0, '{}');
      ${clubs
        .filter(([, , , back]) => back > 0)
        .map(
          ([id, , , back]) =>
            `INSERT INTO public.chip_ledger (category, to_type, to_entity_id, amount, metadata, created_at) VALUES ('rakeback', 'club_treasury', '${id}', ${back}, '{"period_end": "${WEEK_END}"}', '2026-12-28 10:06+00');`
        )
        .join('\n')}`),
  /** 10:38:00: the four club rakeback documents are delivered. */
  documents: () =>
    db.sql(
      clubs
        .map(
          ([id, , fees, back]) =>
            `INSERT INTO smarter_private.weekly_club_rakeback_documents VALUES ('${UNION}', '${WEEK_END}', '${id}', ${fees}, ${back});`
        )
        .join('\n')
    ),
  /** 14:16: the square-ups are issued and delivered. 14:17: the run is complete. */
  finished: () =>
    db.sql(`INSERT INTO public.union_settlement_rounds (union_id, period_end, round_no, payees, amount) VALUES ('${UNION}', '${WEEK_END}', 4, 4, 0);
      ${clubs
        .map(
          ([
            id,
            ,
            fees,
            back,
          ]) => `WITH i AS (INSERT INTO public.settlement_invoices (club_id, invoice_type, from_entity_type, to_entity_type, net_amount, status, message_sent, invoice_number, breakdown)
            VALUES ('${id}', 'union_weekly_squareup', 'club', 'union', 0, 'generated', true, 'CA-1', jsonb_build_object('union_id', '${UNION}', 'period_end', '${WEEK_END}', 'outstanding', 0, 'direction', 'square',
              'rakeback_due', ${back}::numeric, 'rake_generated', ${fees}::numeric, 'union_fee_kept', ${fees}::numeric - ${back}::numeric)) RETURNING id)
          INSERT INTO public.accounting_invoice_deliveries SELECT id, '${DAN}' FROM i;`
        )
        .join('\n')}
      UPDATE public.union_accounting_runs SET status = 'complete', attempts = 39;`),
  /** The check, at a time of that Monday. */
  check: (clock: string) =>
    db.sql(`SELECT smarter_private.weekly_close_tick('2026-12-28 ${clock}+00');`),
  ran: (clock: string) =>
    db.sql(`SELECT public.fn_weekly_close_check_ran('2026-12-28 ${clock}+00');`),
});
