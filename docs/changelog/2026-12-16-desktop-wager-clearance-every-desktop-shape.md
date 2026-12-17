# Desktop wager clearance is measured on every desktop shape

Follow-up hardening for #13496 (bets covering stacks, seats off the rail).

## Why it broke

The desktop layout pass only moved a wager away from a note marker or a HUD box, never away from an ordinary stack. The full-ring layout also fitted each portrait after the rail was computed, so chairs landed at different distances from the same rail. Both shipped green because the tournament browser check measured desktop at 1280 wide only, and it asserted nothing about wagers against stacks.

## What was still open after #13496

#13496 added the wager and rail assertions, but only for the canonical stage at 1280x800 and 1280x450. A tall native monitor (1920x1080) draws the table without that stage, so the commonest desktop shape and every other window size could regress unseen.

## What this adds

The same fixture now runs at 1024x768, 1170x1050 (the reported near-square window), 1440x900 and 1920x1080, and the covered-stack and detached-chair assertions apply to every desktop width, staged or native. Run against the client before #13496, all four new sizes fail; on the fixed client all pass. Test only, no runtime change.
