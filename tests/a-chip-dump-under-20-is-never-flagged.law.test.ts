/**
 * LAW: A CHIP DUMP UNDER 20 IS NEVER FLAGGED, AND A REAL ONE REACHES THE OWNER (2026-12-25).
 *
 * Dan, 2026-12-25: "any chip dump under 20 chips should never be flagged ever" and "chips
 * flagged for dumping should immideatly be sent to my smarter poker messenger as a critical
 * message that needs to be reviewed".
 *
 * WHY THIS BROKE: the hand door had no floor and no voice. It wrote a case for every hand in
 * which a player lost over half of their promo chips, held as little as 3.90 of a real player's
 * chips, held chips won by Horses, and told nobody when two people did pass 22.69.
 *
 * Plays production's own bodies of 2026-12-25 on a scratch PostgreSQL, before and after.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';
import {
  PROMO_EVENTS,
  PROMO_NEIGHBOURS,
  PROMO_RULES,
  PROMO_WORLD,
} from './helpers/promoRulesInForce';
import { PromoStory } from './helpers/promoStory';

const RULE = '_a_chip_dump_under_20_is_never_flagged_and_a_real_one_reaches.sql';
const BEFORE = readFileSync(
  join(__dirname, 'fixtures/promo-scenarios/chip-dump-before-20261225.sql'),
  'utf8'
);
const OWNER = "lu('dan')";
let old: PromoStory;
let now: PromoStory;

/** One heads-up hand: `from` loses `lost` promo chips to `to`. Commits on its own, as a hand does. */
const hand = (key: string, from: string, to: string, lost: number, third = '') => `
  select x_hand('${key}','${from}','${to}',${lost},'${third}');`;
const cases = (s: PromoStory, key: string) =>
  s.play(`select count(*)||':'||coalesce(sum(amount),0)::float from ca_promo_integrity_cases
    where hand_id=md5('${key}')::uuid;`);
const held = (s: PromoStory, who: string) =>
  Number(
    s.play(`select coalesce(sum(c.amount),0) from ca_promo_integrity_custody c where c.user_id=lu('${who}')
      and not exists(select 1 from ca_promo_integrity_releases r where r.case_id=c.case_id);`)
  );
const caseId = (s: PromoStory, key: string) =>
  s.play(`select id from ca_promo_integrity_cases where hand_id=md5('${key}')::uuid;`);
const as = (who: string, sql: string) => JSON.parse(now.play(`set lab.me='${who}'; ${sql}`));
const uid = (who: string) => now.play(`select lu('${who}');`);
const messages = () =>
  now
    .play(`select replace(content,E'\\n','|') from social_messages order by created_at;`)
    .split('\n')
    .filter(Boolean);

beforeAll(() => {
  old = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  now = PromoStory.start(PROMO_RULES, PROMO_NEIGHBOURS);
  for (const story of [old, now]) {
    story.play(PROMO_EVENTS + PROMO_WORLD);
    for (const step of [
      '_promo_only_cashouts_are_approved_from_the_15th.sql',
      '_players_and_owners_hear_before_a_promo_deadline.sql',
    ])
      story.migrate(step);
    story.play(BEFORE);
  }
  // What production held on the day of the order.
  now.play(hand('h390', 'hbre', 'shawn', 3.9));
  now.play(hand('h678', 'joshua', 'fish', 6.78));
  now.play(hand('h3744', 'donkey', 'horse', 37.44));
  now.play(hand('h2269', 'shawn', 'hbre', 22.69));
  now.migrate(RULE);
}, 240_000);
afterAll(() => {
  old?.stop();
  now?.stop();
});

describe('the floor', () => {
  it('fails on the bodies it replaces: 3.90 is a case and a hold, and so is a Horse', () => {
    old.play(hand('a', 'p1', 'p2', 3.9) + hand('b', 'p3', 'horse', 30));
    expect([cases(old, 'a'), held(old, 'p2'), cases(old, 'b')]).toEqual(['1:3.9', 3.9, '1:30']);
  });

  it('19.99 is nothing at all, 20 is a case with its chips held', () => {
    now.play(hand('u1', 'p1', 'p2', 19.99));
    now.play(hand('u2', 'p3', 'p4', 20));
    expect([cases(now, 'u1'), held(now, 'p2')]).toEqual(['0:0', 0]);
    expect([cases(now, 'u2'), held(now, 'p4')]).toEqual(['1:20', 20]);
  });

  it('a Horse on either side, or a pot nobody can attribute, is nothing at all', () => {
    now.play(hand('u3', 'p5', 'horse', 50));
    now.play(hand('u4', 'horse', 'p6', 50));
    now.play(hand('u5', 'p7', 'p8', 60, 'p9'));
    expect(['u3', 'u4', 'u5'].map((k) => cases(now, k))).toEqual(['0:0', '0:0', '0:0']);
  });

  it('the test accounts, the platform account and the admins are never flagged', () => {
    now.play(hand('s1', 'dan', 'p12', 50));
    now.play(hand('s2', 'p12', 'dan', 50));
    expect([cases(now, 's1'), cases(now, 's2')]).toEqual(['0:0', '0:0']);
  });

  it('cannot be set below 20, and a missing setting still means 20', () => {
    expect(now.refusal('update ca_promo_only_policy set chip_dump_min_chips=19;')).toContain(
      'violates check constraint'
    );
    expect(
      now.play(
        `begin; delete from ca_promo_only_policy; select fn_ca_chip_dump_min_chips(); rollback;`
      )
    ).toBe('20');
  });

  it('released every small hold and every Horse hold, and kept the 22.69', () => {
    const open =
      now.play(`select string_agg(k.amount::float::text,',') from ca_promo_integrity_cases k
      where hand_id in (md5('h390')::uuid,md5('h678')::uuid,md5('h3744')::uuid,md5('h2269')::uuid)
        and not exists(select 1 from ca_promo_integrity_releases r where r.case_id=k.id);`);
    expect(open).toBe('22.69');
    expect([held(now, 'shawn'), held(now, 'hbre')]).toEqual([0, 22.69]);
    expect(
      now.play(
        `select released_amount::float from ca_promo_integrity_releases where case_id='${caseId(now, 'h390')}';`
      )
    ).toBe('3.9');
  });

  it('a small case costs nobody a promo; an open 22.69 still does', () => {
    const blocked = (s: string) =>
      now.play(`select smarter_private.bankroll_challenge_has_chip_dumping(lu('${s}'));`);
    expect(['joshua', 'fish', 'shawn', 'hbre'].map(blocked)).toEqual(['f', 'f', 't', 't']);
  });

  it('a direct transfer under 20 is not a dump either', () => {
    const dump = (amount: number) =>
      now.play(`select fn_union_transfer_counts_as_dump(c) from (select (jsonb_populate_record(null::chip_transactions,
        jsonb_build_object('from_user_id',lu('p1'),'to_user_id',lu('p2'),'club_id',cl(),'amount',${amount},
        'transaction_type','player_transfer','metadata','{}'::jsonb))).*) c;`);
    expect([dump(19.99), dump(20)]).toEqual(['f', 't']);
  });

  it('every place that finds dumping asks the same floor, now and in any later migration', () => {
    const asks = /fn_ca_is_chip_dump|fn_ca_chip_dump_min_chips/;
    const doors = [
      'fn_ca_promo_integrity_accept_hand',
      'detect_chip_dump_v2',
      'fn_ca_integrity_chip_dump_pairs',
      'fn_union_transfer_counts_as_dump',
      'bankroll_challenge_has_chip_dumping',
    ];
    for (const door of doors)
      expect(now.play(`select prosrc from pg_proc where proname='${door}';`), door).toMatch(asks);
    const mine = migrationCorpus().find((m) => m.name.endsWith(RULE));
    if (!mine) throw new Error('the floor migration is missing');
    for (const m of migrationCorpus()) {
      if (m.name <= mine.name) continue;
      for (const door of [...doors, 'detect_chip_dump_v1'])
        if (
          new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+\\w+\\.${door}\\s*\\(`, 'i').test(
            m.sql
          )
        )
          expect(m.sql, `${m.name} redefines ${door} without the floor`).toMatch(asks);
    }
  });
});

describe('the message', () => {
  it('goes out as the hand commits: one critical message, one push, and the player is told', () => {
    const sent = messages().filter((m) => m.includes('p3 Lost 20 Promo Chips To p4'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^CRITICAL: Possible Chip Dump, Needs Your Review\|/);
    expect(sent[0]).toContain('Still On Hold: 20 Chips');
    expect(sent[0]).toContain(
      `https://smarter.poker/hub/club-arena/chip-review/${caseId(now, 'u2')}`
    );
    expect(
      now.play(`select recipient_user_id=${OWNER}, status, title, url from push_outbox
        where related_entity_id='${caseId(now, 'u2')}';`)
    ).toBe(
      `t|pending|CRITICAL: Possible Chip Dump|/hub/club-arena/chip-review/${caseId(now, 'u2')}`
    );
    expect(
      now.play(`select title||': '||message from notifications where user_id=lu('p4');`)
    ).toContain('Some Of Your Chips Are Being Reviewed: 20 Chips You Won In A Hand Are On Hold');
  });

  it('says nothing about anything under 20 or against a Horse', () => {
    expect(messages().join()).not.toMatch(/19\.99|horse|3\.9|6\.78/);
  });

  it('the flag that was already waiting goes out on the next run of the clock, once', () => {
    expect(messages().filter((m) => m.includes('22.69'))).toHaveLength(0);
    now.play('select fn_ca_chip_dump_alert_drain(20); select fn_ca_chip_dump_alert_drain(20);');
    expect(
      messages().filter((m) => m.includes('shawn Lost 22.69 Promo Chips To hbre'))
    ).toHaveLength(1);
  });

  it('a Messenger that is down never costs a hand; it is reported and sent later, once', () => {
    now.play('alter table social_messages add constraint broken check (false) not valid;');
    now.play(hand('u6', 'p10', 'p11', 40));
    expect([cases(now, 'u6'), held(now, 'p11')]).toEqual(['1:40', 40]);
    now.play('select fn_ca_chip_dump_alert_drain(20);');
    expect(
      now.play(
        `select status||':'||attempts from ca_chip_dump_alerts where case_id='${caseId(now, 'u6')}';`
      )
    ).toBe('pending:2');
    expect(
      now.play(`select count(*) from incidents where source='promo_job:chip_dump_alert';`)
    ).toBe('1');
    now.play('alter table social_messages drop constraint broken;');
    now.play('select fn_ca_chip_dump_alert_drain(20); select fn_ca_chip_dump_alert_drain(20);');
    expect(messages().filter((m) => m.includes('p10 Lost 40 Promo Chips To p11'))).toHaveLength(1);
    expect(
      now.play(`select prosrc from pg_proc where proname='fn_notify_overdue_cashouts';`)
    ).toContain('PERFORM public.fn_ca_chip_dump_alert_drain(20);');
  });
});

describe('the decision', () => {
  it('a stranger and the player are told nothing', () => {
    const id = caseId(now, 'u2');
    for (const who of ['p1', 'p4'])
      for (const door of [`fn_ca_chip_dump_review('${id}')`, `fn_ca_chip_dump_confirm('${id}')`])
        expect(as(uid(who), `select ${door};`)).toEqual({
          success: false,
          error: 'This Review Is Not Available To You',
        });
    expect(as(uid('p4'), `select fn_ca_promo_integrity_release('${id}','mine');`).success).toBe(
      false
    );
  });

  it('the owner reads the hand, confirms a dump and the chips stay held', () => {
    const id = caseId(now, 'u2');
    const dan = uid('dan');
    expect(as(dan, `select fn_ca_chip_dump_review('${id}');`)).toMatchObject({
      ...{ success: true, loser: 'p3', winner: 'p4', amount: 20, held: 20, status: 'pending' },
    });
    expect(as(dan, `select fn_ca_chip_dump_confirm('${id}');`)).toMatchObject({
      success: true,
      held: 20,
    });
    expect(as(dan, `select fn_ca_chip_dump_confirm('${id}');`).already_confirmed).toBe(true);
    expect(as(dan, `select fn_ca_chip_dump_review('${id}');`).status).toBe('confirmed');
    expect(held(now, 'p4')).toBe(20);
    expect(
      now.play(
        `select message from notifications where user_id=lu('p4') order by created_at desc limit 1;`
      )
    ).toContain('20 Chips Stay On Hold');
  });

  it('a release frees the chips, tells the player, and can still undo a confirmation', () => {
    const id = caseId(now, 'u2');
    const dan = uid('dan');
    expect(as(dan, `select fn_ca_promo_integrity_release('${id}','A Mistake');`)).toMatchObject({
      success: true,
      released_amount: 20,
    });
    expect(held(now, 'p4')).toBe(0);
    expect(as(dan, `select fn_ca_chip_dump_review('${id}');`).status).toBe('released');
    expect(as(dan, `select fn_ca_chip_dump_confirm('${id}');`).success).toBe(false);
  });

  it('shows the other hands the two played', () => {
    const between = as(uid('dan'), `select fn_ca_chip_dump_review('${caseId(now, 'h2269')}');`);
    expect(between.between_them).toHaveLength(1);
    expect(between.between_them[0].amount).toBe(3.9);
  });
});
