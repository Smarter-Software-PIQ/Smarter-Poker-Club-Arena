# The lobby card test keeps its own clock

The browser test of the tournament cards drew events one hour from now, so what it measured depended on the hour it ran. From 5 to 6 PM Central those events were tomorrow's, the card printed the weekday too, and page changes failed for a fault that was not theirs.

#15820 made the card hold its widest start time at 320px. The test now fixes its clock: one case starts the same day, the other just after midnight. It also measures 375px and checks that no word is cut. With #15820's row change taken out, both 320px cases fail.
