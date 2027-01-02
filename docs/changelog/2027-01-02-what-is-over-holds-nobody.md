# What Is Over Holds Nobody

2027-01-02. The certificate of the 7 AM cycle could not remove a player from the club: "Resolve This Member's Cashout Requests First". He had none open. He had once had a cash out approved, and the removal counted it. On that morning 20 members of two clubs could not be removed for that reason alone.

**Why it came back.** 'approved' is the last status a cash out has. Closing a club had met the same fault two days before and was fixed in that one function; nobody read the others.

**What was read this time**, on production, read only: every function that names cash outs, and every door that ends a membership or a club.

- The removal from a club is fixed in `20270102132029`, which already replaces that function.
- Closing a club counted entries of cancelled events as open. 46 such entries exist. Now an entry counts only while its event is not over.
- A union's owner leaving with the union read entries the same way.
- `get_club_financial_summary` added every cash out ever paid to those waiting, and to the chips in circulation. Nothing in the app calls it today. It is also no longer open to somebody signed out.
- Right already: closing an account, closing a played club, the closing of abandoned clubs, the union join list, leaving a club by oneself, and a change of role.

**What keeps it.** `tests/unit/whatIsOverHoldsNobody.pg.test.ts` shows each fault on production's body and then the same cases on the new one. `tests/a-paid-cash-out-is-a-record-not-a-request.law.test.ts` reads every function a later migration writes.
