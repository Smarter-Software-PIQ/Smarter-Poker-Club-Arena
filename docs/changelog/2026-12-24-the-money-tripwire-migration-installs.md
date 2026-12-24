# The money tripwire migration installs, and the queue behind it moves

#14212 and #14199 merged 33 seconds apart and both replaced `fn_ca_money_tripwire`. #14212's file
(`20261223231017`) installed. #14199's (`20261224035139`) was written on the body before it, so the database refused it at
10:23 UTC, and the installer, which keeps order, sent none of the seven newer files. Among them is
`20261224041211`, which pays twelve players 127.50 chips.

`20261224035139` is corrected in place; it never installed. It is merged onto the installed body and keeps both changes:

- horse funding still counts for the alert, and is left out of the freeze only on the club bank to player wallet route
  (#14212);
- the exempt categories live in a registry table, the five largest categories are kept in the evidence, and horse funding
  has its own alert at 5,000,000 chips an hour that never freezes (#14199).

As first written, the file would have ended the alert #14212 had just restored. A registered category is now exempt on
that one route only.

Proof: `tests/sql/money-tripwire-2026-12-11/run.sh` now installs all four files in order. 37 cases pass, five of them new.
