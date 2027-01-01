/**
 * A CLUB OWNER IS ALERTED ABOUT A MEMBER ONLY WHEN HE ASKED (2027-01-01).
 *
 * Dan, 2026-12-31, asked for alerts "on moments that matter" that reach a club
 * owner who is not on Player Management. Migration 20270101040854 delivers two
 * (a member stuck in a cash session, a member at the cashier with an empty
 * wallet) through the bell's own door, and 20270101040852 gives the type its
 * own bell switch. The behaviour is proved on a real PostgreSQL by
 * scripts/ci/test-club-attention-alerts-postgres.py, a step of
 * migration-pg17-proofs.yml. This file pins the source that proof runs:
 *
 *   1. off for every club until its owner of record turns it on, and only he
 *      may read or change it;
 *   2. the tick does nothing but one EXISTS while no club is on, never calls
 *      the whole-roster reader, and puts no trigger or foreign key anywhere;
 *   3. one delivery system: public.fn_raise_notification, type
 *      member_attention, which the bell's type map and the client's know;
 *   4. never about the owner's own account, a closed account, a reserved
 *      certification identity or an unlisted player; never a location from a
 *      club that turned locations off;
 *   5. a horse is never left out (CLAUDE.md 10.5): the only horse branch is
 *      the page the live roster already supplies for it, word for word;
 *   6. one alert per episode, and turning the switch on replays nothing;
 *   7. the words an owner reads are the words he approved.
 *
 * Registry: docs/laws.d/a-club-owner-is-alerted-only-when-he-asked.md
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveNotificationMuteTarget } from '../src/lib/notificationTypeMute';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const MIGRATIONS = resolve(ROOT, 'supabase/migrations');
const file = (prefix: string) =>
  readFileSync(
    resolve(MIGRATIONS, readdirSync(MIGRATIONS).find((name) => name.startsWith(prefix))!),
    'utf8'
  );
const SQL = file('20270101040854_');
/** The file without its comments: a rule in a comment is not a rule. */
const CODE = SQL.replace(/^\s*--.*$/gm, '');

function body(name: string): string {
  const start = CODE.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThan(-1);
  return CODE.slice(start, CODE.indexOf('$function$;', start));
}

describe('the club attention alerts', () => {
  const evaluate = body('fn_ca_club_attention_evaluate');
  const tick = body('fn_ca_club_attention_alerts_tick');
  const setter = body('fn_ca_set_club_attention_alerts');
  const reader = body('fn_ca_club_attention_alerts');

  it('is off by default and only the owner of record reads or changes it', () => {
    expect(CODE).toMatch(/enabled boolean NOT NULL DEFAULT false/);
    for (const door of [setter, reader]) {
      expect(door).toContain('c.id = p_club_id AND c.owner_id = v_actor');
      expect(door).toContain("'reason', 'not_owner'");
      expect(door).toContain('v_actor uuid := auth.uid()');
    }
    expect(CODE).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_club_attention_evaluate(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(CODE).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_club_attention_alerts_tick() FROM PUBLIC, anon, authenticated, service_role;'
    );
    for (const table of ['ca_club_attention_alert_settings', 'ca_club_attention_alerts_sent']) {
      expect(CODE).toContain(
        `REVOKE ALL ON TABLE public.${table} FROM PUBLIC, anon, authenticated, service_role;`
      );
      expect(CODE).not.toMatch(new RegExp(`GRANT[^;]*public\\.${table}`));
    }
  });

  it('does one EXISTS while no club is on and never reads a whole roster', () => {
    const first = tick.slice(tick.indexOf('BEGIN'));
    expect(first.trimStart().slice(5).trimStart()).toMatch(
      /^IF NOT EXISTS \(SELECT 1 FROM public\.ca_club_attention_alert_settings s WHERE s\.enabled\) THEN\s+RETURN/
    );
    expect(CODE).toMatch(
      /CREATE INDEX IF NOT EXISTS ca_club_attention_alert_settings_enabled_idx\s+ON public\.ca_club_attention_alert_settings \(club_id\) WHERE enabled;/
    );
    expect(CODE).not.toMatch(/ca_club_roster_live|ca_club_live_seats|ca_club_online_locations/);
    expect(CODE).not.toMatch(/CREATE\s+(CONSTRAINT\s+)?TRIGGER|REFERENCES\s+public\./i);
    expect(CODE).not.toMatch(/ALTER TABLE public\.(?!ca_club_attention_)/);
    // Seats by the club's own partial index, never every seat of every table.
    expect(evaluate).toContain('ts.left_at IS NULL');
    expect(evaluate).toContain('ts.club_id = p_club_id');
    expect(evaluate).toContain('c_cap CONSTANT integer := 10;');
  });

  it('delivers through the bell door with a type both type maps know', () => {
    expect(evaluate.match(/public\.fn_raise_notification\(/g)).toHaveLength(2);
    expect(evaluate).not.toMatch(/INSERT INTO public\.(notifications|push_outbox)/);
    expect(evaluate.match(/'member_attention'/g)).toHaveLength(2);
    // The shared delivery rule (20270101041530) judges a notice that names a table
    // or an event by that game's union. These name the club only, whose owner of
    // record is the recipient, so the rule always lets them through.
    expect(evaluate).not.toMatch(/'(table_id|tableId|tournament_id|tournamentId)'/);
    expect(evaluate.match(/'club_id', p_club_id/g)).toHaveLength(2);
    expect(file('20270101041530_')).toContain('v_house.owner_id = p_user');
    const map = file('20270101040852_');
    expect(map).toContain("('member_attention', 'member_attention'),");
    expect(resolveNotificationMuteTarget({ type: 'member_attention' })).toEqual({
      key: 'member_attention',
      label: 'Member Attention Alerts',
    });
  });

  it('never names the owner, a closed account, a certification identity or an unlisted player', () => {
    expect(evaluate.match(/<> v_owner/g)).toHaveLength(2);
    expect(
      evaluate.match(/public\.ca_is_reserved_certification_identity\(r\.member_id\)/g)
    ).toHaveLength(2);
    expect(evaluate.match(/NOT public\.fn_ca_listed_player\(r\.member_id\)/g)).toHaveLength(2);
    expect(evaluate).toContain("pr.status = 'deleted'");
    expect(evaluate).toContain("pr.status IS DISTINCT FROM 'deleted'");
    const cashier = evaluate.slice(evaluate.indexOf("'cashier_empty'") - 4000);
    expect(evaluate).toMatch(
      /IF public\.fn_ca_club_show_locations\(p_club_id\) THEN[\s\S]*'cashier_empty'/
    );
    expect(cashier).toContain('ts.user_id = m.user_id AND ts.left_at IS NULL');
  });

  it('never leaves a horse out, and reads for it the page the live roster supplies', () => {
    const horse = CODE.match(/is_horse/g) ?? [];
    expect(horse).toHaveLength(1);
    expect(evaluate).toMatch(/CASE WHEN coalesce\(pr\.is_horse, false\)\s+THEN \(ARRAY\[/);
    expect(CODE).not.toMatch(
      /NOT\s+(coalesce\()?\s*\w*\.?is_horse|is_horse\s*(=|IS)\s*(false|NOT TRUE)/i
    );
    const pages = (source: string) =>
      /\(ARRAY\[('Lobby'[^\]]*)\]\)\[/.exec(source.replace(/\s+/g, ' '))?.[1];
    const roster = file('20261231232220_');
    expect(pages(evaluate)).toBeTruthy();
    expect(pages(evaluate)).toBe(pages(roster));
    expect(evaluate).toContain('floor(extract(epoch FROM now()) / 600)::text');
  });

  it('alerts once per episode and replays nothing when the switch is turned on', () => {
    expect(CODE).toContain('PRIMARY KEY (club_id, member_id, kind)');
    expect(evaluate).toContain('WHERE a.episode_key IS DISTINCT FROM excluded.episode_key;');
    expect(evaluate).toContain("a.last_seen_at < now() - interval '30 minutes'");
    expect(setter).toMatch(
      /IF p_enabled THEN\s+PERFORM public\.fn_ca_club_attention_evaluate\(p_club_id, false\);/
    );
    expect(tick).toContain('public.fn_ca_club_attention_evaluate(c.club_id, true)');
  });

  it('says what the owner approved, in Title Case, with no em dash', () => {
    const words = [...evaluate.matchAll(/'((?:Member| Is )[^']*)'/g)].map((m) => m[1]);
    expect(words).toEqual([
      'Member Stuck',
      ' Is Down ',
      'Member At Cashier',
      ' Is At The Cashier With An Empty Wallet',
    ]);
    expect(evaluate).toContain("|| ' At ' || r.table_name");
    expect(SQL).not.toContain('\u2014');
  });

  it('runs on a clock that is the product, listed in the roster, and stays proved', () => {
    expect(SQL).toMatch(/^-- periodic-work: the clock is the product:/m);
    // Nineteen minutes of the hour, each one whose peak was 23 or lower: a job on
    // every minute would break the ceiling of 25 (tests/todo12-ops-perf-cron-storage).
    const schedule = '1,2,3,5,10,13,21,29,31,33,35,43,45,50,51,53,55,57,59 * * * *';
    expect(CODE).toContain(`'ca-club-attention-alerts',\n      '${schedule}',`);
    expect(read('docs/attestation/cron-roster.tsv')).toContain(
      `ca-club-attention-alerts\t${schedule}\n`
    );
    const workflow = read('.github/workflows/migration-pg17-proofs.yml');
    expect(workflow).toContain('run: python3 -B scripts/ci/test-club-attention-alerts-postgres.py');
    expect(workflow).toContain('      - scripts/ci/test-club-attention-alerts-postgres.py\n');
    const proof = read('scripts/ci/test-club-attention-alerts-postgres.py');
    for (const needle of [
      "text('20270101040854')",
      "assert tick() == {'clubs': 0, 'sent': 0}",
      "'reason': 'not_owner'",
      "muted['read'] is True and muted['push'] == 'turned_off'",
      "assert tick() == {'clubs': 1, 'sent': 10}",
      "crowd == '7|7'",
    ])
      expect(proof).toContain(needle);
  });
});
