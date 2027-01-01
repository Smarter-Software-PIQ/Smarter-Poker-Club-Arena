# Removing a test account no longer deadlocks with a player joining

At 21:50:44Z on December 31 the release check failed with "deadlock detected". The clean-up of a test account had removed it from one club, which locked the union's row, and then waited for a second club's member list. Somebody joining that second club held the list and was waiting for the union's row.

Migration `20261231222712` makes the clean-up take the lock of every club the account is in before it writes anything. It was the only deadlock of this kind in the 24 hours to 22:29Z. A real player joining at that moment could have lost in the same way.
