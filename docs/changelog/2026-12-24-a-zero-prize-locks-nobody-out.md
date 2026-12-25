# A prize worth less than a cent locks nobody out of the wheel

**What happened.** On 2026-12-21 a player spun one diamond and landed on 0.5x. Half a cent is paid as 0.01 or as nothing, by the sealed rounding draw, and this one was nothing. The page held every chip prize to be above zero and refused the receipt. The player's whole history read as empty, and their saved spin was replayed and refused on every visit, so they could not spin again. Of 5,966 stored receipts it is the only one refused.

**Now.** A chip prize may be nothing when it was worth less than a cent, and only then. The saved spin settles, and the wheel opens.

**The second fault.** One receipt that could not be read hid all the others. Now the rest are shown, the page says that one could not be, and it is reported.

**What the player reads.** The prize by its name, "No Chips This Spin", and that it was worth less than one cent and rounded to nothing. Not "You Won".

**Finding it sooner.** Both faults now report under one code, `WheelReceiptUnverified`; a history row used to report as a bare `ERROR`. No alert covers one player meeting one error many times: `ClientErrorSpike` needs ten players on one code and the daily digest needs ten people. That is a gap, not something this change closes.
