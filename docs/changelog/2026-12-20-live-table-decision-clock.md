# Verify a rearmed decision during a live hand

In the production WebKit check for hand 62963578, a player disconnected and
returned during one turn. The engine kept the same betting decision, rearmed
the remaining protection and auto-checked 69 seconds after the turn began.
The spectator expected a new gameplay event within 45 seconds.

At the silence boundary the observer can verify one replacement clock for
that same table, hand, actor and decision through the authenticated state
projection. The original 45-second bound applies on both sides of the
verified transition. No countdown, heartbeat or replay can satisfy it.
The browser still has to see natural hand progress, completion and the
next live deal within the existing case budget. The regression replays the
incident timing and refuses unrelated, expired and unbounded clocks.
