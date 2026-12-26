# Tasks Come At The Right Moment (2026-12-25)

Dan ordered every remaining Micro Tasks item built, wired in and tested. The page he approved the same day keeps its one row of keys: nothing was added to it.

| Item                          | What it does                                                                                                                                                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Easy task at the right moment | One line, `EasyTaskOffer`, inside surfaces that already open: the out-of-chips popup, a knocked-out player's results, and Diamond Spins, Plinko, Crash, Mines and Donkey Cross when they say more Diamonds are needed |
| Because You Finished          | Up to three picks over the Easy list, from the feed's `because`                                                                                                                                                       |
| What the reward buys          | The server's `buys` line by the reward                                                                                                                                                                                |
| The app's own picture         | `appImage` in the same box, whole when it is an icon, with our art when it is missing or will not load                                                                                                                |
| Send To My Phone              | A phone's task read on a computer sends itself to the phone, or shows a code to scan                                                                                                                                  |
| The address of one task       | `/promotions?view=micro&task=<offer id>`, or the same under `/clubs/<club>`. It opens once and leaves the address                                                                                                     |
| Screenshot with Need Help     | Made at most 1600 pixels and a JPEG on the device. A refused picture keeps the words                                                                                                                                  |
| A task that ended             | 410 `task_ended`, or 403 `not_in_your_country`, says so and takes the card off the list                                                                                                                               |

A launch answer with `openIn: 'tab'` shows Open Task, a link to its https `tabUrl`, after the start is on record. `surveysPending` in the feed makes one more read about four seconds later, and new cards go after the ones the player has reached.

The easy task is a starter until a task has paid, then the first `because` pick, then the first easy task for this device that asks for no money. The first version read only `starters`, which are empty after one payment, so nobody who had been paid ever saw it.

The easy task shows nothing beside a running table, during a round, while a won game is owed, to a tournament winner, before a place is known, in an app store build, or when the feed has no easy task or fails.

## Faults Found And Fixed

- **The footer covered the key that starts a task.** On `/promotions` the open task was drawn inside the page's own layer, under the header, the section tabs and the footer. It now lies on the document body, through the portal the other rewards dialogs use.
- **The keys and tabs were 12px.** The sheet asked for 14px and the shared `.arena-switch` rule outweighed it. The tabs are 14px and the filter keys 13px, the largest that keeps Highest Pay on one line. Other small print was 10 to 12px and is now at least 12px.
- **Text at twice its size ran over the search box.** The head had a fixed height and keys broke words. Both now take another row.
- **The save key sat inside the card's own key,** where a screen reader cannot reach it. It is beside the card now. Headings no longer skip a level.
- **A server that never answered left Reading Micro Tasks on screen for ever.** Requests now end after 20 seconds with Try Again.
- **A list that could not be read said 0.** It says no count.

Pinned by `tests/tasks-come-at-the-right-moment.law.test.tsx` and `tests/unit/screenshotProof.test.ts`.

The line loads the task list only when a player is short (found by the Diamond playfield check before release). The first version imported it with the page, so every game carried the task list and its sign-in code, and the preview board, which has neither, drew nothing.
