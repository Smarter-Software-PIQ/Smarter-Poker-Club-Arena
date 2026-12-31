import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A blocked settlement and a knockout backlog reach the owner's bell and
 * Messenger, in plain words, for his own games only.
 *
 * While the Nightly 35K (8dc7e413) froze on 2026-12-30, PokerSettlementBlocked
 * fired critical from 20:46:47 Chicago and public.fn_ca_bust_backlog_page
 * raised at 21:23, and neither reached the owner: fn_ca_owner_page_kind listed
 * neither name. Migration 20261231060107 (stacked on 20261231035435) maps the
 * knockout watch to the kind tournament_frozen and the blocked settlement to
 * its own kind settlement_blocked, words both for the owner, names his games,
 * sends nothing when none is his, and repeats after 30 minutes at the
 * earliest. A later full redefinition that drops any of it is refused here.
 * The night's alerts are replayed on real PostgreSQL in
 * tests/unit/aBlockedSettlementReachesTheOwner.pg.test.ts.
 *
 * Registry: docs/laws.d/tests-a-blocked-settlement-and-a-knockout-backlog-reach-the-owner.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const VERSION = '20261231060107';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const file = files.find((f) => f.startsWith(VERSION));
const sql = file ? readFileSync(resolve(dir, file), 'utf8') : '';
const later = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const);
const between = (from: string, to: string) =>
  sql.slice(sql.indexOf(from), sql.indexOf(to, sql.indexOf(from)));

describe('a blocked settlement and a knockout backlog reach the owner', () => {
  it('is one transaction, pinned to the bodies 20261231035435 leaves, with live proofs', () => {
    expect(file).toBeDefined();
    expect(files.some((f) => f.startsWith('20261231035435'))).toBe(true);
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    // The pre-images are the post-images its base declares.
    const base = readFileSync(
      resolve(dir, files.find((f) => f.startsWith('20261231035435'))!),
      'utf8'
    );
    for (const signature of [
      'public.fn_ca_owner_page_kind(text,text,text)',
      'public.fn_ca_a_real_alert_reaches_the_owner()',
    ]) {
      const pre = sql.match(
        new RegExp(`^-- @replaces-md5: ${signature.replace(/[().]/g, '\\$&')}=([0-9a-f]{32})$`, 'm')
      );
      expect(pre, signature).not.toBeNull();
      expect(base).toContain(`'${pre![1]}')`);
      expect(sql).toMatch(new RegExp(`'${pre![1]}', '[0-9a-f]{32}'\\)`));
    }
    expect(sql.match(/^-- @live-proof: /gm)!.length).toBeGreaterThanOrEqual(6);
    expect(sql).toContain('anchor did not match exactly once');
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('maps the two alerts at critical from their own sources, and nothing else', () => {
    expect(sql).toContain(
      "WHEN p_source = 'financial-alerts-backfill' AND p_alertname = 'fn_ca_bust_backlog_page' AND p_severity = 'critical' THEN 'tournament_frozen'"
    );
    expect(sql).toContain(
      "WHEN p_source = 'alertmanager' AND p_alertname = 'PokerSettlementBlocked' AND p_severity = 'critical' THEN 'settlement_blocked'"
    );
    // The mirrors of the same alert and a warning never page.
    for (const refusal of [
      "fn_ca_owner_page_kind('alertmanager', 'PokerSettlementBlocked', 'warning') IS NOT NULL",
      "fn_ca_owner_page_kind('financial-alerts-updates', 'fn_ca_bust_backlog_page', 'critical') IS NOT NULL",
      "fn_ca_owner_page_kind('drift-incidents-backfill', 'financial_alerts:fn_ca_bust_backlog_page', 'critical') IS NOT NULL",
    ])
      expect(sql).toContain(refusal);
    expect(sql).toMatch(/'tournament_frozen',\s+'settlement_blocked'\)\) NOT VALID;/);
    expect(sql).toContain(
      "INSERT INTO public.ca_owner_page_state (kind) VALUES ('settlement_blocked') ON CONFLICT (kind) DO NOTHING;"
    );
  });

  it("words both for the owner: what players see, never the engineer's terms", () => {
    const knockout = between(
      '-- A_KNOCKOUT_BACKLOG_REACHES_THE_OWNER_20261230',
      '$n$ || c_summary_old'
    );
    expect(knockout).toMatch(/knocked out of %s %s waited %s minutes to be recorded out/);
    expect(knockout).toMatch(/NEW\.payload->'original_event'->'context'->>'tournament_name'/);
    expect(knockout).toMatch(/They still show at their tables with no chips/);
    const subject = between(
      'CREATE OR REPLACE FUNCTION smarter_private.ca_owner_settlement_blocked_subject()',
      '$function$;'
    );
    expect(subject).toMatch(/Players there see their table frozen after a hand ends\./);
    expect(subject).toMatch(/'headline', 'Tables Are Stuck After A Hand'/);
    expect(sql).toContain("WHEN 'settlement_blocked' THEN 'Tables Are Stuck After A Hand'");
    // Nothing the owner reads is written in the engineer's terms.
    const said = [
      knockout.match(/'(%s knocked out of [^']+)'/)![1],
      subject.match(/c_what CONSTANT text := '([^']+)'/)![1],
      ...[...subject.matchAll(/format\('([^']+)'/g)].map((m) => m[1]),
      ...[...subject.matchAll(/c_what \|\| '([^']+)'/g)].map((m) => m[1]),
    ];
    expect(said.length).toBeGreaterThanOrEqual(6);
    expect(said.join(' ')).not.toMatch(/settlement|f06|bust|backlog|generation|lane|receipt|fn_/i);
  });

  it("sends only the owner's own games, and decides that before the page state", () => {
    const subject = between(
      'CREATE OR REPLACE FUNCTION smarter_private.ca_owner_settlement_blocked_subject()',
      '$function$;'
    );
    expect(subject).toMatch(/c\.owner_id = rc\.user_id/);
    expect(subject).toMatch(/m\.status = 'active' AND m\.departed_at IS NULL/);
    expect(subject).toMatch(/u\.owner_id = rc\.user_id AND u\.id = c\.union_id/);
    expect(subject).toMatch(
      /IF v_his_games = 0 OR \(v_stopped_anywhere > 0 AND v_his_stopped = 0\) THEN\s+RETURN jsonb_build_object\('outside_owners_clubs'/
    );
    expect(subject).toMatch(/STABLE SECURITY DEFINER\n SET search_path TO 'pg_catalog', 'public'/);
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.ca_owner_settlement_blocked_subject() FROM PUBLIC, anon, authenticated;'
    );
    const rule = between(
      '-- A_BLOCKED_SETTLEMENT_REACHES_THE_OWNER_20261230',
      '$n$);\n  EXECUTE v_page;'
    );
    expect(rule).toMatch(/IF v_subject \? 'outside_owners_clubs' THEN\s+RETURN NULL;/);
    expect(rule).toMatch(
      /IF NOT v_dampened THEN\s+v_page := v_state\.last_paged_at IS NULL\s+OR v_now - v_state\.last_paged_at >= interval '30 minutes';/
    );
    // The knockout watch's tournament is read from its own context, under the base's own-clubs test.
    expect(sql).toMatch(
      /NULLIF\(btrim\(NEW\.payload->'original_event'->'context'->>'tournament_id'\), ''\)\);\n {4}-- A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230/
    );
  });

  it('proves both pages, both holds and the quiet case before COMMIT, and unwinds', () => {
    const probe = sql.slice(sql.indexOf('-- @probe-for: public.fn_ca_owner_page_kind'));
    expect(probe).toMatch(/^-- @probe-for: smarter_private\.ca_owner_settlement_blocked_subject$/m);
    for (const said of [
      'a knockout backlog did not page',
      "a knockout backlog did not reach the owner''s bell in plain words",
      'a second knockout backlog alert about the same tournament paged again',
      "a blocked settlement that is about nobody of the owner''s moved the page state",
      'a blocked settlement did not page',
      'a blocked settlement that fired again at once paged again',
      "RAISE EXCEPTION 'probe-unwind'",
    ])
      expect(probe).toContain(said);
  });

  it('is never dropped by a later full redefinition', () => {
    for (const [name, text] of later) {
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_a_real_alert_reaches_the_owner\(/.test(text)) {
        for (const marker of [
          'A_BLOCKED_SETTLEMENT_REACHES_THE_OWNER_20261230',
          'A_KNOCKOUT_BACKLOG_REACHES_THE_OWNER_20261230',
        ])
          expect(text, `${name} redefines the owner page route without ${marker}`).toContain(
            marker
          );
      }
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_owner_page_kind\(/.test(text)) {
        for (const alert of ['PokerSettlementBlocked', 'fn_ca_bust_backlog_page'])
          expect(text, `${name} redefines the page kinds without ${alert}`).toContain(`'${alert}'`);
      }
    }
  });
});
