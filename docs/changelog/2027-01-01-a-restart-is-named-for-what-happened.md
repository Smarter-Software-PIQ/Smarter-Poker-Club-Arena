# A restart is named for what happened

One restart of the engine reached the owner as "Engine Restart Storm". So did
tables being rebuilt again and again, and pages using the retired reload: three
alerts shared one headline.

| What the detector saw                                | Headline now                    |
| ---------------------------------------------------- | ------------------------------- |
| The engine restarted once outside the break          | The Engine Restarted            |
| The rule counted three restarts in its eight minutes | The Engine Restarted 3 Times    |
| 63 table engines ended in 15 minutes                 | 63 Table Restarts In 15 Minutes |
| The retired reload path was used                     | Tables Are Reloading Themselves |

A number is only ever the detector's own. `EngineRestartedOutsideTheBreak` sends
its count as the annotation `restarts`; without one the headline says one
restart. Which alerts page, when, how often and to whom is unchanged, and the
rule fires on the same expression.

The bell was kept off the phone by its old title, in the list of
`fn_is_platform_operational_alert`. The three new titles are added to that list,
so nothing new reaches a phone. The `component` key is not used for this: it
would file the bell away unread.

Migration `20270101213734`. Pinned by `tests/unit/anOwnerAlertIsLimitedPerGame.pg.test.ts`
and `tests/a-real-alert-reaches-the-owner.law.test.ts`.

Also here: three proofs of the alert route failed on main after #15790, because the page queue now calls `ca_owner_page_name` and they did not install its file. `tests/helpers/alertRouteToday.ts` installs it. And a draft run of the freeze rehearsal no longer cancels the run of the same commit once it is ready.
