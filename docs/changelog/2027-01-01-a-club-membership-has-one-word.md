# A club membership has one word for a member

**What was wrong.** 499 memberships said `approved`, an older word for `active`: 494 Horses and 1 person in The Felt Society, and 4 people in KINGS CLUB, its co-owner among them. About 20 functions ask for `active` alone, so those members had no arena daily check-in, did not count toward the weekly club goal and could not start the Bankroll Challenge from that club. #14503 repaired the admin check; each of the others would have needed the same repair, and so would the next one written.

**Where the word came from.** The Horses came in bulk between March 3 and April 9, 2026, from scripts that were never saved. `HorseOnboarding.ts` also wrote it from August 23 to October 6. Nothing running today does.

**What changed.** `20270102030635` changes the first 250 of those rows to `active` and `20270102034914` the rest, whoever holds them, and then the table takes only the words in use: `active`, `pending`, `suspended`, `banned`, `automatic`. Each refuses itself if a member could be owed signup chips, or if any chip, Diamond, ledger row, join notice, welcome message or other notice of theirs differs after it.

**When.** In the daily 4:00 AM break, one attempt each, because the rule needs the whole table for a moment and the change holds both clubs' cashier locks.

**Proof.** `scripts/dev/rehearsals/20270102030635_a_club_membership_has_one_word_for_a_member.verify.sql` plays both at production's size against production's own triggers in the schema-only copy.
