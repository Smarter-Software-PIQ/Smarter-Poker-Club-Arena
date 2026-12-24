# 2026-12-24: Every money popup shows its buttons the first time it opens

**What was wrong.** A player opened Late Register and could not see Confirm. The
same construction was in fourteen more popups that move money or guard it: the
whole card was capped to the screen and scrolled as one piece, so late balances,
messages or artwork pushed the buttons out of sight. Request Cashout and the
agent Chip Transfer opened with their confirm button hidden at almost every size
measured. The seat Buy In sheet, the Cashier trade dialogs, Send Out and
Two-Factor lost theirs on laptops and phones; Buy In, Rebuy, Add-On, Top Up, Time
Bank, Chip Mint and Dispute lost theirs on a sideways phone.

**What changed.** One shared rule, `sc-held` in SpadeConsole.css: the head and the
buttons hold still and only the rows between them scroll. The table's purchase
cards are painted pieces rather than consoles, so on a sideways phone they lie
down instead. Chip Transfer keeps its message and Confirm in a held foot.

**What holds it.** `tests/e2e/css/moneyPopupCases.ts` mounts the real components in
the live dress at six screen sizes in Chromium and WebKit, lets every answer
arrive late, and asks that each action is fully in view and takes a click. It
runs in the pre-merge CSS Beat job. `tests/money-popups-hold-their-actions.law.test.ts`
stops the next popup being built the old way.

**Weak tests replaced.** Nine tests that guard money, seating or entry searched
source files for words. Each passed on deliberately broken code. They now run the
real handler, hook or refund, or read the parsed stylesheet with its media blocks.
