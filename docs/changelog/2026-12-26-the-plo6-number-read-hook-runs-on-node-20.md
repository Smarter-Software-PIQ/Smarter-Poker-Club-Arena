# The PLO6 number-read law runs on Node 20 again, and a law now checks every server source against it

Since 4:18 AM Central on Dec 26 every pull request that changed `docs/horse-option-authority.d` was refused: the law that follows which numbers a PLO6 decision reads starts a helper that used a Node feature from 22.15, and the docs check runs that law on Node 20. The helper now works on Node 20, 22 and 24 and reports the same numbers on each. No decision, option or grade changes.

A new law reads every server source and refuses one that names something the oldest Node of the checks does not have, so the next such helper fails on its own pull request.
