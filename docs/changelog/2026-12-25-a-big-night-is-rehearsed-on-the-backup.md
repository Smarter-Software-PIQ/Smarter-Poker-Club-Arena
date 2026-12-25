# A big night is rehearsed on the Backup (2026-12-25)

Backup certification soaks a build for fifteen minutes on a handful of tables. Nothing played a Nightly 35K before one:
on December 22 its add-on break closed with 300 of 670 entries unserved, and on December 24 with 115.

`operations/ops-mac/big_night_rehearsal.py` runs on the Backup host. It creates the Nightly 35K from the terms its own
schedule row carries in the Backup's database copy, with a tenth of the stack and the add-on break after three 8-minute
levels, enters 700 Horses through the door production
uses, and watches through the 90-second add-on break. It reports hand delay, add-ons bought against players alive, lost
database replies, rebuys, tables broken and save times. `com.smarter-poker.big-night-rehearsal` on the Ops Mac asks for one
measured run a day.

It is a measurement. No release reads it, and it never makes one wait: it takes no lease, refuses while a certification
runs, stops within seconds when one arrives, and starts only on a copy old enough that the next certification restores it
anyway.

The lost-replies runbook now tells a slow database from a stuck gateway, which were confused until today.
