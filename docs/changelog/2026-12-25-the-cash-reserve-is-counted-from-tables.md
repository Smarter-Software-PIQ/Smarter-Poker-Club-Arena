# The cash room's horse reserve is counted from its tables

From 19:45 to 22:30 Chicago the engine held back a flat 2,500 horses for the
cash room. The fleet is 1,000, so during that window no Spin, Heads-Up board or
tournament could be given a horse by the ordinary fill. December 24's evening
was the first with it live: Spins sat past their rung and two events took no
late entries. Boards with a person seated were not affected, because their fill
does not read the reserve.

The number came from #14226, whose description calls it "2,000 -> 2,500". The
2,000 in the old code was the page limit of the cash-table read, not a reserve.

- The reserve is now two seats per ordinary cash table plus each Lightning
  game's own floor, less the cash seats taken (`cashRoomReserve.ts`). The rest
  of #14226's cash protection is unchanged, including the higher Lightning floors.
- New alert `HorseReserveHoldsEveryFreeHorse`: horses are free and the reserve
  has kept every one of them for 20 minutes.
- The law that pinned the value 2,500 no longer does.

Production Alerts 463839 and 463835. Evidence:
`docs/production-alerts/evidence/prime-time-reserve-holds-the-whole-fleet/`.
