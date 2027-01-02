# An account closes once nothing is open on its agent record

**What was wrong.** `fn_close_account` refused anybody with an agent record in any club. The club keeps that record for
good, so whoever was an agent once could never close the account, and was told to have the agent role removed, which had
long been done. It is the fault #15889 took out of removing a member.

**What changed.** One list of what is still open on an agent record, `smarter_private.agent_record_open`, is asked by the
removal and by the closing: chips, promo chips, credit, commission unpaid, each with its amount. The refusal also names
the club. Players under them still refuse, and now only members in force count. The record is suspended and kept, and the
audit row says how it stood.

**Two faults underneath.** Unpaid commission was read by asking two questions of every commission row, and paid weeks
keep their rows open: 13 seconds for a person with 271,938 rows, where an API call gives up at 8. It now reads only the
time no paid week covers, 2 milliseconds for 1,954,591 rows, with the same answer for all 78 agents compared on
production. And the financial check before a closing counted commission from before a club's launch, which the club's
books leave out and nobody can ever be paid.

**The World Hub** shows the refusal. Its page says what is open once it reads the new `open` and `club` fields.

**Proof.** `tests/unit/anAccountClosesOnceNothingIsOpen.pg.test.ts` shows the faults on production's own bodies first.

## A finished cash out no longer keeps a member

Removing a member refused whoever had an approved cash out, and the agent who approved it. Approving is the end of a cash
out: the chips have moved. All 37 approved ones on production were finished, so those members could never be removed, and
the certificate of January 2 stopped there. Only an open cash out refuses now (pending, cancelling, completing, or approved
and not completed), and only an entry of an event that is not over. Closing an account already asked it this way.
