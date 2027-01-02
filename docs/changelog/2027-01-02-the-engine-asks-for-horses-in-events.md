# The Engine Asks For Borrowed Horses In Events

2027-01-02. The engine part of borrowed Horses in a standalone club's Sit & Gos, Heads Up, Spins and tournaments.

- Every ten seconds the Horse floor calls `fn_club_horses_arrive_at_events` with the Horses it last found free. The database decides everything else: which event, the pace, the loan, the entry and the way home.
- It has a beat of its own because a Horse comes in over two looks, and the floor's cycle is thirty seconds at best and can overrun by minutes. A person in a Spin would be left waiting.
- When the floor has not looked for five minutes nobody is offered. The call is still made, because the same door brings Horses home.
- Nothing is asked in a maintenance freeze or by an engine that is stopping, and a beat never overlaps the last one.
- Until the migration is installed the engine asks once in ten minutes and reports nothing, so the two may ship in either order.
