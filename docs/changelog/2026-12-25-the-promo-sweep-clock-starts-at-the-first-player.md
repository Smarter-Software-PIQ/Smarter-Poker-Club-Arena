# The promo sweep's time limit starts at the first player

The first sweep after the quarter unlock rules reached production took 12 seconds to build its list, spent its 6 second evening limit doing so, and left without checking anybody. It reported success. Players were still unlocked when they sat, left or cashed out.

The limit now starts at the first player. `tests/promo-unlock-rules.law.test.ts` makes the list slower than the limit, shows the old sweep checking nobody, and the new one checking the player.
