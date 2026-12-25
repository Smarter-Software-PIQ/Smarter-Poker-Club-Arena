/**
 * LAW: A PROMO NOTICE'S NUMBERS ARE THE CASH OUT CHECK'S NUMBERS (2026-12-24).
 *
 * WHY THIS BROKE: 20261224141921 changed when promo chips and their winnings can
 * be cashed out, and nothing tied the notices to it, so every "Promo Chips
 * Received" kept saying winnings unlock at 2x the chips received.
 *
 * Plays stories through production's own functions with the real notice
 * functions and triggers, then pays exactly what each notice says: one chip
 * less is refused, the stated amount is allowed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PromoStory } from './helpers/promoStory';

const DIR = 'supabase/migrations/';
const FEES_ONCE = '_a_fee_that_paid_for_a_promo_is_never_counted_again_toward_it.sql';
const sql = (part: string) =>
  readFileSync(DIR + readdirSync(DIR).find((f) => f.includes(part) && f.endsWith('.sql'))!, 'utf8');
const pick = (source: string, name: string) => {
  const found = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`
  ).exec(source);
  if (!found) throw new Error(`${name} not found`);
  return found[0];
};
const before = sql('promo_notices_say_it_in_plain_words');
const after = sql('promo_deposits_are_asked_for_reloaded');
const triggers = sql('a_plinko_game_sends_one_promo_notice_at_the_end');
const progress = sql('promo_grant_notices_progress_pushes');
const fees = sql('_a_fee_that_paid_for_a_promo');

/** The live notice triggers over the story's tables. */
const wiring = `
  CREATE SCHEMA IF NOT EXISTS smarter_private;
  CREATE TABLE IF NOT EXISTS public.notifications(n bigserial, id uuid, user_id uuid, type text, title text,
    message text, link text, action_url text, data jsonb);
  ${pick(triggers, 'public.fn_ca_promo_grant_notice')}
  ${pick(triggers, 'public.fn_ca_promo_profit_earned_notice')}
  ${pick(progress, 'public.fn_ca_promo_fee_notice')}
  CREATE FUNCTION public.fn_ca_promo_plinko_notice(uuid, text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
  CREATE TRIGGER ca_promo_grant_notice AFTER INSERT OR UPDATE OF closed_at ON public.ca_promo_play_through_grants
    FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_grant_notice();
  CREATE TRIGGER t_earned AFTER UPDATE OF unlocked_at ON public.ca_promo_profit_gates
    FOR EACH ROW WHEN (OLD.unlocked_at IS NULL AND NEW.unlocked_at IS NOT NULL)
    EXECUTE FUNCTION public.fn_ca_promo_profit_earned_notice();
  CREATE TABLE t_paid(club_id uuid, player_id uuid);
  CREATE TRIGGER t_paid AFTER INSERT ON t_paid FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_fee_notice();
  CREATE FUNCTION pay(l text, a numeric) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
    PERFORM l_fee(l, a); INSERT INTO t_paid VALUES (cl(), lu(l)); PERFORM l_settle(l); END $$;`;

let old: PromoStory;
let now: PromoStory;
beforeAll(() => {
  old = PromoStory.start([FEES_ONCE]);
  old.play(
    pick(before, 'public.fn_ca_promo_emit_notice') +
      pick(before, 'public.fn_ca_promo_notice_profit_unlocked') +
      wiring
  );
  now = PromoStory.start([FEES_ONCE]);
  now.play(
    'CREATE SCHEMA IF NOT EXISTS smarter_private;' +
      pick(after, 'smarter_private.promo_winnings_play_through') +
      pick(after, 'smarter_private.promo_rule_words') +
      pick(after, 'public.fn_ca_promo_emit_notice') +
      pick(after, 'public.fn_ca_promo_notice_profit_unlocked') +
      wiring
  );
}, 240_000);
afterAll(() => {
  old?.stop();
  now?.stop();
});

const told = (story: PromoStory, who: string, milestone: string): string[] =>
  JSON.parse(
    story.play(`SELECT coalesce(json_agg(message ORDER BY n), '[]') FROM notifications
      WHERE user_id = lu('${who}') AND data->>'milestone' = '${milestone}'`)
  );
const number = (text: string, pattern: RegExp) => {
  const found = pattern.exec(text);
  expect(found, text).not.toBeNull();
  return Number(found![1]);
};
/** Asks to cash out inside a transaction that is undone. */
const asks = (who: string, amount: number) =>
  now.play(`BEGIN; SELECT l_out('${who}', ${amount}); ROLLBACK;`);
const win = (who: string) =>
  `select l_buy('${who}','small',55); select l_hand('${who}','small',55,55); select l_leave('${who}','small');`;

it('fails on the words it replaces: paying what they say unlocks nothing', () => {
  old.play(`select l_new('o'); select l_dep('o',5); select l_promo('o',100); ${win('o')}`);
  const says = number(told(old, 'o', 'received')[0], /Pay (\d+) In Fees To Cash Out Your Winnings/);
  expect(says).toBe(200);
  old.play(`select pay('o',${says});`);
  expect(old.wallet('o')).toMatchObject({ promo: 100, wins: 50 });
});

it('received, half, near and unlocked each name the exact fees that remain', () => {
  now.play(`select l_new('a'); select l_dep('a',5); select l_promo('a',100);`);
  const [received] = told(now, 'a', 'received');
  expect(received).toBe(
    'You Got 100 Free Chips. Pay 400 In Fees To Cash Them Out, Then 2x In Fees On What You Win With Them.'
  );
  for (const [fee, milestone, left] of [
    [250, 'half', 150],
    [115, 'near', 35],
  ] as const) {
    now.play(`select pay('a',${fee});`);
    expect(told(now, 'a', milestone)).toEqual([
      `Pay ${left} More In Fees To Cash Out Your Free Chips.`,
    ]);
  }
  now.play(`select pay('a',34.99);`);
  expect(asks('a', 105)).toContain('REFUSED');
  expect(told(now, 'a', 'unlocked')).toEqual([]);
  now.play(`select pay('a',0.01);`);
  expect(told(now, 'a', 'unlocked')).toEqual(['100 Free Chips Are Now Unlocked.']);
  expect(asks('a', 105)).toContain('ALLOWED');
});

it('winnings: the notices state the 2x that is still owed on them, to the chip', () => {
  now.play(`select l_new('b'); select l_dep('b',5); select l_promo('b',100); ${win('b')}
    select pay('b',250);`);
  const [half] = told(now, 'b', 'half');
  expect(half).toBe(
    'Pay 150 More In Fees To Cash Out Your Free Chips, Then 100 To Cash Out The 50 You Won With Them.'
  );
  now.play(`select pay('b',150);`);
  const [unlocked] = told(now, 'b', 'unlocked');
  expect(unlocked).toContain('100 Free Chips Are Now Unlocked. The 50 You Won');
  const owed = number(unlocked, /2x That In Fees, (\d+) In All/);
  now.play(`select pay('b',${owed} - 0.01);`);
  expect(now.wallet('b')).toMatchObject({ promo: 0, wins: 50 });
  expect(asks('b', 155)).toContain('REFUSED');
  now.play(`select pay('b',0.01);`);
  expect(asks('b', 155)).toContain('ALLOWED');
  expect(told(now, 'b', 'profit_unlocked')).toEqual([
    'You Paid The Fees, So The 50 You Won With Your Promo Chips Is Unlocked. Chips Held For Review Stay Locked.',
  ]);
});

it('a second lot says it is added to the first, and the bill is exactly their sum', () => {
  now.play(
    `select l_new('c'); select l_dep('c',5); select l_promo('c',100); select l_promo('c',50);`
  );
  const [first, second] = told(now, 'c', 'received');
  expect(second).toContain('On Top Of What You Still Owe On Your Other Promo Chips');
  const bill = number(first, /Pay (\d+) In Fees/) + number(second, /Pay (\d+) In Fees/);
  now.play(`select pay('c',${bill} - 20);`);
  // Both lots are on one bill, so both say the same amount is left on it.
  expect(new Set([...told(now, 'c', 'near'), ...told(now, 'c', 'half')])).toEqual(
    new Set(['Pay 20 More In Fees To Cash Out Your Free Chips.'])
  );
  now.play(`select pay('c',19.99);`);
  expect(now.wallet('c')).toMatchObject({ promo: 150 });
  now.play(`select pay('c',0.01);`);
  expect(asks('c', 155)).toContain('ALLOWED');
});

it('a lot that arrives while old winnings are held adds only its own fees', () => {
  now.play(`select l_new('d'); select l_dep('d',5); select l_promo('d',100); ${win('d')}
    select pay('d',400); select l_promo('d',25);`);
  const second = told(now, 'd', 'received')[1];
  expect(second).toContain('On Top Of What You Still Owe');
  const more = number(second, /Pay (\d+) In Fees/) + 100;
  now.play(`select pay('d',${more} - 0.01);`);
  expect(now.wallet('d')).toMatchObject({ wins: 50 });
  now.play(`select pay('d',0.01);`);
  expect(now.wallet('d')).toMatchObject({ promo: 0, wins: 0 });
});

it('a player who never deposited waits for both, as the unlocked notice says', () => {
  now.play(`select l_new('e'); select l_promo('e',100);
    select l_buy('e','small',50); select l_hand('e','small',50,50); select l_leave('e','small');
    select pay('e',400);`);
  const [unlocked] = told(now, 'e', 'unlocked');
  expect(unlocked).toContain('If You Never Made A Deposit, Cash Outs Open Then Too.');
  expect(asks('e', 50)).toContain('REFUSED');
  now.play(`select pay('e',${number(unlocked, /2x That In Fees, (\d+) In All/)});`);
  expect(asks('e', 50)).toContain('ALLOWED');
});

it('one function writes the rule, and it is written against the rule in force', () => {
  for (const name of ['fn_ca_promo_emit_notice', 'fn_ca_promo_plinko_notice'])
    expect(pick(after, `public.${name}`)).toContain('smarter_private.promo_rule_words(');
  // A later change to the rule fails here until this law plays it too.
  const newest = readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .filter((f) =>
      /FUNCTION public\.fn_ca_promo_shared_fee_state_live\(/.test(readFileSync(DIR + f, 'utf8'))
    )
    .sort()
    .pop()!;
  expect(readFileSync(DIR + newest, 'utf8')).toBe(fees);
});
