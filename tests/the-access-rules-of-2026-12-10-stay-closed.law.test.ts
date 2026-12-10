/**
 * ===========================================================================
 *  LAW: THE REMAINING DATABASE DOORS OF THE 2026-12-08 REVIEW STAY CLOSED
 * ===========================================================================
 *
 * WHAT HAPPENED. The security review of 2026-12-08 closed thirteen doors in
 * the shared database (tests/the-access-rules-of-2026-12-08-stay-closed) and
 * listed what it left. On 2026-12-09 each left item was read again from
 * production's catalog and these were confirmed:
 *
 *   - fifteen SECURITY DEFINER helper predicates answered about any account id
 *     a signed-in caller typed (club role, agent links, friendships, a cash
 *     game re-entry floor, purchases), though only the server and other
 *     definer functions call them (F5.11, F4.11);
 *   - tournament_schedule_spawns, an engine register, was readable by every
 *     signed-in account;
 *   - any signed-in account could plant the first card or banner of any club,
 *     and keep overwriting what it planted;
 *   - commander_checkins told every signed-in account who checked in at which
 *     card room;
 *   - the per-table and per-tournament Realtime topics had no rule a private
 *     channel could be opened under (the database half of F5.8);
 *   - tournament_bounties, tournament_deal_votes and
 *     tournament_final_table_events were read with USING (true) while their
 *     tournament is scoped;
 *   - ca_closed_player_labels listed closed people to anon and authenticated;
 *   - the engine's horse chat still wrote table_chat rows, which carry the
 *     author's account id, at anonymous tables.
 *
 * THE FIX, which this pins. Three migrations of 2026-12-10:
 *   20261210053025  grants only (ordinary install)
 *   20261210053032  functions and policies on tables play does not hold
 *   20261210053038  tournament children and the closed list (daily window)
 * and one engine rule (HorseTableTalk.tableRefusal).
 *
 * HOW IT IS PINNED. As its 2026-12-08 sibling: the closing statement must carry
 * the caller check, and EVERY LATER migration that regrants a withdrawn
 * privilege, recreates a policy on a closed table or redefines a guarding
 * function must keep the rule. Behaviour is proved on a real PostgreSQL by
 * tests/sql/access-rules-2026-12-10/run.sh (53 cases, before and after).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const GRANTS = '20261210053025_server_only_helper_predicates_leave_the_browser_roles.sql';
const POLICIES = '20261210053032_club_art_checkins_and_table_topics_ask_who_is_calling.sql';
const WINDOW = '20261210053038_tournament_children_and_closed_labels_follow_their_tournamen.sql';

const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
/** Line comments out, dollar-quoted bodies kept: the checks live in bodies. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');

const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const laterThan = (f: string) => ALL.filter((x) => x > f);

/** The text of `CREATE [OR REPLACE] FUNCTION public.<name>(` up to its closing dollar tag. */
function functionBodies(sql: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(`,
    'gi'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) {
    const tag = /AS\s+(\$[A-Za-z_]*\$)/i.exec(sql.slice(m.index));
    if (!tag) continue;
    const start = m.index + tag.index + tag[0].length;
    const end = sql.indexOf(tag[1], start);
    out.push(sql.slice(m.index, end < 0 ? sql.length : end));
  }
  return out;
}

/** Every `CREATE POLICY ... ON <table> ... ;` statement, whatever its name. */
function policiesOn(sql: string, table: string): string[] {
  const re = new RegExp(
    `CREATE\\s+POLICY\\s+(?:"[^"]+"|[a-z_0-9]+)\\s+ON\\s+(?:ONLY\\s+)?${table.replace('.', '\\.')}\\b[^;]*;`,
    'gi'
  );
  return sql.match(re) ?? [];
}

const HELPERS = [
  'ca_is_reserved_certification_identity',
  'check_duplicate_clips',
  'fn_are_friends',
  'fn_audit_actor_role',
  'fn_ca_club_actor_role',
  'fn_ca_entry_scope_ok',
  'fn_ca_is_club_staff',
  'fn_cash_rejoin_floor',
  'fn_club_role',
  'fn_has_club_role',
  'fn_home_is_approved_member',
  'fn_is_agent_ancestor',
  'fn_is_agent_of_player',
  'fn_resolve_player_club_for_agent',
  'sp_theme_asset_is_owned',
];

const G = code(read(GRANTS));
const P = code(read(POLICIES));
const W = code(read(WINDOW));

describe('the access rules of 2026-12-10 stay closed', () => {
  it('every migration is one transaction with a short lock timeout and no retry', () => {
    for (const f of [GRANTS, POLICIES, WINDOW]) {
      const sql = read(f);
      expect((sql.match(/^BEGIN;/gm) || []).length, f).toBe(1);
      expect((sql.match(/^COMMIT;/gm) || []).length, f).toBe(1);
      expect(sql.trim().endsWith('COMMIT;'), f).toBe(true);
      expect(sql, f).toMatch(/SET LOCAL lock_timeout\s*=\s*'[12]s'/);
      expect(code(sql), f).not.toMatch(/pg_sleep|\bLOCK\s+TABLE\b/i);
      expect(sql, f).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it('only the tournament file waits for the daily break, and it names its locks', () => {
    expect(read(WINDOW).split('\n')[0]).toBe('-- @install-window: daily-maintenance');
    expect(read(WINDOW)).toMatch(
      /^-- @locks: public\.tournament_players, public\.tournament_bounties, public\.tournament_deal_votes, public\.tournament_final_table_events$/m
    );
    for (const f of [GRANTS, POLICIES]) {
      expect(read(f), f).not.toMatch(/@install-window/);
      expect(code(read(f)), f).not.toMatch(
        /\bPOLICY\b[^;]*\bON\s+public\.(tournament_players|tournaments|tables|table_seats|hand_history|clubs|chip_ledger|table_chat)\b/i
      );
    }
    // The grants file carries no DDL at all: nothing in it reloads PostgREST.
    expect(G).not.toMatch(
      /\b(CREATE|ALTER|DROP|COMMENT)\b\s+(OR\s+REPLACE\s+)?(FUNCTION|POLICY|TABLE|VIEW|INDEX|TRIGGER|ON)\b/i
    );
  });
});

describe('F5.11 / F4.11: a helper predicate only the server calls is not a browser RPC', () => {
  it('revokes all fifteen from PUBLIC, anon and authenticated, and keeps the server', () => {
    for (const name of HELPERS) {
      expect(G, name).toMatch(new RegExp(`'public\\.${name}\\([a-z,\\[\\]]+\\)'`));
    }
    expect(squash(G)).toContain(
      "EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);"
    );
    expect(squash(G)).toContain(
      "EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);"
    );
    // A helper that is missing refuses the install rather than being skipped.
    expect(G).toMatch(/RAISE EXCEPTION 'HELPER_GRANTS_PRECONDITION/);
    expect(G).toMatch(
      /RAISE EXCEPTION 'HELPER_GRANTS_POSTCONDITION: a browser role can still execute/
    );
  });

  it('withdraws the engine-only spawn register and the anon check-in grant', () => {
    expect(squash(G)).toContain(
      'REVOKE ALL ON public.tournament_schedule_spawns FROM PUBLIC, anon, authenticated;'
    );
    expect(squash(G)).toContain('REVOKE ALL ON public.commander_checkins FROM PUBLIC, anon;');
  });

  it('no later migration hands a helper, or the spawn register, back to a browser role', () => {
    const names = HELPERS.join('|');
    const grantFn = new RegExp(
      `GRANT\\s+(?:EXECUTE|ALL)[^;]*\\bFUNCTION\\b[^;]*\\b(?:public\\.)?(?:${names})\\s*\\([^;]*\\bTO\\b[^;]*\\b(anon|authenticated|PUBLIC)\\b`,
      'i'
    );
    const grantTable =
      /GRANT\s+[^;]*\bON\s+(?:TABLE\s+)?public\.tournament_schedule_spawns\b[^;]*\bTO\b[^;]*\b(anon|authenticated|PUBLIC)\b/i;
    for (const f of laterThan(GRANTS)) {
      const sql = code(read(f));
      expect(grantFn.test(sql), `${f} grants a server-only helper to a browser role`).toBe(false);
      expect(grantTable.test(sql), `${f} grants the spawn register to a browser role`).toBe(false);
      // A redefinition resets nothing by itself (CREATE OR REPLACE keeps the
      // ACL), but a DROP and CREATE would restore the default PUBLIC grant.
      for (const name of HELPERS) {
        if (
          new RegExp(`DROP\\s+FUNCTION\\s+(?:IF\\s+EXISTS\\s+)?(?:public\\.)?${name}\\b`, 'i').test(
            sql
          )
        ) {
          expect(sql, `${f} drops ${name}: a recreated function must revoke PUBLIC again`).toMatch(
            new RegExp(
              `REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+(?:public\\.)?${name}\\b[^;]*\\bPUBLIC\\b`,
              'i'
            )
          );
        }
      }
    }
  });
});

describe('club art: the first write asks who is calling', () => {
  it('the authority helper binds the caller to the club the object name points at', () => {
    const [fn] = functionBodies(P, 'fn_ca_can_write_club_art');
    expect(fn).toBeTruthy();
    const body = squash(fn);
    expect(body).toContain('SECURITY DEFINER');
    expect(body).toContain('auth.uid() IS NOT NULL');
    expect(body).toContain("substring(p_object_name FROM '^club-cards/([0-9]{1,12})-card')");
    expect(body).toMatch(/\)-banner-'\)/);
    expect(body).toContain('c.owner_id = auth.uid()');
    expect(body).toContain("cm.role IN ('owner', 'co_owner', 'admin')");
    expect(squash(P)).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_can_write_club_art(text) FROM PUBLIC, anon;'
    );
  });

  it('the insert policy asks it, and the update policy asks it beside the 2026-12-08 rule', () => {
    const body = squash(P);
    expect(body).toMatch(
      /CREATE POLICY "club cards authenticated insert" ON storage\.objects FOR INSERT TO authenticated WITH CHECK \( bucket_id = 'club-assets' AND name LIKE 'club-cards\/%' AND public\.fn_ca_can_write_club_art\(name\) \)/
    );
    const update = /CREATE POLICY "club cards owner update"[\s\S]*?\$policy\$/.exec(P)?.[0] ?? '';
    expect(
      (update.match(/public\.fn_ca_can_overwrite_club_card\(name, owner\)/g) || []).length
    ).toBe(2);
    expect((update.match(/public\.fn_ca_can_write_club_art\(name\)/g) || []).length).toBe(2);
  });

  it('no later migration recreates a club-cards write policy, or the helper, without the caller', () => {
    for (const f of laterThan(POLICIES)) {
      const sql = code(read(f));
      for (const m of sql.matchAll(
        /CREATE\s+POLICY\s+"club cards (?:authenticated insert|owner update)"[\s\S]*?(?:\$policy\$|;)/gi
      )) {
        expect(m[0], `${f} recreates a club-cards write policy`).toMatch(
          /fn_ca_can_write_club_art/
        );
      }
      for (const body of functionBodies(sql, 'fn_ca_can_write_club_art')) {
        expect(body, `${f} redefines fn_ca_can_write_club_art`).toMatch(/auth\.uid\(\)/);
        expect(body, `${f} redefines fn_ca_can_write_club_art`).toMatch(
          /owner_id\s*=\s*auth\.uid\(\)/
        );
      }
    }
  });
});

describe('room check-ins are read by that room', () => {
  it('replaces the open read with the room-staff rule, with a cast that cannot raise', () => {
    const body = squash(P);
    expect(body).toContain(
      'DROP POLICY IF EXISTS "authenticated read for realtime" ON public.commander_checkins;'
    );
    expect(body).toMatch(
      /CREATE POLICY commander_checkins_read_by_room_staff ON public\.commander_checkins FOR SELECT TO authenticated USING \( public\.fn_user_is_active_staff_at_venue\( CASE WHEN venue_id BETWEEN 1 AND 2147483647 THEN venue_id::integer END \) \)/
    );
  });

  it('no later migration opens check-ins to a browser role again', () => {
    for (const f of laterThan(POLICIES)) {
      const sql = code(read(f));
      for (const p of policiesOn(sql, 'public.commander_checkins')) {
        expect(p, `${f} creates a policy on commander_checkins`).toMatch(
          /fn_user_is_active_staff_at_venue|TO\s+service_role/i
        );
      }
      expect(
        /GRANT\s+[^;]*\bON\s+(?:TABLE\s+)?public\.commander_checkins\b[^;]*\bTO\b[^;]*\banon\b/i.test(
          sql
        ),
        `${f} grants commander_checkins to anon`
      ).toBe(false);
    }
  });
});

describe('F5.8: a private table or tournament topic is joined by who may read its parent', () => {
  it('the topic helpers restate the parent rule and never cast an unmatched topic', () => {
    const [table] = functionBodies(P, 'fn_ca_realtime_table_viewer');
    const [tournament] = functionBodies(P, 'fn_ca_realtime_tournament_viewer');
    for (const [fn, parent, pattern] of [
      [table, 'public.fn_ca_can_read_table_chat(', '^(table:|table-observers-|mystery-chest-)'],
      [tournament, 'public.fn_ca_can_read_tournament_roster(', '^t-break-'],
    ] as const) {
      expect(fn).toBeTruthy();
      const body = squash(fn);
      expect(body).toContain('SECURITY DEFINER');
      expect(body).toContain('auth.uid() IS NOT NULL');
      expect(body).toContain(parent);
      expect(body).toContain(pattern);
      // CASE, not AND: SQL does not promise the order of an AND, and a cast
      // that raised on another feature's topic would refuse that join.
      expect(body).toMatch(/CASE WHEN p_topic ~ '[^']+' THEN right\(p_topic, 36\)::uuid END/);
      expect(body).not.toMatch(/split_part\(/);
    }
    expect(squash(P)).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_realtime_table_viewer(text) FROM PUBLIC, anon;'
    );
    expect(squash(P)).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_realtime_tournament_viewer(text) FROM PUBLIC, anon;'
    );
  });

  it('three policies: table viewers receive and send, nobody sends a chest or a tournament event', () => {
    const policies = policiesOn(P, 'realtime.messages').map(squash);
    expect(policies).toHaveLength(3);
    const byName = (n: string) => policies.find((p) => p.includes(`"${n}"`)) ?? '';
    expect(byName('table viewers receive table topics')).toMatch(
      /FOR SELECT TO authenticated USING \(extension IN \('broadcast', 'presence'\) AND topic = realtime\.topic\(\) AND public\.fn_ca_realtime_table_viewer\(realtime\.topic\(\)\)\)/
    );
    const send = byName('table viewers send on table topics');
    expect(send).toMatch(/FOR INSERT TO authenticated WITH CHECK/);
    expect(send).toContain("left(COALESCE(realtime.topic(), ''), 14) <> 'mystery-chest-'");
    expect(send).toContain('public.fn_ca_realtime_table_viewer(realtime.topic())');
    expect(byName('tournament viewers receive tournament events')).toMatch(
      /FOR SELECT TO authenticated USING \(extension = 'broadcast' AND topic = realtime\.topic\(\) AND public\.fn_ca_realtime_tournament_viewer\(realtime\.topic\(\)\)\)/
    );
    // No policy lets a browser send on t-break-<id>.
    expect(
      policies.filter((p) => /FOR INSERT/.test(p) && /tournament_viewer/.test(p))
    ).toHaveLength(0);
  });

  it('no later migration redefines a topic helper without the parent rule', () => {
    for (const f of laterThan(POLICIES)) {
      const sql = code(read(f));
      for (const body of functionBodies(sql, 'fn_ca_realtime_table_viewer')) {
        expect(body, f).toMatch(/auth\.uid\(\)/);
        expect(body, f).toMatch(/fn_ca_can_read_table_chat/);
      }
      for (const body of functionBodies(sql, 'fn_ca_realtime_tournament_viewer')) {
        expect(body, f).toMatch(/auth\.uid\(\)/);
        expect(body, f).toMatch(/fn_ca_can_read_tournament_roster/);
      }
    }
  });
});

describe('the other tournament children follow their tournament', () => {
  const CHILDREN = [
    ['public.tournament_bounties', 'tournament_bounties_public_read'],
    ['public.tournament_deal_votes', 'tdv_read'],
    ['public.tournament_final_table_events', 'tournament_final_table_events_read'],
  ] as const;

  it('drops each open read and installs one that asks the roster rule', () => {
    const body = squash(W);
    for (const [table, open] of CHILDREN) {
      expect(body).toContain(`DROP POLICY IF EXISTS ${open} ON ${table};`);
      const made = policiesOn(W, table);
      expect(made, table).toHaveLength(1);
      expect(made[0], table).toMatch(/FOR SELECT/);
      expect(made[0], table).toContain('public.fn_ca_can_read_tournament_roster(tournament_id)');
      expect(squash(made[0]), table).not.toMatch(/USING \(\s*true\s*\)/i);
    }
    expect(body).toContain('REVOKE ALL ON public.tournament_deal_votes FROM anon;');
    // The people a row names keep their own row.
    expect(body).toContain('eliminated_player_id = (SELECT auth.uid())');
    expect(body).toContain('collector_player_id = (SELECT auth.uid())');
  });

  it('no later migration gives a browser role a read that ignores the tournament', () => {
    for (const f of laterThan(WINDOW)) {
      const sql = code(read(f));
      for (const [table] of CHILDREN) {
        for (const p of policiesOn(sql, table)) {
          if (!/FOR\s+(SELECT|ALL)\b/i.test(p) && /FOR\s+(INSERT|UPDATE|DELETE)\b/i.test(p))
            continue;
          expect(p, `${f} creates a read policy on ${table}`).toMatch(
            /fn_ca_can_read_tournament_roster|TO\s+service_role/i
          );
        }
      }
    }
  });
});

describe('the closed-person list is asked, not read', () => {
  it('one definer function answers one bit from the one definition', () => {
    const [fn] = functionBodies(W, 'fn_ca_player_account_is_closed');
    expect(fn).toBeTruthy();
    const body = squash(fn);
    expect(body).toContain('SECURITY DEFINER');
    expect(body).toContain('RETURNS boolean');
    expect(body).toContain(
      'SELECT EXISTS ( SELECT 1 FROM public.ca_closed_player_labels closed WHERE closed.id = p_user_id )'
    );
    // The anon policy calls it as a signed-out reader.
    expect(squash(W)).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_player_account_is_closed(uuid) TO anon, authenticated, service_role;'
    );
  });

  it('both restrictive policies ask the function and the list loses its browser grants', () => {
    const policies = policiesOn(W, 'public.tournament_players').map(squash);
    expect(policies).toHaveLength(2);
    for (const p of policies) {
      expect(p).toMatch(/AS RESTRICTIVE FOR SELECT/);
      expect(p).toContain('NOT public.fn_ca_player_account_is_closed(user_id)');
      expect(p).not.toContain('ca_closed_player_labels');
    }
    expect(policies.find((p) => /TO authenticated/.test(p))).toContain(
      '(SELECT public.fn_is_platform_admin())'
    );
    // anon may not execute fn_is_platform_admin: its policy must not name it.
    expect(policies.find((p) => /TO anon/.test(p))).not.toContain('fn_is_platform_admin');
    expect(squash(W)).toContain(
      'REVOKE ALL ON public.ca_closed_player_labels FROM PUBLIC, anon, authenticated;'
    );
  });

  it('the anon-executable helper is accounted for in both anon definer lists', () => {
    const staticList = JSON.parse(
      readFileSync(
        resolve(process.cwd(), 'scripts/ci/definer-authorization.allowlist.json'),
        'utf8'
      )
    ) as { anonPublicSurface: Record<string, string> };
    const liveList = JSON.parse(
      readFileSync(resolve(process.cwd(), 'docs/security/anon-executable-definers.json'), 'utf8')
    ) as { allowed: Array<{ fn: string; reason: string }> };
    expect(staticList.anonPublicSurface.fn_ca_player_account_is_closed).toBeTruthy();
    expect(liveList.allowed).toContainEqual(
      expect.objectContaining({
        fn: 'fn_ca_player_account_is_closed(p_user_id uuid)',
        reason: 'anon-policy',
      })
    );
  });

  it('no later migration hands the list back to a browser role or has a policy read it', () => {
    for (const f of laterThan(WINDOW)) {
      const sql = code(read(f));
      expect(
        /GRANT\s+[^;]*\bON\s+(?:TABLE\s+)?public\.ca_closed_player_labels\b[^;]*\bTO\b[^;]*\b(anon|authenticated|PUBLIC)\b/i.test(
          sql
        ),
        `${f} grants the closed-person list to a browser role`
      ).toBe(false);
      for (const p of policiesOn(sql, 'public.tournament_players')) {
        expect(
          p,
          `${f}: a policy evaluated as the reader selects the closed-person list`
        ).not.toMatch(/ca_closed_player_labels/);
      }
      for (const body of functionBodies(sql, 'fn_ca_player_account_is_closed')) {
        expect(body, f).toMatch(/RETURNS boolean/i);
        expect(body, f).toMatch(/ca_closed_player_labels/);
      }
    }
  });
});

describe('a chat row carries its author: no horse line at an anonymous table', () => {
  it('the engine refuses before any other rule, on the table row alone', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'server/src/services/HorseTableTalk.ts'),
      'utf8'
    );
    const fn = src.slice(src.indexOf('export function tableRefusal('));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    expect(body).toMatch(
      /tableRefusal\(table: TalkTable\): TableRefusal \| null \{\s+if \(table\.hidesIdentity\) return 'anonymous';/
    );
    expect(src).toContain('hidesIdentity: tableMayHideIdentity(tableInfo),');
  });
});
