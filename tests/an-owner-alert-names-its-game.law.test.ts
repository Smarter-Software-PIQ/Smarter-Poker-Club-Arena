import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * AN OWNER ALERT NAMES ITS GAME (owner order, Dan, 2026-12-25: "TELL ME WHAT
 * THE ISSUE IS, WHAT TABLE OR TOURNAMENT IS EFFECTED IN THE MESSAGE").
 *
 * The page used to repeat a metric's summary, and a metric carries a count and
 * no name. This reads the NEWEST definition of the page, its subject and the
 * list of alerts that reach it, so a later migration that adds an alert without
 * a subject, or drops the subject from the page, is refused before it merges.
 *
 * Registry: docs/laws.d/tests-an-owner-alert-names-its-game.md
 * Behaviour, on real PostgreSQL: tests/unit/anOwnerAlertNamesItsGame.pg.test.ts
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const flat = (s: string) =>
  s
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\s+/g, ' ');

function newest(name: string): { file: string; body: string } {
  for (const file of [...files].reverse()) {
    const text = readFileSync(resolve(dir, file), 'utf8');
    const at = text.lastIndexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
    if (at < 0) continue;
    const rest = text.slice(at);
    const tag = /AS\s+(\$\w*\$)/.exec(rest);
    if (!tag) continue;
    const from = tag.index + tag[0].length;
    return { file, body: rest.slice(from, rest.indexOf(tag[1], from)) };
  }
  throw new Error(`${name} is not defined in any migration`);
}

describe('an owner alert says which table or tournament it is about', () => {
  const route = newest('public.fn_ca_a_real_alert_reaches_the_owner').body;
  const subject = newest('smarter_private.ca_owner_alert_subject').body;

  it('the page asks for the subject and leads the Messenger text with it', () => {
    expect(route).toContain('OWNER_ALERT_NAMES_ITS_GAME_20261225');
    expect(route).toContain(
      'smarter_private.ca_owner_alert_subject(NEW.alertname, v_table_id::uuid, v_tournament_id::uuid)'
    );
    expect(route).toMatch(/left\(upper\(v_headline\) \|\| E'\\n' \|\| left\(v_summary/);
    // The push guard and the World Hub route the bell by this exact title.
    expect(route).toContain("WHEN 'dealing' THEN 'Tables Have Stopped Dealing'");
    expect(route).toMatch(/v_rec, 'system', v_title,/);
  });

  it('every alert that pages as dealing has a subject', () => {
    const kinds = newest('public.fn_ca_owner_page_kind').body;
    const names = [
      ...kinds.matchAll(
        /p_alertname (?:IN \(([^)]*)\)|= ('\w+') AND p_severity = 'critical') THEN 'dealing'/g
      ),
    ]
      .flatMap((m) => [...(m[1] ?? m[2]).matchAll(/'(\w+)'/g)])
      .map((m) => m[1]);
    expect(names).toContain('TournamentNeverStarted');
    expect(names.length).toBeGreaterThan(10);
    for (const name of names)
      expect(subject, `${name} would page without naming what is affected`).toContain(`'${name}'`);
  });

  it("a game in somebody else's club never reaches the owner", () => {
    // Owner order 2026-12-30: "do not give me random notification's from random clubs".
    const f = flat(route);
    expect(f).toMatch(
      /IF v_kind IN \('dealing', 'stage_held'\) THEN .*? IF v_subject \? 'outside_owners_clubs' THEN RETURN NULL; END IF; END IF; SELECT \* INTO v_state/
    );
    const s = flat(subject);
    // Every list of games asks whose club each one is in before it counts it.
    const loops = s.match(/(?<!END) LOOP /g)!.length;
    expect(loops).toBeGreaterThanOrEqual(3);
    expect(s.match(/LOOP IF NOT r\.is_his THEN/g)).toHaveLength(loops);
  });

  it('one stuck event is one message, until the 12 hour reminder', () => {
    // Since 20261231203636 the reminder is counted for each event on its own.
    expect(flat(route)).toMatch(
      /ca_owner_games_may_page\(v_kind, v_keys, v_now, c_reminder, CASE WHEN NEW\.alertname = 'TournamentNeverStarted' THEN NULL ELSE c_new_episode END\)/
    );
    expect(route).toContain("c_reminder CONSTANT interval := interval '12 hours';");
  });

  it('a held repeat never silences the next outage, and a new event is news at once', () => {
    const f = flat(route);
    expect(f).toMatch(
      /last_firing_at = CASE WHEN v_same_subject THEN last_firing_at ELSE v_now END/
    );
    // Any one game he has not been told about is enough, whatever the kind's
    // own count says. One he was told about as the same freeze seen another way
    // is not news (20270101193211).
    expect(f).toMatch(
      /IF v_kind IN \('dealing', 'stage_held'\) THEN v_subject_key := .*? v_page := v_may_page; v_same_subject := v_told_before;/
    );
    expect(flat(newest('smarter_private.ca_owner_games_may_page').body)).toMatch(
      /SELECT bool_or\(a\.game IS NULL AND \(g\.last_paged_at IS NULL OR/
    );
    expect(f).toMatch(/last_subject_key = COALESCE\(v_subject_key, v_state\.last_subject_key\)/);
  });
});
