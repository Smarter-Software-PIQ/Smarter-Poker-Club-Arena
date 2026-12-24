# 2026-12-22 - a bounty event's guarantee counts every paid entry

Owner order: "for the mystery bounty we only need 400 entries to cover the guarantee. the 40k guarantee is for
the 'whole prize pool'. there doesn't need to be 40k in the prize pool and 40k in the bounty pool. so we only need
400 entries total (with rebuys) we had close to 1k today. make sure that is adjusted in the horse registration
logic, and for all other bounty and mystery bounty events."

## What production showed

The guarantee was already read as the whole prize pool: every reader divides it by the entry amount after rake,
bounty share included (`mttGuaranteeEntryAmount`, `fn_overlay_at_risk`, `fn_ca_guarantee_funding`; migration
`20261102063026`). No code asked for a second 40,000 in the bounty pool.

The 100 Chip Mystery Bounty charges 100: 90 to prizes and bounties, 10 rake. 40,000 / 90 = 445 entries cover it
(400 entries would pay 36,000 and leave a 4,000 overlay).

| Night (Chicago) | Guarantee | Cover | Entrants | Rebuys | Add-ons | Net paid toward it |
| --------------- | --------- | ----- | -------- | ------ | ------- | ------------------ |
| 2026-12-22      | 40,000    | 445   | 557      | 433    | 348     | 123,900            |
| 2026-12-21      | 40,000    | 445   | 456      | 381    | 304     | 105,730            |
| 2026-12-20      | 20,000    | 223   | 244      | 194    | 167     | 56,120             |
| 2026-12-19      | 20,000    | 223   | 257      | 196    | 173     | 58,070             |

The cause: the late-registration plan (`mttPlannedField` through `lateRegArrivalsFor`) sizes a guaranteed event in
ENTRANTS, one for every entry the guarantee needs plus a random margin of up to 30%. A bounty MTT is never a
freezeout (owner 2026-10-21, `bountyRebuyPolicy.ts`), so every rebuy and add-on those entrants bought came on top
of a field that already covered the guarantee by itself.

## What changed

One pure decision, `server/src/services/bountyFieldCountsEveryPaidEntry.ts`, applied in the late-registration pass
of `HorseOverlayGuard.lateRegisterHorsesOnce` for a paid, guaranteed bounty, progressive knockout or mystery
bounty MTT:

- paid entries are net coverage (the funding answer the overlay cover already reads every cycle) over the entry
  amount, so first entries, rebuys, add-ons and redeemed tickets all count at what they actually paid;
- the guarantee asks for entrants only until paid entries reach the cover plus one, and spreads the entrants
  still missing over the cycles the registration window has left, so arrivals slow down as rebuys come in;
- beyond the cover the event keeps the arrivals an unguaranteed event gets (owner 2026-10-19: late registration
  does not end at the guarantee);
- the result is never above the ordinary count, and an unreadable funding answer leaves the ordinary plan.

Not changed: the opening field before the start, satellite qualifiers, the overlay cover, the closing rescue,
horse rebuy and add-on decisions (CLAUDE.md 10.5), every payout and prize split, and every event that is not a
guaranteed bounty MTT.

Replayed on the 2026-12-22 numbers the plan ends registration with about 510 paid entries from about 320
entrants, where the entrant-sized plan ended with about 890 from 557. Rebuys and add-ons bought after
registration closes still come on top; nobody controls those.

Pinned by `server/src/services/aBountyGuaranteeCountsEveryPaidEntry.law.test.ts`.
