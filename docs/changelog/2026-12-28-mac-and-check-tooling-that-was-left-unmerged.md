# Four small tooling repairs that were written and never merged

2026-12-28. Scripts and checks only; nothing changes at a table.

- **A folder a service is set up to use is not deleted (#13488).** `guarded-delete.py` read links, launchd, processes and
  worktrees, but not the gateway's own settings file. Between December 3 and 7 a cleanup removed the alert reader's plugin
  packages and its state folder, and the reader did not come back after the next restart. The guard now reads every value in
  `~/.openclaw/openclaw.json`. A settings file it cannot read refuses the delete.
- **An installed migration is not reported as failed (#11944).** The install queue marked a job failed whenever its own run
  failed, even when the merge dispatcher had installed the file. It now asks the database again first. The other half of
  that pull request, finding a run that is still waiting, reached main in #13162.
- **A dropped function re-checks the functions that call it (#14158).** On 2026-05-13 `calculate_session_comps` was dropped
  as unused while a trigger still called it, and every Club Commander checkout failed until December. The migration check
  now reads `DROP FUNCTION` and judges the callers. A call built inside a dynamic `EXECUTE` string is not seen.
- **Two jobs can load sharp at once (#2795).** The fallback installed into one shared temp folder, so two installs at the same
  moment broke each other. Each now installs into its own folder and publishes it with one rename. Main declares sharp since
  September, so this fallback is rare.

The first two take effect on the operations Mac only after `operations/ops-mac/install-mac-housekeeping.sh` (the guard) and
`operations/ops-mac/setup.sh <checkout>` (the queue) are run there.
