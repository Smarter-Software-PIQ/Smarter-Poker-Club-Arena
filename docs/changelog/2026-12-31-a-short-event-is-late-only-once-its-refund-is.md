# A short event only alerts the owner if its refund fails

A standalone club's tournament that is short of players 30 minutes after its
start is cancelled and everyone is refunded, by the engine. The owner was still
alerted at 15 minutes, about an event that was waiting as designed, and an event
that filled late and started at once was reported as a late start.

Migration `20261231043504` teaches the one function every start alert asks when
an event was really due. For a club outside a union with no horse in it, a filled
event is due when its last needed player entered, and a short one is due when
everyone is refunded. "Tournament Did Not Start" now reaches the owner for such
an event at 45 minutes, which means the refund failed. A launch stuck with
players already seated still alerts at 15.
