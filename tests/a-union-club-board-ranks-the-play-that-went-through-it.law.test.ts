/**
 * LAW - A union club's board ranks the play that went through that club.
 *
 * On 2026-12-30 the KINGS CLUB month board listed 581 players who had not dealt
 * a hand through it that month, because shared-table play was credited to
 * the club a player joined first, and All Time left the shared tables out.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const NAME = '20261230214931_a_union_club_board_ranks_the_play_that_went_through_it.sql';
const SQL = readFileSync(DIR + NAME, 'utf8');
const part = (tag: string) => SQL.split('$' + tag + '$')[1] ?? '';

describe('a union club board ranks the play that went through it', () => {
  it('credits shared-table play to the club it was played through, not the club joined first', () => {
    expect(part('o1')).toContain('ORDER BY cm.user_id,cm.joined_at ASC NULLS LAST');
    const home = part('n1');
    expect(home).toContain('FROM public.ca_stats_member_record_daily_facts r');
    expect(home).toContain('ORDER BY f.user_id,f.hands DESC,f.club_id');
    expect(home).not.toMatch(/joined_at|club_members|is_horse/);
  });

  it('counts shared tables in All Time once, on top of the club rows', () => {
    expect(part('n4')).toBe('SELECT v_union AS club_id WHERE v_union IS NOT NULL');
    expect(part('n2')).toContain('CASE WHEN NOT v_is_all_time THEN COALESCE(');
    expect(part('n5')).toContain('FROM cur g GROUP BY g.uid) c');
  });

  it('never changes a round that paid prizes or any prize function', () => {
    const closed = part('n6');
    expect(closed).toContain('FROM public.leaderboard_payouts lp');
    expect(closed).toContain('lp.club_id=p_club_id AND lp.start_date=v_start');
    expect(closed).not.toContain('is_horse');
    expect(SQL).not.toMatch(/fn_leaderboard_complete_round_basis|fn_settle_due_leaderboards/);
    expect(SQL).not.toMatch(/^\s*(INSERT INTO|UPDATE|DELETE FROM|GRANT|REVOKE)\b/m);
  });

  it('pins both functions before and after, in one transaction', () => {
    expect(SQL.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(SQL.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(SQL.match(/_PREIMAGE_/g)).toHaveLength(2);
    expect(SQL.match(/_POSTIMAGE_/g)).toHaveLength(2);
    expect(SQL.match(/^-- @live-proof: md5\(pg_get_functiondef/gm)).toHaveLength(2);
  });

  it('refuses a later migration that credits a board by the club joined first', () => {
    for (const file of readdirSync(DIR).filter((n) => n.endsWith('.sql') && n > NAME)) {
      const text = readFileSync(DIR + file, 'utf8');
      if (!text.includes('fn_club_leaderboard_period_v2')) continue;
      const added = text.replace(/\$o\d+\$[\s\S]*?\$o\d+\$/g, '');
      expect(added, file).not.toMatch(/ORDER BY cm\.user_id,\s*cm\.joined_at/);
    }
  });
});
