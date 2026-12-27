# A delivered chip-dump notice is not sent again

`20261227013435` (#14653) was refused at install on December 27, 1:22 AM Chicago:
`23505 Message Request Conflicts With Previous Send`. Nothing of it applied, the
migrations behind it waited, and no engine build that carries it could be
certified (the 80% add-on rule of #14679 among them).

**Why.** Its backfill sends the official notice for every confirmed case. Both
players of the one confirmed case had been sent that notice by hand on December
25, 9:14 PM Chicago, under the same request key but with other punctuation.
`fn_send_message_once` refuses a known request with different text. The law test
missed it because its database had no `fn_send_message_once`, so it only ever ran
the fallback branch.

**Fix.** `fn_ca_chip_dump_notify_confirmed_players` looks for the request's receipt
first and keeps the message it names. The body carries names that can change, so
the text can never be what decides whether a player was told. Edited in place, as
the file is not installed.

**Hardened.** The law test now runs the live `fn_send_message_once` with a notice
already delivered in other words, and fails on the merged version with the same 23505.
