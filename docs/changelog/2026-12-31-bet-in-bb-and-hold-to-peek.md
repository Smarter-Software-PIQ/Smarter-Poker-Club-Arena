# 2026-12-31 - bet in BB, hold to peek, and the break card in BB

Dan approved the list and told this session to build, wire, test and harden all of it.

## What changed

- **Bet in BB.** With the table in BB, the bet box, its keypad, Min and Max read BB. The exact chips are under the box and on the button: "Raise 6.25 BB (12.5)". What is sent is always chips.
- **Hold to peek.** A click switches; a hold shows the other unit only until the finger lifts and saves nothing.
- **"Are you sure?" is off** unless the player turns it on in Table Settings (migration `20261231163545`).
- **The tournament break card** follows the table's choice, at the blinds play resumes on.
- **Effective stack** on phones while a bet is being sized, on the panel's own top rail.

## Why each thing was wrong, and what stops it coming back

| What was wrong                                                                                                              | Why                                                                                                                                | What holds it now                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Typing 3 in a BB table bet 3 chips                                                                                          | The 2026-10-24 pass moved every printed wager to BB and left the typed field in chips, on purpose, "it is what the keyboard edits" | `sizingBB` is the one unit of the box; one line turns BB into chips, and the law counts it         |
| The button showed the last bet, not the one being typed, and a phone that keeps focus on a tap would have sent that old one | The label and the wager read the committed size, and committing relied on the field losing focus                                   | Both read `pendingAmount`; law cases press the button with no blur                                 |
| A unit switched while typing would have read 3 chips as 3 BB                                                                | A draft was bare text with no unit                                                                                                 | A draft carries the unit it was typed in and is thrown away in any other, including on a late blur |
| Opening the keypad and closing it could change a bet that is not a whole hundredth of a BB                                  | The seed is cut to two places and was read back                                                                                    | An untouched seed keeps the bet                                                                    |
| A click and a hold did the same thing                                                                                       | The hold was built first and the click added beside it                                                                             | They are two callbacks; the law refuses a hold that saves                                          |
| The question asked about something one click undoes, sometimes on a running clock                                           | Its column was born `DEFAULT true`                                                                                                 | Default false in the app, the database and signed-out replays, each pinned                         |
| The desktop effective stack counted players who had folded                                                                  | Its own copy skipped only players sitting out                                                                                      | One function, one number for both places                                                           |
| The break card printed chips on a BB table, and its leader column said Chips                                                | It was never told the table's choice                                                                                               | It is handed the choice; the column names its unit                                                 |
| The effective stack first covered an opponent's stack at the phone's 600px layout                                           | It was placed in a corner that looked empty at 430px                                                                               | A real-browser case at 600px refuses any overlap with a stack, the slider or the box               |
| An out-of-range bet's line ran out of its box on a small iPhone                                                             | Pot share, chips and the limit shared one line; it fitted in Chromium and not in WebKit                                            | The limit speaks alone; the browser case measures it at its longest in both engines                |

The live check after every publish clicked "Switch" in the question. It now requires that a click switches without asking.

Not done here: a real iPhone and a real Android. Browser cases run in Chromium and WebKit.

Display and bet entry only. No engine change; the server still validates every wager in chips.
