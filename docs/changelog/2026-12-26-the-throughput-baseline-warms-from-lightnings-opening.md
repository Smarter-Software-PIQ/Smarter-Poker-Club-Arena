# The throughput baseline warms from Lightning's opening

`HorseFleetThroughputBaselineWarming` still fired once a day after yesterday's fix, at 10:19 Central, and cleared at 10:31.
Lightning opens at 09:35 and the baseline needs 30 undisturbed minutes; the 10:00 engine cutover starts them again. So no
baseline can exist before 10:31, and the alert's 45 minutes ran out at 10:19 every morning.

It now also needs Lightning to have been dealing an hour ago. A changed admission definition still warms for days and is
still named, at the latest 105 minutes after the morning opening.
