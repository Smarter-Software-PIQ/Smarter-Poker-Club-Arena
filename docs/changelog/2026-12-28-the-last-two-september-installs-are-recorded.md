# The Last Two September Installs Are Recorded

2026-12-28. Two changes went into production in September with no file on main. Both are the bytes production stored, md5
compared. Neither is installed again.

- `20260909180615` (September 9, engine maintenance lane, commit a37145be930): who owns a maintenance break. Held back
  because the chip-journal probe still modelled the function it replaced.
- `20260917181100` (September 17, accounting lane): the union weekly accounting activation, 1.67 MB. Prepared once in
  pull request 5131, which this replaces.

The probe follows production now. Entry stays closed after a break until the thaw clears its row, never because a clock
ran out; and the three first cashout doors refuse everybody, so the probe proves they refuse and move nothing instead of
proving the money moves production retired. The Balance assertion that stopped 5131 passes: later migrations on main
already hold today's rake function.
