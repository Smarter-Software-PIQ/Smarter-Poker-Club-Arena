# A Migration Never Replaces A List It Has Not Seen

Main broke `aTrialArmAndShareAreFixedAndCapped` from 7:10 to 10:11 AM Chicago. #14046 (20261222185536) and #14120 (20261223065841) each redefined `fn_ca_horse_option_trial_refused` with the whole list; the second was written from the older list and lost `horseHoldsOneMemoryOfAnOpponent`. #14152 repaired the file.

**Why both were green.** Each file is new, so git sees no conflict. The required checks ran on each branch alone. "Laws pass on the merge with current main" did fail on #14120 at 5:18 AM, but it is not required and nothing read it (#14154 closed that part: the window now reads a failure). That check runs a law again only when one side changed the law, so two pull requests that do not touch it, as #14046 did not, would still pass.

**Fix.** The required status "Migration merge window" asks one more thing at merge time: does main hold a migration that redefines the same function and that this branch does not hold? If so the pull request is held, names the function and the migration, and clears when main is merged in. It covers every function, not only lists. An outage override does not open it, and a reading that fails holds. A push to main that brings a migration renews the pull requests that wait for no window.

**Second net, in CI.** A function whose body is only a list (an array of names, or `VALUES` rows) may lose a name only when the file says so: `-- @drops-from-list: public.fn 'name' why`. In the Horse options that is `fn_ca_horse_option_trial_refused` and `fn_ca_horse_option_pairs`; the option register itself has been rows, not a list, since 20261125234502.

**Not covered.** Two such pull requests merged within about a minute of each other, before the keeper's next pass. The installer still refuses the second on `@replaces-md5`.

`tests/a-migration-never-replaces-a-list-it-has-not-seen.law.test.ts` replays the merge from the two real files.
