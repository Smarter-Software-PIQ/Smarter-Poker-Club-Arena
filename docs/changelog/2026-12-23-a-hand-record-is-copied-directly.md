# A Hand Record Is Copied Directly (2026-12-23)

Second part of the 21:00 slowness
([first part](2026-12-22-the-main-thread-does-no-discarded-work.md)). In two
production CPU profiles of build `5392efd5`, `structuredClone` was 3.2% and then
5.0% of the main thread, against 36% and 44% busy in all. It copies each hand
event twice, each continuation capture, and each Horse request.

`server/src/lib/detachPlain.ts` copies those records directly and hands anything
that is not a plain record to structuredClone. CPU per copy, measured: a hand
event 1.28 to 0.31 microseconds, nine time banks 4.91 to 1.39, a thirty action
history 23.99 to 9.52.

A replaced Horse turn also built a new `DOMException` with its stack each time
(0.33% to 0.38%). It now gives one shared AbortError as the reason.

The bytes retained for a hand are unchanged: the copy equals structuredClone's
for 3,000 generated records with Maps, Sets, bigint, -0 and NaN, and shares no
object with its source.

Law: `server/src/lib/detachPlain.law.test.ts`.
