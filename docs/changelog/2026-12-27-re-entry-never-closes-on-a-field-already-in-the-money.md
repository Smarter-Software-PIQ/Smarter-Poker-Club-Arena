# 2026-12-27: re-entry never closes on a field already in the money

Owner, 12:03 AM Central: "WHY ... AREN'T THE HORSES REBUYING INTO THE PLO TOURNAMENT ... THAT SHOULD NEVER ...
HAPPEN EVER WHERE RE ENTRY IS OVER AND PLAYERS ARE IN THE MONEY OR CLOSE TO IT".

The December 24 Dinner Break PLO had 61 players and 132 rebuys and closed with 22 left and 28 places to pay.
Over its last six runs the field at the close averaged 0.79 players per place; the worst was 0.43.
Every purchase the Horses asked for went through. Three things stopped them asking.

## 1. The rebuy choice never looked at the field

How it broke: a Horse buys back on a flat 70 percent draw per bust (45 on October 22, 75 on October 24, 70 on
October 29). Nothing ever told it how many players were left. PLO players bust two or three times each, so losing
30 percent on every bust emptied a 60-player field before entries closed. Replaying every draw for the PLO events of
December 21 to 24: of 179 Horses out at the close, 176 had drawn a no.

Fix: while fewer players are left than three times the places the entries will pay, every eligible bust buys back
in. In a deeper field the owner's 70 percent (90 in the Midway Free Buys) is unchanged. Places come from
`fn_ca_rebuy_field_depth`, which counts entries as the prize ladder does. Not reading the field is its own answer and
never a no. A free-buy allowance under five is lifted to five in a thin field.

## 2. Every offer made just before an engine cutover was lost

How it broke: the engine stops a Horse from buying at the two-minute last-hand notice, but the 30-second offer kept
running and the knockout sweep kept recording. December 15 to 27: 754 Horse offers in minutes :58 and :59 of a
cutover hour, 0 answered, 754 knocked out. The thaw was meant to give the time back (CLAUDE.md section 13, rule 4) and
did, on `tournament_players`; the doors read a second copy of the deadline on `tournament_knockout_candidates` that
nobody moved. Eight cutovers a day since November 21 turned a rare loss into a nightly one. A person lost it too.

Fix: an offer open at the notice is held. Both knockout doors, the decision read and the decline ask
`fn_ca_rebuy_offer_held_until`, and a trigger on the break row re-dates both copies in the transaction that clears it,
so the offer runs its own length from the moment play resumes. The table's own two-minute prompt no longer answers no
for a person while the break is running.

## 3. A slow server answered no for a Horse that had said yes

How it broke: when the server was busy for more than 30 seconds (December 26, 8:43 PM; December 22, 8:22 PM; the
Midday Free Buys of December 15 to 20) the engine reached the Horse after its deadline and sent nothing, or the
purchase door refused it by a second. About 230 since December 15. The same door accepted the same player a moment
later, once the knockout had been recorded.

Fix: a bust nobody has recorded can be answered while the event still sells rebuys, for everyone. The engine sends a
late yes, and the sweep leaves in a yes that is only waiting for a purchase slot.

## Not a fault

Lunch Rush allows two rebuys per player (`max_rebuys = 2`). Its Horses were out because they had used both.

## Held by

`aThinFieldAlwaysRebuys.law.test.ts` replays the three PLO shapes; `a-rebuy-offer-is-held-over-a-break.law.test.ts`
refuses a later migration that writes any of these bodies back without the rule; `aRebuyOfferIsHeldOverABreak.pg.test.ts`
runs the hold and the return on a real PostgreSQL.
