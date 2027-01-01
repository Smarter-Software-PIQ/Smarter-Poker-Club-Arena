# 2026-12-26 - Micro Tasks read everything the feed says

World Hub writes the feed and two apps read it. Club Arena had its own copy of the reading rules, and the two had drifted: no test compared them on a payload with these cases in it.

| Fault | Why | Fix | Guard |
| --- | --- | --- | --- |
| A started task lost Continue, and its reminder said it had ended | The feed sends a started task's address as `startUrl`; only `clickUrl` was read | Both are read | `promotions-keep-their-wiring` |
| Repeatable tasks, and tasks whose payment was taken back, were missing | Every finished id was dropped from the list | Repeatable and reversed tasks stay, as on World Hub | `promotions-keep-their-wiring` |
| A link to a survey said it had ended | The answer was given before the late surveys were read | It waits for the last read | `tasks-come-at-the-right-moment` |
| Unread tasks were counted as 0, or drew nothing at all | `failures` was ignored and a failed feed had no place on the page with no club | A dash, the words and Try Again | `promotions-keep-their-wiring`, `a-first-task-is-easy-to-find` |
| An old payment could be announced as new | A failed history read looked like an empty history and replaced the list of payments already seen; a payment that names no task was known by its place in the list | `historyKnown: false` keeps what is held; such a payment is known by its transaction or not announced | `microTasksMenu` |
| One refused save stopped every later save and removal | The queue stopped at the first failure of any kind | Removals go first; a refused save is undone and the reason shown | `microTasksMenu` |
| A report or rating could wait forever and print "Invalid token" | Both had their own request code | Both use the shared one, with its time limit and words | `promotions-keep-their-wiring` |
| Green was used as decoration | The colour law did not read the task pages | Ice blue and cobalt; green stays on real payments | `the-promo-pages-wear-no-gold` |

`startMicroTask` and `readEarnFeedPayload` had no caller and are gone.
