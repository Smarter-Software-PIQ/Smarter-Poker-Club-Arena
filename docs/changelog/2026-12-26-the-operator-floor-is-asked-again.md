# The Operator Floor Is Asked For Again When Its Reply Is Late

Law `server/src/services/supabase/aLateReplyIsAskedForAgain.law.test.ts`.

**What was wrong.** From 9:49:50 to 9:50:15 PM CST on December 25 the gateway held requests for up to 37 seconds while
the database ran normally. 21 tournament hands started late, most by 10 to 20 seconds. #14473, which asks again for a
reply that is late, went live ten minutes later.

**What it would still have missed.** One of those tables waited 18 seconds on `fn_ca_operator_floor_state`, the read
made before every hand. That read was not on the list of requests that may be asked again.

**What changed.** It is on the list, whatever scope sends it, and so are two reads of the cash hand boundary,
`fn_cash_seat_moves_pending` and `fn_nit_status`. All three only read.

**What stops it coming back.** The law sends the floor read through the real client with its reply lost, and reads the
newest body of all three in the migrations: if one ever starts to write, the law fails and it must leave the list.
