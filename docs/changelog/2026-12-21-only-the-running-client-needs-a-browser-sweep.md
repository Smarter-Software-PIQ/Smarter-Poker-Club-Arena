# Only a running client verification needs browser sweep accounts

The December 17 split put four browser shards beside the client job.
Only that job held the production concurrency group. When GitHub
superseded a pending job, its siblings still provisioned accounts and
walked production. The collector never ran for those canceled jobs.

On December 21 at 03:05 UTC five runs had twenty live shard jobs.
The client jobs in 50716993321, 50717264126 and 50718020367 had
already been canceled in the queue. Run 50718315492 was still waiting
behind 50717487738. During the peak, real hands also waited on saves,
seat reads and reservations. Their timing does not establish how much
of that latency came from any one request source.

The read-only sweep-consumer job now checks the client job in the same
run and attempt before starting the four shards. A queued client has
no browser work yet. A superseded client never needs production accounts.
Unknown, missing or conflicting evidence cannot admit a sweep. The
client still collects all four reports for its own served revision and
still fails on missing results. The account cleanup, suite list, worker
counts, individual job budgets and production concurrency group remain
unchanged. No deployment or game waits on this check.

The existing sweep law exercises the job script with active, queued,
superseded, missing, ambiguous and stale job records. It also pins the
dependency direction, read-only permission and all four shards covering twenty suite paths.
