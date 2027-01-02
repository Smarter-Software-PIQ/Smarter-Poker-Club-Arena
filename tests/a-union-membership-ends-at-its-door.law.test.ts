/**
 * LAW: A UNION MEMBERSHIP ENDS ONLY AT ITS DOOR (2027-01-02).
 *
 * Two routes approved a leave by deleting the membership row, and neither asked whether the club's
 * union week was open. On a copy of production that stopped the whole union's Monday payout. The
 * database refuses it now; this keeps a later migration from taking the guard away, or from
 * deleting a membership round it. The behaviour is proved in aClubCrossesAUnionWhole.pg.test.ts.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = resolve(__dirname, '../supabase/migrations');
const DOOR = '20270102063118_one_door_into_and_out_of_a_union.sql';
const GUARD = '20270102071114_a_union_membership_ends_only_at_its_door.sql';
const code = (file: string) => readFileSync(resolve(DIR, file), 'utf8').replace(/--[^\n]*/g, '');
const since = readdirSync(DIR)
  .filter((file) => /^\d{14}_.*\.sql$/.test(file) && file >= DOOR)
  .sort();
const WAY_OUT = /FUNCTION smarter_private\.club_leaves_union\([\s\S]*?\$function\$;/;

describe('a union membership ends only at its door', () => {
  it('has one body that asks first and names what it ends', () => {
    const newest = since.filter((file) => WAY_OUT.test(code(file))).at(-1)!;
    const body = WAY_OUT.exec(code(newest))![0];
    const asks = body.indexOf('fn_union_club_exit_blockers(');
    const names = body.indexOf("set_config('app.club_leaves_union', v_member::text");
    const ends = body.indexOf('DELETE FROM public.union_clubs');
    expect(asks).toBeGreaterThan(0);
    expect(names).toBeGreaterThan(asks);
    expect(ends).toBeGreaterThan(names);
  });

  it('keeps its guard, and nothing deletes a membership round it', () => {
    expect(code(GUARD)).toMatch(
      /CREATE TRIGGER aa_union_membership_ends_at_its_door\s+BEFORE DELETE OR UPDATE OF union_id, club_id ON public\.union_clubs/
    );
    const offenders = since.filter((file) => {
      const sql = code(file).replace(WAY_OUT, '');
      return (
        /DELETE\s+FROM\s+(?:public\.)?union_clubs\b/i.test(sql) ||
        /(?:DROP|DISABLE)\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?aa_union_membership_ends_at_its_door/i.test(
          sql
        )
      );
    });
    expect(offenders).toEqual([]);
  });
});
