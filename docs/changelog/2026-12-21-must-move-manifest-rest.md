# Prepare the updated cash roster during the remaining rest

On December 21 hand 63056554 ended with a 1,500 ms rest. The engine captured seven seats for 63056615. A must-move then transferred one seat before the move notice returned. The engine slept another 940 ms before discovering the difference, allocating a fresh number (117 ms) and capturing six seats for 63056621 (138 ms). The original overlap in #10138 assumed a final roster before the notice.

The dealer now checks the roster after a successful notice. An invalidated manifest gets one new number and capture during the same rest. The first number stays retired. The locked deal checks the original candidates again, including seat generation, cash-out quarantine, stack, occupancy and lease. A second change still requires its own proof. This changes no timers, tournament pauses, transfer rules, accounting or alert thresholds.

The timing regression reproduced 1,755 ms before and 1,500 ms after with the measured allocation and capture times. Tests also cover a late first reply, lost ownership, short and unchanged rosters, an expired rest and another change before the deal.

Two further hands on the same table showed the same delayed replacement with no transfer. Stack credits from 19.95 and 19.90 to 20 invalidated the prepared manifest while the dealer slept. An applied chip, Diamond or Lightning stack change now wakes the existing rest once. The dealer prepares against the credited amount, keeps listening for transfers and sleeps until the original deadline. A fresh credit and a recovered receipt both reproduced 1,771 ms before the wake. The regression checks the 1,500 ms boundary and exactly one debit for a new credit or zero for a receipt replay.
