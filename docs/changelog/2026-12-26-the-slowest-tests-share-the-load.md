# The slowest tests share the load

Measured over 166 pull request runs on December 26: the median Club Arena test run took
26 minutes and the slowest 50. Two groups decided most of that.

**Engine tests that read the repository** ran on two machines and took 22 and 15 minutes on
average, 27 at worst. A database or test change waited on this group and nothing else.

- Why: the group was made on December 24 with two machines. Tests that read the repository
  have been added since, and machine 1 also installs every migration driver.
- Now it runs on five. Every file still runs exactly once: the law
  `a-database-change-runs-the-engine-tests-that-read-it` ties the machine list, the divisor in
  both commands, the guard and the job name together, because a wrong pair would leave files
  on no machine at all while every check stayed green.

**The money tests (PostgreSQL accounting)** run on ten machines. Shards 8 and 2 took 18 and
17 minutes while 7 and 6 took 8 and 10. Four suites moved, with their evidence uploads: Spin
expiry (8 to 7), Agent statements (9 to 7), opponent memory and the F06 custody lanes (2 to
6). None needs a tool that only its old machine installs. No suite was removed or changed.

## Considered and not built: skipping money tests on engine-only changes

Proposed as "skip only when proven not to read the changed files". The proof says they do.
Following every import from the engine files those suites start reaches 1,381 of the 1,740
production engine files (79 percent), through `TournamentManager.ts` and the Lightning end to
end run. Only 8 of the last 90 merges changed nothing but the engine. A skip would almost
never apply, and one mistake in it would let a money defect through, so it is not there.
