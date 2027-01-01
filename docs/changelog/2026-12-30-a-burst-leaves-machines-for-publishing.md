# In a burst, pull request shards leave machines for publishing

Lane: ci-and-agent-tooling. Incident: publisher-behind-shards.

## What Was Slow Or Wrong

At 6:36 PM Chicago on December 30, 175 of about 178 machines were busy, 550 jobs waited, and four client publications
had waited 30 to 45 minutes behind pull request shards.

## Why It Broke

GitHub serves jobs first come, first served and has no priority. A pull request asks for up to 56 heavy machines in
one moment. A publication asks for a few machines four times in a row, so in a burst it pays the queue four times.

## What Changed

`scripts/ci/heavy-slots.mjs` runs in the job "What changed". If that job itself waited two minutes for a machine, the
run's heavy shards each get one of 140 numbered slots shared by all runs. A slot is a concurrency group with
`queue: max`: a shard waits its turn in order and holds no machine. With free machines no slot is given, because a slot
could then only make a shard wait beside an idle machine.

Replayed on December 30's arrivals, with the accounting selection in place:

| Arrivals       | Publication, median | Pull request, median | Pull request, slowest tenth |
| -------------- | ------------------- | -------------------- | --------------------------- |
| as recorded    | 7 to 7 minutes      | 17 to 17             | 26 to 26                    |
| twice as dense | 28 to 13 minutes    | 23 to 23             | 40 to 66                    |

So the cost of a burst moves from publications to the slowest pull requests. The replay is a model: it holds other
workflows at a steady 20 machines and assumes strict first come, first served.

Checked on GitHub itself with a temporary workflow (run 52874419114): three shards of one slot stayed pending instead of
being cancelled, a shard without a slot started freely, and cancelling the run cancelled the waiting shards.

## Also Here: A Draft Marked Ready Early Is Tested Once

The first draft under the new rule (#15266) was marked ready while its draft run still waited for a machine. That run saw
the pull request was ready and tested everything, and the run started by "ready" then began the same work again. A draft
run now stays quick on its first attempt, because the complete run follows it. Re-running it once the pull request is
ready makes it complete.

## What Stops It Coming Back

`tests/a-burst-leaves-machines-for-publishing.law.test.ts`. A new matrix in `ci.yml` fails it until it takes part.
