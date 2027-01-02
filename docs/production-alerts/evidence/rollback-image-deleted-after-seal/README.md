# Alert 465577, EngineReleaseFailed (stage canary), 2026-12-29T19:04:37Z

Read from the log of deploy run 52586432081, job 162717880169.

| time (UTC) | what the log shows                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| 18:35:31   | the serving engine is `2b8e61de`, image `sha256:6cc4ab6b...`; the same image is recorded as `ROLLBACK_IMAGE`           |
| 19:01:40   | `d1fd54b4` sealed. `engine-release-transaction.sh` runs `retain-engine-images.sh` straight after recording that result |
| 19:03:43   | canary breach: `stalledTableCount=1` on two samples in a row, during maintenance; rollback requested                   |
| 19:03:45   | `Error response from daemon: No such image: sha256:6cc4ab6b...`; the step exits 1 and no rollback happens              |

The image was there when the release was prepared and gone 125 seconds after the seal. `retain-engine-images.sh` is
the only script in the release path that removes engine tags, and it kept the five newest tags whether or not they had
ever served. Its own output for that run is on the host and was not read, so the removal is inferred, not observed.

Not established: which table was stalled. The pre-cutover `/health` snapshot (artifact 18172062527) could not be
downloaded from this session. Heads-up event 3d18c3e7 had been stuck since 17:12Z, before this release.
