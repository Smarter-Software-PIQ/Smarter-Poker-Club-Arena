# Bounty payments and rebuy prompts let other tables save hands

In the December 20 Midday Free Buy, hand 62970559 spent 7,217 ms saving
history. At 18:43 UTC PostgreSQL reported both the hand retention and the
hand commit waiting for KEY SHARE on the tournament row. The same backend
was holding up the rebuy lane and a continuation. Across 16:05 to 18:50 UTC
the log contained 19 such retention waits and seven commit waits. The log
does not identify the nested statement that acquired each lock.

The earlier rebuy proof covered the caller and its pool writes. A paid PKO
share goes deeper. fn_collect_bounty calls fn_settle_tournament_obligation
which delegates to fn_settle_tournament_obligation_before_atomic_batch_gate.
That payer upgraded the event lock to FOR UPDATE. Independently,
fn_open_tournament_rebuy_decisions took the same lock before locking each
player. Both operations could therefore block a hand on an unrelated table.

Migration 20261220185708 takes FOR NO KEY UPDATE on the event in those two
functions. It conflicts with other writers, deletion, changes of key and
terminal FOR UPDATE. The two functions do not change the tournament key.
The migration checks both original definitions, the exact resulting bytes,
ownership and grants. It changes no payout, balance, prompt deadline or
seat rule. Other lifecycle locks and slow transactions can still delay play.

The PostgreSQL 17 test in the tournament event workflow executes the original
bodies and migration in a private cluster. In a second connection a hand
lock fails with 55P03 before each change and succeeds after. It checks both
orders, competing writers, player and obligation locks, a freeze refusal,
duplicate credits, expired and repeated decisions, a replenished player
and migration replay. The isolated credit stub records the amount and key.
The usual accounting checks still cover wallet operations.
