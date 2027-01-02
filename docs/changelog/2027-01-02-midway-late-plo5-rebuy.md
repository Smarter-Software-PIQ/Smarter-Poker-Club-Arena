# A 10 chip PLO5 rebuy and add-on at 11:30 PM every day (2027-01-02)

Owner, 2027-01-02 11:16 Chicago: "11:30pm should have a 10 chip PLO5 rebuy add on tournament with a 500
chip guarantee. add that in".

`10 Chip Rebuy + Add-On (PLO5)`: 9 + 1, rebuys and add-on 10, 500 guaranteed, 5,000 stack, 8 minute
levels, registration through level 12. Terms of the retired Five-Card Last Chance.

Tournaments otherwise start from 6:00 AM to 11:00 PM. This event, in the Midway Union, at exactly 11:30 PM,
is the third exception beside the Midnight Free Buy and the Nightly 35K satellites. The rule is held twice:

- the database, `smarter_private.daily_window_start_carveout` (`20270102172737`);
- the engine, `LATE_PLO5_CARVE_OUT` in `server/src/maintenance/dailyWindow.ts`. The engine posts the event
  once it runs a build with that line; until then it skips the start.

The 4:00 AM close is unchanged. The Five-Card Last Chance ran 200 minutes at most in the last 45 days, so an
11:30 PM start ends by about 2:50 AM.

Proof: `tests/unit/midwayEveningFiveChipEvents.pg.test.ts` (last case),
`server/src/maintenance/dailyWindow.test.ts`, `everyMidwaySeriesCanBePosted.law.test.ts`.
