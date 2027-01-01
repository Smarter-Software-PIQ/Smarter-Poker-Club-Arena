/**
 * KINGFISH SENDS DIAMONDS WITHOUT A LIMIT (Dan, 2027-01-01): "do not put any
 * limits on the amount of diamonds KingFish can send, 2-5k a day is for
 * EVERYONE ELSE! not my account EVER!"
 *
 * 20260908031918 rewrote the cap function without his exemption and his sends
 * were refused for months. Any later rewrite has to keep the owner's table.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(process.cwd(), 'supabase', 'migrations');
const FIX = '20270101075014_an_owner_table_names_who_sends_diamonds_without_a_limit.sql';
const sql = readFileSync(join(DIR, FIX), 'utf8');
const later = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > FIX)
  .map((f) => ({ f, sql: readFileSync(join(DIR, f), 'utf8') }));

describe('KingFish sends diamonds without a limit', () => {
  it('he is a row in the owner table, and the only one added here', () => {
    expect(sql.match(/VALUES \('([0-9a-f-]{36})'/g)).toEqual([
      "VALUES ('47965354-0e56-43ef-931c-ddaab82af765'",
    ]);
  });
  it('the cap function reads the table before any amount limit, and proves everyone else is still limited', () => {
    expect(sql).toContain('WHERE e.user_id = p_sender_id');
    expect(sql).toContain("IS DISTINCT FROM 'pair_24h_cap'");
    expect(sql).toContain("IS DISTINCT FROM 'burst_cap'");
  });
  it('no later migration rewrites the cap function without the table, or takes the table or his row away', () => {
    const offenders = later
      .filter(
        ({ sql: s }) =>
          (/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_check_anti_farming_gift_cap/i.test(
            s
          ) &&
            !s.includes('diamond_send_limit_exemptions')) ||
          /(DROP\s+TABLE|DELETE\s+FROM|TRUNCATE)[^;]*diamond_send_limit_exemptions/i.test(s)
      )
      .map(({ f }) => f);
    expect(offenders).toEqual([]);
  });
});
