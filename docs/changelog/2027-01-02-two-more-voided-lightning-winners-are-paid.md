# Two more voided Lightning winners are paid

Migration `20270102004428`. 2.50 chips, alerts 465918 and 465919.

| Hand     | Winner         | Won  | Put in | Paid | From the bank of   |
| -------- | -------------- | ---- | ------ | ---- | ------------------ |
| 63836304 | angeloken393   | 3.00 | 1.00   | 2.00 | The Felt Society   |
| 63836307 | groveellsworth | 2.00 | 1.50   | 0.50 | Deep Stack Society |

Both hands finished on December 30 at 1:18 AM Chicago, just as the engine lost its hold on their table, and both were voided three minutes later. Each winner is credited what the hand would have added to their stack. The amount is read from the kept result and checked against the hand's own rows. What went back to the other players is not taken again. The two open `lightning_settlement` alerts are closed.

The cause is fixed separately in #15242, live from the engine cutover that carries it.
