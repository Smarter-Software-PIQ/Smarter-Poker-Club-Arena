/**
 * Owner order, December 31, 2026, verbatim: "if a user has a tournament marked
 * as a 'favorite' they should get a push notification 3 minutes before that
 * tournament starts daily."
 *
 * The behaviour itself (who is told, once per start, what is skipped) was run
 * against a real Postgres before the migration merged; the cases are listed in
 * docs/changelog/2026-12-31-a-favorited-tournament-pushes-three-minutes-before-it-starts.md.
 * This file pins the lines that carry it, read from the newest migration that
 * defines each function, so a later rewrite of any of them cannot drop the
 * favorite push without turning this red.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = resolve(__dirname, '..', 'supabase', 'migrations');

function latestDefinition(fn: string): string {
  const open = `CREATE OR REPLACE FUNCTION public.${fn}(`;
  let found: string | null = null;
  for (const file of readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    const text = readFileSync(resolve(MIGRATIONS, file), 'utf8');
    const start = text.lastIndexOf(open);
    if (start === -1) continue;
    const end = text.indexOf('$function$;', start);
    expect(end, `${file} opens ${fn} and never closes it`).toBeGreaterThan(start);
    found = text.slice(start, end);
  }
  expect(found, `no migration defines ${fn}`).not.toBeNull();
  return found!
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
    .replace(/([()])/g, ' $1 ')
    .replace(/\s+/g, ' ')
    .trim();
}

const EVENT = 'tournament_favorite_3m';
const REGISTERED_EVENT = 'tournament_favorite_registered_3m';
const NOT_SIT_AND_GO = "upper ( coalesce ( t.tournament_type, '' ) ) NOT IN ( 'SNG', 'SPIN' )";

describe('a favorited tournament pushes three minutes before it starts', () => {
  it('the reminder tick the worker already runs queues the favorite pushes', () => {
    expect(latestDefinition('prepare_tournament_reminders')).toContain(
      'public.prepare_tournament_favorite_reminders ( p_limit )'
    );
  });

  it('the window is three minutes and the audience is who has it starred', () => {
    const body = latestDefinition('prepare_tournament_favorite_reminders');
    const loop = body.slice(body.indexOf('FOR u IN'), body.indexOf('LOOP'));
    // Three minutes is the lead of a player who never chose another
    // (fn_favorite_reminder_lead, since 20261231213144); thirty is the most.
    expect(loop).toContain(
      't.start_time <= now ( ) + public.fn_favorite_reminder_lead ( f.user_id )'
    );
    expect(loop).toContain("t.start_time <= now ( ) + interval '30 minutes'");
    expect(latestDefinition('fn_favorite_reminder_lead')).toContain('ELSE 3 END');
    expect(loop).toContain('public.fn_tournament_favorited_by ( t.id )');
    expect(loop).toContain("t.status IN ( 'ANNOUNCED', 'REGISTERING' )");
  });

  it('a star counts only while it is on, and never for a Sit and Go or a Spin', () => {
    const body = latestDefinition('fn_tournament_favorited_by');
    expect(body).toContain("pf.kind = 'tournament' AND pf.active");
    expect(body).toContain("NOT IN ( 'SNG', 'SPIN' )");
    expect(body).toContain('public.fn_lobby_tournament_key ( x )');
  });

  it('it needs a device and never asks whether the player is a horse', () => {
    const body = latestDefinition('prepare_tournament_favorite_reminders');
    // Since the bell row (20261231213144) the device decides push or bell only.
    expect(body).toMatch(
      /EXISTS \( SELECT 1 FROM public\.push_subscriptions (\w+) WHERE \1\.user_id = f\.user_id AND \1\.is_active \) AS reachable/
    );
    for (const fn of ['prepare_tournament_favorite_reminders', 'fn_tournament_favorited_by']) {
      expect(latestDefinition(fn)).not.toMatch(/is_horse/i);
    }
  });

  it('one push per player and scheduled start: the receipt is claimed before the push is written', () => {
    const body = latestDefinition('prepare_tournament_favorite_reminders');
    const receipt = body.indexOf('INSERT INTO public.tournament_favorite_reminder_receipts');
    const skip = body.indexOf('IF array_length ( v_won, 1 ) IS NULL THEN CONTINUE;');
    const push = body.indexOf('INSERT INTO public.push_outbox');
    expect(receipt).toBeGreaterThan(-1);
    expect(skip).toBeGreaterThan(receipt);
    expect(push).toBeGreaterThan(skip);
    expect(body).toContain(`'${EVENT}'`);
    expect(body).toContain(`'${REGISTERED_EVENT}'`);
  });

  it('the sender claims the event and re-checks the star at the last moment', () => {
    const claim = latestDefinition('claim_tournament_reminder_pushes');
    expect(claim.split(`'${EVENT}'`).length - 1).toBe(2);
    expect(claim.split(`'${REGISTERED_EVENT}'`).length - 1).toBe(2);
    const delivery = latestDefinition('get_tournament_reminder_delivery');
    expect(delivery).toContain(`o.event IN ( '${EVENT}', '${REGISTERED_EVENT}' )`);
    // One answer per push even when it carries several editions.
    expect(delivery.trim().endsWith('GROUP BY o.id;')).toBe(true);
    expect(delivery).toContain("'reminder_unfavorited'");
    expect(delivery).toContain("'reminder_rescheduled'");
  });

  it('a registered player who was sent the favorite push is not also sent the 2 minute one', () => {
    const body = latestDefinition('prepare_tournament_reminders');
    const loop = body.slice(
      body.indexOf('FOR c IN'),
      body.indexOf('LOOP INSERT INTO public.push_outbox')
    );
    expect(loop).toMatch(
      /AND NOT \( t\.start_time <= now \( \) \+ interval '2 minutes' AND EXISTS \( SELECT 1 FROM public\.tournament_favorite_reminder_receipts/
    );
    expect(body.split('INTO v_next')[1]).toContain(
      "AND NOT ( s.stage = '2m' AND EXISTS ( SELECT 1 FROM public.tournament_favorite_reminder_receipts"
    );
  });

  it('a star does not outlive the door: the audience is active members, or the registered', () => {
    const body = latestDefinition('fn_tournament_favorited_by');
    expect(body).toContain('cm.is_active IS TRUE');
    expect(body).toContain("coalesce ( cm.membership_lifecycle_status, 'active' ) = 'active'");
    expect(body).toContain(
      'c.id = t.club_id OR ( t.union_id IS NOT NULL AND c.union_id = t.union_id )'
    );
    expect(body).toContain("tp.status IN ( 'registered', 'playing' )");
  });

  it('a later day of a multi-day event is not a start a starred player can join', () => {
    expect(latestDefinition('fn_tournament_favorited_by')).toContain(
      'x.parent_tournament_id IS NULL AND coalesce ( x.day_number, 1 ) <= 1'
    );
  });

  it('no start reminder is timed from a Sit and Go or Spin placeholder, in the enqueue or at the table', () => {
    // 2026-12-31: the registered reminders filtered game_type = 'spin', which no
    // Spin carries. Pinned in all three places, because the Postgres cases pass
    // with any one of them removed (the other two still refuse the row).
    const enqueue = latestDefinition('prepare_tournament_reminders');
    const loop = enqueue.slice(
      enqueue.indexOf('FOR c IN'),
      enqueue.indexOf('LOOP INSERT INTO public.push_outbox')
    );
    expect(loop).toContain(NOT_SIT_AND_GO);
    expect(enqueue.split('INTO v_next')[1]).toContain(NOT_SIT_AND_GO);
    expect(latestDefinition('trg_claim_tournament_reminder')).toContain(NOT_SIT_AND_GO);
  });

  it('receipts are removed by the tick that writes them, through their own index', () => {
    const body = latestDefinition('prepare_tournament_favorite_reminders');
    expect(body).toMatch(
      /DELETE FROM public\.tournament_favorite_reminder_receipts r WHERE r\.ctid = ANY \( ARRAY \( SELECT x\.ctid FROM public\.tournament_favorite_reminder_receipts x WHERE x\.scheduled_start_at < now \( \) - interval '30 days' LIMIT 200 \) \)/
    );
  });

  it('every reminder also reaches the bell, and the bell bridge sends nothing more for it', () => {
    // 2026-12-31: 39 of the 50 players holding a star had no device. The row
    // carries data._push so trg_mirror_notification_to_push_outbox leaves it
    // alone, and it is taken in its own block so a refusal by the bell never
    // undoes the push or the receipt.
    const body = latestDefinition('prepare_tournament_favorite_reminders');
    const push = body.indexOf('INSERT INTO public.push_outbox');
    const bell = body.indexOf('INSERT INTO public.notifications');
    expect(bell).toBeGreaterThan(push);
    expect(body.slice(bell)).toMatch(
      /jsonb_build_object \( '_push', 'tournament_favorite'[\s\S]*?EXCEPTION WHEN OTHERS THEN RAISE WARNING/
    );
    // A device decides push or bell only. It never decides whether the player is told.
    const loop = body.slice(body.indexOf('FOR u IN'), body.indexOf('LOOP'));
    expect(loop).not.toMatch(/AND EXISTS \( SELECT 1 FROM public\.push_subscriptions/);
    expect(body).toContain('IF u.reachable THEN INSERT INTO public.push_outbox');
  });

  it("the player's lead time is one of three, read in one place", () => {
    const lead = latestDefinition('fn_favorite_reminder_lead');
    expect(lead).toContain("WHEN '10' THEN 10 WHEN '30' THEN 30 ELSE 3 END");
    const body = latestDefinition('prepare_tournament_favorite_reminders');
    expect(body).toContain(
      't.start_time <= now ( ) + public.fn_favorite_reminder_lead ( f.user_id )'
    );
    expect(latestDefinition('fn_set_my_favorite_reminder_options')).toContain(
      'p_lead_minutes NOT IN ( 3, 10, 30 )'
    );
  });

  it('Not Today claims one edition for the caller alone, and only a queued push stands in for the 2 minute reminder', () => {
    const skip = latestDefinition('fn_set_my_favorite_reminder_skip');
    expect(skip).toContain('v_uid uuid := auth.uid ( ) ;');
    expect(skip).not.toMatch(/p_user/);
    const enqueue = latestDefinition('prepare_tournament_reminders');
    expect(enqueue.split('fr.outbox_id NOT IN').length - 1).toBe(2);
  });

  it('a change is told once, and only after the reminder really went out', () => {
    const body = latestDefinition('prepare_tournament_favorite_reminders');
    expect(body).toContain('r.changed_notice_at IS NULL');
    expect(body).toContain("o.id = r.outbox_id AND o.status = 'sent'");
    expect(body).toContain("'tournament_favorite_changed'");
  });

  it('the registered receipts are removed by their tick too', () => {
    expect(latestDefinition('prepare_tournament_reminders')).toMatch(
      /DELETE FROM public\.tournament_reminder_receipts r WHERE r\.ctid = ANY \( ARRAY \( SELECT x\.ctid FROM public\.tournament_reminder_receipts x WHERE x\.scheduled_start_at < now \( \) - interval '30 days' LIMIT 200 \) \)/
    );
  });
});
