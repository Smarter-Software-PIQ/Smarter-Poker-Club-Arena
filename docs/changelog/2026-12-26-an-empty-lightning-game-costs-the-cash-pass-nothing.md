# 2026-12-26: an empty Lightning game costs the cash pass nothing

The cash controller asks the database every five seconds what each cash game needs. From December 13 to December 26 that one call held the database 38.6 hours (198,599 runs, 0.70 s and 62,000 pages each), the third most of any call.

- Fourteen Lightning-capable games were each read in full, about 20 ms apiece. Twelve were empty and had nothing to decide. They are now answered from their seats.
- Finding the 26 games to visit read every closed table of 240 disabled ones: 45 ms and 7,600 pages. It now uses two small indexes that already existed: 6 ms and 1,200 pages, measured on production.

No game is treated differently. The old and new functions give the same answer, and leave the same row behind, for 600 games in every mode (`scripts/ci/test-an-empty-lightning-game-costs-the-pass-nothing.py`), where the empty ones went from 361 ms to 15 ms.
