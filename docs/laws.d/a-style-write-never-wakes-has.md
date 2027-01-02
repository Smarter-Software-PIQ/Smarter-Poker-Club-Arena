# tests/a-style-write-never-wakes-has.law.test.ts

No stylesheet may look at a `style` or `class` attribute inside `:has()`. One such rule made the browser re-read every `:has()` on the page after every inline style write, which was most of the time phones lost to the table's placement pass.
