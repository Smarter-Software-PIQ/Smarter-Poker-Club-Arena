# The rematch check waits for a drawn frame (2027-01-02)

Heads-Up Rematch Certification run 53322491331 failed in the iPhone browser: the
Play Again button was found, and the tap then waited 30 seconds and gave up. The
same step took up to 28 seconds in runs that passed.

## Cause

The GitHub machine has no graphics chip, so WebKit draws the page in software. The
published page with the result card up was run with every data call answered in the
browser: under one frame a second there, and a tap took 4 to 8 seconds. The same
page and the same browser on a machine with a graphics chip drew 60 frames a
second and took the tap in 0.07 seconds. Turning off the card's blur and the home
page's lights makes the software case faster, but the lights cost the same with
their glow removed: it is any motion on the page. So the page was left alone.

## Change

`pressWhenDrawn` in `scripts/ci/certify-heads-up-rematch.mjs` counts frames the page
really drew. The button must stand still for two of them with nothing over it, and
then it is tapped once. A button that stays covered, moving or disabled still fails,
after 30 looks and 30 seconds, and the log names what was over it. A page that draws
no frame for two minutes fails with those words. The old log cut the reason off.

Not checked here: the whole certificate against production. Its next run does that.
