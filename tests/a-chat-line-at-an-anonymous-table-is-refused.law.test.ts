/**
 * A CHAT LINE AT AN ANONYMOUS TABLE IS REFUSED (2026-12-09).
 *
 * table_chat rows carry the author's user_id and every reader of the table's
 * chat sees it, so a line at an anonymous table would name its author. The
 * browser never offers chat there; 20261209051812 makes the database refuse it
 * too, with a RESTRICTIVE INSERT policy that does not depend on the inserting
 * account being able to read the tables row.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const LAW = '20261209051812_a_chat_line_at_an_anonymous_table_is_refused.sql';
const squash = (s: string) => s.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
const sql = squash(readFileSync(join(DIR, LAW), 'utf8'));

describe('a chat line at an anonymous table is refused', () => {
  it('waits for the daily break, because table_chat is a hot table', () => {
    const head = readFileSync(join(DIR, LAW), 'utf8');
    expect(head).toMatch(/^-- @install-window: daily-maintenance$/m);
    expect(head).toMatch(/^-- @locks: public\.table_chat$/m);
  });
  it('refuses an insert for an anonymous or unknown table, for every browser account', () => {
    expect(sql).toContain(
      'CREATE POLICY table_chat_not_at_an_anonymous_table ON public.table_chat AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ( NOT public.fn_ca_chat_table_hides_identity(table_id) );'
    );
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain(
      'SELECT COALESCE((SELECT t.is_anonymous IS TRUE FROM public.tables t WHERE t.id = p_table_id), true);'
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_chat_table_hides_identity(uuid) FROM PUBLIC, anon;'
    );
  });
  it('no later migration drops the restriction', () => {
    for (const f of readdirSync(DIR).filter((x) => x.endsWith('.sql') && x > LAW))
      expect(squash(readFileSync(join(DIR, f), 'utf8')), f).not.toMatch(
        /DROP POLICY (IF EXISTS )?table_chat_not_at_an_anonymous_table/
      );
  });
});
