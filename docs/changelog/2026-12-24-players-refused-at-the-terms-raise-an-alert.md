# Players refused at the terms raise an alert

On December 24 every player asked to accept the terms was refused for four hours:
195 refusals, 21 players. No alert named it, because `ClientErrorSpike` needs ten
players with one error code in ten minutes.

The health collector now counts the different players refused at the terms in the
last hour, and `TermsAcceptanceRefused` fires at two. A failed read is reported
as a failed read, never as zero.
