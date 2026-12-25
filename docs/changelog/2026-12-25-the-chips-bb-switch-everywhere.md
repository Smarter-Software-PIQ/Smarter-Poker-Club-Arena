# 2026-12-25 - the chips / BB switch, on every table surface

Dan's list: a real-browser click test on every update, the tournament average stack, hand replays, a one-time tip, separate choices for cash and tournaments, and "are you sure?" before switching.

## What changed

- **Separate choices.** `show_stack_in_bb` is cash, `show_stack_in_bb_tournament` is tournaments, Spins and Sit & Gos. Migration `20261225162931` copied every saved choice across. Both are in Table Settings.
- **Are you sure?** `ChipDisplayPrompt` opens beside the press. It is not a modal: no backdrop, above the action bar, keys stay with the table. "Don't Ask Again" saves `confirm_bb_switch = false` on the account; Table Settings turns it back on. The keyboard shortcut and the settings switches never ask.
- **Average stack** in the tournament dock is a click target. A Spin's prize is not.
- **Replays**, both drawings (`hr-felt` and the shared table), with their bets, pots, results and captions. The choice is kept for the next replay on that device.
- **Tip**, once per account per device, through the ordinary toast.
- One path: `useChipDisplaySwitch` owns question and switch, `useHoldToSwitchChipDisplay` owns the gesture.

## Why each thing was broken, and what stops it coming back

| What failed                                                         | Why                                                                                                                   | What holds it now                                                                |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A click on a stack did nothing                                      | #14395 built a hold. The one element with its own click was the pot, so a pot test passed and looked like the feature | Every figure is clicked in both tests, by selector                               |
| A click with the sizing panel open would switch as well as close it | The gesture runs before the panel's own listener, which claims the press afterwards                                   | The press is checked again when it ends; pinned against `ActionPanel`            |
| A click on the average stack would have hidden the dock             | The hide button is stretched over the whole dock, so the average is never what is clicked                             | The figure wins there and only there; unit and browser cases                     |
| A shared replay could not be clicked                                | Its table is `pointer-events: none`, so the press lands on the box around it                                          | The table is found from the box; browser case                                    |
| A replay in a dialog could not be clicked                           | "Starts on a dialog" was tested against every ancestor, and the replay is inside one                                  | Only a control on the felt counts; the browser case opens the replay in a dialog |
| Replay captions would have said chips under a BB table              | Captions were built once, in chips                                                                                    | They follow the display; browser case reads them                                 |
| Tournaments and cash shared one answer                              | One column                                                                                                            | Two, and the law refuses `TablePage` naming either one directly                  |

The last four never shipped: `tests/e2e/css/a-click-reaches-every-chip-amount.spec.ts` found them. The unit law gives each figure a made-up box, so it cannot see something painted over a stack; the browser spec presses the middle of every figure on the real stylesheets, at desktop and two phone widths and in WebKit, and is in the required CSS Beat gate.

After every publish, `production-desktop-table-layout.spec.ts` also clicks a real stack at a live cash table and a live tournament table, signed in as the isolated spectator: chips to BB, kept across a reload, and back.

Display only. No engine or chip change.
