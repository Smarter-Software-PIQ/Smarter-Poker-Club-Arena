# The post-it scene's settle deadline bounds motion, not observation (2026-12-17)

## What failed

Required check `CSS Beat E2E (multi-table + animations)`, general shard 9/10,
project `webkit-footer`, case `small desktop, 9-max: an all-in wager never rests
over the post-it, on any chair` (run on commit 7f72a09a, PR #13641, which touched
no table code). Both attempts failed in `settle()` with
`{"moving":[],"shifted":[],"resets":{"boxes":0,"animations":0,"portraits":0,"nodesReplaced":0},...}`:
the check said the scene had not stopped moving while its own report saw nothing move.

## Root cause

`settle()` in `tests/e2e/support/thePostItSeat/sceneCases.ts` needs three passes
for a verdict (one to read, two quiet). Its loop was `while (performance.now() <
deadline)`, so it stopped at 8 s whatever the last pass saw. When the page's main
thread was busy for most of those 8 s, fewer than three passes ran and the check
returned "not settled" with no motion recorded: "I could not observe enough" was
folded into "still moving" (CLAUDE.md 10.86 rule 1).

What kept the page busy is the table's own placement pass. Measured locally with
the same scene in Chromium on a two-core box (CPU profile of `mount()`):

| condition               | longest `useProtectedCardLayout` pass |
| ----------------------- | ------------------------------------- |
| unthrottled, one worker | 600 to 900 ms (one per mount)         |
| 8x CPU throttle         | 4.7 to 6.6 s                          |

Self time is almost all in the opponent-ring search in
`src/components/table/opponentAvatarLayout.ts` (`compatible`, `visit`,
`shapesClear`, `jointOpponentShifts`, `opponentShiftCandidates`). WebKit with four
workers on a two-core runner stretches it further; two such passes inside the
window leave fewer than three settle passes.

Reproduced: two 4.5 s main-thread stalls injected into the settle window make the
old `settle()` fail with exactly the CI report (`moving` holding only the
`seen: CSSTransition on chip-physics ... slide-in` entry, every reset zero).

## Fix

The deadline now ends the loop only after a pass that saw motion (a box change, a
running entrance, an unsized portrait). If the last pass saw nothing move, the
quiet run is completing, and the loop takes the at most two passes it still
needs; any motion in them fails at once. No time is added to the 8 s budget. The
failure report now carries `verdict`, `passes`, `longestPassMs` and `elapsedMs`,
so a starved page is named instead of reported as motion.

Verified in Chromium: with the two injected stalls the new `settle()` passes; with
a plate moved every 60 ms it still fails at 8.05 s naming the shifted plate (131
box resets in 235 passes); all six `an all-in wager never rests over the post-it`
cases pass. WebKit could not be installed in the agent sandbox; CI is the WebKit
proof. Pinned in `tests/the-table-layout-settles-in-bounded-passes.law.test.ts`.

## Open

A 0.6 to 0.9 s synchronous placement pass on a desktop full ring is a real stall
on a player's machine too (Safari is where most players read the table). It is a
product performance defect in the opponent-ring search, separate from this check,
and is not changed here.

## Second CI run: the page itself stops answering

With the deadline fixed, the same case on the same runner failed differently: the
first attempt's settle evaluate never returned (180 s test timeout), and the retry
reported `portraitsNeverSized: 8` after 20 s. Both mean the WebKit page's main
thread was held, not that the scene moved. The harness now names it: each long
callback (200 ms or more: frame, timer, ResizeObserver, MutationObserver) is
reported by the page itself on the console as it ends, with the first characters
of its source; a settle that fails, or a page that does not answer within the
portrait wait plus 20 s plus the motion budget, prints the recent ones. Locally
the trace names `place()` in `useProtectedCardLayout` as the long frame (1.4 to
1.7 s per pass in Chromium when the ring is re-laid out).

Also fixed in the harness: every mount added its toast-watching init script
again, so the sixteenth mount on one page ran sixteen document-wide
MutationObservers. It is now installed once per document.

## Third CI run: the portraits were never sized

With long tasks and frame stalls reported, a retry failed with
`portraitsNeverSized: 8` after 20 s, one 235 ms frame and no page error: the page
was idle and no opponent received `--sp-opponent-art-scale`.

A first theory was the fixture's origin: the table resolves table portraits to
`https://smarter.poker/...`, the scene was served from `http://seat-notes.fixture`,
and in Chromium every portrait alpha read (55 of 55) hit a tainted canvas and
went through the CORS probe fallback. Serving the scene from `https://smarter.poker`
made every read direct, but the fifth CI run still showed `portraitsNeverSized` 5
and 8 with the page idle, so that was not the cause and the change was reverted.
The report now lists every portrait (the hero's included) with its source,
`complete`, `naturalWidth`, `loading` and scale, because all opponents going
unsized at once points at the one gate they share in `prepare` (every portrait,
the hero's anchor first, must be decoded and read before any is sized).

## Fourth CI run: the layout pass lands after the deadline

With portraits sized, the next failure (desktop nine-seat, both attempts) named
itself: one box change in the last pass, `longestPassMs` 6766 and 4568, and the
page's own trace `frame 5208ms ... place()` and `no frame for 6690ms` with the page
visible. The table's placement pass held the page for five to seven seconds, and
the layout it wrote landed after 8 s of wall time, so a scene that was still being
laid out was judged as moving.

The settle budget now counts the time the page could run: what a settle pass takes
beyond 250 ms (two frames and the 50 ms entrance wait) moves the deadline, up to
20 s in all (three times the longest measured pass), reported as `stallCreditMs`. A
plate moved every 60 ms still fails at 8.0 s with no credit (131 resets in 236
passes); the page answer ceiling grows by the same 20 s.

Measured in Chromium, per desktop nine-seat placement pass: the first ring search
(gap 3) about 120 ms without a fit, then the chained search (gap 0.5, 384 options a
chair) about 350 to 430 ms, split about evenly between building the options, the
pair table and the 12,000-node search. A forward-checking search returned the same
layout in all 875 searches of the spec but saved only about 4%, so it is not
shipped. The placement pass itself costing seconds in WebKit is the open product
defect named above.

## Sixth CI run: the runner, not the table, ran out of time

The full portrait report showed every portrait loaded (`complete`, 250 px wide,
eager) and none sized, while the page's own trace showed frame gaps of 5 to 14 s
("no frame for 8343ms", "frames resumed after 14494ms") with no script task over
250 ms. A visible page that gets no frames while running no script is a page
starved of CPU. The same run timed out unrelated lobby cases in the same shard.

Cause: the six "an all-in wager never rests over the post-it" cases each mount
the live table ten or sixteen times, every mount runs the full placement pass,
and under `fullyParallel` sharding all six landed in general shard 9, four of them
starting in the same second on four workers of a two-core runner (every failing
run's log shows them as tests 1 to 4 of 110).

Fix: those six run in order inside one worker per browser
(`test.describe.configure({ mode: 'default' })` in an untitled describe, so titles
and retries are unchanged). Measured locally at four workers: the six ran one after
another while the light cases used the other workers. Pinned in
`tests/the-table-layout-settles-in-bounded-passes.law.test.ts`.
