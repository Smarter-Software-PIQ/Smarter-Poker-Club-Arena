# A swallowed failure is named (2027-01-02)

The engine has 721 catch handlers that do nothing (tests and generated data left out). The 319 in the files that deal
hands, seat players, move chips, run clocks and send to screens were read one by one. Most are right to be silent:
metrics, a socket already closing, a promise somebody else awaits, a read whose caller asks again.

These hid a real failure. Play goes on exactly as it did; the log now says what was lost.

| where                                     | what was lost in silence                                              |
| ----------------------------------------- | --------------------------------------------------------------------- |
| Lightning Horse turn and early look       | any fault, treated as "the turn moved on": the Horse sat to its clock |
| a player joins a table's live stream      | their own cards and their presence, if the resend threw               |
| a player's socket closes                  | the disconnect, so the seat stays on the connected clock              |
| the watchdog continuing a stalled runout  | why the hand could not go on, before the table is rebuilt             |
| the watchdog releasing a time bank        | a bank left armed                                                     |
| a hand that throws while completing       | the second throw, on the empty winners event                          |
| idle, paused and not-advancing tables     | the state the players' screens were owed                              |
| the knockout reveal, its hold and release | the reveal, or a table waiting out the full hold                      |
| a cash chair taken or given up            | the fleet's answer: a wake, a line of Horses, a rescue                |
| Run It Twice and insurance audit rows     | a refused insert, which supabase-js returns and does not throw        |

None of these is known to have happened: nothing would have said so. That is what this changes.

Law: `server/src/aSwallowedFailureIsNamed.law.test.ts`.
