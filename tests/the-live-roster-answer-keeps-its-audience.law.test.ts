/**
 * THE LIVE ROSTER ANSWER KEEPS ITS AUDIENCE, AND ONE WINDOW SAYS WHERE A
 * PERSON IS (2026-12-31).
 *
 * Player Management reads seats, a cash seat's figures and where the club's
 * members are from one function, public.ca_club_roster_live (migration
 * 20261231232220). The behaviour is proved on a real PostgreSQL by
 * scripts/ci/test-roster-live-audience-postgres.py, a step of
 * migration-pg17-proofs.yml. This file pins the source that proof runs, so
 * neither the rule nor its proof can be edited away quietly:
 *
 *   1. the seats come THROUGH public.ca_club_live_seats, never from a second
 *      copy of its audience rule;
 *   2. a location is listed only past the owner-or-own-downline rule, the
 *      certification rule and the listed-player rule, never for a deleted
 *      profile, and not at all for a club that turned locations off, through
 *      both doors;
 *   3. a horse is never left out: the reader supplies the page a browser
 *      would have said (CLAUDE.md 10.5), online and last seen alike;
 *   4. the writer is one function keyed by auth.uid(), with no account
 *      argument; the tables behind it are reachable only through functions;
 *   5. nothing here is a sweep: the trail prunes in the writer's own call
 *      (CLAUDE.md 10.12);
 *   6. the browser reports from one window only, by the record the World Hub
 *      shares, and the arena is silent while a hub page fills the active tab.
 *
 * Registry: docs/laws.d/the-live-roster-answer-keeps-its-audience.md
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const MIGRATIONS = resolve(ROOT, 'supabase/migrations');
const FILE = readdirSync(MIGRATIONS).find((name) => name.startsWith('20261231232220_'))!;
const SQL = readFileSync(resolve(MIGRATIONS, FILE), 'utf8');
/** The file without its comments: a rule in a comment is not a rule. */
const CODE = SQL.replace(/^\s*--.*$/gm, '');

function body(name: string): string {
  const start = CODE.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThan(-1);
  const end = CODE.indexOf('$function$;', start);
  return CODE.slice(start, end);
}

describe('public.ca_club_roster_live', () => {
  const reader = body('ca_club_roster_live');

  it('reads seats through the live seats door and restates none of its rule', () => {
    expect(reader).toContain('FROM public.ca_club_live_seats(p_club_id) ls');
    const seats = reader.slice(0, reader.indexOf('IF v_show THEN'));
    expect(seats).not.toMatch(/fn_club_is_in_downline|owner_id/);
  });

  it('lists a location only to the owner of record or the upline, and never a hidden player', () => {
    const where = reader.slice(reader.indexOf('IF v_show THEN'));
    expect(where).toContain(
      'v_whole_club OR public.fn_club_is_in_downline(p_club_id, v_actor, p.uid)'
    );
    expect(where).toContain('c.owner_id = v_actor');
    expect(where).toContain('public.fn_ca_listed_player(p.uid)');
    expect(where).toContain(
      'v_sees_certification OR NOT public.ca_is_reserved_certification_identity(p.uid)'
    );
    expect(where).toContain("pr.status IS DISTINCT FROM 'deleted'");
    expect(where).toContain("l.reported_at > now() - interval '7 days'");
  });

  it('answers a signed-out caller nothing, and is not executable by anon', () => {
    expect(reader).toMatch(
      /IF p_club_id IS NULL OR \(NOT v_service AND v_actor IS NULL\) THEN\s+RETURN jsonb_build_object\(\s*'seats', '\[\]'::jsonb, 'locations', '\[\]'::jsonb, 'show_locations', false\);/
    );
    expect(CODE).toContain(
      'REVOKE ALL ON FUNCTION public.ca_club_roster_live(uuid) FROM PUBLIC, anon;'
    );
  });

  it('a club that turned locations off answers none, through both doors', () => {
    expect(reader).toContain('v_show := public.fn_ca_club_show_locations(p_club_id);');
    expect(reader).toMatch(/IF v_show THEN[\s\S]+INTO v_locations/);
    expect(body('ca_club_online_locations')).toContain(
      'IF NOT public.fn_ca_club_show_locations(p_club_id) THEN RETURN; END IF;'
    );
  });

  it('names a table only from public.tables, for this club or a seat of this club', () => {
    expect(reader).toMatch(
      /LEFT JOIN public\.tables t\s+ON t\.id = p\.table_id[\s\S]+t\.club_id = p_club_id[\s\S]+ts\.club_id = p_club_id/
    );
  });

  it('never leaves a horse out: it supplies the page a browser would have said', () => {
    // is_horse is read once, as data, and only ever chooses what is SAID.
    expect(reader.match(/is_horse/g)).toHaveLength(1);
    expect(reader).toContain('WHERE o.horse OR l.user_id IS NOT NULL');
    expect(reader).toContain('CASE WHEN p.online THEN now() ELSE p.last_seen END');
    expect(reader).not.toMatch(/NOT\s+(?:coalesce\()?(?:pr\.)?is_horse/i);
    // The cash figures do not ask who is a horse at all.
    expect(reader.slice(0, reader.indexOf('IF v_show THEN'))).not.toMatch(/horse/i);
  });

  it('does not count the hit-and-run counter as hands played', () => {
    expect(reader).not.toContain('hr_hands_played');
  });
});

describe('public.fn_report_presence_location', () => {
  const writer = body('fn_report_presence_location');

  it('is one function, keyed by the caller, with no account argument', () => {
    expect(CODE).toContain(
      'DROP FUNCTION IF EXISTS public.fn_report_presence_location(text, text);'
    );
    expect(
      CODE.match(/CREATE OR REPLACE FUNCTION public\.fn_report_presence_location\(/g)
    ).toHaveLength(1);
    expect(writer).toContain('v_actor uuid := auth.uid();');
    expect(writer.slice(0, writer.indexOf('RETURNS void'))).not.toMatch(/user/i);
    expect(writer).toContain('VALUES\n    (v_actor,');
    expect(writer).toContain('WHERE h.user_id = v_actor');
  });

  it('accepts a fixed area and plain labels, and a closed account says nothing', () => {
    expect(writer).toContain(
      "IF v_area NOT IN ('Club Arena', 'World Hub', 'Poker Arena', 'Club Commander') THEN RETURN; END IF;"
    );
    expect(writer).toContain(
      "IF v_page !~ '^[A-Za-z0-9][A-Za-z0-9 &.+-]{0,39}$' THEN RETURN; END IF;"
    );
    expect(writer).toContain("v_detail !~ '^[A-Za-z0-9][A-Za-z0-9 &.+-]{0,47}$'");
    const closed = writer.indexOf("pr.status = 'deleted'");
    expect(closed).toBeGreaterThan(-1);
    expect(closed).toBeLessThan(writer.indexOf('INSERT INTO public.ca_presence_location'));
  });

  it('keeps the trail in its own call: no cron, no sweep', () => {
    expect(writer).toContain("h.at < now() - interval '24 hours'");
    expect(CODE).not.toMatch(/cron\.schedule|pg_cron/i);
  });
});

describe('the tables are reached only through the functions', () => {
  it.each(['ca_presence_location_history', 'ca_club_presence_settings'])(
    '%s has row level security, no policy and no grant',
    (table) => {
      expect(CODE).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
      expect(CODE).toContain(
        `REVOKE ALL ON TABLE public.${table} FROM PUBLIC, anon, authenticated, service_role;`
      );
      expect(CODE).not.toMatch(new RegExp(`GRANT[^;]+ON (?:TABLE )?public\\.${table}`));
      expect(CODE).not.toMatch(new RegExp(`CREATE POLICY[^;]+ON public\\.${table}`));
    }
  );

  it('no table here carries a foreign key', () => {
    expect(CODE).not.toMatch(/REFERENCES\s+public\./i);
  });

  it('only the owner of record moves the switch', () => {
    expect(body('fn_ca_set_club_show_locations')).toMatch(
      /IF NOT EXISTS \(\s*SELECT 1 FROM public\.clubs c WHERE c\.id = p_club_id AND c\.owner_id = v_actor\s*\) THEN\s+RETURN jsonb_build_object\('ok', false, 'reason', 'not_owner'\);/
    );
  });
});

describe('the proof runs', () => {
  it('is a step of the shared PostgreSQL proofs and starts on its own file', () => {
    const workflow = read('.github/workflows/migration-pg17-proofs.yml');
    expect(workflow).toContain('run: python3 -B scripts/ci/test-roster-live-audience-postgres.py');
    expect(workflow).toContain('      - scripts/ci/test-roster-live-audience-postgres.py\n');
    const proof = read('scripts/ci/test-roster-live-audience-postgres.py');
    expect(proof).toContain("glob('20261231232220_*.sql')");
    for (const letter of ['# a.', '# b.', '# c.', '# d.', '# e.', '# f.'])
      expect(proof).toContain(letter);
  });
});

describe('the browser', () => {
  it('reads the one answer and keeps the older doors only for a database without it', () => {
    const lib = read('src/lib/clubLiveSeats.ts');
    expect(lib).toContain("export const ROSTER_LIVE_RPC = 'ca_club_roster_live';");
    expect(lib).toContain(
      'const live = (await readCombined(clubId)) ?? (await readLegacy(clubId));'
    );
    expect(lib).toMatch(/if \(!functionNotFound\(error\)\) throw new Error/);
    // The locations make no request of their own.
    expect(read('src/lib/clubOnlineLocations.ts')).not.toMatch(/supabase|\.rpc\(/);
  });

  it('shares the World Hub focus record, value for value', () => {
    const rules = read('src/lib/presenceLocation.ts');
    expect(rules).toContain("export const FOCUS_KEY = 'sp-presence-location-focus';");
    expect(rules).toContain('export const FOCUS_STALE_MS = 300_000;');
    expect(rules).toContain('export const FOCUS_REFRESH_MS = 60_000;');
    expect(rules).toContain('export const IDLE_AFTER_MS = 180_000;');
    expect(rules).toContain('JSON.stringify({ id: windowId, at })');
  });

  it('reports from one window, and not from the arena around a hub page', () => {
    const mount = read('src/components/common/PresenceHeartbeat.tsx');
    expect(mount).toContain(
      'mayReport: windowMayReport(readFocus(focusStorage()), WINDOW_ID, now),'
    );
    expect(mount).toContain(
      "['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel', 'scroll']"
    );
    expect(mount).toContain('if (mine()) writeFocus(focusStorage(), WINDOW_ID, 0);');
    // The window id is the document's, not the route's.
    expect(mount).toContain('const WINDOW_ID = PRESENCE_WINDOW_ID;');
    expect(read('src/components/table/HubFrame.tsx')).toContain(
      "setPresenceScene(owner, { kind: 'hub' });"
    );
    expect(read('src/pages/TablePage.tsx')).toContain(
      "setPresenceScene(owner, { kind: 'table', tableId, seated: heroAtTable });"
    );
  });
});
