# tests/a-persons-cards-are-read-only-when-shown.law.test.ts

A person's cards may be read from `ca_hand_facts` only when `hand_history.showdown` lists him with `"mucked": false` (the one condition, `scripts/ops/shown-cards-condition.sql`, or `shownCardsSql`). `went_to_showdown` is never that reason: it is true for a mucked loser, whose cards the table keeps. Every script, fit export, guard, report and engine source that names the table and a card column is listed in the law as Horse cards only, shown only, or no card read; a new one fails until it is listed. One recorded exception, with the owner's authorization in its header: `server/src/benchmark/HorseDailyDecisionGrade.ts`.

Why (2026-12-22): 1,509 person rows of 98 people since Nov 1 (all cash) carried mucked cards behind the flag, and three repository readers and four lane grade jobs read unshown cards.
