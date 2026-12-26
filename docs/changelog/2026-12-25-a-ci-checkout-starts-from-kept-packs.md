# A CI checkout starts from kept packs

**What was slow, and failed.** Eight client test shards, the compile job and the two
runtime probes each fetched the whole repository from an empty folder: a median of
53 to 56 seconds per job. Of the 23 CI runs that were run again since December 24,
six had a job die in its Checkout, and each of those cost a whole second run.

**What changed.** They begin with the two steps the publisher has used since
#14457: restore the packs a publication kept on main, and start the checkout from
them. In the publisher the restore and the checkout together take about 20 seconds.
The checkout itself is unchanged, and it gets the same commit, history and files. If
the packs are missing or slow, it starts from an empty folder as before.

**Not included.** The engine shards and engine readers need every old file, because a
historical proof there runs with fetching forbidden. The browser and build jobs use
sparse or `tree:0` checkouts, which are smaller than the packs.
