# The Freeze Rehearsal Reads The Field At Four

2027-01-02. Two cases of `scripts/ci/freeze-rehearsal` failed on a pull request whose change was never called in the rehearsal. Both faults were in what the rehearsal expected.

- **engine-restart** waited for the headline "ENGINE RESTART STORM". #15805 gave one restart its own name, "THE ENGINE RESTARTED", and left this expectation behind, so the case failed for everybody who started it.
- **break-and-a-direct-session** counted the open tables three minutes before the break and wanted each of them to deal at 4:05. Tables are still joined in those minutes: on January 2 four were counted at 3:56, three were left when the last hand was called, and all three dealt at 4:05. The count is now read inside the break, when nobody is moved. The same count in the two other break cases is moved with it.
