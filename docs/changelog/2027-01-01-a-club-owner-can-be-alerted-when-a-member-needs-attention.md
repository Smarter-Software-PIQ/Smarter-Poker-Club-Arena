# A Club Owner Can Be Alerted When A Member Needs Attention (2027-01-01)

Owner order, Dan, 2026-12-31: alerts "on moments that matter" that reach him
when he is not on Player Management. Player Management already tags a card
Stuck or At Cashier, Empty Wallet, but only while the page is open.

## What was built

Migrations `20270101040852` (the bell's type map) and `20270101040854` (the
feature). Nothing is sent to anyone until a club's owner turns the switch on.

| Alert             | Exactly when                                                                                                                                                                                       | How often                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Member Stuck      | An active member holds a live cash seat stamped with the club, with an open cash session, and (stack minus the session's buy-in total) divided by the big blind is at or below minus the threshold | Once per member per cash session                                         |
| Member At Cashier | An active member is online, their last page report is under five minutes old and is Cashier or Wallet, their club wallet is 0.00 and they hold no live seat in the club                            | Once per visit; again only after the condition was unseen for 30 minutes |

The threshold is the owner's, in big blinds, 100 unless changed (the page's
Stuck tag is 100), accepted from 20 to 2000.

- Told: the club's owner of record only.
- Never about: the owner's own account, a closed account, a reserved
  certification identity, an unlisted player.
- A club that turned "Show Where Members Are" off is never sent the cashier
  alert.
- A horse is alerted about exactly as a person is. Its page is the one the
  live roster already supplies for it.
- Turning the switch on, or changing the threshold, marks what is already true
  as seen and sends nothing about it.
- At most ten alerts a club a run.

## Delivery

One row through `fn_raise_notification`, type `member_attention`: the bell,
and the phone through the existing bridge. The type has its own bell switch
(Member Attention Alerts), so turning it off there stops them.

## The words (owner approval needed before any club is switched on)

- `Member Stuck` / `<Name> Is Down <Amount> At <Table Name>`
- `Member At Cashier` / `<Name> Is At The Cashier With An Empty Wallet`
- Bell switch label: `Member Attention Alerts`

## The clock

`ca-club-attention-alerts` runs on nineteen minutes of each hour
(`1,2,3,5,10,13,21,29,31,33,35,43,45,50,51,53,55,57,59`), never more than
eight minutes apart. It is not every minute because the roster already runs 25
jobs on half the minutes of the hour and the ceiling is 25; these are the
minutes whose peak was 23 or lower. With no club on it is one EXISTS. For the
busiest club measured (352 live seats, 76 cash) a run is about 5,000 buffer
reads; one whole-roster read is 95,000 to 350,000.

## Not built

- A big-winner alert. Same row read with the sign turned; not on the page
  today, so not invented here.
- The World Hub's copy of the bell type list
  (`__tests__/fixtures/fn-notification-type-pref-key.snapshot.json` and its
  switch labels) does not know `member_attention` yet. Until it does, the
  switch for this type is reachable from Club Arena's bell only.

## Proof

`scripts/ci/test-club-attention-alerts-postgres.py` (a step of
`migration-pg17-proofs.yml`) and
`tests/a-club-owner-is-alerted-only-when-he-asked.law.test.ts`.
