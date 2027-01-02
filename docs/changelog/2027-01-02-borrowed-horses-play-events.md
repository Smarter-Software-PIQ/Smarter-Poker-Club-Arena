# Borrowed Horses Play A Club's Sit & Gos And Tournaments

2027-01-02. Owner order. Database only, behind its own stage: no real club can turn it on until the live pass.

**Why.** A club outside every union could borrow Horses for its cash tables and for nothing else. Its Sit & Gos waited for players who were not coming, and its tournaments were refunded for being short.

**What an owner gets.** A second switch under the first. His Horses take the empty places of a Sit & Go, Heads Up or Spin that a person has entered, one at a time. In a tournament they bring the field up to its minimum in the last minutes, or not at all when his limits cannot cover everybody it is short of. The same two limits and the same club bank count for both. Turning it off brings home every Horse whose event has not started, refund and all. A started event is played to its end.

**What was found while building it.** The first event played on production's own schema could not be finished. The fee book reads an entrant's membership as it stood when the entry was charged, and a Horse that joined the club and paid in the same transaction had none. Its fee could not be booked, so the event could not complete and no prize could be paid. It never happened to anybody: nothing of this was installed. So a Horse is now expected first, a member with no chip lent, and it enters at the next look. The door checks the accounting record itself and not a length of time.

A second one: a Horse still in its chair was passed over when chips that had met a busy bank were collected. They are looked for by name now.

**How it stays so.** `scripts/ci/test-borrowed-horses-in-events-on-production-schema.py` plays twelve cases with production's own registration, launch, payout, refund and cancellation functions: every way in, every way out, both limits, a bank held by somebody else, who may go where, a cash visit after an event, and a prize paid after the Horse is out, counted once in every figure the owner reads. It runs on every change to a migration that names Horses. The law `a-club-outside-a-union-borrows-horses` holds the parts that sit in shared functions.
