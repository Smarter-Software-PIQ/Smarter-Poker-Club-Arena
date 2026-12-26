# A Horse's Promo Notice Is Not Written

Migration `20261226052222`, law `tests/promo-notices-match-the-cashier.law.test.ts`.

**What was wrong.** On December 25 the 100 Chip Mystery Bounty took 59 seconds to sell 137 add-ons. A purchase
normally takes 0.1 s. Twelve of them took 0.9 to 5.8 s each, and the whole event waited behind each one.

**Why it broke.** Those twelve Horses had a promo whose fees were paid, and the next charge closes it. Closing it
composed the player's "The Fees On Your Free Chips Are Paid" message. #14509, merged at 10:11 PM CST that night, made
those words ask whether the player ever bought chips, which reads the player's whole chip history: 0.01 to 0.07 s for
a person, 0.9 to 6.3 s for a Horse. A Horse is never sent a notice, so the text was then thrown away.

**What stops it now.** The words are composed only when there is a person to send them to. The law counts every
time the words are asked for, and fails if a Horse's promo asks for them once.

A person's notices, every milestone record and every promo rule are unchanged. No chips move.
