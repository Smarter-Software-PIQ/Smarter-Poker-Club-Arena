# A refused rebuy or re-entry says why

## What was wrong

On December 26 a player whose time to buy back in had run out read "Rebuy Not
Confirmed. Retry To Check The Same Purchase." The answer from the database was
final: "Rebuy or re-entry decision window has closed".

## Why

The rebuy popup recognised machine codes such as `REBUY_PERIOD_CLOSED`. The
purchase functions do not send codes, they send sentences, so almost nothing
matched and an answer looked like a lost reply. The add-on had the same fault,
fixed earlier the same day.

## What changed

`tournamentPurchaseRefusal` replaces the add-on-only version and serves both:
time run out, period closed, limit reached, not offered, still has chips, already
paid, not enough chips. The rule is the same as for the add-on: only a refusal of
a first request that was itself answered is final. A busy lock, a bounty still
settling or an unanswered copy stays unconfirmed.

## What holds it

The words are matched against sentences that live in SQL. A test now reads the
newest definition of both purchase functions and fails if any of those sentences
is reworded there without the page being changed too.
