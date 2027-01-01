# The January 4 Payout Is Proved Whole

Three rules reached the Monday payout in one week, each proved alone: an event counts in the week it starts (20261228155345), the runner ticks every minute (20261230232840), and the union is booked first (20261230235044). No function is changed by more than one of them, and every body they pin is the one live on December 30.

`scripts/ci/test-monday-payout-with-a-running-event-postgres.py` runs them together. It loads the production bootstrap and every later migration, then drives the payout's own commands minute by minute over Monday, January 4, with production's triggers on, for a union of two clubs, a standalone club and a tournament that starts before the cutoff and ends after it.

- **It ends before the booking.** Its fee is paid January 4, once. Rounds 1, 2 and 3 are each killed part-way; nothing stays behind and the next tick pays once.
- **It ends after the week was prepared.** The plan is prepared again, at most two minutes later, and pays the same amounts.
- **It is still running at the booking.** Nobody waits. Its fee is paid January 11, once, and the two Mondays pay exactly what one would have.
- **The union cannot be booked for 45 minutes.** The standalone club is booked alone. From then on the event counts in the week it ends, although the union is not booked yet: any booking of the week settles the question, so fee and result never split.
- **The statements.** The union's books close by themselves and each club's square-up holds the event's whole result with its fee.

Every balance equals its journal legs in each case, and a second pass moves nothing.

Not covered: the event's net fee plan and October's seven proved receivables are fixture answers; cash hands are not in the square-up case; the Kings Club weekly rate and Horses are not on the board.
