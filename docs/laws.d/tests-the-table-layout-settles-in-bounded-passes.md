# tests/the-table-layout-settles-in-bounded-passes.law.test.ts

The table's placement pass can never feed itself forever: passes driven only by the table's own observers and motion ends run at most 90 times in an unbroken run and then at most once a second, any outside event (a new hand revision, a resize, fonts, a loaded image, a display change) clears that at once, and the post-it settle check records what broke each quiet run from inside its loop so a scene that never settles names its mover.
