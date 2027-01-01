/**
 * LAW: A NEW NOTIFICATION SAYS WHO IT IS FOR, AND A DOOR REFUSES WHEN IT DOES
 * NOT KNOW WHO IS ASKING (2026-12-31)
 *
 * On New Year's Eve the owner was invited to a game in a club he had never
 * joined. Every writer of a notification chose its own recipients, so each new
 * one could get it wrong again. 20270101041530 put one question in front of them
 * all (smarter_private.club_notice_may_reach): a notice that brings somebody to a
 * club or a game reaches only people in it. A kind nobody has named is kept
 * inside its club, so this law asks the author of a new one to say which it is:
 *
 *   -- @notification-audience: <type>=club
 *   -- @notification-audience: <type>=person
 *
 * 'person' also needs the type in smarter_private.notification_audience.
 *
 * The same review found three doors any signed-in account could use on any club:
 * somebody with no row in the club has no role, so NOT (owner OR role IN (...))
 * was unknown, and IF does not act on unknown. 20270101041527 closed them, and
 * the second law below keeps the shape from coming back.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const RULE = '20270101041530_a_club_notification_stays_inside_its_club.sql';
const DOORS = '20270101041527_only_a_clubs_players_reach_its_games.sql';
const read = (file: string) => readFileSync(resolve(DIR, file), 'utf8');
const ALL = readdirSync(DIR)
  .filter((file) => /^\d{14}_.*\.sql$/.test(file))
  .sort();
const after = (file: string) => ALL.filter((name) => name > file);
const code = (sql: string) => sql.replace(/--[^\n]*/g, '');

/** The kinds the newest definition of the list names as the recipient's own. */
const personal = () => {
  const definition = /FUNCTION smarter_private\.notification_audience\([\s\S]*?\$function\$;/;
  const newest = ALL.filter((file) => file >= RULE && definition.test(read(file))).at(-1)!;
  return new Set([...definition.exec(read(newest))![0].matchAll(/'(\w+)'/g)].map((m) => m[1]));
};

/** Every notification statement, with the kind it writes where that is a literal. */
function written(sql: string) {
  return [...code(sql).matchAll(/INSERT\s+INTO\s+(?:public\.)?notifications\b[\s\S]*?;/gi)].map(
    ([statement]) =>
      [...statement.matchAll(/'([a-z][a-z0-9]*(?:_[a-z0-9]+)+|bonus|system)'/g)].map((m) => m[1])
  );
}

/** What is wrong with the notifications a migration writes; empty when nothing is. */
export function audienceFaults(sql: string, people: Set<string>) {
  const said = new Map(
    [...sql.matchAll(/^-- @notification-audience: (\w+)=(club|person)$/gm)].map((m) => [m[1], m[2]])
  );
  const faults = [...said]
    .filter(([type, audience]) => audience === 'person' && !people.has(type))
    .map(([type]) => `${type} is declared personal and is not in notification_audience`);
  for (const types of written(sql))
    if (!types.some((type) => people.has(type) || said.has(type)))
      faults.push(
        `a notification (${types.join(', ') || 'kind not written out'}) does not say who it is for`
      );
  return faults;
}

/** IF NOT (... role IN (...)) with a role that may be missing and is not settled by COALESCE. */
export function unknownRoleDoors(sql: string) {
  return [
    ...code(sql).matchAll(
      /IF\s+NOT\s*\((?:(?!\bTHEN\b)[\s\S])*?\b(v_\w*role)\s+IN\s*\((?:(?!\bTHEN\b)[\s\S])*?\bTHEN\b/gi
    ),
  ]
    .map(([statement]) => statement.replace(/\s+/g, ' '))
    .filter((statement) => !/COALESCE/i.test(statement));
}

describe('a notification stays with the people it concerns', () => {
  it('asks the shared rule before every notification', () => {
    const guard =
      /CREATE OR REPLACE FUNCTION public\.fn_notification_delivery_guard\(\)[\s\S]*?\$function\$;/;
    for (const file of ALL.filter((name) => name >= RULE)) {
      const body = guard.exec(read(file))?.[0];
      if (body) expect(body, file).toContain('smarter_private.club_notice_may_reach(NEW.type');
      if (body) expect(body, file).toMatch(/club_notice_may_reach[\s\S]*?RETURN NULL;/);
    }
  });

  it('keeps a kind nobody has named inside its club', () => {
    const definition = read(RULE);
    expect(definition).toContain("THEN 'person' ELSE 'club' END");
    for (const type of ['table_invite', 'tournament_starting', 'waitlist_seat_open', 'venue_alert'])
      expect(personal().has(type), type).toBe(false);
  });

  it('asks every later migration to say who its notifications are for', () => {
    const people = personal();
    const faults = after(RULE).flatMap((file) =>
      audienceFaults(read(file), people).map((fault) => `${file}: ${fault}`)
    );
    expect(faults).toEqual([]);
  });

  it('tells a stated audience from an unstated one', () => {
    const insert = (type: string) =>
      `INSERT INTO public.notifications(user_id, type) VALUES (v_user, '${type}');`;
    const people = new Set(['ticket_received']);
    expect(audienceFaults(insert('ticket_received'), people)).toEqual([]);
    expect(audienceFaults(insert('game_of_the_day'), people)).toHaveLength(1);
    expect(
      audienceFaults(
        `-- @notification-audience: game_of_the_day=club\n${insert('game_of_the_day')}`,
        people
      )
    ).toEqual([]);
    expect(
      audienceFaults(
        `-- @notification-audience: game_of_the_day=person\n${insert('game_of_the_day')}`,
        people
      )
    ).toHaveLength(1);
  });

  it('leaves one place in the engine that writes a notification, to the people it paid', () => {
    const writers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = resolve(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name))
          if (
            /from\('(?:notifications|push_outbox)'\)\s*\.(?:insert|upsert)/.test(
              readFileSync(path, 'utf8')
            )
          )
            writers.push(path.slice(ROOT.length + 1));
      }
    };
    walk(resolve(ROOT, 'server/src'));
    expect(writers).toEqual(['server/src/services/supabase/bbj.ts']);
  });
});

describe('a door that does not know the caller refuses', () => {
  it('never tests a missing role without settling it', () => {
    const doors = ALL.filter((file) => file >= DOORS).flatMap((file) =>
      unknownRoleDoors(read(file)).map((door) => `${file}: ${door}`)
    );
    expect(doors).toEqual([]);
  });

  it('knows the shape that let everybody in', () => {
    const door = "IF NOT (v_owner OR v_role IN ('owner', 'admin')) THEN";
    expect(unknownRoleDoors(door)).toHaveLength(1);
    expect(
      unknownRoleDoors(door.replace('(v_owner', 'COALESCE(v_owner').replace('))', '), false)'))
    ).toEqual([]);
  });
});
