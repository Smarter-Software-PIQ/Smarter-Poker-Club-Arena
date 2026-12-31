import assert from 'node:assert/strict';

/**
 * A club member who opened World Hub but had no way to claim there keeps the streak, and nothing
 * else changes: no Diamonds, no day added, no freeze or shield used, no one-in-seven spent.
 * Runs inside the disposable streak harness over the installed member RPCs.
 */
export default async function testMakeGood({ root, slurp, person, claim, day }) {
  const one = async (sql, args = []) => (await root.query(sql, args)).rows[0];
  const at = async (n) => (await one('SELECT ($1::date-$2::int)::text d', [day, n])).d;
  const NAME = '20261231040952_a_visit_that_could_not_claim_keeps_its_streak';
  const source = await slurp('supabase/migrations/' + NAME + '.sql');
  for (const [, signature, hash] of source.matchAll(/^-- @replaces-md5: (\S+)=([0-9a-f]{32})$/gm))
    assert.equal(
      (await one('SELECT md5(pg_get_functiondef($1::regprocedure)) h', [signature])).h,
      hash,
      'the pinned production body of ' + signature
    );
  // The window travels with this database's clock. Its shipped dates are pinned by the law test.
  const migration = source
    .replace("VALUES('2026-12-30','2026-12-31')", `VALUES('${await at(5)}','${day}')`)
    .replace(/^COMMIT;$/m, 'COMMIT;');
  assert.notEqual(migration, source);
  /** Hub visits, `ago` dates back, that paid nothing because only a claim pays. */
  const gap = (m, ago) =>
    root.query(
      `INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items)
     SELECT $1,'hub',$2::date-n,(SELECT coalesce(max(ordinal),0) FROM smarter_private.daily_v1_days WHERE user_id=$1 AND lane='hub')
      +row_number() OVER (ORDER BY n DESC),ARRAY['stamp-1'] FROM unnest($3::int[]) n`,
      [m.id, day, ago]
    );
  const arena = (ago, more = {}) => person({ lane: 'arena', ago, ...more });
  const rows = async () =>
    (
      await one(
        "SELECT coalesce(jsonb_agg(f.user_id||':'||f.missed_on||':'||f.source ORDER BY f.user_id,f.missed_on),'[]') r FROM smarter_private.daily_v1_forgiven_dates f"
      )
    ).r;

  // Before: the member who visited yesterday has lost the streak and is offered a shield for it.
  const hurt = await arena([2, 3, 4]);
  await gap(hurt, [1]);
  const before = await hurt.status();
  assert.equal(before.calendar.streak, 0);
  assert.equal(before.protection.covers, await at(1), 'the shield was being sold for our own gap');
  // Claimed as well as visited, visited before the window, and a visit by someone in no club.
  const claimed = await arena([1, 2, 3]);
  await gap(claimed, [1]);
  const early = await arena([7, 8]);
  await gap(early, [6]);
  const outsider = await person({ lane: 'arena', ago: [2, 3] });
  await root.query('UPDATE public.club_members SET is_active=false WHERE user_id=$1', [
    outsider.id,
  ]);
  await gap(outsider, [1]);
  // Already forgiven by VIP: the protection it has stands.
  const paidFor = await arena([2, 3]);
  await gap(paidFor, [1]);
  await root.query(
    "INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source) VALUES($1,$2::date-1,'shield')",
    [paidFor.id, day]
  );
  const wallets = await one('SELECT sum(diamonds)::int n FROM public.profiles');

  await root.query(migration);
  for (const [, expression] of source.matchAll(/^-- @live-proof: (.+)$/gm))
    if (!expression.includes('2026-12-30'))
      assert.equal((await one('SELECT (' + expression + ') passed')).passed, true, expression);

  assert.deepEqual(await hurt.forgiven(), ['1:make_good']);
  assert.deepEqual(await claimed.forgiven(), []);
  assert.deepEqual(await early.forgiven(), []);
  assert.deepEqual(await outsider.forgiven(), []);
  assert.deepEqual(await paidFor.forgiven(), ['1:shield']);
  assert.deepEqual(await one('SELECT sum(diamonds)::int n FROM public.profiles'), wallets);

  // After: the streak stands at the three days checked in, and nothing is for sale for that date.
  const after = await hurt.status();
  assert.equal(after.calendar.streak, 3, 'held, not lengthened');
  assert.equal(after.terms.streakDay, 4);
  assert.equal(after.calendar.slot, before.calendar.slot, 'the calendar does not move');
  assert.equal(after.terms.offer, before.terms.offer, 'today pays what it paid');
  assert.equal(after.protection.covers, null);
  assert.equal(after.protection.willProtect, null);
  assert.equal(after.protection.canBuy, true, 'a shield can still be bought ahead');
  assert.deepEqual(after.protection.covered, [await at(1)]);
  assert.deepEqual(after.protection.dates, [], 'never shown as VIP or a shield');
  assert.equal(after.waitsForChoice, false);
  const held = await hurt.balance();
  const receipt = await claim(hurt, after);
  assert.equal(receipt.calendar.streak, 4);
  assert.equal((await hurt.balance()) - held, after.terms.offer);

  // The member's own one-in-seven is untouched: missed the next day too, VIP and shield still work.
  const vip = await arena([3, 4], { vip: true });
  await root.query(
    "INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source) VALUES($1,$2::date-2,'make_good')",
    [vip.id, day]
  );
  const own = await vip.status();
  assert.equal(own.protection.willProtect, await at(1));
  assert.equal(own.calendar.streak, 2);
  assert.equal((await claim(vip, own)).calendar.streak, 3);
  assert.deepEqual(await vip.forgiven(), ['1:vip', '2:make_good']);
  const buyer = await arena([3, 4]);
  await root.query(
    "INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source) VALUES($1,$2::date-2,'make_good')",
    [buyer.id, day]
  );
  assert.equal((await buyer.status()).calendar.streak, 0);
  assert.equal((await buyer.status()).protection.covers, await at(1));
  assert.equal((await buyer.buy()).calendar.streak, 2);
  assert.deepEqual(await buyer.forgiven(), ['1:shield', '2:make_good']);
  // The two together do not stretch the real rule: one of their own in seven, still.
  await buyer.later(2);
  assert.equal((await buyer.status()).protection.canBuy, false);
  // A held shield or freeze is not used up by a made-good date.
  const keeper = await arena([1, 2]);
  await keeper.buy();
  await keeper.later(1);
  await root.query(
    "INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source) VALUES($1,$2::date-1,'make_good')",
    [keeper.id, day]
  );
  const kept = await claim(keeper, await keeper.status());
  assert.equal(kept.calendar.streak, 3);
  assert.equal(kept.protection.held, true);
  // A made-good date with no streak behind it creates none, and offers nothing for sale.
  const fresh = await arena([]);
  await gap(fresh, [2]);
  const none = await fresh.status();
  assert.equal(none.calendar.streak, 0);
  assert.equal(none.protection.canBuy, false);
  assert.equal(none.protection.reason, 'nothing_to_protect');

  // Later dates: covered by the visit itself, with no job. A claim the same day wins.
  const today = await arena([1, 2]);
  await today.visit();
  assert.deepEqual(await today.forgiven(), ['0:make_good']);
  assert.deepEqual((await today.status()).protection.covered, [], 'today is not a missed date yet');
  await today.visit();
  assert.deepEqual(await today.forgiven(), ['0:make_good']);
  assert.equal((await claim(today, await today.status())).calendar.streak, 3);
  await today.later(1);
  assert.deepEqual((await today.status()).protection.covered, [], 'a claimed date was not missed');
  assert.equal((await today.status()).calendar.streak, 3);
  const absent = await arena([1, 2]);
  await absent.visit();
  await absent.later(1);
  assert.equal((await absent.status()).calendar.streak, 2);
  assert.deepEqual((await absent.status()).protection.covered, [await at(1)]);
  // A Hub-only account is paid by its visit, so there is nothing to make good.
  const hubOnly = await person();
  await root.query('UPDATE public.club_members SET is_active=false WHERE user_id=$1', [hubOnly.id]);
  assert.ok((await hubOnly.visit()).receipt.diamonds > 0);
  assert.deepEqual(await hubOnly.forgiven(), []);

  // The window closes on the date in the row, and running the repair again changes nothing.
  await root.query('UPDATE smarter_private.reward_make_good SET ends_on=$1::date-1', [day]);
  const late = await arena([1, 2]);
  await late.visit();
  assert.deepEqual(await late.forgiven(), []);
  const settled = await rows();
  await root.query(
    source.slice(
      source.indexOf(
        'INSERT INTO smarter_private.daily_v1_forgiven_dates(user_id,missed_on,source)\n SELECT'
      ),
      source.indexOf('-- @probe-for: smarter_private.reward_held')
    )
  );
  assert.deepEqual(await rows(), settled);
  // A failure in the make-good never costs the member the visit.
  await root.query(
    'UPDATE smarter_private.reward_make_good SET ends_on=$1; ALTER TABLE smarter_private.reward_make_good RENAME TO reward_make_good_away'.replace(
      '$1',
      `'${day}'`
    )
  );
  const unlucky = await arena([1]);
  assert.equal((await unlucky.visit()).claimed, true);
  await root.query('ALTER TABLE smarter_private.reward_make_good_away RENAME TO reward_make_good');
  await assert.rejects(late.c.query('SELECT * FROM smarter_private.reward_make_good'), {
    code: '42501',
  });
  console.log('PASS a visit that could not claim keeps its streak, once, for no Diamonds');
}
