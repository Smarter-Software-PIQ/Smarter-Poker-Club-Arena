# The Nightly 35K reopens in step with its database

Carries #15349, #15393 and #15395, reviewed together, with two corrections.

- **#15349:** a resumed event reopens its tables in batches its own database lane can serve.
- **#15395:** a table start reads its newest hands once instead of twice.
- **#15393:** the committed-seat display reads the field once per committed change, not once per delivery of its wake.

## Corrected in review

- A table that has not started or loaded answers "nothing to show". #15393 took that as "shown" and forgot the change, so
  after a manager handover during a break some tables could stay without their new chairs and stacks until the break ended.
  A change is now settled only when every table the event has says the rows are on it (`tournamentSeatsAreShown`). A stack
  that waits for its player's hand to end is not shown either.
- When an add-on batch was refused and asked again in halves, a Horse the half's answer left out was written off until a
  later pass. It is asked for next, as it already was for a whole batch. Batches now sell side by side (20261231203646), so
  an answer that leaves a Horse out is ordinary.
