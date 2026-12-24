# The Engine Profiler Leaves Out Its Own Start (2026-12-23)

Correction to [the previous note](2026-12-23-the-engine-profiler-names-the-line.md),
which read undici's `Request` constructor as slowing with the engine's age
(under 0.11% to 4.03%). It does not. V8 lists every compiled function when a
profile starts, over a second in the engine, and the first tick charges that to
whichever function was running: `(program)` in run 51244825347, `Request` in
51270227304, `(program)` again, one unbroken 1.02 s run, in 51285587555.

Reproduced on the engine's Node 22.23.2 with 60,000 functions: the first tick
was 155 to 200 ms and the median tick 1.1 ms. 240,000 requests through the
engine's own pool wrapper held the constructor at 1.0 to 1.5 microseconds each.

The first tick is now `startupUs`, outside every percentage. A sample also holds
the main thread for about that long once, which is the price of taking one.
