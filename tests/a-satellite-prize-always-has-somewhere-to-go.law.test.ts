import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/* On 2027-01-01 a price change left 91 satellite tickets with no event to enter,
   and 477 of 498 tickets won in eight days had gone to Horses that already had a
   seat or ticket. Two migrations fixed the causes. These pins stop a later one
   from quietly taking either fix out: both live inside functions that other work
   rewrites whole. */
const dir = resolve(__dirname, '../supabase/migrations');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const named = (suffix: string) => files.find((f) => f.endsWith(suffix))!;
const WAY_IN = named('_a_horse_with_a_way_in_leaves_the_satellite_to_others.sql');
const PRICE = named('_a_price_change_never_strands_a_satellite_ticket.sql');
const DOOR = named('_a_retired_100_chip_ticket_can_be_paid_in_chips.sql');
const read = (file: string) =>
  readFileSync(resolve(dir, file), 'utf8').replace(/^\s*--[^\n]*$/gm, '');
const after = (file: string) => files.filter((f) => f > file);

/** Whole rewrites of a function, in every migration after `since`. */
function rewrites(name: string, since: string) {
  const shape = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(([^;]*?)AS\\s+(\\$\\w*\\$)([\\s\\S]*?)\\2`,
    'gi'
  );
  return after(since).flatMap((file) =>
    [...read(file).matchAll(shape)].map((m) => ({ file, args: m[1], body: m[3] }))
  );
}

describe('a satellite prize always has somewhere to go', () => {
  it('keeps the horse rule in any later rewrite of the entry door', () => {
    expect(read(WAY_IN)).toContain("'horse_already_has_a_way_in'");
    for (const { file, args, body } of rewrites('fn_register_horse_for_tournament', WAY_IN)) {
      if (!/boolean/i.test(args)) continue;
      expect(body, file).toContain('fn_ca_horse_has_a_way_in(');
    }
  });

  it('keeps the price guard deferred, so a change can pay its tickets, and never drops it', () => {
    expect(read(PRICE)).toMatch(
      /CREATE CONSTRAINT TRIGGER zz_a_price_change_never_strands_a_ticket\s+AFTER UPDATE OR DELETE ON public\.tournament_schedules\s+DEFERRABLE INITIALLY DEFERRED/
    );
    for (const file of after(PRICE)) {
      expect(read(file), file).not.toMatch(
        /(DROP|DISABLE)\s+TRIGGER[^;]*zz_a_price_change_never_strands_a_ticket/i
      );
    }
  });

  it('keeps a ticket paid in chips out of every reading of seats that arrived', () => {
    for (const name of [
      'fn_ca_satellite_entry_ticket_is_guarded',
      'fn_tournament_conservation_delta',
      'fn_tournament_conservation_deltas',
      'fn_pay_backed_payout_shortfalls',
    ])
      for (const { file, body } of rewrites(name, DOOR))
        expect(body, `${file} ${name}`).toContain(':value-ticket-chips');
  });

  it('never asks whether the holder is a horse before paying a ticket', () => {
    expect(read(DOOR)).not.toMatch(/is_horse/);
    expect(read(PRICE)).not.toMatch(/is_horse/);
  });
});
