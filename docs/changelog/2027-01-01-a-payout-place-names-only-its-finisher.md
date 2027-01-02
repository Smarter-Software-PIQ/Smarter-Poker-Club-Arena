# A Payout Place Names Only Its Finisher

Dan, 2027-01-01: "THE PRIZE POOL ONLY HAS A 'PLAYERS AVATAR AND NAME' WHEN THEY
FINISH IN THAT PLACE, OTHERWISE IT SHOULD JUST HAVE THE PLACE NUMBER AND THE
AMOUNT THAT PLACE WIN'S."

The tournament bar's Payouts list put whoever held each spot by chips on it, so a
player still in the event looked already paid. `holderOfPlace` is gone;
`finisherOfPlace` answers only with a recorded finish. The Share column went with
it. Ranking is unchanged. Pinned by
`tests/the-tournament-bar-opens-one-ladder.law.test.tsx`.
