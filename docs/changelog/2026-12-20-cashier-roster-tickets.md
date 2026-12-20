# Player tickets in Cashier

Each Cashier roster row shows the available ticket count and its chip value separately from spendable chips. Open Tickets to inspect Available, Used and Cancelled without changing the recipient selection. The existing personal Tickets tab still owns redemption and take-back.

The personal ticket list only reads the viewer's tickets and truncates at 100. The new read follows recipient wallet authorization and the reserved account boundary, counts all issued tickets in that club, and pages individual records by creation time and ID. Promo attribution comes from posted escrow funding. Closed tickets never contribute to the balance. On failure the UI reports an unavailable read. No ticket, wallet or tournament writes change.
