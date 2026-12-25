# A person's own disconnect is not a Lightning wait

Alert 463741 said people were waiting 66 seconds between Lightning hands. One
person's connection had dropped for two minutes; they were dealt in 3.8 seconds
after it came back. The monitor counted the whole absence as our delay.

`20261224222043` takes a person's disconnected time off their wait, as
20261223001325 did for our own breaks. Time they were connected still counts,
the limit is still 10 seconds, and the recorded wait is unchanged.

Recomputed on production data: the 21:58Z alert would have read 10.96 s and
still fired; at 22:19Z the reading is 6.8 s where the old one is 96.4 s. The
shorter waits of 10 to 15 seconds behind the day's other alerts are real and
are not touched.
