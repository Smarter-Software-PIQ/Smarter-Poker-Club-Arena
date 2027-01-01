/**
 * THE LOCATION TRAIL KEEPS THE ROSTER AUDIENCE (2027-01-01).
 *
 * public.ca_member_location_trail and public.ca_club_dropoff_report
 * (migration 20270101040442) read the trail migration 20261231232220 began
 * keeping. The behaviour is proved on a real PostgreSQL by
 * scripts/ci/test-location-trail-audience-postgres.py, a step of
 * migration-pg17-proofs.yml. This file pins the source that proof runs:
 *
 *   1. both are SECURITY DEFINER with a pinned search_path, revoked from
 *      PUBLIC and anon, and the table behind them is granted to nobody;
 *   2. a trail is listed only past the live roster's own lines: the club's
 *      switch, an active member, not a deleted profile, the certification
 *      rule, the listed-player rule, and the owner of record or the upline;
 *   3. the report is read by the owner of record (or the service role) only;
 *   4. a horse is never left out of either (CLAUDE.md 10.5): the trail
 *      supplies what a browser would have left by the roster's own formula,
 *      and the report never asks who is a horse;
 *   5. nothing here is a sweep, a cron or a new index (CLAUDE.md 10.12);
 *   6. the report (since 20270101154819) counts an end from the last report
 *      heard, never from the next page opened: a long stay at one table is not
 *      a session that ended there.
 *
 * Registry: docs/laws.d/the-location-trail-keeps-the-roster-audience.md
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const MIGRATIONS = resolve(ROOT, 'supabase/migrations');
const sqlOf = (version: string) =>
  readFileSync(
    resolve(MIGRATIONS, readdirSync(MIGRATIONS).find((name) => name.startsWith(`${version}_`))!),
    'utf8'
  ).replace(/^\s*--.*$/gm, '');
/** The file without its comments: a rule in a comment is not a rule. */
const CODE = sqlOf('20270101040442');
const ROSTER = sqlOf('20261231232220');
/** The report's current body, its counters and the writer that fills them. */
const COUNTERS = sqlOf('20270101154819');

function body(code: string, name: string): string {
  const start = code.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThan(-1);
  return code.slice(start, code.indexOf('$function$;', start));
}

/** With its comments: the probe markers are comments. */
const sqlProbes = readFileSync(
  resolve(MIGRATIONS, readdirSync(MIGRATIONS).find((n) => n.startsWith('20270101040442_'))!),
  'utf8'
);

const trail = body(CODE, 'ca_member_location_trail');
const report = body(COUNTERS, 'ca_club_dropoff_report');
const writer = body(COUNTERS, 'fn_report_presence_location');
const roster = body(ROSTER, 'ca_club_roster_live');

describe.each([
  ['ca_member_location_trail', 'uuid, uuid', trail],
  ['ca_club_dropoff_report', 'uuid, integer', report],
])('public.%s', (name, args, source) => {
  it('is SECURITY DEFINER with a pinned search_path and a read-only body', () => {
    expect(source).toContain('STABLE SECURITY DEFINER');
    expect(source).toContain("SET search_path TO 'public', 'pg_temp'");
    expect(source).not.toMatch(/\b(INSERT INTO|UPDATE|DELETE FROM|TRUNCATE)\b/);
  });

  it('is revoked from PUBLIC and anon and granted by name', () => {
    expect(CODE).toContain(`REVOKE ALL ON FUNCTION public.${name}(${args}) FROM PUBLIC, anon;`);
    expect(CODE).toContain(
      `GRANT EXECUTE ON FUNCTION public.${name}(${args}) TO authenticated, service_role;`
    );
  });

  it('honours the club switch and answers a signed-out caller nothing', () => {
    expect(source).toContain('public.fn_ca_club_show_locations(p_club_id)');
    expect(source).toContain("coalesce(auth.role(), 'service_role') = 'service_role'");
    expect(source).toContain('v_actor uuid := auth.uid();');
  });

  it('never leaves a horse out', () => {
    expect(source).not.toMatch(/NOT\s+(?:coalesce\()?(?:\w+\.)?is_horse/i);
    expect(source).not.toMatch(/is_horse\s*(?:=|IS)\s*(?:false|NOT TRUE)/i);
    expect(source).not.toMatch(/'is_horse'|'horse'/);
  });

  it('has its own probe', () => {
    expect(sqlProbes).toContain(`-- @probe-for: public.${name}\n`);
  });
});

describe('the trail keeps the live roster rule, line for line', () => {
  it.each([
    "coalesce(m.status, 'approved') IN ('active', 'approved')",
    "pr.status IS DISTINCT FROM 'deleted'",
    'SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = v_actor',
  ])('both carry: %s', (line) => {
    expect(roster).toContain(line);
    expect(trail).toContain(line);
  });

  it('asks the same functions the roster asks, about the member', () => {
    expect(roster).toContain(
      'v_sees_certification OR NOT public.ca_is_reserved_certification_identity(p.uid)'
    );
    expect(trail).toMatch(
      /public\.ca_viewer_sees_certification_identities\(\)\s+OR NOT public\.ca_is_reserved_certification_identity\(pr\.id\)/
    );
    expect(roster).toContain('public.fn_ca_listed_player(p.uid)');
    expect(trail).toContain('AND public.fn_ca_listed_player(pr.id)');
    expect(roster).toContain(
      'v_whole_club OR public.fn_club_is_in_downline(p_club_id, v_actor, p.uid)'
    );
    expect(trail).toContain(
      'AND (v_whole_club OR public.fn_club_is_in_downline(p_club_id, v_actor, pr.id))'
    );
  });

  it('names a table only from public.tables, for this club or a seat of this club', () => {
    expect(trail).toMatch(
      /LEFT JOIN public\.tables t\s+ON t\.id = x\.table_id[\s\S]+t\.club_id = p_club_id[\s\S]+ts\.club_id = p_club_id/
    );
  });

  it('is the last 24 hours and 50 rows at most', () => {
    expect(trail).toContain("h.at > now() - interval '24 hours'");
    expect(trail.match(/LIMIT 50/g)).toHaveLength(2);
  });

  it('gives a horse the pages of the roster formula, and reads is_horse once as data', () => {
    const pages =
      "(ARRAY['Lobby', 'Tournament Lobby', 'Cashier', 'Leaderboard',\n" +
      "                    'Promotions', 'Rewards', 'Stats', 'Hand History'])";
    expect(trail).toContain(pages);
    expect(roster.replace(/\s+/g, ' ')).toContain(pages.replace(/\s+/g, ' '));
    expect(trail).toContain('abs(hashtext(p_user_id::text || b::text)) % 8');
    expect(trail.match(/is_horse/g)).toHaveLength(1);
    expect(trail).toContain('least(v_anchor,');
  });
});

describe('the drop-off report', () => {
  it('is read by the owner of record or the service role only', () => {
    expect(report).toMatch(
      /IF NOT v_show OR NOT \(v_service OR EXISTS \(\s+SELECT 1 FROM public\.clubs c WHERE c\.id = p_club_id AND c\.owner_id = v_actor\)\) THEN\s+RETURN/
    );
  });

  it('never asks who is a horse, and counts only current listed members', () => {
    expect(report).not.toMatch(/horse/i);
    expect(report).toContain("coalesce(m.status, 'approved') IN ('active', 'approved')");
    expect(report).toContain("pr.status IS DISTINCT FROM 'deleted'");
    expect(report).toContain('public.ca_is_reserved_certification_identity(u.user_id)');
    expect(report).toContain('NOT public.fn_ca_listed_player(u.user_id)');
  });

  it('clamps the days and ends a session at 30 minutes', () => {
    expect(report).toContain('least(30, greatest(1, coalesce(p_days, 7)))');
    expect(report.match(/interval '30 minutes'/g)).toHaveLength(1);
    expect(report).toContain('LIMIT 25');
  });

  it('counts an end from the last report heard, never from the trail of moves', () => {
    expect(report).not.toContain('ca_presence_location_history');
    expect(report).toContain("l.reported_at < now() - interval '30 minutes'");
    expect(writer).toContain("v_prev.reported_at < now() - interval '30 minutes'");
    expect(writer).toMatch(
      /date_trunc\('hour', v_prev\.reported_at\), v_prev\.area, v_prev\.page, 0, 1\)/
    );
    // Two windows cannot both count the same end.
    expect(writer).toMatch(/WHERE l\.user_id = v_actor\s+FOR UPDATE;/);
  });
});

describe('the counters behind the report', () => {
  it('are reachable only through the two functions, and reference no hot table', () => {
    expect(COUNTERS).toContain(
      'REVOKE ALL ON TABLE public.ca_presence_page_hours FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(COUNTERS).toContain(
      'ALTER TABLE public.ca_presence_page_hours ENABLE ROW LEVEL SECURITY;'
    );
    expect(COUNTERS).not.toMatch(/GRANT[^;]+ON (?:TABLE )?public\.ca_presence_page_hours/);
    expect(COUNTERS).not.toMatch(/REFERENCES\s+public\.|cron\.schedule|pg_cron/i);
  });

  it('leave in the writer\u2019s own call, and with a closed account', () => {
    expect(writer).toMatch(
      /DELETE FROM public\.ca_presence_page_hours c\s+WHERE c\.user_id = v_actor AND c\.hour < now\(\) - interval '31 days'/
    );
    expect(COUNTERS).toMatch(
      /AFTER DELETE ON public\.ca_presence_location\s+FOR EACH ROW EXECUTE FUNCTION public\.fn_ca_presence_hours_leave_with_the_account\(\)/
    );
  });

  it('never ask who is a horse', () => {
    expect(writer).not.toMatch(/horse/i);
  });
});

describe('20270101040442 adds two readers and nothing else', () => {
  it('no table, index, trigger, cron, drop or foreign key', () => {
    expect(CODE).not.toMatch(
      /CREATE (?:UNIQUE )?INDEX|CREATE TABLE|ALTER TABLE|CREATE TRIGGER|DROP |REFERENCES\s+public\./i
    );
    expect(CODE).not.toMatch(/cron\.schedule|pg_cron/i);
    expect(CODE.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(2);
    expect(CODE).not.toMatch(/GRANT[^;]+ON (?:TABLE )?public\.ca_presence_location_history/);
  });
});

describe('the proof runs', () => {
  it('is a step of the shared PostgreSQL proofs and starts on its own file', () => {
    const workflow = read('.github/workflows/migration-pg17-proofs.yml');
    expect(workflow).toContain(
      'run: python3 -B scripts/ci/test-location-trail-audience-postgres.py'
    );
    expect(workflow).toContain('      - scripts/ci/test-location-trail-audience-postgres.py\n');
    const proof = read('scripts/ci/test-location-trail-audience-postgres.py');
    expect(proof).toContain("glob('20270101040442_*.sql')");
    expect(proof).toContain("glob('20270101154819_*.sql')");
    for (const letter of ['# a.', '# b.', '# c.', '# d.', '# e.', '# f.', '# g.', '# h.'])
      expect(proof).toContain(letter);
  });
});
