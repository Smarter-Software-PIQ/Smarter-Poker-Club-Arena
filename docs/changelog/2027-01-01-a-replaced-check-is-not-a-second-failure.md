# A check that was replaced in the queue is not a second failure

"Club Pages After Publish" started on January 1 and raised an alert on each of its first three runs (467074). It is meant
to alert only on the second failure in a row. Only the first run had failed. The other two were cancelled in the queue,
with no step run, because a newer client was published.

- The streak script looked for a job named `pages`. GitHub lists that job as "Open every club page on the published
  app", so the script never found an earlier run, and it alerts when it cannot read the history.
- A cancelled run counted as a failure even when it never started.

The workflow now gives the listed name, and a test compares the two for every workflow that uses the script. A run
cancelled before its first step is passed over. One cancelled after it started still counts.
