# New hands are cleared before kept ones are reread

The Horse hand cleanup started over from the oldest hand each time it caught up. About 1.5 million old hands are kept on
purpose (cash hands whose accounting cannot be fully certified), so each restart meant about ten days of reading hands it
would keep, with nothing new cleared. That is how it fell three weeks behind in December, and running it more often
(`20261226143514`) would only have brought it back to the same stall.

Migration `20261226151434`: the position only moves forward. Kept hands are reread from a second position, only in a run
with nothing newly due. What may be deleted is unchanged. This replaces PR #11259, which found the stall on November 18.

Checked in the schema-only copy with `scripts/dev/rehearsals/20261226151434_*.verify.sql`: a newly due hand goes first, a
released one is still cleared, and young hands and hands with a person stay.
