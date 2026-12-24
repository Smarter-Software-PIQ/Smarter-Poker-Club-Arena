# The Engine Profiler Names The Line (2026-12-23)

Two samples of build `5392efd5` at the same load, 20 minutes and 3.2 hours after
its start (runs 51244825347 and 51270227304), show the main thread's busy share
rising from 36% to 44%. Half of the rise is one function: undici's `Request`
constructor, from under 0.11% to 4.03% self time. Nothing in its source depends
on uptime.

V8 already records which line the ticks fell on and why it last discarded a
function's optimized code; the summary dropped both. It now prints them for the
forty hottest functions, with the longest unbroken run, so one long stall and
thousands of short visits no longer look alike. Coordinates and V8's own fixed
reason text only.
