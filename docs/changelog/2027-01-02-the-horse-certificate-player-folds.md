# The Player In The Horse Certificate Folds To A Bet

2027-01-02. The night certificate (run 53264455857) failed its Horse case: "timed out waiting for 3 hands". No Horse was at fault.

**Why.** The player was given the actions `['check', 'fold']` and was described as a player that only checks or folds. The engine has read a check that owes chips as a call since August, so it called every bet. In hand 1 it called a Horse's aces with three-deuce to the river, all five chips. Nobody was left at the table, the Horse went home as it should, and the run waited for two hands that could not be dealt. It had passed twice because the cards were kinder.

**Now.** The player reads what it owes. It checks when it owes nothing, calls one big blind at most, and folds to more. The dearest hand it can play costs five big blinds, and it sits down with fifty, so no run of cards empties its chair in the hands the case needs. `play()` takes a function for this; the cases that rely on a player that calls are unchanged. A run with no rake balances, as it did before.
