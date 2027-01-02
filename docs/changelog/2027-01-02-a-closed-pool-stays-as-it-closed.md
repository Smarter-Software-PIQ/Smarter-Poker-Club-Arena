# A closed pool stays as it closed

When entry closes, a receipt records the final pool and the payout ladder. Until now nothing stopped a server write from changing the ladder or reopening the pool while the event still ran. The guard that already runs on every tournament update now refuses those two changes, unless the event is being cancelled.

Nothing had gone wrong: none of 6,498 events that closed entry in 45 days differs from its receipt. The pool amount is not judged here, because the finish already proves it against escrow.

A Spin's launch also writes its ladder, straight from the engine, and can write it again when a launch is recovered. That exact write is tested for every multiplier, before and after the receipt. On production the two never differ: 498,876 Spins read, and the receipt always came at least one second after the wheel.
