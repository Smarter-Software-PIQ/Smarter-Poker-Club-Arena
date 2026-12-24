# Newer accepted terms stand after a client rollback

#14242 put the client back on the December 23 terms while players were accepting
the December 24 ones. The database refuses the older revision from anyone already
on the newer one, so the rolled-back client would have asked those players again
and then refused them.

`ProfileService.getTOSStatus` now reads a recorded revision from a later day as
accepted. Different words from the same day, older words and values that are not
a revision still need a new acceptance.
