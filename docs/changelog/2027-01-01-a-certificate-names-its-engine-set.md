# A certificate names its engine set (2027-01-01)

Build a0e7f6d730 was certified at 3:06 PM for the 4:00 PM cutover. Its database
copy held 10 migrations that do not touch the engine and are newer than the
build. Nine more installed by 3:08 PM. Two of those nine, 20270101163402 and
20270101163513, carry older numbers than five the copy held.

**Cause.** The cutover holds only a digest of the copy's migrations. To see past
harmless ones it guessed which to leave out: all of them, the newest ones, or
any combination of up to 10. With 19, two of them out of order, no guess was
right, so a good build would be refused. Migration numbers are given when a file
is written, not when it installs, so a busy day makes this common.

**Fix.** The certificate now names a second digest: the same set without its
harmless migrations. The cutover takes production without its harmless
migrations and compares directly. There is no guessing, no order and no limit.
The selector and the readiness report ask the same function.

- A migration that does touch the engine still refuses: missing, extra, or under
  another name.
- Each side reads "harmless" from main as it has it. A file whose class changed
  in between is in one digest and not in the other, so it refuses.
- A certificate without the second digest is judged as before.

The status reads `Certified; engine <32 digits>; installed migrations <64
digits>`, 137 characters of GitHub's 140. The ending other readers use is
unchanged.

Checked against the real certificate of a0e7f6d730 and production's real list of
9,791 migrations at 3:08 PM: refused before, accepted now, and still refused
with 20270101090559 taken out.
