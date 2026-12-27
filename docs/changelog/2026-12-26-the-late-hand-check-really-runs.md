# The late-hand check after a swap really runs

The check merged at 11:54 AM Central on December 26 waited for the receiver that swaps the engine to finish. The 1 PM
swap sealed and the check never started. GitHub starts no `workflow_run` for a run its own token dispatched, and Stage
has dispatched the receiver that way for months.

It now follows Stage, which ends after every merge and at every preparation. A first job without secrets asks the engine
which build is serving and the cutover log whether that build sealed at least 45 minutes ago and has no reading yet; only
then are the late hands read. Each swap is read once, and nothing sleeps on a runner for forty minutes.

`deploy-monitoring.yml`, `journal-reader-image.yml` and `gto-v31-qualification.yml` wait for the receiver in the same
way. The first two have never been started by it. They are left as they are here: each also has another way in.
