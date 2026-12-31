import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The owner hears once when a problem he was paged about ends.
 *
 * Owner list item 11, 2026-12-31. It narrows his order of 2026-11-20 ("I DO NOT
 * WANT NOTIFICATIONS FOR WHEN THE ISSUES ARE CLEARED"), which
 * operational-watches-never-bypass-owner-page-route.law.test.ts still enforces:
 * no watch messages him and a resolved alert never enters the page route. The
 * one all-clear comes from smarter_private.ca_owner_all_clear_tick (20261231163639),
 * reads only pages he was sent, and waits ten quiet minutes.
 *
 * Behaviour, on real PostgreSQL:
 * tests/unit/theOwnerHearsOnceWhenAPagedProblemEnds.pg.test.ts
 * Registry: docs/laws.d/tests-the-owner-hears-once-when-a-paged-problem-ends.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const VERSION = '20261231163639';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const all = files
  .filter((f) => f.slice(0, 14) >= VERSION)
  .map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const);
const sql = all[0][1];
const TICK = 'CREATE OR REPLACE FUNCTION smarter_private.ca_owner_all_clear_tick()';

describe('the owner hears once when a paged problem ends', () => {
  it('is one pinned transaction that adds a step to the existing dispatcher and no job', () => {
    expect(all[0][0].startsWith(VERSION)).toBe(true);
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.sp_ca_minute_watch_dispatcher\(boolean\)=[0-9a-f]{32}$/m
    );
    expect(sql).not.toMatch(/cron\.schedule/);
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('every later definition reads his pages, waits ten minutes and closes them with the send', () => {
    for (const [name, text] of all) {
      const at = text.indexOf(TICK);
      if (at < 0) continue;
      const body = text.slice(at, text.indexOf('$function$;', at));
      expect(body, name).toContain("c_quiet CONSTANT interval := interval '10 minutes';");
      expect(body, name).toMatch(
        /FROM smarter_private\.ca_owner_pages x\s+WHERE x\.closed_at IS NULL GROUP BY x\.kind, x\.issue/
      );
      expect(body, name).toContain(
        'CONTINUE WHEN v_firing OR v_ended IS NULL OR v_now - v_ended < c_quiet;'
      );
      expect(body, name).toMatch(/ca_owner_page_state s WHERE s\.kind = i\.kind FOR UPDATE/);
      expect(body, name).toContain("md5('owner-all-clear:' || p.id::text)::uuid");
      // Bell, Messenger and the closed page are one unit.
      expect(body.indexOf('SET closed_at = v_now, ended_at = v_ended')).toBeGreaterThan(
        body.indexOf('fn_send_message_once(')
      );
      expect(body, name).not.toMatch(/sms|twilio/i);
    }
  });

  it('the dispatcher never drops the step, and no other function sends an all-clear', () => {
    for (const [name, text] of all) {
      if (/CREATE OR REPLACE FUNCTION public\.sp_ca_minute_watch_dispatcher\(/.test(text))
        expect(text, `${name} drops the all-clear step`).toContain(
          "('ca-owner-all-clear-1m', 'smarter_private.ca_owner_all_clear_tick()', true,"
        );
      if (text.includes("'All Clear'")) expect(text, name).toContain(TICK);
    }
  });
});
