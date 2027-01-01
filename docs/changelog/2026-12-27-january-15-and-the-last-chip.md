# January 15, the last chip, and what a player can cash out (2026-12-27)

Dan, December 27: finish the list, prove every fix, then say why each one broke and close the way back.

## A promo cashout waits for the owner

**What would have happened.** A request nobody approved by January 18 would have been cancelled and
the chips sent back, so the player had to ask again and wait for February 15. At 3 AM on the 15th his
agent would have been told to pay within the hour, which only an owner, co-owner or admin can do. At
4 AM the owner would have been told the agent had not paid, or nothing at all where the owner is the
player's agent (479 of 605 real members of KINGS CLUB).

**Why.** The 15th was added to a cashier built for requests an agent approves within hours. The jobs
that chase and cancel late requests had their clock moved to the 15th and were otherwise kept, and
every test stopped at the approval, so nobody walked the days after it.

**Now.** Those jobs leave any request with a payout date alone. The owner and co-owners are told once a
day, 9 AM to 8 PM Central, from the day before until nothing is waiting.

## The last chip stays

**Why it broke.** Dan's rule is "7 days never used = expired. if they played one cent = never expired".
It was applied to the expiry dates and not to the clean-up of December 24, which sent one chip or less
of a mostly lost promo back to the fund (67 promos, 18.09 chips in three days). The promo now closes as
spent, the chip is his and the fees are forgotten. A refund of an entry that promo paid for comes back
under a new promo with its own 4x: closing it as anything else would have made that refund free money.

## What the screens say

- The wallet says what a player can cash out now, who approves it, from which date, and what the rest
  still needs. Those five facts were on the form he opens to ask, or nowhere.
- The owner's promo card shows the next payout: asked for, could still be asked for, and the fees those
  players have paid.
- The expiry banner, its tiles, its agent message and its wallet lines are gone. The rule had ended in
  the database on December 26 and four screens still carried it.
- The promo rules page and the wallet read the numbers in force (`fn_ca_promo_rules`). The Terms are
  words a player agrees to, so they stay as text; a test holds the two together.

One new Terms revision (`2026-12-31-e4384b1d0f6d5a65`) carries the only change of wording.

## What stops it coming back

`tests/january-15-is-paid-and-nothing-comes-back.law.test.ts` first plays the old rules and shows both
faults, then plays January 13 to 18 on production's own functions: late approval, reminders, forecast,
the last chip and the refund of a spent promo. It also refuses any job that chases or cancels late
cashouts and reads a promo payout date for anything but leaving it alone.
`tests/a-player-sees-what-he-can-cash-out-and-when.law.test.tsx` pins the wallet's answer and refuses a
promo screen that says promo chips expire.

The stand-in for one refund view in the shared promo test database was an empty table, which hid what a
refunded loss does. The new helper `tests/helpers/promoRulesToday.ts` uses a real view.
