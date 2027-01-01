# The shared clone is watched for missing history and missing objects (2027-01-01)

**What happened.** About 600 worktrees on the Mac share one clone. On December 31 it was found shallow and partial: 1,854 objects were missing. Both were repaired, but the clone's config still had `remote.origin.partialclonefilter = blob:none`, so every fetch made it partial again until that setting was removed. Its first dry run on January 1 found one more: a second remote, named by the address `git@github.com:...`, still marked as a promisor with `blob:limit=1048576`. Some tool fetched from the address with a filter.

**Why nothing said so.** #15636 stops the repository's own scripts from cutting a complete clone. A setting already in the clone, or a command typed by hand, is not a script, and nothing looked at the clone itself.

**The change.** The Mac's hourly git guard (`operations/ops-mac/git-maintenance-guard.sh`) reads each maintained clone. While it is shallow or partial, or only has the filter left in its config, one Production Alert, "Shared Clone Is Not Whole", is open and names what is wrong. It resolves by itself when the clone is whole. The repair is in `operations/ops-mac/README.md`.

**To take effect** the guard must be installed on the Mac: `operations/ops-mac/install-mac-housekeeping.sh`.
