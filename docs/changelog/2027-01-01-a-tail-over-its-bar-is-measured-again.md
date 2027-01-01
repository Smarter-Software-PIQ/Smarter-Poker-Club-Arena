# A Tail Over Its Bar Is Measured Again

**Seen.** `aStagedOmahaOptionHasNoSlowTail` read "tail 2.05 > 2" for `holdemMultiwayOpeningValueBetIsPriced` on #15737, which changes no engine code. Two other machines read 1.68 and 1.76 for the same option the same day.

**Cause.** The law times 297 real decisions five times and keeps each one's fastest time, because a busy machine can only make a decision look slower. Five times was not enough on that machine for the three slowest decisions, and the tail is the mean of those three.

**Now.** A figure over its bar is measured five more rounds and judged on all ten. Nothing is thrown away and no bar moved. A decision the machine held up comes down to its own cost; a slow path is slow in every round and still fails. The log line says how many rounds were read.

**Cost.** Nothing when the first five rounds pass.
