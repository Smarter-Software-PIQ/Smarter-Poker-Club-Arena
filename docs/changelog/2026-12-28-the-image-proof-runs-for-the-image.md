# The image proof runs for the image (2026-12-28)

At 9:15 AM Chicago 162 machines were busy and 350 jobs waited for one, so checks that take minutes took an
hour. "Engine Build Resource Containment" used a machine for 25 minutes on every pull request that touched the
engine: 128 runs and about 3,200 machine minutes in a day. It is not required, and nothing reads its result.

It now runs when the build, the image, the release scripts or the two engine folders it exercises change. The
required checks already build the same image, measure the compile's memory (its only failures on December 26),
and prove that each engine file compiles alone, which is why the image equals the full build.
