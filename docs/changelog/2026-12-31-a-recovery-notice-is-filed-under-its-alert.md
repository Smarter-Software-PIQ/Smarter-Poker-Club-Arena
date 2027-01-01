# A recovery notice is filed under its alert

When a fault ends, its sender stores a second row that names the alert it ends. The arrival classifier
filed those rows as receipts for eight sources only. Recoveries from the other senders (scheduled jobs, main
is red, certifications, signup health, Open Claw) stayed `new`, so the queue of alerts to investigate filled
with good news: 41 of the 118 resolved rows still marked `new` on December 31, from 16 senders.

`20261231002645` files a recovery as `informational` when it names an alert we hold from the same source, and
writes that alert's id on it. A notice that names nothing we hold stays `new`. The alert it ends is not
changed, so its cause still has to be found. Test: `tests/unit/aRecoveryNoticeIsFiledUnderItsAlert.pg.test.ts`.
