# A rebuy in the add-on break adds on at once (2026-12-25)

A Horse that busts on the last hand before the add-on break holds no chips when the engine reads the field, so it is not
on the add-on list. It rebuys a few seconds later and then waited for the next pass, on a 20 second cadence. In the
breaks of December 23 to 25 that took up to 48 seconds, and a break that ends first gives it no add-on. The unserved
count did not see it, because it was never listed.

The rebuy itself now makes the next pass due. A pass still running is not disturbed. Add-ons still open and close with
the break, and one player can still buy only one.

Proof: `ClosedRebuyInput.test.ts`.
