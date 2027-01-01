# Settled money alerts close on their evidence (2026-12-28)

Each open money alert was read against production this morning. Five are answered:

- **A 5.00 late prize (November 9).** It went back to the club bank four seconds after the alert.
- **Two people meeting at eight tables (December 24).** Eight heads-up tournaments, four wins each, no
  chips sent between them. Ordinary play.
- **A 0.06 jackpot fee "against the club's switch" (December 28).** A false alarm. The nightly rabbit hunt
  certification dealt the hand and retired its test club two minutes later. Retiring turns the switch
  off, and the check read the switch as it was afterwards. It now leaves retired clubs out.
- **The union week not closed (December 28, two rows).** True when raised. The books closed at 8:17 AM
  Chicago after 39 attempts, four hours late. PR 14884 traces why.

Still open, each with an owner: the 700 chip jackpot (PRs 14888 and 14890), three voided Lightning hands
(their own repair), two weekly statements for retired test clubs (PR 14888), and three Horse exploit
alarms (the Horse lane).

Pinned by `tests/a-retired-club-switch-does-not-judge-its-past-hands.law.test.ts`.
