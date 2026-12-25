# tests/cash-and-tournaments-keep-their-own-chip-display.law.test.tsx

Dan 2026-12-25: cash and tournaments each keep their own chips / BB choice (`show_stack_in_bb`, `show_stack_in_bb_tournament`), and the choice saved before they were separate holds for both. A click on a chip amount asks "Are You Sure?" first; Cancel, Escape or a press elsewhere changes nothing, "Don't Ask Again" (`confirm_bb_switch`) makes the next click instant, and the question is never modal, so Fold, Call and Raise stay live. The tip "Click Any Stack For BB" is said once.
