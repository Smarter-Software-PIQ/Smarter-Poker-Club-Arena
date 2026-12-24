# The post-deploy checks follow the app (2026-12-23)

The browser checks that run after each release kept failing on four things the app had changed on purpose. In the last
30 failed runs (December 22 09:07 to December 23 11:34 UTC) these were the most common failures. They all fold into one alert,
row 371597, which has been open since November 9 and no longer said which check was failing.

| Check                                                  | What the app does now                                         | Since            |
| ------------------------------------------------------ | ------------------------------------------------------------- | ---------------- |
| Lobby tutorial, 390px and 1440px                       | the Club Promotions pill says "1 Reward Ready" when one waits | #13938           |
| Table Studio and mobile table art                      | House Classic is the black table                              | #13989           |
| Tournament list                                        | the whole-list count is its own read                          | #14013           |
| Terms acceptance (hero celebration, lobby preferences) | the terms come with the shared own-profile read               | #13918 and after |

The checks now expect that. `tests/the-house-table-is-black.law.test.ts` fails if the default table moves without them.

They have not been run against production from this change; the next release's run is that proof.
