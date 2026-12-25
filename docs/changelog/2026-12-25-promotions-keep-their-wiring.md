# Promotions Keep Their Wiring (2026-12-25)

An audit of the Promotions page, its Micro Tasks and the out-of-chips prompt. The server half is World Hub PR #4754.

| What a player or host saw | Cause | Now |
|---|---|---|
| The Referral Progress card never showed | The client read `completedCount` and three other names; the feed sends `totalInvited`, `verifiedCount`, `chipsPaid` | Same names on both sides |
| A failed refresh blanked the tasks on screen | A failed read answers with an empty list, and that answer replaced the good one | The held list stays |
| Task terms were cut at 150 characters in the open task | One shortened text served the card and the drawer | The drawer shows `details` whole |
| `SESSION_CHECK_UNAVAILABLE` on the page | The server's code was printed | Words |
| Time filters and sorts that matched nothing | Partners state almost no times | Hidden until a tenth of the tasks state one |
| Promotions without a club was an empty page; a club that could not be read lost its offers in silence | No state for either | Both are said, with My Clubs or Try Again |
| "Opens Fri 6:00 PM" for a Friday two weeks away | Weekday only | The date is named past six days |
| The host never saw a deposit request made from the out-of-chips prompt | It opened the text and recorded nothing | Recorded, as on the page |
| Text Now did nothing on a computer | No messages app takes the link | The page says which number to text |
| "Your Change Was Not Saved" with no reason | The server's reason was dropped | The reason is shown |
| "Report Missing Diamonds" on our own survey, or after the server said no | The client worked it out again | The server's answer stands |
| Counts read 0 while loading | Zero was the starting value | A dash |

The browser also no longer sends what a task pays. Pinned by `tests/promotions-keep-their-wiring.law.test.tsx`, `tests/components/ClubPromotions.test.tsx` and `tests/components/DiamondBustPrompt.test.tsx`.
