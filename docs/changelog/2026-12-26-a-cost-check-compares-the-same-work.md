# A cost check compares the same work

`aStrangerIsGuessedToPlayLikePeople.law.test.ts` ("a read costs under 2x") read 2.17 on December 26 and refused the
release pre-check of 53177d249, whose change was elsewhere.

**Why.** The test timed one made-up player with the option on and off. With people's averages that player is worth a
read; with the Horse averages the answer is null and the function returns early. The two sides did different work, so
the quotient sat at 1.85 to 1.95 against a limit of 2 with nothing slow. The option's own cost is about 0.1
microseconds a read. An ordinary slow moment on the runner was enough to cross the line.

**Fix.** The player is one both averages have something to say about, and the test asserts that. Both cost checks in
the file measure until their readings settle, and fail if they never do. The limit stays 2. No engine code changed.
