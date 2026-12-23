# Verify the exact member update in each lobby

The two-view delivery check previously counted any club update on the channel. It now requires the joined socket to deliver the reserved member’s exact nickname change, then a distinct update on the surviving subscription. Other traffic, old sockets and delayed copies of the first update cannot satisfy the second check. The browser restores the nickname and records only counts and verification results.
