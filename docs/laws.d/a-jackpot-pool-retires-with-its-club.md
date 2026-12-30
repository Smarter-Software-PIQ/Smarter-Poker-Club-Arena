# tests/a-jackpot-pool-retires-with-its-club.law.test.ts

Any function that deletes a row from `clubs` retires that club's `bbj_pools` row first, because no foreign key does it: 8,387 empty pools outlived their certification clubs by 2026-12-30. The hourly jackpot meter reads a pool through `fn_bbj_read_pool_banks`, which adds up only the legs newer than its kept total and re-adds the whole pool once a day. The old reader added 14.6 million legs every hour.
