# The critical pager reads its runway from the index

Alert 467003: the scan that pages the owner about broken ledgers, failed payments and stuck tournaments timed out three times between 04:05Z and 04:20Z on January 1. A scan that times out checks nothing.

This is the November 7 fault again. That fix built an index holding every column the Midway promo runway needs. On December 31 migration 20261231092424 made the runway read two more columns, which the index does not hold, so every scan went back to the ledger for 17,605 rows. It is quick while those pages are in memory and too slow when they are not.

The week is read from the index alone again. Only the returned credits, 86 rows, are looked up in the ledger. The answers are identical.

The November law should have caught this. It named one migration file, so it kept checking the definition before the change. It now reads the newest definition and fails if the week is read with a column the index does not hold.
