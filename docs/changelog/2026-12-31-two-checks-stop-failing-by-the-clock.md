# Two Required Checks Stop Failing By The Clock

Two required checks were red on pull requests that had nothing to do with them. No product code changes here.

## "Migration proofs on one PostgreSQL 17": The Lightning Clock

`scripts/ci/test-lightning-clock-is-planned-once.py` asks the old Lightning functions and the new ones the same questions and compares the answers. Five of the questions read the clock themselves. The old answers were taken, the migration applied, and the new answers taken up to minutes later. When a taper step or a window's end passed in between, `fn_lightning_prime_time_table gives the same answers` failed: the functions were right and had been asked about two different moments.

Every reading of the clock in the fixture, the old functions and the migration is now one pinned instant. Both sides are asked at exactly the same moment, and no longer at whatever moment the job ran but at eleven: an ordinary afternoon, the half hour and the hour (on it and a millisecond before), midnight and the month's and year's end in UTC and in Chicago, and the night the clocks go back. A clock reading the pin does not know stops the test. How long the functions take is still measured on the functions exactly as they ship, on the real clock.

- Run here on PostgreSQL 16: 63 of 63 pass. (CI runs PostgreSQL 17.)
- The old fault, made on purpose (the second half asked 25 minutes later): the same line fails as in CI.
- A migration with its target worked out wrongly still fails.

## CSS Beat, Shard 3: The Lightning Decision

`presentation consumed at most one second of the turn after the frame arrived` (job 164301602663: 1043 ms) was the wall time between a frame reaching the page and the first painted frame with a button to tap. The app sets no timer at all in that stretch, so the whole figure was how long the runner took to draw.

What the app decides is how long it makes a player wait: its holds, animation timers and animation frames. Those run on the page's clock, so the turn is now dealt with that clock stopped, and the app is given it back 50 ms at a time, one second at most. The decision has to be there by then. A slow machine is waited for and never charged; an app that holds the controls for more than a second never shows them, on any machine. Nothing else the test asserts changed, and there is no retry.

Shown in Chromium with the page slowed 25 times at the moment of the turn: the test as it was fails with the same message (5,791 ms), the new one passes with 0 ms of the app's own wait. Four small cases beside it keep that true: a hold of 800 ms is accepted, one of 1,200 ms is refused, and a machine that stands still for 1,500 ms is not charged. WebKit is not on the machine used; CI runs both.

## Other Tests At A Boundary

Fixtures that cut a week, month or year of the clock beside a relative time were read and guarded in #15583 (the same evening's Rabbit Hunt failure). Searched again here: 24 client tests and database tests hold a day, month or hour bucket beside a relative time. Run with the clock at 00:20 UTC on Monday, February 1, 2027: 182 assertions pass and none fails. Seven of the files could not start their PostgreSQL there (it refuses the root user) and were not judged by that run.

The standing check that runs the clock tests at the hours that break them (`scripts/ci/clock-tests.mjs`) stood at 3:00 UTC on January 1. A fault that lives in the first hour of a month was therefore outside it. It now stands at 00:20 UTC, still the last evening of the year in Chicago, at no extra cost.

Security review: test and CI tooling only. No database change, no money door, no permission, no secret.
