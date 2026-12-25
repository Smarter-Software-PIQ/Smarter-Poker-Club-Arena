import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A held tournament day reaches the owner, and every critical owner page
 * reaches his Messenger.
 *
 * Owner order, 2026-12-25 10:41 Chicago: an issue that needs him belongs in the
 * daily email; a critical one is also sent to his Messenger inside Smarter
 * Poker. Until 20261225165344 a multi-day day held after a refused bag was
 * written down (20261217215729) and shown on the operator board (#13616), and
 * nothing else heard it; the owner page route wrote the bell and never
 * Messenger. This law keeps the three wires in place: the stage receipt raises
 * the alert, the route sends every page it sends to Messenger too, and the
 * daily email lists the held day. A later full redefinition of either function
 * that drops its wire is refused here.
 *
 * Registry: docs/laws.d/tests-a-held-tournament-day-reaches-the-owner.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const VERSION = '20261225165344';
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const file = files.find((f) => f.startsWith(VERSION));
const sql = file ? readFileSync(resolve(dir, file), 'utf8') : '';
const later = files.filter((f) => f.slice(0, 14) > VERSION).map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const);

describe('a held tournament day reaches the owner', () => {
  it('raises one critical TournamentDayHeld from the stage receipt, and the reopen resolves it', () => {
    expect(file).toBeDefined();
    expect(sql).toMatch(/CREATE TRIGGER tournament_day_held_reaches_the_owner\s+AFTER INSERT ON public\.tournament_stage_transitions\s+FOR EACH ROW WHEN \(NEW\.kind IN \('blocked', 'unblocked'\)\)/);
    expect(sql).toMatch(/'tournament-stage-watch', v_key, 'TournamentDayHeld', 'firing', 'critical'/);
    expect(sql).toMatch(/'tournament-stage-watch', v_key, 'TournamentDayHeld', 'resolved', 'critical'/);
    // A lost alert never undoes the block it reports.
    expect(sql).toMatch(/ca_tournament_day_held_trigger failed for %/);
  });

  it('pages the owner as stage_held, and every page the route sends goes to Messenger too', () => {
    expect(sql).toMatch(/p_alertname = ''TournamentDayHeld'' AND p_severity = ''critical'' THEN ''stage_held''/);
    expect(sql).toMatch(/WHEN ''stage_held'' THEN ''Tournament Day Is Held''/);
    const wire = sql.slice(sql.indexOf('-- OWNER_PAGE_REACHES_MESSENGER_20261225'));
    expect(wire).toMatch(/PERFORM public\.fn_send_message_once\(\s*smarter_private\.reliability_owner_conversation\(\)/);
    expect(wire).toMatch(/md5\('owner-real-alert:' \|\| NEW\.id::text\)::uuid/);
    expect(wire).toMatch(/did not reach Messenger/);
    // Messenger follows the bell inside the route's own paging decision, after the loop.
    expect(wire.indexOf('fn_send_message_once')).toBeLessThan(wire.indexOf('UPDATE public.ca_owner_page_state'));
  });

  it('lists the held day in the daily email, critical while it is still held', () => {
    expect(sql).toMatch(/TOURNAMENT_DAY_HELD_20261225/);
    expect(sql).toMatch(/'rule', 'tournament_day_held'/);
    expect(sql).toMatch(/still held, nothing is dealing/);
    expect(sql).toMatch(/THEN 'critical' ELSE 'warning' END/);
  });

  it('proves the alert, the bell, Messenger and the reopen before COMMIT', () => {
    const probe = sql.slice(sql.indexOf('-- @probe-for: smarter_private.ca_tournament_day_held_signal'));
    expect(probe).toMatch(/a held day did not page the owner on the bell once/);
    expect(probe).toMatch(/a held day did not reach the owner''s Messenger/);
    expect(probe).toMatch(/a second block inside the episode paged again/);
    expect(probe).toMatch(/the reopen did not resolve the held day/);
    expect(probe).toMatch(/RAISE EXCEPTION 'probe-unwind'/);
  });

  it('is never dropped by a later full redefinition', () => {
    for (const [name, text] of later) {
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_a_real_alert_reaches_the_owner\(/.test(text)) {
        expect(text, `${name} redefines the owner page route without Messenger`).toMatch(/OWNER_PAGE_REACHES_MESSENGER_20261225/);
      }
      if (/CREATE OR REPLACE FUNCTION public\.fn_sp_digest_attention\(/.test(text)) {
        expect(text, `${name} redefines the daily email without the held day`).toMatch(/TOURNAMENT_DAY_HELD_20261225/);
      }
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_owner_page_kind\(/.test(text)) {
        expect(text, `${name} redefines the page kinds without the held day`).toMatch(/'TournamentDayHeld'/);
      }
      if (/DROP TRIGGER (IF EXISTS )?tournament_day_held_reaches_the_owner/.test(text)) {
        expect(text, `${name} drops the held-day trigger without recreating it`).toMatch(/CREATE TRIGGER tournament_day_held_reaches_the_owner/);
      }
    }
  });
});
