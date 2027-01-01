# The Health Answer Is Cheap (2027-01-01)

At prime time on December 31 answering `/health` took 1.9 to 4.9% of the one
thread that deals every hand.

**Who asks** (33 seconds of the host's own traffic, 5 AM): open pages of the site,
the health exporter every 10 seconds, and the two outage probes. Pages are the
part that grows with the evening. They already shared one answer a second.

**What it cost.** Each answer ordered ten minutes of next-hand gaps three times,
phase by phase, one function call per pair, and `/metrics` did it again every 15
seconds. It is now counted in one walk and ordered natively: 12 to 4.6 ms for a
prime-time window on this Mac. Every table's action times are ordered the same way.

**Who may be told an older answer.** Only an open page, up to 2.5 seconds instead
of one. The release gate and the liveness questions carry a query and are always
answered fresh, as is the box. The outage probes keep their one second. The
database's stalled-table watch reads another address and is untouched.
