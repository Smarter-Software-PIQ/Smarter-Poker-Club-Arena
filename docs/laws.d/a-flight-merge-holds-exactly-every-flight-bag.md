# tests/a-flight-merge-holds-exactly-every-flight-bag.law.test.ts

Multi-flight custody (20261217172635) never mints or loses a chip and moves no money: a flight bag is scoped to its own memberships and accepts one survivor, a later flight starts only from its own entries at exactly the starting stack under a mint check, and the merge proves consumed = every flight's bags = felt = mirror (executed by scripts/ci/test-multi-flight-stages.py).
