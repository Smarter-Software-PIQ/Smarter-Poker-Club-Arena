# A missed check-in date can be forgiven once in seven

Owner-approved 2026-12-22 ("Missed days", "Streak protection"). Migration `20261223120522`, over
the activity cap (`20261223065439`) and the entitlement answer (`20261223065216`).

**It installs switched off.** The shield's price is a column of the versioned reward terms, and
no version has one yet. Until the migration that ships with the screen adds it, streaks,
payments and screens are what they were.

- VIP and the free first week: one missed Chicago date in any 7 is forgiven at the next check-in.
- Anyone else: a streak shield does the same. It is bought ahead, one held at a time, or on the
  date after the miss.
- A forgiven date pays nothing and is not a streak day. Day 4, a missed date, day 5.
- Two dates missed in a row start the week again. One date in any 7, whichever way it was
  forgiven. VIP is used before a held shield.
- Bought after that date's check-in, the shield keeps the streak from there. The check-in already
  paid is not paid again at the higher day.
- `fn_protect_my_streak` takes a request id. A repeat answers with the same purchase.

Trivia already sells a streak freeze: 25 diamonds, up to 5 held. It is unchanged. Under the same
switch VIP has one missed date a week there without spending one.

## Switched on with the screen

Migration `20261223121648` adds the next version of the terms with a price of 25 diamonds. The
check-in card shows a protected date, a held shield, or a "Protect My Streak" button with the
price the server sent.

## A World Hub visit asks first

Migration `20261223132355`. A World Hub visit checks a member in by itself, so the date after a miss
paid day 1 before the member had a choice. In that one case the visit is stamped and its diamonds
wait for the answer: a shield, or "Start Again". Only a client that sends `can_ask` waits, and the
World Hub change that sends it ships with this one.

A question left unanswered until midnight in Chicago settles by itself as "Start Again" at the
member's next Hub visit or Arena check-in: that date's own day 1 amount, once, inside that date's
limits and counted on that date. A shield bought or VIP started later does not reach back to it.
