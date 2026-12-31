import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A frozen tournament alert reaches the owner's bell and Messenger.
 *
 * On 2026-12-30 the Nightly 35K (8dc7e413) was restarted by the engine's stall
 * watchdog about nine times in 40 minutes and nothing reached the owner: the
 * owner page route pages only the alert names fn_ca_owner_page_kind lists, and
 * two critical alerts that did fire (PokerSettlementBlocked,
 * fn_ca_bust_backlog_page) were not on that list. Migration 20261231035435
 * maps the three critical alerts that mean "one running tournament is frozen"
 * (TournamentRestartLoop, TournamentDatabaseLaneStarved,
 * TournamentBustsNotRecorded) to their own kind with their own episode clock,
 * titles the page, treats one tournament as one issue and pages only for a
 * tournament in the owner's own clubs (owner order 21:53 the same night). A later full
 * redefinition of either function that drops the kind is refused here.
 *
 * Registry: docs/laws.d/tests-a-frozen-tournament-alert-reaches-the-owner.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const VERSION = '20261231035435';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const file = files.find((f) => f.startsWith(VERSION));
const sql = file ? readFileSync(resolve(dir, file), 'utf8') : '';
const later = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const);
const ALERTS = [
  'TournamentRestartLoop',
  'TournamentDatabaseLaneStarved',
  'TournamentBustsNotRecorded',
];

describe('a frozen tournament alert reaches the owner', () => {
  it('is one transaction, pinned to the bodies it patches, with live proofs', () => {
    expect(file).toBeDefined();
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_owner_page_kind\(text,text,text\)=[0-9a-f]{32}$/m
    );
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_a_real_alert_reaches_the_owner\(\)=[0-9a-f]{32}$/m
    );
    expect(sql.match(/^-- @live-proof: /gm)!.length).toBeGreaterThanOrEqual(6);
    expect(sql).toContain('anchor did not match exactly once');
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('maps the three critical alerts from Alertmanager to their own kind, and nothing else', () => {
    expect(sql).toContain(
      "WHEN p_source = ''alertmanager'' AND p_alertname IN (''TournamentRestartLoop'', ''TournamentDatabaseLaneStarved'', ''TournamentBustsNotRecorded'') AND p_severity = ''critical'' THEN ''tournament_frozen''"
    );
    for (const alert of ALERTS)
      expect(sql).toContain(
        `-- @live-proof: public.fn_ca_owner_page_kind('alertmanager', '${alert}', 'critical') = 'tournament_frozen'`
      );
    // The warning twin and a warning severity never page.
    expect(sql).toContain(
      "fn_ca_owner_page_kind('alertmanager', 'TournamentDatabaseLaneStarvedDatabaseSilent', 'warning') IS NOT NULL"
    );
    expect(sql).toContain(
      "fn_ca_owner_page_kind('alertmanager', 'TournamentRestartLoop', 'warning') IS NOT NULL"
    );
  });

  it('gives the kind its own episode clock and title', () => {
    expect(sql).toMatch(/'stage_held', 'tournament_frozen'\)\) NOT VALID;/);
    expect(sql).toContain(
      "INSERT INTO public.ca_owner_page_state (kind) VALUES ('tournament_frozen') ON CONFLICT (kind) DO NOTHING;"
    );
    expect(sql).toContain("WHEN ''tournament_frozen'' THEN ''Tournament Is Frozen''");
  });

  it('one tournament is one issue for 30 minutes, another tournament pages at once, anti-flap still holds', () => {
    const rule = sql.slice(sql.indexOf('-- A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230'));
    expect(rule).toMatch(/IF v_kind = 'tournament_frozen' THEN/);
    expect(rule).toMatch(/NEW\.payload->'alert'->'labels'->>'tournament_id'/);
    expect(rule).toMatch(/IF NOT v_dampened THEN\s+v_page := NOT v_same_subject/);
    expect(rule).toMatch(/v_now - v_state\.last_paged_at >= interval '30 minutes'/);
  });

  it("pages only for a tournament in the owner's own clubs, and an unreadable one is his", () => {
    const rule = sql.slice(
      sql.indexOf('-- A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230'),
      sql.indexOf('$rule$);')
    );
    const own = rule.slice(rule.indexOf('-- A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230'));
    expect(own.length).toBeGreaterThan(100);
    // The same three ways pull request #15319 states: owner, active member, union he owns.
    expect(own).toMatch(/c\.owner_id = r\.user_id/);
    expect(own).toMatch(/m\.status = 'active' AND m\.departed_at IS NULL/);
    expect(own).toMatch(/u\.owner_id = r\.user_id AND u\.id IN \(c\.union_id, t\.union_id\)/);
    expect(own).toMatch(/r\.scope = 'platform' AND r\.active AND r\.senior/);
    // It stops before the page state is written, so it cannot hold back one that is his.
    expect(own.indexOf('RETURN NULL;')).toBeGreaterThan(0);
    expect(own.indexOf('RETURN NULL;')).toBeLessThan(own.indexOf('v_subject_key :='));
    // Only a well-formed id is cast; a missing tournament or club row still pages.
    expect(own).toMatch(/IF v_tournament_id ~\* '\^\[0-9a-f\]\{8\}/);
    expect(own).toMatch(/JOIN public\.clubs c ON c\.id = t\.club_id/);
    expect(sql).toContain("a frozen tournament in somebody else''s club reached the owner page");
    expect(sql).toContain(
      "-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230') > 0"
    );
  });

  it('proves the page, the hold and the second tournament before COMMIT, and unwinds', () => {
    const probe = sql.slice(sql.indexOf('-- @probe-for: public.fn_ca_owner_page_kind'));
    expect(probe).toMatch(/a frozen tournament did not page/);
    expect(probe).toMatch(/did not reach the owner''s bell with its summary/);
    expect(probe).toMatch(/a frozen tournament did not reach the owner''s Messenger/);
    expect(probe).toMatch(/a second alert about the same tournament paged again/);
    expect(probe).toMatch(/another frozen tournament did not page at once/);
    expect(probe).toMatch(/RAISE EXCEPTION 'probe-unwind'/);
  });

  it('is never dropped by a later full redefinition', () => {
    for (const [name, text] of later) {
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_a_real_alert_reaches_the_owner\(/.test(text)) {
        expect(
          text,
          `${name} redefines the owner page route without the frozen tournament rule`
        ).toMatch(/A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230/);
        // Either this file's own test or the shared one (#15319) covering the kind.
        expect(
          text,
          `${name} redefines the owner page route and a frozen tournament in another club would page`
        ).toMatch(
          /A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230|v_kind IN \([^)]*'tournament_frozen'[^)]*\)[\s\S]{0,900}outside_owners_clubs/
        );
      }
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_owner_page_kind\(/.test(text)) {
        for (const alert of ALERTS)
          expect(text, `${name} redefines the page kinds without ${alert}`).toContain(`'${alert}'`);
      }
    }
  });
});
